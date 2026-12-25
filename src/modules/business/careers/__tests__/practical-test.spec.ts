import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  outsideRulesScore,
  RULES_DEFAULTS,
} from '../../applicant-score/rules-score';
import {
  answerReadings,
  candidateQuestions,
  cardScore,
  cleanTest,
  cleanTestAnswers,
  deadlineFrom,
  gradeTest,
  parseNumber,
  testBadge,
  type TestQuestion,
} from '../practical-test';
import { parseSuggestions } from '../practical-test-suggest';
import { PracticalTestService } from '../practical-test.service';
import { statusToken } from '../status-link';

const APP = '11111111-1111-4111-8111-111111111111';
const MIN = 60_000;

beforeAll(() => {
  process.env.JWT_SECRET ??= 'test-secret';
});

const QUESTIONS: TestQuestion[] = [
  {
    kind: 'CHOICE',
    label: 'Que faire en cas de départ de feu ?',
    options: ['Ouvrir les fenêtres', 'Donner l’alerte', 'Continuer'],
    correct: [1],
    points: 4,
  },
  {
    kind: 'YES_NO',
    label: 'Le casque est-il obligatoire ?',
    correct: 'yes',
    points: 2,
  },
  {
    kind: 'NUMBER',
    label: '3 rondes de 20 minutes : combien de minutes ?',
    min: 60,
    max: 60,
    points: 4,
  },
];

