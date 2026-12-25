import { InterviewStatus } from '@prisma/client';
import {
  PRACTICE_DAILY_CAP,
  practiceAllowance,
  practiceOpen,
} from '../practice-allowance';

const NOW = new Date('2026-12-10T10:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000);
const interview = (over: Partial<Parameters<typeof practiceOpen>[0]> = {}) => ({
  status: InterviewStatus.CONFIRMED,
  starts_at: new Date('2026-12-12T09:00:00Z'),
  duration_minutes: 45,
  ended_at: null,
  ...over,
});

const allow = (over: Partial<Parameters<typeof practiceAllowance>[0]> = {}) =>
  practiceAllowance({
    interview: interview(),
    sessions: [],
    inProgress: false,
    purchases: [],
    price: 1000,
    now: NOW,
    ...over,
  });

describe('practice allowance', () => {
  it('gives one free session per invitation', () => {
    expect(allow()).toMatchObject({ canStart: true, left: 1, block: null });
    expect(allow({ sessions: [hoursAgo(30)] })).toMatchObject({
      canStart: false,
      left: 0,
      block: 'PAY',
    });
  });

  it('gives one more session per purchase', () => {
    expect(
      allow({ sessions: [hoursAgo(30)], purchases: [hoursAgo(2)] }),
    ).toMatchObject({ canStart: true, left: 1, bought: 1 });
    expect(
      allow({
        sessions: [hoursAgo(30), hoursAgo(1)],
        purchases: [hoursAgo(2)],
      }),
    ).toMatchObject({ block: 'PAY' });
  });

  it('tells a paid session from the free one', () => {
    expect(allow().paid).toBe(false);
    // Bought before the free one was used: the free one still comes first.
    expect(allow({ purchases: [hoursAgo(2)] }).paid).toBe(false);
    // To pay for, then paid for.
    expect(allow({ sessions: [hoursAgo(30)] }).paid).toBe(true);
    expect(
      allow({ sessions: [hoursAgo(30)], purchases: [hoursAgo(2)] }).paid,
    ).toBe(true);
    // No price in the country: always free.
    expect(allow({ price: null, sessions: [hoursAgo(30)] }).paid).toBe(false);
  });

  it('never lets a session started while practice was free eat a purchase', () => {
    // Two sessions before the country had a price, then one bought.
    expect(
      allow({
        sessions: [hoursAgo(30), hoursAgo(29)],
        purchases: [hoursAgo(1)],
      }),
    ).toMatchObject({ canStart: true, left: 1, used: 2, bought: 1 });
  });

  it('is free where the country has no price, within the daily cap', () => {
    const a = allow({ price: null, sessions: [hoursAgo(50), hoursAgo(40)] });
    expect(a).toMatchObject({ canStart: true, left: null });
  });

  it('caps sessions per 24 hours, even paid or free, and says when', () => {
    const sessions = [hoursAgo(20), hoursAgo(5), hoursAgo(1)];
    expect(sessions).toHaveLength(PRACTICE_DAILY_CAP);
    const a = allow({ price: null, sessions });
    expect(a).toMatchObject({ canStart: false, block: 'DAILY_CAP' });
    // The oldest of the three leaves the window 24 hours after it began.
    expect(a.nextAt).toEqual(new Date(hoursAgo(20).getTime() + 24 * 3600_000));
    // Never asks to pay while capped.
    expect(allow({ sessions }).block).toBe('DAILY_CAP');
  });

  it('resumes the session under way rather than starting one', () => {
    expect(allow({ sessions: [hoursAgo(1)], inProgress: true })).toMatchObject({
      canStart: false,
      block: 'IN_PROGRESS',
    });
  });

  it('closes when the interview is cancelled, declined, ended or over', () => {
    for (const status of [
      InterviewStatus.CANCELLED,
      InterviewStatus.DECLINED,
    ]) {
      expect(allow({ interview: interview({ status }) }).block).toBe('CLOSED');
    }
    expect(
      allow({ interview: interview({ ended_at: hoursAgo(1) }) }).block,
    ).toBe('CLOSED');
    expect(
      allow({
        interview: interview({
          starts_at: hoursAgo(2),
          duration_minutes: 60,
        }),
      }).block,
    ).toBe('CLOSED');
    // Still open during the interview's planned time.
    expect(
      allow({
        interview: interview({
          starts_at: hoursAgo(0.5),
          duration_minutes: 60,
        }),
      }).open,
    ).toBe(true);
  });
});
