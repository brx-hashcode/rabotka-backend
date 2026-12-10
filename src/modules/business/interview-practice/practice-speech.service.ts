import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { REDIS_CONNECTION } from '../../../common/services/redis/redis.constants';

/** A question said aloud is a few seconds of speech. */
const TIMEOUT_MS = 30_000;
/** Kept while a session can be under way, then let go. */
const CACHE_SECONDS = 2 * 24 * 3600;

/**
 * The practice questions said aloud.
 *
 * ElevenLabs first when ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID are set (its
 * voices sound the most human, in French too), OpenAI text-to-speech otherwise
 * or when ElevenLabs fails (TTS_MODEL_OPENAI, TTS_VOICE_OPENAI). The page reads
 * the question with the browser's own voice when both fail, and always shows it
 * written.
 */
@Injectable()
export class PracticeSpeechService {
  private readonly logger = new Logger(PracticeSpeechService.name);

  constructor(
    private readonly config: ConfigService,
    @Inject(REDIS_CONNECTION) private readonly redis: Redis,
  ) {}

  /**
   * MP3 of `text`, or null when no voice is configured or it failed. Kept
   * `cacheSeconds` (two days: while a session can be under way).
   */
  async speak(
    cacheKey: string,
    text: string,
    cacheSeconds = CACHE_SECONDS,
  ): Promise<Buffer | null> {
    const key = `practice:tts:${cacheKey}`;
    const cached = await this.redis.getBuffer(key).catch(() => null);
    if (cached?.length) return cached;

    const audio =
      (await this.attempt('ElevenLabs', () => this.elevenLabs(text))) ??
      (await this.attempt('OpenAI', () => this.openAi(text)));
    if (audio) {
      await this.redis
        .set(key, audio, 'EX', cacheSeconds)
        .catch(() => undefined);
    }
    return audio;
  }

  /** What speak() kept under `cacheKey`, without making any. */
  async cached(cacheKey: string): Promise<Buffer | null> {
    const audio = await this.redis
      .getBuffer(`practice:tts:${cacheKey}`)
      .catch(() => null);
    return audio?.length ? audio : null;
  }

  private async attempt(
    provider: string,
    run: () => Promise<Buffer | null>,
  ): Promise<Buffer | null> {
    try {
      return await run();
    } catch (err) {
      this.logger.warn(
        `Practice question not spoken by ${provider}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /** Null when it is not configured. */
  private async elevenLabs(text: string): Promise<Buffer | null> {
    const apiKey = this.config.get<string>('ELEVENLABS_API_KEY');
    const voiceId = this.config.get<string>('ELEVENLABS_VOICE_ID');
    if (!apiKey || !voiceId) return null;
    const res = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
          'content-type': 'application/json',
          accept: 'audio/mpeg',
        },
        body: JSON.stringify({
          text,
          // Multilingual: the same voice reads French and English questions.
          model_id:
            this.config.get<string>('ELEVENLABS_MODEL') ||
            'eleven_multilingual_v2',
          voice_settings: {
            stability: 0.5,
            similarity_boost: 0.75,
            use_speaker_boost: true,
          },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    return this.audioOf(res);
  }

  /** Null when it is not configured. */
  private async openAi(text: string): Promise<Buffer | null> {
    const apiKey = this.config.get<string>('OPENAI_API_KEY');
    if (!apiKey) return null;
    const res = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: this.config.get<string>('TTS_MODEL_OPENAI') || 'gpt-4o-mini-tts',
        // marin: OpenAI's most natural female voice (coral sounded robotic).
        voice: this.config.get<string>('TTS_VOICE_OPENAI') || 'marin',
        input: text,
        instructions:
          'You are a warm, friendly recruiter talking to a candidate in a real ' +
          'interview. Sound like a human, not a reader: natural intonation, a ' +
          'relaxed conversational pace, short natural pauses, a light smile in ' +
          'the voice. Speak with a native accent of the language of the text.',
        response_format: 'mp3',
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return this.audioOf(res);
  }

  private async audioOf(res: Response): Promise<Buffer> {
    if (!res.ok) {
      throw new Error(`${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  /** Forgets a session's audio. */
  async forget(practiceId: string, count: number): Promise<void> {
    const keys = Array.from(
      { length: count },
      (_, i) => `practice:tts:${practiceId}:${i}`,
    );
    if (keys.length) await this.redis.del(...keys).catch(() => undefined);
  }
}