describe('practical test rules', () => {
  it('keeps a well-formed test, trimmed', () => {
    const test = cleanTest({
      questions: [
        { ...QUESTIONS[0], label: '  Que faire  en cas de départ de feu ? ' },
        QUESTIONS[1],
      ],
      timeLimitMinutes: 20,
    });
    expect(test.questions[0].label).toBe('Que faire en cas de départ de feu ?');
    expect(test.timeLimitMinutes).toBe(20);
  });

  it('refuses a test with no right answer, a repeat, too many questions or a silly time', () => {
    const bad = (input: Parameters<typeof cleanTest>[0]) =>
      expect(() => cleanTest(input)).toThrow(BadRequestException);
    bad({ questions: [] });
    bad({ questions: [{ ...QUESTIONS[0], correct: [] }] });
    bad({ questions: [{ ...QUESTIONS[0], correct: [0, 1, 2] }] });
    bad({ questions: [{ ...QUESTIONS[0], options: ['A'] }] });
    bad({ questions: [{ ...QUESTIONS[0], options: ['A', 'a', 'B'] }] });
    bad({ questions: [{ ...QUESTIONS[1], correct: 'maybe' }] });
    bad({ questions: [{ ...QUESTIONS[2], min: 70, max: 60 }] });
    bad({ questions: [{ ...QUESTIONS[1], points: 0 }] });
    bad({ questions: [{ ...QUESTIONS[1], points: 11 }] });
    bad({ questions: [QUESTIONS[1], { ...QUESTIONS[1] }] });
    bad({
      questions: Array.from({ length: 21 }, (_, i) => ({
        ...QUESTIONS[1],
        label: `Q${i} ?`,
      })),
    });
    bad({ questions: [QUESTIONS[1]], timeLimitMinutes: 2 });
    bad({ questions: [{ kind: 'TEXT', label: 'Pourquoi ?', points: 1 }] });
  });

  it('never shows the candidate a right answer nor the points', () => {
    const shown = JSON.stringify(candidateQuestions(QUESTIONS));
    expect(shown).not.toMatch(/correct|points|"min"|"max"/);
    expect(shown).toContain('Donner l’alerte');
  });

  it('grades by the right answers, out of 100', () => {
    expect(gradeTest(QUESTIONS, ['1', 'yes', '60'])).toMatchObject({
      points: 10,
      maxPoints: 10,
      score: 100,
    });
    expect(gradeTest(QUESTIONS, ['0', 'yes', null])).toMatchObject({
      points: 2,
      score: 20,
    });
    expect(gradeTest(QUESTIONS, []).score).toBe(0);
    // A range: anything between counts.
    const range: TestQuestion[] = [
      { kind: 'NUMBER', label: 'Combien ?', min: 10, max: 12, points: 1 },
    ];
    expect(gradeTest(range, ['11,5']).score).toBe(100);
    expect(gradeTest(range, ['13']).score).toBe(0);
  });

  it('reads a number answer the ways it can be meant', () => {
    const sorted = (raw: string) => answerReadings(raw).sort((a, b) => a - b);
    expect(sorted('10 000 000 FCFA')).toEqual([10_000_000]);
    expect(sorted('10\u202f000\u00a0000 F CFA')).toEqual([10_000_000]);
    expect(sorted('10.000.000')).toEqual([10_000_000]);
    expect(sorted('10,000,000 XAF')).toEqual([10_000_000]);
    expect(sorted('10 millions')).toEqual([10_000_000]);
    expect(sorted('2,3 millions de FCFA')).toEqual([2_300_000]);
    expect(sorted('1,5 milliard')).toEqual([1_500_000_000]);
    expect(sorted('10 M')).toEqual([10, 10_000_000]);
    expect(sorted('10k')).toEqual([10, 10_000]);
    expect(sorted('12,5')).toEqual([12.5]);
    expect(sorted('1 234,56')).toEqual([1234.56]);
    expect(sorted('1.234,56 €')).toEqual([1234.56]);
    expect(sorted('1,234.56 $')).toEqual([1234.56]);
    expect(sorted('40 %')).toEqual([40]);
    expect(sorted('−500')).toEqual([-500]);
    expect(sorted("1'000")).toEqual([1000]);
    expect(sorted('2.300')).toEqual([2.3, 2300]);
    expect(sorted('0,125')).toEqual([0.125]);
    expect(sorted(',5')).toEqual([0.5]);
    expect(sorted('60.')).toEqual([60]);
    expect(sorted('0,1 + 0,2')).toEqual([]);
    expect(sorted('entre 10 et 12')).toEqual([]);
    expect(sorted('dix')).toEqual([]);
    expect(sorted('')).toEqual([]);
    expect(sorted('1.2.3')).toEqual([]);
  });

  it('marks a number right whichever way it was written', () => {
    const exact = (value: number): TestQuestion[] => [
      { kind: 'NUMBER', label: 'Montant ?', min: value, max: value, points: 3 },
    ];
    for (const typed of [
      '10 000 000 FCFA',
      '10.000.000',
      '10,000,000',
      '10 M',
      '10 millions',
      '10000000',
    ]) {
      expect(gradeTest(exact(10_000_000), [typed]).score).toBe(100);
    }
    expect(gradeTest(exact(2_300_000), ['2 300 000 FCFA']).score).toBe(100);
    expect(gradeTest(exact(2_300_000), ['2,3 millions']).score).toBe(100);
    // Either reading of an ambiguous separator counts.
    expect(gradeTest(exact(2300), ['2.300']).score).toBe(100);
    expect(gradeTest(exact(2.3), ['2.300']).score).toBe(100);
    // Decimals that float arithmetic would miss.
    expect(gradeTest(exact(0.3), ['0,3']).score).toBe(100);
    expect(gradeTest(exact(10_000_000), ['9 000 000']).score).toBe(0);
    expect(gradeTest(exact(10_000_000), ['entre 9 et 11 millions']).score).toBe(
      0,
    );
  });

  it('reads numbers as people type them', () => {
    expect(parseNumber('1 200')).toBe(1200);
    expect(parseNumber('12,5')).toBe(12.5);
    expect(parseNumber('douze')).toBeNull();
  });

  it('keeps only answers that fit their question', () => {
    expect(cleanTestAnswers(QUESTIONS, ['7', 'peut-être', ' 60 '])).toEqual([
      null,
      null,
      '60',
    ]);
    expect(cleanTestAnswers(QUESTIONS, ['2', 'no'])).toEqual(['2', 'no', null]);
  });

  it('stops the clock at the time limit, never past the date to finish by', () => {
    const start = new Date('2026-12-09T10:00:00Z');
    const far = new Date('2026-12-16T10:00:00Z');
    expect(deadlineFrom(start, 30, far)?.toISOString()).toBe(
      '2026-12-09T10:30:00.000Z',
    );
    expect(
      deadlineFrom(start, 30, new Date('2026-12-09T10:10:00Z'))?.toISOString(),
    ).toBe('2026-12-09T10:10:00.000Z');
    expect(deadlineFrom(start, null, far)).toBeNull();
  });

  it('shows an unstarted one past its date as expired, and the score only once handed in', () => {
    const past = new Date(Date.now() - MIN);
    expect(
      testBadge({ status: 'SENT', score: null, expires_at: past }),
    ).toEqual({ status: 'EXPIRED', score: null });
    expect(
      testBadge({ status: 'SUBMITTED', score: 70, expires_at: past }),
    ).toEqual({ status: 'SUBMITTED', score: 70 });
    expect(testBadge(null)).toBeNull();
  });

  it('weighs the test into an outside candidate’s Score Rabotka, leaving out what is unknown', () => {
    expect(
      outsideRulesScore({ answersScore: null, testScore: null }).score,
    ).toBeNull();
    expect(outsideRulesScore({ answersScore: null, testScore: 80 }).score).toBe(
      80,
    );
    expect(outsideRulesScore({ answersScore: 40, testScore: 80 }).score).toBe(
      60,
    );
    expect(
      outsideRulesScore(
        { answersScore: 40, testScore: 80 },
        { ...RULES_DEFAULTS, weights: { ...RULES_DEFAULTS.weights, test: 0 } },
      ).score,
    ).toBe(40);
  });

  it('keeps the AI’s suggestions that hold up, and only those', () => {
    const raw = `Voici : {"questions": [
      {"kind": "CHOICE", "label": "Couleur de l’extincteur à eau ?", "options": ["Rouge", "Bleu", "Vert"], "correct": [0], "points": 3},
      {"kind": "CHOICE", "label": "Sans bonne réponse ?", "options": ["A", "B"], "correct": [], "points": 3},
      {"kind": "YES_NO", "label": "Le casque est-il obligatoire ?", "correct": "yes", "points": 2},
      {"kind": "NUMBER", "label": "12 × 5 ?", "min": 60, "max": 60, "points": 2}
    ]}`;
    const kept = parseSuggestions(raw, ['Le casque est-il obligatoire ?']);
    expect(kept?.map((q) => q.label)).toEqual([
      'Couleur de l’extincteur à eau ?',
      '12 × 5 ?',
    ]);
    expect(parseSuggestions('pas de JSON', [])).toBeNull();
  });
});

