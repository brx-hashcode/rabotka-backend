import { BadRequestException, NotFoundException } from '@nestjs/common';
import { referenceToken } from '../reference-link';
import {
  rabotkaReferencesPath,
  referencesAskedWhatsApp,
  ReferencesService,
} from '../references.service';
import { rabotkaToken, statusToken } from '../status-link';

const APP = '33333333-3333-4333-8333-333333333333';
const REF = '44444444-4444-4444-8444-444444444444';
const future = () => new Date(Date.now() + 5 * 86_400_000);

beforeAll(() => {
  process.env.JWT_SECRET ??= 'test-secret';
});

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
    email: 'jean@example.com',
  },
  job_offer: {
    title: 'Chauffeur',
    description: 'Conduire.',
    deleted_at: null,
    employer_id: 'biz-profile',
  },
  ...over,
});

const ref = (over: Record<string, unknown> = {}) => ({
  id: REF,
  name: 'Paul Okemba',
  email: 'paul+ref@example.com',
  relationship: 'Ancien responsable',
  company: null,
  status: 'REQUESTED',
  rehire: null,
  answers: null,
  answered_at: null,
  expires_at: future(),
  created_at: new Date(),
  ...over,
});

const request = (references: unknown[] = [], count = 2) => ({
  id: 'req-1',
  count,
  questions: ['Quand ?'],
  created_at: new Date('2026-12-10T10:00:00Z'),
  references,
});

function setup(
  opts: {
    app?: ReturnType<typeof rabotka> | null;
    request?: unknown;
  } = {},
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
    referenceRequest: {
      findUnique: jest.fn().mockResolvedValue(opts.request ?? null),
      upsert: jest.fn().mockResolvedValue({}),
    },
    reference: {
      create: jest.fn((args: { data: Record<string, unknown> }) => ({
        id: REF,
        name: args.data.name,
        email: args.data.email,
        expires_at: args.data.expires_at,
      })),
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    business: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ name: 'Acme', profile: { avatar_url: null } }),
    },
    $transaction: jest.fn((ops: unknown[]) => Promise.all(ops)),
  };
  const mail: any = { sendMail: jest.fn().mockResolvedValue(undefined) };
  const events: any = { emit: jest.fn() };
  const config: any = {
    getReferenceDays: jest.fn().mockResolvedValue({ reminder: 3, expiry: 10 }),
  };
  const dispatcher: any = {
    send: jest.fn().mockResolvedValue({ mode: 'TEMPLATE', sent: true }),
  };
  const service = new ReferencesService(
    prisma,
    mail,
    { wrap: jest.fn((h: string) => Promise.resolve(h)) } as any,
    events,
    config,
    dispatcher,
  );
  const notices = () => events.emit.mock.calls.map((c: any[]) => c[1].input);
  return { service, prisma, mail, events, dispatcher, notices };
}

