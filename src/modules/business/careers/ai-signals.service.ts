import { Injectable, Logger } from '@nestjs/common';
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
} from '@langchain/core/messages';
import { ExternalApplicationStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { StorageService } from '../../../common/services/storage/storage.service';
import { stripContacts } from '../../profile-cv/strip-contacts';
import { LlmService } from '../../rag/llm/llm.service';
import { SystemConfigService } from '../../system-config/system-config.service';
import { type CvFileType, extractCvText } from '../cv-screening/cv-files';
import { writtenIn } from '../output-language';
import {
  READ_MIN_CHARS,
  READING_REMINDER,
  type Reading,
  type TextToRead,
  parseReading,
  readingInput,
  readingPrompt,
  similarAnswers,
  writtenAnswers,
} from './ai-signals';

const PER_SWEEP = 10;
const MAX_ATTEMPTS = 3;
/** A failed check waits this long before the next. */
const RETRY_MS = 10 * 60_000;
/** Older ones are not caught up on: the decision is likely made. */
const RECENT_MS = 14 * 24 * 3_600_000;
const LLM_TIMEOUT_MS = 45_000;
/** Earlier candidates of the offer an application is compared with. */
const MAX_COMPARED = 1000;

/**
 * « Rédaction à vérifier »: reads each careers-page application once, behind
 * the `business.ai_signals` switch. At Rabotka's cost: no « CV inclus » used.
 */
@Injectable()
export class AiSignalsService {
  private readonly logger = new Logger(AiSignalsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly systemConfig: SystemConfigService,
    private readonly llm: LlmService,
  ) {}

  /** Checks the applications waiting; returns how many were. */
  async sweep(now = new Date()): Promise<number> {
    if (!(await this.systemConfig.getAiSignals())) return 0;
    const due = await this.prisma.externalApplicationSignals.findMany({
      where: {
        checked_at: null,
        created_at: { gte: new Date(now.getTime() - RECENT_MS) },
        OR: [
          { attempts: 0 },
          {
            attempts: { lt: MAX_ATTEMPTS },
            updated_at: { lte: new Date(now.getTime() - RETRY_MS) },
          },
        ],
        external_application: {
          status: ExternalApplicationStatus.PENDING,
          job_offer: {
            deleted_at: null,
            // Only for a business with a plan running: a model call each.
            employer: {
              business: {
                subscriptions: {
                  some: {
                    status: { in: ['TRIAL', 'ACTIVE'] },
                    starts_at: { lte: now },
                    ends_at: { gt: now },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { created_at: 'asc' },
      take: PER_SWEEP,
      select: { external_application_id: true },
    });
    let done = 0;
    for (const { external_application_id: id } of due) {
      try {
        if (await this.check(id)) done++;
      } catch (err) {
        this.logger.warn(
          `AI signals of ${id} not read: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return done;
  }

  /** One application; false when the model gave nothing readable (tried again). */
  async check(id: string): Promise<boolean> {
    const a = await this.prisma.externalApplication.findUnique({
      where: { id },
      select: {
        created_at: true,
        first_name: true,
        last_name: true,
        answers: true,
        cv_mime_type: true,
        cv_storage_key: true,
        cv_storage_bucket: true,
        cv_removed_at: true,
        job_offer_id: true,
        job_offer: { select: { title: true, description: true } },
      },
    });
    if (!a) return false;

    const earlier = await this.prisma.externalApplication.findMany({
      where: {
        job_offer_id: a.job_offer_id,
        id: { not: id },
        created_at: { lt: a.created_at },
      },
      orderBy: { created_at: 'desc' },
      take: MAX_COMPARED,
      select: { id: true, answers: true },
    });
    // Counted before the model is called: one that always fails is given up.
    await this.prisma.externalApplicationSignals.update({
      where: { external_application_id: id },
      data: {
        attempts: { increment: 1 },
        similar: similarAnswers(a.answers, earlier),
      },
    });

    // What the model need not know: how to reach them, and their name.
    const plain = (text: string) =>
      withoutNames(stripContacts(text), [a.first_name, a.last_name]);
    const answers = writtenAnswers(a.answers);
    const texts: TextToRead[] = answers
      .map((x, i) => ({
        id: `q${i + 1}`,
        label: x.label,
        question: x.label,
        text: plain(x.value),
      }))
      .filter((x) => x.text.length >= READ_MIN_CHARS);
    if (a.cv_storage_key && !a.cv_removed_at) {
      const cv = plain(await this.cvText(a));
      // A scan has no text: nothing to judge.
      if (cv.length >= READ_MIN_CHARS) {
        texts.push({ id: 'cv', label: null, question: null, text: cv });
      }
    }

    const readings =
      texts.length === 0
        ? new Map<string, Reading>()
        : await this.read(
            texts,
            readingPrompt(
              writtenIn(a.job_offer.description, a.job_offer.title),
            ),
            id,
          );
    if (!readings) return false;

    // Deleted while it was being read: its words are not kept.
    const still = await this.prisma.externalApplication.findUnique({
      where: { id },
      select: { cv_storage_key: true, cv_removed_at: true },
    });
    const cv =
      still?.cv_storage_key && !still.cv_removed_at
        ? readings.get('cv')
        : undefined;
    const forAnswers = texts.flatMap((t) => {
      const reading = readings.get(t.id);
      return t.label !== null && reading
        ? [{ label: t.label, ...reading }]
        : [];
    });
    await this.prisma.externalApplicationSignals.update({
      where: { external_application_id: id },
      data: {
        checked_at: new Date(),
        cv_reading: cv ?? Prisma.DbNull,
        answer_readings: forAnswers,
      },
    });
    return true;
  }

  private async read(
    texts: TextToRead[],
    prompt: string,
    id: string,
  ): Promise<Map<string, Reading> | null> {
    const messages = [
      new SystemMessage(prompt),
      new HumanMessage(readingInput(texts)),
    ];
    const options = {
      tier: 'standard' as const,
      temperature: 0,
      timeoutMs: LLM_TIMEOUT_MS,
      correlationId: `ai-signals:${id}`,
    };
    const first = contentText(
      (await this.llm.invoke(messages, options)).output.content,
    );
    const read = parseReading(first, texts);
    if (read) return read;
    const second = contentText(
      (
        await this.llm.invoke(
          [
            ...messages,
            new AIMessage(first),
            new HumanMessage(READING_REMINDER),
          ],
          options,
        )
      ).output.content,
    );
    return parseReading(second, texts);
  }

  private async cvText(a: {
    cv_storage_key: string | null;
    cv_storage_bucket: string | null;
    cv_mime_type: string | null;
  }): Promise<string> {
    const { body } = await this.storage.download(a.cv_storage_key as string, {
      bucket: a.cv_storage_bucket ?? undefined,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of body as AsyncIterable<Buffer | string>) {
      chunks.push(Buffer.from(chunk));
    }
    return extractCvText(Buffer.concat(chunks), a.cv_mime_type as CvFileType);
  }
}

/** The candidate's names taken out, whole words, whatever the case. */
export function withoutNames(text: string, names: string[]): string {
  const parts = names
    .flatMap((n) => n.split(/[\s-]+/))
    .filter((n) => n.length >= 3)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (parts.length === 0) return text;
  return text.replace(
    new RegExp(
      `(?<![\\p{L}\\p{N}])(?:${parts.join('|')})(?![\\p{L}\\p{N}])`,
      'giu',
    ),
    '…',
  );
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part: unknown) => {
      if (typeof part === 'string') return part;
      const text = (part as { text?: unknown } | null)?.text;
      return typeof text === 'string' ? text : '';
    })
    .join('');
}