const application = (over: Record<string, unknown> = {}) => ({
  id: APP,
  origin: 'CAREERS',
  status: 'PENDING',
  email: 'ada+test@example.com',
  first_name: 'Ada',
  last_name: 'Lovelace',
  job_offer_id: 'o1',
  job_offer: {
    title: 'Agent de sécurité',
    description: 'Surveiller le site.',
    deleted_at: null,
    employer_id: 'biz-profile',
    test: { questions: QUESTIONS, time_limit_minutes: 20 },
  },
  ...over,
});

const attempt = (over: Record<string, unknown> = {}) => ({
  id: 'att-1',
  questions: QUESTIONS,
  time_limit_minutes: 20,
  status: 'SENT',
  subscription_id: 'sub-1',
  sent_at: new Date(Date.now() - 60 * MIN),
  expires_at: new Date(Date.now() + 3 * 24 * 60 * MIN),
  started_at: null,
  deadline_at: null,
  submitted_at: null,
  answers: null,
  score: null,
  points: null,
  max_points: null,
  left_count: 0,
  end_reason: null,
  ...over,
});

function setup(
  opts: { app?: ReturnType<typeof application>; attempt?: unknown } = {},
) {
  const app = opts.app ?? application();
  const prisma: any = {
    externalApplication: {
      findFirst: jest.fn().mockResolvedValue(app),
      findUnique: jest.fn().mockResolvedValue(app),
    },
    testAttempt: {
      findUnique: jest.fn().mockResolvedValue(opts.attempt ?? null),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    offerTest: {
      upsert: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
    },
    jobOffer: { findFirst: jest.fn().mockResolvedValue(null) },
    business: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ name: 'Acme', profile: { avatar_url: null } }),
    },
  };
  const mail: any = { sendMail: jest.fn().mockResolvedValue(undefined) };
  const layout: any = {
    wrap: jest.fn((html: string) => Promise.resolve(html)),
  };
  const events: any = { emit: jest.fn() };
  const config: any = {
    getTestSettings: jest
      .fn()
      .mockResolvedValue({ answerDays: 7, suggestionsPerDay: 20 }),
  };
  const subscriptions: any = {
    businessOf: jest.fn().mockResolvedValue('biz-1'),
    consumeTest: jest.fn().mockResolvedValue({ subscriptionId: 'sub-1' }),
    releaseTest: jest.fn().mockResolvedValue(undefined),
  };
  const llm: any = { invoke: jest.fn() };
  const redis: any = {
    incr: jest.fn().mockResolvedValue(1),
    expire: jest.fn().mockResolvedValue(1),
    decr: jest.fn().mockResolvedValue(0),
  };
  const service = new PracticalTestService(
    prisma,
    mail,
    layout,
    events,
    config,
    subscriptions,
    llm,
    redis,
  );
  return { service, prisma, mail, events, subscriptions, llm, redis };
}