describe('ReferencesService — a Rabotka applicant, from the business', () => {
  it('asks, and tells the worker in the app and on WhatsApp, never by e-mail', async () => {
    const { service, prisma, mail, dispatcher, notices } = setup();
    await service.ask('biz-profile', APP, 2, undefined, 'rabotka');

    expect(prisma.application.findFirst.mock.calls[0][0].where).toEqual({
      id: APP,
      job_offer: { employer_id: 'biz-profile' },
      deleted_at: null,
    });
    const upsert = prisma.referenceRequest.upsert.mock.calls[0][0];
    expect(upsert.where).toEqual({ application_id: APP });
    expect(upsert.create).toMatchObject({ application_id: APP, count: 2 });
    expect(mail.sendMail).not.toHaveBeenCalled();

    const path = rabotkaReferencesPath(APP);
    expect(path).toBe(`references/${rabotkaToken(APP)}`);
    expect(notices()).toEqual([
      expect.objectContaining({
        type: 'REFERENCES_ASKED',
        count: 2,
        path: `/${path}`,
      }),
    ]);
    expect(dispatcher.send.mock.calls[0][0]).toMatchObject({
      phone: '+242061234567',
      profileId: 'worker-1',
      freeForm: { path, buttonText: 'Indiquer mes références' },
      template: {
        key: 'referencesAsked',
        params: { count: '2 références', path },
      },
    });
  });

  it('tells no one when asking for no more than already named', async () => {
    const { service, dispatcher, notices } = setup({
      request: request([ref()], 2),
    });
    await service.ask('biz-profile', APP, 1, undefined, 'rabotka');
    expect(notices()).toEqual([]);
    expect(dispatcher.send).not.toHaveBeenCalled();
  });

  it('is refused once the application ended', async () => {
    const { service } = setup({ app: rabotka({ status: 'REJECTED' }) });
    await expect(
      service.ask('biz-profile', APP, 2, undefined, 'rabotka'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('asks all the same when WhatsApp fails', async () => {
    const { service, dispatcher, notices } = setup();
    dispatcher.send.mockRejectedValue(new Error('Meta down'));
    jest.spyOn((service as any).logger, 'warn').mockImplementation();
    await service.ask('biz-profile', APP, 1, undefined, 'rabotka');
    expect(notices()).toHaveLength(1);
  });
});

describe('ReferencesService — the worker, in the app', () => {
  it('shows who asks, how many, and whom they named', async () => {
    const { service } = setup({ request: request([ref()], 2) });
    await expect(service.forWorker(rabotkaToken(APP))).resolves.toMatchObject({
      business: { name: 'Acme' },
      jobTitle: 'Chauffeur',
      asked: 2,
      references: [{ name: 'Paul Okemba', status: 'WAITING' }],
      room: 1,
      open: true,
    });
  });

  it('names referees: each gets the form by e-mail, never their own address', async () => {
    const { service, prisma, mail } = setup({ request: request([], 2) });
    await service.addForWorker(rabotkaToken(APP), [
      {
        name: 'Paul Okemba',
        email: 'paul+ref@example.com',
        relationship: 'Ancien responsable',
      },
    ]);
    expect(prisma.reference.create).toHaveBeenCalledTimes(1);
    expect(mail.sendMail.mock.calls[0][0].to).toBe('paul+ref@example.com');
    expect(mail.sendMail.mock.calls[0][0].html).toContain('Jean Mbemba');

    const own = setup({ request: request([], 2) });
    await expect(
      own.service.addForWorker(rabotkaToken(APP), [
        {
          name: 'Moi',
          email: 'JEAN@example.com',
          relationship: 'Moi',
        },
      ]),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a careers link, a forged one, and an application with nothing asked', async () => {
    const { service } = setup({ request: request() });
    await expect(service.forWorker(statusToken(APP))).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.forWorker(`r.${APP}.forged`)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const none = setup();
    await expect(
      none.service.forWorker(rabotkaToken(APP)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lets no one more be named once the application ended', async () => {
    const { service } = setup({
      app: rabotka({ status: 'CANCELLED' }),
      request: request([], 2),
    });
    await expect(service.forWorker(rabotkaToken(APP))).resolves.toMatchObject({
      room: 0,
      open: false,
    });
  });
});

describe('ReferencesService — a Rabotka applicant’s referee', () => {
  it('answers, and the business is told with the worker’s name', async () => {
    const { service, prisma, notices } = setup();
    prisma.reference.findUnique.mockResolvedValue({
      ...ref(),
      request: {
        questions: ['Quand ?'],
        external_application: null,
        application: rabotka(),
      },
    });
    await service.answer(referenceToken(REF), {
      rehire: 'YES',
      answers: ['En 2024'],
    });
    expect(notices()).toEqual([
      expect.objectContaining({
        type: 'REFERENCE_ANSWERED',
        applicationId: APP,
        workerName: 'Jean Mbemba',
        result: 'ANSWERED',
      }),
    ]);
  });
});

describe('ReferencesService.sweep — Rabotka applicants', () => {
  it('closes the waiting ones of ended applications, and reminds by e-mail', async () => {
    const { service, prisma, mail } = setup();
    prisma.reference.findMany.mockResolvedValue([
      {
        ...ref(),
        request: { external_application: null, application: rabotka() },
      },
    ]);
    await expect(service.sweep()).resolves.toBe(1);
    const cancel = prisma.reference.updateMany.mock.calls[0][0].where;
    expect(JSON.stringify(cancel.request.OR)).toContain('"application"');
    expect(mail.sendMail.mock.calls[0][0].to).toBe('paul+ref@example.com');
  });
});

describe('the WhatsApp words', () => {
  it('say who asks, how many, and what the referees get', () => {
    const one = referencesAskedWhatsApp({
      firstName: 'Jean',
      businessName: 'Acme',
      jobTitle: 'Chauffeur',
      count: 1,
    });
    expect(one.body).toContain('Acme vous demande 1 référence pour');
    expect(one.body).toContain('« Chauffeur »');
    expect(one.body).toContain('questionnaire par e-mail');
  });
});
