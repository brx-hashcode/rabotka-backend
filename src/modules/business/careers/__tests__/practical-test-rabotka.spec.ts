import { NotFoundException, BadRequestException } from '@nestjs/common';
import { rulesScore, RULES_DEFAULTS } from '../../applicant-score/rules-score';
import type { TestQuestion } from '../practical-test';
import {
  PracticalTestService,
  practicalTestWhatsApp,
  rabotkaTestPath,
} from '../practical-test.service';
import {
  applicationOfRabotkaToken,
  applicationOfStatusToken,
  rabotkaToken,
  statusToken,
} from '../status-link';

const APP = '22222222-2222-4222-8222-222222222222';
const MIN = 60_000;

beforeAll(() => {
  process.env.JWT_SECRET ??= 'test-secret';
});

const QUESTIONS: TestQuestion[] = [
  {
    kind: 'YES_NO',
    label: 'Avez-vous un permis ?',
    correct: 'yes',
    points: 2,
  },
];

const rabotka = (over: Record<string, unknown> = {}) => ({
  id: APP,
  status: 'PENDING',
  deleted_at: null,
  job_offer_id: 'o1',
  worker: {
    id: 'worker-1',
    first_name: 'Jean',
    last_name: 'Mbemba',
    phone: '+242061234567',
  },
  job_offer: {
    title: 'Chauffeur',
    description: 'Conduire.',
    deleted_at: null,
    employer_id: 'biz-profile',
    test: { questions: QUESTIONS, time_limit_minutes: 15 },
  },
  ...over,
});

const attempt = (over: Record<string, unknown> = {}) => ({
  id: 'att-1',
  questions: QUESTIONS,
  time_limit_minutes: 15,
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
  opts: { app?: ReturnType<typeof rabotka> | null; attempt?: unknown } = {},
) {
  const app = opts.app === undefined ? rabotka() : opts.app;
  const prisma: any = {
    application: {
      findFirst: jest.fn().mockResolvedValue(app),
      findUnique: jest.fn().mockResolvedValue(app),
    },
    externalApplication: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    testAttempt: {
      findUnique: jest.fn().mockResolvedValue(opts.attempt ?? null),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    offerTest: { upsert: jest.fn() },
    business: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ name: 'Acme', profile: { avatar_url: null } }),
    },
  };
  const mail: any = { sendMail: jest.fn() };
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
  const dispatcher: any = {
    send: jest.fn().mockResolvedValue({ mode: 'TEMPLATE', sent: true }),
  };
  const service = new PracticalTestService(
    prisma,
    mail,
    { wrap: jest.fn() } as any,
    events,
    config,
    subscriptions,
    { invoke: jest.fn() } as any,
    {} as any,
    dispatcher,
  );
  const notices = () => events.emit.mock.calls.map((c: any[]) => c[1].input);
  return { service, prisma, mail, events, subscriptions, dispatcher, notices };
}

describe('the Rabotka test link', () => {
  it('is signed for its own purpose: never taken for a status link, nor the reverse', () => {
    const token = rabotkaToken(APP);
    expect(applicationOfRabotkaToken(token)).toBe(APP);
    expect(applicationOfStatusToken(token)).toBeNull();
    expect(applicationOfRabotkaToken(statusToken(APP))).toBeNull();
    expect(applicationOfRabotkaToken(`${token}x`)).toBeNull();
    expect(rabotkaTestPath(APP)).toBe(`practical-test/${token}`);
  });
});