describe('PracticalTestService — sending', () => {
  it('sends the offer’s test as it is now, counts it, and mails the test page', async () => {
    const { service, prisma, mail, subscriptions } = setup();
    await service.send('biz-profile', APP);
    expect(subscriptions.consumeTest).toHaveBeenCalledWith('biz-1');
    const data = prisma.testAttempt.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      external_application_id: APP,
      questions: QUESTIONS,
      time_limit_minutes: 20,
      status: 'SENT',
      subscription_id: 'sub-1',
    });
    const sent = mail.sendMail.mock.calls[0][0];
    expect(sent.to).toBe('ada+test@example.com');
    expect(sent.html).toMatch(/\/careers\/status\/[^"]+\/test/);
    expect(sent.html).toContain(
      'un test de 3 questions. Vous aurez 20 minutes',
    );
  });

  it('refuses an imported CV, an offer with no test, and a test being taken', async () => {
    const imported = setup({ app: application({ origin: 'IMPORT' }) });
    await expect(
      imported.service.send('biz-profile', APP),
    ).rejects.toBeInstanceOf(BadRequestException);

    const noTest = setup({
      app: application({
        job_offer: { ...application().job_offer, test: null },
      }),
    });
    await expect(
      noTest.service.send('biz-profile', APP),
    ).rejects.toBeInstanceOf(BadRequestException);

    for (const status of ['SENT', 'STARTED']) {
      const again = setup({ attempt: attempt({ status }) });
      await expect(
        again.service.send('biz-profile', APP),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(again.subscriptions.consumeTest).not.toHaveBeenCalled();
    }
  });

  it('saves the questions edited in the dialog as the offer’s test, then sends them', async () => {
    const { service, prisma } = setup({
      app: application({
        job_offer: { ...application().job_offer, test: null },
      }),
    });
    const edited = [QUESTIONS[1], QUESTIONS[0]];
    const before = await service.forBusiness('biz-profile', APP);
    expect(before.offerTest).toBeNull();
    expect(before.blocked).toBeNull();

    await service.send('biz-profile', APP, {
      questions: edited,
      timeLimitMinutes: null,
    });
    const upsert = prisma.offerTest.upsert.mock.calls[0][0];
    expect(upsert.where).toEqual({ job_offer_id: 'o1' });
    expect(upsert.create.questions).toEqual(edited);
    expect(upsert.create.time_limit_minutes).toBeNull();
    const data = prisma.testAttempt.create.mock.calls[0][0].data;
    expect(data.questions).toEqual(edited);
    expect(data.time_limit_minutes).toBeNull();
  });

  it('leaves the offer’s test alone when the dialog sends it unchanged', async () => {
    const { service, prisma } = setup();
    await service.send('biz-profile', APP, {
      questions: QUESTIONS,
      timeLimitMinutes: 20,
    });
    expect(prisma.offerTest.upsert).not.toHaveBeenCalled();
    expect(prisma.testAttempt.create).toHaveBeenCalled();
  });

  it('refuses edited questions that are not a valid test, before counting it', async () => {
    const { service, prisma, subscriptions } = setup();
    await expect(
      service.send('biz-profile', APP, { questions: [] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.offerTest.upsert).not.toHaveBeenCalled();
    expect(subscriptions.consumeTest).not.toHaveBeenCalled();
  });

  it('sends it again after it lapsed, starting afresh', async () => {
    const { service, prisma } = setup({
      attempt: attempt({ status: 'EXPIRED' }),
    });
    await service.send('biz-profile', APP);
    const call = prisma.testAttempt.updateMany.mock.calls[0][0];
    expect(call.where.OR[0].status.in).toEqual([
      'EXPIRED',
      'CANCELLED',
      'SUBMITTED',
    ]);
    expect(call.data).toMatchObject({
      status: 'SENT',
      started_at: null,
      score: null,
    });
  });

  it('sends it again after it was handed in: the new one replaces the result, one more test', async () => {
    const { service, prisma, subscriptions } = setup({
      attempt: attempt({ status: 'SUBMITTED', score: 0, points: 0 }),
    });
    const before = await service.forBusiness('biz-profile', APP);
    expect(before.blocked).toBeNull();
    await service.send('biz-profile', APP);
    expect(subscriptions.consumeTest).toHaveBeenCalledWith('biz-1');
    expect(subscriptions.releaseTest).not.toHaveBeenCalled();
    const call = prisma.testAttempt.updateMany.mock.calls[0][0];
    expect(call.data).toMatchObject({
      status: 'SENT',
      submitted_at: null,
      score: null,
      points: null,
      answers: Prisma.DbNull,
    });
  });

  it('forgets the departures of the last try when sent again', async () => {
    const { service, prisma } = setup({
      attempt: attempt({
        status: 'SUBMITTED',
        left_count: 2,
        end_reason: 'LEFT_PAGE',
      }),
    });
    await service.send('biz-profile', APP);
    expect(prisma.testAttempt.updateMany.mock.calls[0][0].data).toMatchObject({
      status: 'SENT',
      left_count: 0,
      end_reason: null,
    });
  });

  it('sends again over one that lapsed unstarted, giving its test back', async () => {
    const { service, subscriptions } = setup({
      attempt: attempt({
        status: 'SENT',
        expires_at: new Date(Date.now() - MIN),
      }),
    });
    await service.send('biz-profile', APP);
    expect(subscriptions.releaseTest).toHaveBeenCalledWith(
      'sub-1',
      expect.any(Date),
    );
  });

  it('gives the test back when the send fails', async () => {
    const { service, prisma, subscriptions } = setup({
      attempt: attempt({ status: 'EXPIRED' }),
    });
    prisma.testAttempt.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.send('biz-profile', APP)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(subscriptions.releaseTest).toHaveBeenCalledWith(
      'sub-1',
      expect.any(Date),
    );
  });
});

describe('PracticalTestService — the candidate', () => {
  it('shows no question before « Commencer »', async () => {
    const { service } = setup({ attempt: attempt() });
    const view = await service.take(statusToken(APP));
    expect(view).toMatchObject({
      state: 'TODO',
      questionCount: 3,
      timeLimitMinutes: 20,
      questions: null,
    });
  });

  it('starts the clock once, with the time limit', async () => {
    const { service, prisma } = setup({ attempt: attempt() });
    prisma.testAttempt.findUnique
      .mockResolvedValueOnce(attempt())
      .mockResolvedValue(
        attempt({
          status: 'STARTED',
          started_at: new Date(),
          deadline_at: new Date(Date.now() + 20 * MIN),
        }),
      );
    const view = await service.start(statusToken(APP));
    const call = prisma.testAttempt.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: 'att-1', status: 'SENT' });
    const minutes =
      (call.data.deadline_at.getTime() - call.data.started_at.getTime()) / MIN;
    expect(minutes).toBe(20);
    expect(view.state).toBe('STARTED');
    expect(JSON.stringify(view.questions)).not.toMatch(/correct|points/);
  });

  it('grades a hand-in and tells the business, never the candidate their score', async () => {
    const started = attempt({
      status: 'STARTED',
      started_at: new Date(),
      deadline_at: new Date(Date.now() + 10 * MIN),
    });
    const { service, prisma, events } = setup({ attempt: started });
    prisma.testAttempt.findUnique
      .mockResolvedValueOnce(started)
      .mockResolvedValue(attempt({ status: 'SUBMITTED', score: 60 }));
    const view = await service.submit(statusToken(APP), ['1', 'no', '60']);
    const data = prisma.testAttempt.updateMany.mock.calls[0][0].data;
    expect(data).toMatchObject({
      status: 'SUBMITTED',
      end_reason: 'SUBMITTED',
      score: 80,
      points: 8,
      max_points: 10,
    });
    expect(JSON.stringify(events.emit.mock.calls[0])).toContain(
      '"type":"TEST_SUBMITTED"',
    );
    expect(view.state).toBe('DONE');
    // Dates left out: a time like 15:40:60… would read as a score.
    const shown = JSON.stringify(view, (_key, value: unknown) =>
      typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)
        ? undefined
        : value,
    );
    expect(shown).not.toMatch(/score|points|\b60\b|\b80\b/);
  });

  it('refuses answers once the time is up, and grades what was saved', async () => {
    const late = attempt({
      status: 'STARTED',
      started_at: new Date(Date.now() - 30 * MIN),
      deadline_at: new Date(Date.now() - 10 * MIN),
      answers: ['1', null, null],
    });
    const { service, prisma, events } = setup({ attempt: late });
    await expect(
      service.save(statusToken(APP), ['1', 'yes', '60']),
    ).rejects.toBeInstanceOf(BadRequestException);
    prisma.testAttempt.findUnique
      .mockResolvedValueOnce(late)
      .mockResolvedValue(attempt({ status: 'SUBMITTED' }));
    const view = await service.take(statusToken(APP));
    expect(prisma.testAttempt.updateMany.mock.calls[0][0].data).toMatchObject({
      status: 'SUBMITTED',
      end_reason: 'TIME_UP',
      score: 40,
    });
    expect(JSON.stringify(events.emit.mock.calls[0])).toContain(
      '"result":"TIME_UP"',
    );
    expect(view.state).toBe('DONE');
  });
});

