import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import {
  REDIS_CONNECTION,
  REDIS_KEY_PREFIX,
} from '../../../common/services/redis/redis.constants';

/** One message in a simulated conversation, as the admin screen shows it. */
export type SimEntry = {
  id: string;
  direction: 'in' | 'out';
  at: string;
  kind: 'text' | 'template' | 'cta' | 'media' | 'other';
  text?: string;
  template?: { key: string; variables: Record<string, string> | null };
  cta?: { body: string; button: string; url: string };
  media?: { url: string; caption?: string };
  /** A sign-in code, shown on its own: it is what a tester comes for. */
  otpCode?: string;
};

const PREFIX = `${REDIS_KEY_PREFIX}sim:wa:`;
const NUMBERS = `${PREFIX}numbers`;
/** Per number: enough to follow a test, never a growing log. */
const MAX_ENTRIES = 200;
const TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * The simulator's conversations, in Redis: one capped list per number and the
 * numbers by last activity. Develop only (see `whatsappSimulatorEnabled`) —
 * it keeps sign-in codes in clear, which is the point of it there.
 */
@Injectable()
export class WhatsappSimulatorStore {
  constructor(@Inject(REDIS_CONNECTION) private readonly redis: Redis) {}

  async record(
    phone: string,
    entry: Omit<SimEntry, 'id' | 'at'>,
  ): Promise<SimEntry> {
    const full: SimEntry = {
      ...entry,
      id: randomUUID(),
      at: new Date().toISOString(),
    };
    const key = PREFIX + phone;
    await this.redis
      .multi()
      .rpush(key, JSON.stringify(full))
      .ltrim(key, -MAX_ENTRIES, -1)
      .expire(key, TTL_SECONDS)
      .zadd(NUMBERS, Date.now(), phone)
      .expire(NUMBERS, TTL_SECONDS)
      .exec();
    return full;
  }

  /** The numbers seen, most recent activity first. */
  async numbers(
    limit = 50,
  ): Promise<{ phone: string; lastActivityAt: string }[]> {
    const raw = await this.redis.zrevrange(NUMBERS, 0, limit - 1, 'WITHSCORES');
    const out: { phone: string; lastActivityAt: string }[] = [];
    for (let i = 0; i < raw.length; i += 2) {
      out.push({
        phone: raw[i],
        lastActivityAt: new Date(Number(raw[i + 1])).toISOString(),
      });
    }
    return out;
  }

  /** A number's conversation, oldest first. */
  async messages(phone: string): Promise<SimEntry[]> {
    const raw = await this.redis.lrange(PREFIX + phone, 0, -1);
    return raw.flatMap((r) => {
      try {
        return [JSON.parse(r) as SimEntry];
      } catch {
        return [];
      }
    });
  }

  async clear(phone: string): Promise<void> {
    await this.redis
      .multi()
      .del(PREFIX + phone)
      .zrem(NUMBERS, phone)
      .exec();
  }
}
