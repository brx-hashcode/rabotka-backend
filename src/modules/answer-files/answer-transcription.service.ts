import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { StorageService } from '../../common/services/storage/storage.service';
import { TRANSCRIBE_ATTEMPTS } from './answer-files.service';
import { AUDIO_EXTENSION, isAudioType } from './audio-files';

/** Recordings transcribed per sweep: a minute of work at most. */
const BATCH = 5;
/** What the analysis and the card keep of one answer. */
const MAX_TRANSCRIPT_CHARS = 4000;
/** A two-minute recording comes back in a few seconds. */
const TIMEOUT_MS = 60_000;

/** Speech-to-text providers that speak OpenAI's /audio/transcriptions. */
type Provider = { name: string; url: string; key: string; model: string };

/**
 * VOICE answers (ATS plan, item 5) written out, so the team can read them
 * and the CV analysis takes them in. OpenAI first (model from Vault,
 * TRANSCRIBE_MODEL_OPENAI), Groq Whisper when OpenAI fails and a key is set.
 * Never in the request: a sweep picks up the recordings applications used.
 */
@Injectable()
export class AnswerTranscriptionService {
  private readonly logger = new Logger(AnswerTranscriptionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly config: ConfigService,
  ) {}

  /** The providers configured here, in the order they are tried. */
  providers(): Provider[] {
    const list: Provider[] = [];
    const openai = this.config.get<string>('OPENAI_API_KEY');
    if (openai) {
      list.push({
        name: 'openai',
        url: 'https://api.openai.com/v1/audio/transcriptions',
        key: openai,
        model:
          this.config.get<string>('TRANSCRIBE_MODEL_OPENAI') ||
          'gpt-4o-mini-transcribe',
      });
    }
    const groq = this.config.get<string>('GROQ_API_KEY');
    if (groq) {
      list.push({
        name: 'groq',
        url: 'https://api.groq.com/openai/v1/audio/transcriptions',
        key: groq,
        model:
          this.config.get<string>('TRANSCRIBE_MODEL_GROQ') ||
          'whisper-large-v3',
      });
    }
    return list;
  }

  /**
   * One pass: recordings attached to an application, not transcribed yet,
   * still stored, under their last try. Each try is counted before it runs,
   * so a recording that crashes the provider is not retried forever.
   */
  async sweep(): Promise<number> {
    const providers = this.providers();
    if (providers.length === 0) return 0;
    const due = await this.prisma.answerFile.findMany({
      where: {
        mime_type: { startsWith: 'audio/' },
        attached_at: { not: null },
        transcribed_at: null,
        removed_at: null,
        storage_key: { not: null },
        transcribe_attempts: { lt: TRANSCRIBE_ATTEMPTS },
      },
      orderBy: { attached_at: 'asc' },
      take: BATCH,
      select: {
        id: true,
        mime_type: true,
        storage_key: true,
        storage_bucket: true,
      },
    });
    let done = 0;
    for (const f of due) {
      await this.prisma.answerFile.update({
        where: { id: f.id },
        data: { transcribe_attempts: { increment: 1 } },
      });
      try {
        const { body } = await this.storage.download(f.storage_key!, {
          bucket: f.storage_bucket ?? undefined,
        });
        const chunks: Buffer[] = [];
        for await (const chunk of body) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const buffer = Buffer.concat(chunks);
        const text = await this.transcribe(buffer, f.mime_type, providers);
        await this.prisma.answerFile.update({
          where: { id: f.id },
          data: {
            text: text.slice(0, MAX_TRANSCRIPT_CHARS),
            transcribed_at: new Date(),
          },
        });
        done++;
      } catch (err) {
        this.logger.warn(
          `Voice answer ${f.id} not transcribed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return done;
  }

  /** The words said, by the first provider that answers. */
  async transcribe(
    audio: Buffer,
    mime: string,
    providers = this.providers(),
  ): Promise<string> {
    const extension = isAudioType(mime) ? AUDIO_EXTENSION[mime] : 'webm';
    let last: unknown = new Error('No speech-to-text provider configured');
    for (const p of providers) {
      try {
        const form = new FormData();
        form.append(
          'file',
          new Blob([new Uint8Array(audio)], { type: mime }),
          `answer.${extension}`,
        );
        form.append('model', p.model);
        form.append('response_format', 'json');
        const res = await fetch(p.url, {
          method: 'POST',
          headers: { authorization: `Bearer ${p.key}` },
          body: form,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) {
          throw new Error(
            `${p.name} ${res.status}: ${(await res.text()).slice(0, 200)}`,
          );
        }
        const body = (await res.json()) as { text?: unknown };
        return typeof body.text === 'string'
          ? body.text.replace(/\s+/g, ' ').trim()
          : '';
      } catch (err) {
        last = err;
      }
    }
    throw last;
  }
}