describe('PracticalTestService — leaving the page', () => {
  const started = (over: Record<string, unknown> = {}) =>
    attempt({
      status: 'STARTED',
      started_at: new Date(),
      deadline_at: new Date(Date.now() + 10 * MIN),
      ...over,
    });

  it('keeps the answers and warns the first time: the test goes on', async () => {
    const { service, prisma, events } = setup();
    prisma.testAttempt.findUnique
      .mockResolvedValueOnce(started())
      .mockResolvedValue(
        started({ left_count: 1, answers: ['1', null, null] }),
      );
    const view = await service.left(statusToken(APP), ['1', '', '']);
    expect(prisma.testAttempt.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.testAttempt.updateMany.mock.calls[0][0]).toEqual({
      where: { id: 'att-1', status: 'STARTED' },
      data: { answers: ['1', null, null], left_count: { increment: 1 } },
    });
    expect(events.emit).not.toHaveBeenCalled();
    expect(view).toMatchObject({
      state: 'STARTED',
      leftCount: 1,
      leaveLimit: 2,
      endedBy: null,
    });
  });

  it('ends the test the second time, grades the saved answers and tells the business why', async () => {
    const { service, prisma, events } = setup();
    prisma.testAttempt.findUnique
      .mockResolvedValueOnce(started({ left_count: 1 }))
      .mockResolvedValueOnce(started({ left_count: 2 }))
      .mockResolvedValue(
        attempt({
          status: 'SUBMITTED',
          left_count: 2,
          end_reason: 'LEFT_PAGE',
        }),
      );
    const view = await service.left(statusToken(APP), ['1', 'no', '60']);
    expect(prisma.testAttempt.updateMany.mock.calls[1][0].data).toMatchObject({
      status: 'SUBMITTED',
      end_reason: 'LEFT_PAGE',
      score: 80,
    });
    expect(JSON.stringify(events.emit.mock.calls[0])).toContain(
      '"result":"LEFT_PAGE"',
    );
    expect(view).toMatchObject({ state: 'DONE', endedBy: 'LEFT_PAGE' });
  });

  it('counts nothing once the test has ended or its time is up', async () => {
    const done = setup({ attempt: attempt({ status: 'SUBMITTED' }) });
    await expect(
      done.service.left(statusToken(APP), []),
    ).rejects.toBeInstanceOf(BadRequestException);
    const late = setup({
      attempt: started({ deadline_at: new Date(Date.now() - 10 * MIN) }),
    });
    await expect(
      late.service.left(statusToken(APP), []),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(done.prisma.testAttempt.updateMany).not.toHaveBeenCalled();
    expect(late.prisma.testAttempt.updateMany).not.toHaveBeenCalled();
  });
});

describe('PracticalTestService.sweep', () => {
  it('cancels, expires (given back), then grades the ones out of time', async () => {
    const { service, prisma, subscriptions, events } = setup();
    prisma.testAttempt.findMany
      .mockResolvedValueOnce([
        {
          id: 'ended',
          status: 'SENT',
          subscription_id: 'sub-1',
          sent_at: new Date(),
        },
      ])
      .mockResolvedValueOnce([
        { id: 'lapsed', subscription_id: 'sub-1', sent_at: new Date() },
      ])
      .mockResolvedValueOnce([
        {
          ...attempt({
            id: 'late',
            status: 'STARTED',
            deadline_at: new Date(Date.now() - 5 * MIN),
            answers: ['1', 'yes', '60'],
          }),
          external_application: application(),
        },
      ]);
    await expect(service.sweep()).resolves.toBe(1);
    const datas = prisma.testAttempt.updateMany.mock.calls.map(
      (c: any[]) => c[0].data.status,
    );
    expect(datas).toEqual(['CANCELLED', 'EXPIRED', 'SUBMITTED']);
    expect(subscriptions.releaseTest).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(events.emit.mock.calls[0])).toContain('"score":100');
  });
});