describe('PracticalTestService — a Rabotka applicant', () => {
  it('sends the test, counts it, and tells the worker in the app and on WhatsApp', async () => {
    const { service, prisma, mail, subscriptions, dispatcher, notices } =
      setup();
    // Read again after sending: the test as it now is.
    prisma.testAttempt.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(attempt());
    const view = await service.send('biz-profile', APP, undefined, 'rabotka');

    expect(prisma.application.findFirst.mock.calls[0][0].where).toEqual({
      id: APP,
      job_offer: { employer_id: 'biz-profile' },
      deleted_at: null,
    });
    expect(subscriptions.consumeTest).toHaveBeenCalledWith('biz-1');
    expect(prisma.testAttempt.create.mock.calls[0][0].data).toMatchObject({
      application_id: APP,
      status: 'SENT',
    });
    expect(prisma.testAttempt.create.mock.calls[0][0].data).not.toHaveProperty(
      'external_application_id',
    );
    expect(mail.sendMail).not.toHaveBeenCalled();

    const path = rabotkaTestPath(APP);
    expect(notices()).toEqual([
      expect.objectContaining({
        type: 'TEST_RECEIVED',
        applicationId: APP,
        businessName: 'Acme',
        path: `/${path}`,
      }),
    ]);
    const sent = dispatcher.send.mock.calls[0][0];
    expect(sent).toMatchObject({
      phone: '+242061234567',
      profileId: 'worker-1',
      freeForm: { path, buttonText: 'Passer le test' },
      template: {
        key: 'practicalTest',
        params: { firstName: 'Jean', businessName: 'Acme', path },
      },
    });
    expect(sent.freeForm.body).toBe(sent.body);
    expect(view.blocked).toBe('Le test est déjà envoyé à ce candidat.');
  });

  it('is sent all the same when WhatsApp fails: the notice is there', async () => {
    const { service, dispatcher, notices } = setup();
    dispatcher.send.mockRejectedValue(new Error('Meta down'));
    jest.spyOn((service as any).logger, 'warn').mockImplementation();
    await expect(
      service.send('biz-profile', APP, undefined, 'rabotka'),
    ).resolves.toBeDefined();
    expect(notices()).toHaveLength(1);
  });

  it.each(['REJECTED', 'CANCELLED', 'STARTED', 'END'])(
    'is refused once the application is %s',
    async (status) => {
      const { service, subscriptions } = setup({ app: rabotka({ status }) });
      await expect(
        service.send('biz-profile', APP, undefined, 'rabotka'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(subscriptions.consumeTest).not.toHaveBeenCalled();
    },
  );

  it('is not found on another business’s application', async () => {
    const { service } = setup({ app: null });
    await expect(
      service.forBusiness('biz-profile', APP, 'rabotka'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('PracticalTestService — the worker takes it', () => {
  it('opens with the Rabotka link, and says so', async () => {
    const { service, prisma } = setup({ attempt: attempt() });
    const view = await service.take(rabotkaToken(APP));
    expect(view).toMatchObject({
      kind: 'rabotka',
      state: 'TODO',
      jobTitle: 'Chauffeur',
      questionCount: 1,
    });
    expect(prisma.testAttempt.findUnique.mock.calls[0][0].where).toEqual({
      application_id: APP,
    });
  });

  it('refuses a made-up link, and a deleted application', async () => {
    const forged = setup({ attempt: attempt() });
    await expect(
      forged.service.take(`r.${APP}.not-the-signature`),
    ).rejects.toBeInstanceOf(NotFoundException);

    const deleted = setup({
      app: rabotka({ deleted_at: new Date() }),
      attempt: attempt(),
    });
    await expect(
      deleted.service.take(rabotkaToken(APP)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('is closed once the business refused them', async () => {
    const { service } = setup({
      app: rabotka({ status: 'REJECTED' }),
      attempt: attempt(),
    });
    await expect(service.take(rabotkaToken(APP))).resolves.toMatchObject({
      state: 'CLOSED',
    });
  });

  it('ends at the second departure, and the business is told', async () => {
    const started = attempt({
      status: 'STARTED',
      started_at: new Date(),
      deadline_at: new Date(Date.now() + 10 * MIN),
    });
    const { service, prisma, notices } = setup({ attempt: started });
    prisma.testAttempt.findUnique
      .mockResolvedValueOnce(started)
      .mockResolvedValueOnce({ ...started, left_count: 2 });
    await service.left(rabotkaToken(APP), ['yes']);
    expect(notices()).toEqual([
      expect.objectContaining({
        type: 'TEST_SUBMITTED',
        applicationId: APP,
        workerName: 'Jean Mbemba',
        result: 'LEFT_PAGE',
        score: 100,
      }),
    ]);
  });
});

describe('PracticalTestService.sweep — Rabotka applicants', () => {
  it('cancels the tests of ended applications, and grades the late ones', async () => {
    const { service, prisma, notices } = setup();
    prisma.testAttempt.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          ...attempt({
            status: 'STARTED',
            deadline_at: new Date(Date.now() - 5 * MIN),
            answers: ['yes'],
          }),
          external_application: null,
          application: rabotka(),
        },
      ]);
    await expect(service.sweep()).resolves.toBe(1);
    const ended = prisma.testAttempt.findMany.mock.calls[0][0].where;
    expect(JSON.stringify(ended.OR)).toContain('"application"');
    expect(notices()[0]).toMatchObject({ workerName: 'Jean Mbemba' });
  });
});

describe('the WhatsApp words', () => {
  it('give the business, the job, the last day and the rule', () => {
    const { body, button } = practicalTestWhatsApp({
      firstName: 'Jean',
      businessName: 'Acme',
      jobTitle: 'Chauffeur',
      until: '17 décembre',
    });
    expect(body).toContain('Acme vous envoie un test pratique');
    expect(body).toContain('« Chauffeur »');
    expect(body).toContain('avant le 17 décembre');
    expect(body).toContain('deux fois');
    expect(button).toBe('Passer le test');
  });
});

describe('a Rabotka applicant’s Score Rabotka', () => {
  const offer = {
    categoryId: null,
    isRemote: true,
    countryCode: null,
    city: null,
    latitude: null,
    longitude: null,
  };
  const applicant = {
    categoryIds: [],
    countryCode: null,
    city: null,
    latitude: null,
    longitude: null,
    reliabilityScore: null,
    ratingAvg: null,
    ratingCount: 0,
    completedMissions: [],
    answersScore: 50,
  };

  it('counts the test once handed in, and is unchanged before', () => {
    const before = rulesScore(offer, applicant, RULES_DEFAULTS);
    expect(before.score).toBe(50);
    const after = rulesScore(
      offer,
      { ...applicant, testScore: 90 },
      RULES_DEFAULTS,
    );
    expect(after.parts.find((p) => p.key === 'test')?.mark).toBe(90);
    expect(after.score).toBeGreaterThan(50);
  });
});
