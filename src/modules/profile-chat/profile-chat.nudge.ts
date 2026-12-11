/**
 * Shared shape and job-id rule for the unread-message nudge.
 *
 * In its own file because the scheduler lives in the API process and the
 * processor lives in the queue worker, and the one thing they must agree on
 * exactly is the job id.
 */

import { REDIS_KEY_PREFIX } from '../../common/services/redis/redis.constants';

export interface MessagingNudgeJob {
  conversationId: string;
  recipientId: string;
  /**
   * Set on a recheck: when the reminder was first due. The person had Rabotka
   * on screen then, so it waits for them to leave — until
   * `NUDGE_RECHECK_MAX_MS` after this.
   */
  firstDueAt?: number;
}

/** Fallback when `messaging.nudge_delay_seconds` is unset or nonsense. */
export const DEFAULT_NUDGE_DELAY_SECONDS = 300;
export const NUDGE_DELAY_KEY = 'messaging.nudge_delay_seconds';

/** The configured delay, read the same way by the scheduler and the rechecks. */
export function nudgeDelayFrom(raw: string | null | undefined): number {
  const value = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(value) && value > 0
    ? value
    : DEFAULT_NUDGE_DELAY_SECONDS;
}

/**
 * How long a reminder keeps waiting for somebody who has Rabotka on screen.
 * Past that they have had the bell in front of them for hours: no WhatsApp.
 */
export const NUDGE_RECHECK_MAX_MS = 3 * 60 * 60 * 1000;

/**
 * Held while a reminder for this conversation goes out, for one delay: a
 * recheck and a newer message's own job can come due together, and only one
 * of them may send.
 */
export function nudgeSentKey(
  conversationId: string,
  recipientId: string,
): string {
  return `${REDIS_KEY_PREFIX}notif:msg-wa:${conversationId}:${recipientId}`;
}

/**
 * One job id per (conversation, recipient) and per DELAY-SIZED WINDOW.
 *
 * BullMQ silently drops a job whose id it has seen, which is how a burst of
 * messages collapses into a single nudge — that part is wanted. What is NOT
 * wanted is the version of this bug already paid for on broadcasts: completed
 * jobs are kept for an hour (`removeOnComplete: { age: 3600 }`), so a FIXED id
 * would have the second nudge of the hour swallowed with no trace at all.
 *
 * Bucketing by the delay fixes both at once. Inside one window, repeats
 * collapse; the next window gets a fresh id well before the hour of retention
 * is up. At the default 300s that is twelve distinct ids an hour, and a
 * boundary crossed mid-burst costs one extra nudge rather than a lost one —
 * the right way round.
 */
export function nudgeJobId(
  conversationId: string,
  recipientId: string,
  delaySeconds: number,
  now: number = Date.now(),
): string {
  const window = Math.max(1, delaySeconds) * 1000;
  const bucket = Math.floor(now / window);
  return `nudge-${conversationId}-${recipientId}-${bucket}`;
}