describe('PracticalTestService.regradeSubmitted', () => {
  it('fixes a stale score, leaves a right one alone, and tells no one', async () => {
    const { service, prisma, events } = setup();
    const money: TestQuestion[] = [
      {
        kind: 'NUMBER',
        label: 'Budget total, en FCFA ?',
        min: 10_000_000,
        max: 10_000_000,
        points: 3,
      },
    ];
    prisma.testAttempt.findMany.mockResolvedValueOnce([
      {
        id: 'stale',
        questions: money,
        answers: ['10 000 000 FCFA'],
        score: 0,
        points: 0,
        max_points: 3,
      },
      {
        id: 'right',
        questions: QUESTIONS,
        answers: ['1', 'yes', '60'],
        score: 100,
        points: 10,
        max_points: 10,
      },
    ]);
    await expect(service.regradeSubmitted()).resolves.toBe(1);
    expect(prisma.testAttempt.findMany.mock.calls[0][0].where).toEqual({
      status: 'SUBMITTED',
    });
    expect(prisma.testAttempt.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.testAttempt.updateMany).toHaveBeenCalledWith({
      where: { id: 'stale', status: 'SUBMITTED' },
      data: { score: 100, points: 3, max_points: 3 },
    });
    expect(events.emit).not.toHaveBeenCalled();
  });
});

