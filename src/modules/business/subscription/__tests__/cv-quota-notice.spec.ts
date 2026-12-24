import { BusinessSubscriptionService } from '../business-subscription.service';
import { cvNoticeStep, cvQuotaLevel } from '../cv-quota-notice';

const NOW = new Date('2026-11-20T10:00:00Z');
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

describe('cvQuotaLevel', () => {
  it.each([
    [0, 0, 0],
    [0, 10, 0],
    [7, 3, 0],
    [8, 2, 80],
    [10, 0, 100],
    // 100 of the plan and 10 of a pack of 50: far from the end.
    [110, 40, 0],
  ])('%i used, %i left: %i', (used, left, level) => {
    expect(cvQuotaLevel(used, left)).toBe(level);
  });
});

describe('cvNoticeStep', () => {
  const from = day(-10);
  const never = { level: 0, at: null };

  it('tells once per level', () => {
    expect(cvNoticeStep(0, never, from, null)).toBeNull();
    expect(cvNoticeStep(80, never, from, null)).toBe('tell');
    expect(cvNoticeStep(80, { level: 80, at: day(-1) }, from, null)).toBeNull();
    expect(cvNoticeStep(100, { level: 80, at: day(-1) }, from, null)).toBe(
      'tell',
    );
  });

  it('says nothing twice when an unreadable CV is given back', () => {
    const told = { level: 100, at: day(-1) };
    expect(cvNoticeStep(80, told, from, null)).toBeNull();
    expect(cvNoticeStep(100, told, from, null)).toBeNull();
  });

  it('starts over with the counters', () => {
    const lastMonth = { level: 100, at: day(-12) };
    expect(cvNoticeStep(0, lastMonth, from, null)).toBe('record');
    // All used again at once, by those who were waiting.
    expect(cvNoticeStep(100, lastMonth, from, null)).toBe('tell');
  });

  it('starts over with a pack, without calling it low right after the purchase', () => {
    const told = { level: 100, at: day(-3) };
    const bought = day(-1);
    expect(cvNoticeStep(80, told, from, bought)).toBe('record');
    expect(cvNoticeStep(0, told, from, bought)).toBe('record');
    expect(cvNoticeStep(100, told, from, bought)).toBe('tell');
    // Once recorded, the pack running out is news.
    expect(cvNoticeStep(100, { level: 80, at: NOW }, from, bought)).toBe(
      'tell',
    );
  });
});

describe('BusinessSubscriptionService.noticeCvQuotas', () => {
  const make = (
    over: Record<string, unknown> = {},
    { quota = 10, trialAi = true, claimed = 1 } = {},
  ) => {
    const sub = {
      id: 'sub-1',
      business_id: 'b1',
      billing_period: 'MONTHLY',
      starts_at: day(-10),
      ends_at: day(20),
      counters_from: null,
      cv_screened: 0,
      cv_from_credits: 0,
      cv_notice_level: 0,
      cv_notice_at: null,
      plan: {
        name: 'Pro',
        cv_screenings_per_period: quota,
        cv_chat_questions: 0,
        offer_drafts_per_period: 0,
        cv_file_max_mb: 5,
      },
      ...over,
    };
    const prisma: any = {
      businessSubscription: {
        findMany: jest.fn().mockResolvedValue([{ business_id: 'b1' }]),
        findFirst: jest.fn().mockResolvedValue(sub),
        updateMany: jest.fn().mockResolvedValue({ count: claimed }),
      },
      businessCredit: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      business: {
        findUnique: jest.fn().mockResolvedValue({
          name: 'Acme',
          profile_id: 'p1',
          profile: { id: 'p1', first_name: 'Awa', email: 'awa@b.c' },
        }),
      },
      businessMember: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const systemConfig: any = {
      getBusinessSubscriptionSettings: jest.fn().mockResolvedValue({
        trialAi: { cvAnalysis: trialAi, cvChat: true, offerWriter: true },
      }),
      getBusinessPackSettings: jest.fn().mockResolvedValue({
        cv: { priceFcfa: 5000, quantity: 50 },
      }),
    };
    const mail: any = { sendMail: jest.fn().mockResolvedValue(undefined) };
    const layout: any = { wrap: jest.fn((html: string) => html) };
    const events: any = { emit: jest.fn() };
    const service = new BusinessSubscriptionService(
      prisma,
      systemConfig,
      mail,
      layout,
      events,
      { subscribe: jest.fn() } as never,
    );
    const waiting = jest.fn().mockResolvedValue(4);
    return { service, prisma, mail, events, waiting };
  };

  it('tells few are left, by e-mail and in the app, once claimed', async () => {
    const { service, prisma, mail, events, waiting } = make({ cv_screened: 8 });
    await expect(service.noticeCvQuotas(waiting, NOW)).resolves.toBe(1);
    expect(prisma.businessSubscription.updateMany).toHaveBeenCalledWith({
      where: { id: 'sub-1', cv_notice_level: 0, cv_notice_at: null },
      data: { cv_notice_level: 80, cv_notice_at: NOW },
    });
    expect(events.emit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        recipientId: 'p1',
        input: expect.objectContaining({
          type: 'BUSINESS_CV_QUOTA',
          left: 2,
          waiting: 0,
          pack: true,
        }),
      }),
    );
    expect(mail.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'awa@b.c',
        subject: 'Il vous reste 2 analyses de CV',
        html: expect.stringContaining('/app/subscription?tab=packs'),
      }),
    );
    expect(waiting).not.toHaveBeenCalled();
  });

  it('tells none are left, with how many candidates wait', async () => {
    const { service, mail, waiting } = make({
      cv_screened: 10,
      cv_notice_level: 80,
      cv_notice_at: day(-1),
    });
    await service.noticeCvQuotas(waiting, NOW);
    expect(waiting).toHaveBeenCalledWith('p1', 5 * 1024 * 1024);
    const [{ subject, html }] = mail.sendMail.mock.calls[0];
    expect(subject).toBe('Vous avez utilisé toutes vos analyses de CV');
    expect(html).toContain('4 candidats');
  });

  it('sends a trial to the plans: it buys no pack', async () => {
    const { service, mail, waiting } = make({
      cv_screened: 10,
      billing_period: 'TRIAL',
    });
    await service.noticeCvQuotas(waiting, NOW);
    expect(mail.sendMail.mock.calls[0][0].html).toContain('period=plans');
  });

  it('says nothing when another sweep claimed it, when unlimited, or when the trial has no analysis', async () => {
    for (const m of [
      make({ cv_screened: 10 }, { claimed: 0 }),
      make({ cv_screened: 500 }, { quota: null }),
      make({ cv_screened: 10, billing_period: 'TRIAL' }, { trialAi: false }),
    ]) {
      await expect(m.service.noticeCvQuotas(m.waiting, NOW)).resolves.toBe(0);
      expect(m.mail.sendMail).not.toHaveBeenCalled();
      expect(m.events.emit).not.toHaveBeenCalled();
    }
  });
});
