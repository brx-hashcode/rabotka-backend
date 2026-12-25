import { InterviewStatus } from '@prisma/client';

/** Sessions an invitation may start in 24 hours, even free: bounds the AI cost. */
export const PRACTICE_DAILY_CAP = 3;
/** The free session every invitation gives. */
export const PRACTICE_FREE_SESSIONS = 1;
/** Sessions are deleted this long after their interview. */
export const PRACTICE_RETENTION_DAYS = 30;

const DAY_MS = 24 * 3600 * 1000;

/** Why no new session can start, if none can. */
export type PracticeBlock =
  /** Cancelled, declined, or over: past debriefs stay readable. */
  | 'CLOSED'
  /** A session is under way: it is resumed, not started again. */
  | 'IN_PROGRESS'
  /** Three already in the last 24 hours. */
  | 'DAILY_CAP'
  /** The free session is used and none is paid for: one can be bought. */
  | 'PAY';

export type PracticeAllowance = {
  open: boolean;
  /** Sessions started so far. */
  used: number;
  /** Sessions paid for (mobile money or wallet). */
  bought: number;
  /**
   * Sessions that can start without paying: what is left of the free one and
   * of those bought; null when the country has no price (no limit but the
   * daily cap).
   */
  left: number | null;
  /**
   * The next session is one paid for (or to pay for): the free one is spent
   * and the country has a price. It has its own number of questions.
   */
  paid: boolean;
  canStart: boolean;
  block: PracticeBlock | null;
  /** When the daily cap lets the next one start. */
  nextAt: Date | null;
};

export type PracticeInterview = {
  status: InterviewStatus;
  starts_at: Date;
  duration_minutes: number;
  ended_at: Date | null;
};

/**
 * Whether the invitation is still to come: not cancelled or declined, not
 * ended, and before its planned end.
 */
export function practiceOpen(i: PracticeInterview, now: Date): boolean {
  if (
    i.status === InterviewStatus.CANCELLED ||
    i.status === InterviewStatus.DECLINED
  ) {
    return false;
  }
  if (i.ended_at) return false;
  const end = i.starts_at.getTime() + i.duration_minutes * 60_000;
  return now.getTime() < end;
}

/**
 * The sessions that used a credit: the free one, or one bought before the
 * session started, spent in order. A session started while practice cost
 * nothing (the country had no price yet) had none to use and costs none, so
 * a price set later never swallows a session paid for after it.
 */
function spentCredits(sessions: Date[], purchases: Date[]): number {
  const byTime = (a: Date, b: Date) => a.getTime() - b.getTime();
  const bought = [...purchases].sort(byTime);
  let spent = 0;
  for (const at of [...sessions].sort(byTime)) {
    const owned =
      PRACTICE_FREE_SESSIONS +
      bought.filter((p) => p.getTime() <= at.getTime()).length;
    if (owned > spent) spent++;
  }
  return spent;
}

/**
 * What the candidate may do now. `price` is the country's, in XAF; null when
 * it has none, and then sessions are free (within the daily cap).
 */
export function practiceAllowance(input: {
  interview: PracticeInterview;
  /** Start times of the invitation's sessions, any order. */
  sessions: Date[];
  inProgress: boolean;
  /** When each session was paid for, any order. */
  purchases: Date[];
  price: number | null;
  now: Date;
}): PracticeAllowance {
  const { interview, sessions, inProgress, purchases, price, now } = input;
  const open = practiceOpen(interview, now);
  const used = sessions.length;
  const bought = purchases.length;
  const spent = spentCredits(sessions, purchases);
  const left =
    price === null
      ? null
      : Math.max(0, PRACTICE_FREE_SESSIONS + bought - spent);

  const recent = sessions
    .filter((at) => now.getTime() - at.getTime() < DAY_MS)
    .sort((a, b) => a.getTime() - b.getTime());
  const capped = recent.length >= PRACTICE_DAILY_CAP;
  const nextAt = capped
    ? new Date(recent[recent.length - PRACTICE_DAILY_CAP].getTime() + DAY_MS)
    : null;

  let block: PracticeBlock | null = null;
  if (!open) block = 'CLOSED';
  else if (inProgress) block = 'IN_PROGRESS';
  else if (capped) block = 'DAILY_CAP';
  else if (left === 0) block = 'PAY';

  return {
    open,
    used,
    bought,
    left,
    paid: price !== null && spent >= PRACTICE_FREE_SESSIONS,
    canStart: block === null,
    block,
    nextAt: block === 'DAILY_CAP' ? nextAt : null,
  };
}