describe('PracticalTestService.suggest', () => {
  it('stops after the day’s suggestions, and does not count one that failed', async () => {
    const { service, prisma, redis, llm } = setup();
    prisma.jobOffer = {
      findFirst: jest.fn().mockResolvedValue({
        id: 'o1',
        title: 'Agent de sécurité',
        description: 'Surveiller le site.',
        category: { name: 'Sécurité' },
        test: null,
      }),
    };
    redis.incr.mockResolvedValueOnce(21);
    await expect(
      service.suggest('biz-profile', 'o1', []),
    ).rejects.toMatchObject({ status: 429 });
    llm.invoke.mockResolvedValue({ output: { content: 'pas de JSON' } });
    await expect(
      service.suggest('biz-profile', 'o1', []),
    ).rejects.toMatchObject({ status: 503 });
    expect(redis.decr).toHaveBeenCalledTimes(1);
  });
});

describe('cardScore', () => {
  it('mixes the CV analysis with the test once both are in', () => {
    expect(
      cardScore({ cvScore: 80, testScore: 50, rulesScore: 60 }, 30),
    ).toEqual({ score: 71, kind: 'CV_TEST' });
    expect(
      cardScore({ cvScore: 80, testScore: 50, rulesScore: 60 }, 0),
    ).toEqual({ score: 80, kind: 'CV' });
    expect(
      cardScore({ cvScore: 80, testScore: null, rulesScore: 40 }, 30),
    ).toEqual({ score: 80, kind: 'CV' });
  });

  it('falls back on the Score Rabotka before the CV analysis', () => {
    expect(
      cardScore({ cvScore: null, testScore: 50, rulesScore: 55 }, 30),
    ).toEqual({ score: 55, kind: 'RULES' });
    expect(
      cardScore({ cvScore: null, testScore: null, rulesScore: 40 }, 30),
    ).toEqual({ score: 40, kind: 'ANSWERS' });
    expect(
      cardScore({ cvScore: null, testScore: null, rulesScore: null }, 30),
    ).toEqual({ score: null, kind: null });
  });
});

describe('PracticalTestService — the test written on publishing', () => {
  const offer = (over: Record<string, unknown> = {}) => ({
    id: 'o1',
    title: 'Agent de sécurité',
    description: 'Surveiller le site.',
    employment_type: 'CDI',
    category: null,
    employer: { is_business: true },
    ...over,
  });

  it('saves the AI’s questions as the offer’s test', async () => {
    const { service, prisma, llm } = setup();
    prisma.jobOffer.findFirst.mockResolvedValue(offer());
    llm.invoke.mockResolvedValue({
      output: { content: JSON.stringify({ questions: QUESTIONS }) },
    });
    await expect(service.generateForOffer('o1')).resolves.toBe(true);
    const where = prisma.jobOffer.findFirst.mock.calls[0][0].where;
    expect(where).toMatchObject({ id: 'o1', deleted_at: null, test: null });
    const data = prisma.offerTest.create.mock.calls[0][0].data;
    expect(data.job_offer_id).toBe('o1');
    expect(data.questions.length).toBeGreaterThan(0);
    expect(data.time_limit_minutes).toBe(20);
  });

  it('skips missions, individual employers, and offers that have a test', async () => {
    for (const o of [
      offer({ employment_type: 'MISSION' }),
      offer({ employer: { is_business: false } }),
      null,
    ]) {
      const { service, prisma, llm } = setup();
      prisma.jobOffer.findFirst.mockResolvedValue(o);
      await expect(service.generateForOffer('o1')).resolves.toBe(false);
      expect(llm.invoke).not.toHaveBeenCalled();
      expect(prisma.offerTest.create).not.toHaveBeenCalled();
    }
  });

  it('throws for a retry when the AI gives nothing, and keeps a test saved meanwhile', async () => {
    const failed = setup();
    failed.prisma.jobOffer.findFirst.mockResolvedValue(offer());
    failed.llm.invoke.mockRejectedValue(new Error('timeout'));
    await expect(failed.service.generateForOffer('o1')).rejects.toThrow();
    expect(failed.redis.incr).not.toHaveBeenCalled();

    const raced = setup();
    raced.prisma.jobOffer.findFirst.mockResolvedValue(offer());
    raced.llm.invoke.mockResolvedValue({
      output: { content: JSON.stringify({ questions: QUESTIONS }) },
    });
    raced.prisma.offerTest.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'x',
      }),
    );
    await expect(raced.service.generateForOffer('o1')).resolves.toBe(false);
  });
});
