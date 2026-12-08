import { BadRequestException } from '@nestjs/common';
import { referenceOfToken, referenceToken } from '../reference-link';
import {
  businessReferenceView,
  candidateReferenceView,
  cleanAnswers,
  cleanQuestions,
  cleanReferees,
  defaultReferenceQuestions,
  effectiveReferenceStatus,
  referenceSummary,
} from '../references';
import { ReferencesService } from '../references.service';
import { statusToken } from '../status-link';

const APP = '11111111-1111-4111-8111-111111111111';
const REF = '22222222-2222-4222-8222-222222222222';
const future = () => new Date(Date.now() + 5 * 86_400_000);

beforeAll(() => {
  process.env.JWT_SECRET ??= 'test-secret';
});

const row = (over: Record<string, unknown> = {}) =>
  ({
    id: REF,
    name: 'Jean Mbemba',
    email: 'jean+ref@example.com',
    relationship: 'Ancien responsable',
    company: 'Acme',
    status: 'REQUESTED',
    rehire: null,
    answers: null,
    answered_at: null,
    expires_at: future(),
    created_at: new Date(),
    ...over,
  }) as never;

describe('reference links', () => {
  it('opens only the reference it was made for', () => {
    const token = referenceToken(REF, 'k');
    expect(referenceOfToken(token, 'k')).toBe(REF);
    expect(referenceOfToken(token, 'other-key')).toBeNull();
    expect(referenceOfToken(`${REF}.forged`, 'k')).toBeNull();
  });

  it('is not the status link: one never opens the other page', () => {
    const status = statusToken(APP, 'k');
    expect(referenceOfToken(status, 'k')).toBeNull();
  });
});

describe('references helpers', () => {
  it('reads a waiting one past its date as expired', () => {
    const past = new Date(Date.now() - 1000);
    expect(
      effectiveReferenceStatus({ status: 'REQUESTED', expires_at: past }),
    ).toBe('EXPIRED');
    expect(
      effectiveReferenceStatus({ status: 'ANSWERED', expires_at: past }),
    ).toBe('ANSWERED');
  });

  it('never shows the candidate an answer, nor whether it was a decline', () => {
    const answered = row({
      status: 'ANSWERED',
      rehire: 'NO',
      answers: [
        { question: 'Des points d’attention ?', answer: 'Souvent en retard' },
      ],
    });
    const view = candidateReferenceView(answered);
    expect(view.status).toBe('DONE');
    expect(candidateReferenceView(row({ status: 'DECLINED' })).status).toBe(
      'DONE',
    );
    expect(JSON.stringify(view)).not.toMatch(/retard|rehire|NO|email/);
  });

  it('shows the business everything, answers read back', () => {
    const view = businessReferenceView(
      row({
        status: 'ANSWERED',
        rehire: 'YES',
        answers: [
          { question: 'Quand ?', answer: '2021 – 2024' },
          { question: 'Son rôle ?', answer: '' },
          { junk: 1 },
          { question: 'Points forts ?', answer: 'Rigueur' },
        ],
      }),
    );
    expect(view).toMatchObject({
      rehire: 'YES',
      answers: [
        { question: 'Quand ?', answer: '2021 – 2024' },
        { question: 'Son rôle ?', answer: null },
        { question: 'Points forts ?', answer: 'Rigueur' },
      ],
    });
    // Anything else stored there reads as no answers, never a crash.
    expect(
      businessReferenceView(row({ answers: { period: 'x' } })).answers,
    ).toBeNull();
  });

  it('sums up a card: asked, named, answered and their verdicts', () => {
    expect(
      referenceSummary(
        [
          { status: 'ANSWERED', rehire: 'YES' },
          { status: 'ANSWERED', rehire: 'MAYBE' },
          { status: 'REQUESTED', rehire: null },
          { status: 'CANCELLED', rehire: null },
        ] as never,
        3,
      ),
    ).toEqual({ asked: 3, named: 3, answered: 2, yes: 1, maybe: 1, no: 0 });
  });

  it('cleans the referees: never the candidate, never twice, never too many', () => {
    const ref = (email: string) => ({
      name: ' Jean ',
      email,
      relationship: ' Collègue ',
    });
    expect(
      cleanReferees([ref(' Jean+Ref@Example.com ')], {
        room: 2,
        candidateEmail: 'ada@example.com',
        taken: [],
      }),
    ).toEqual([
      {
        name: 'Jean',
        email: 'jean+ref@example.com',
        relationship: 'Collègue',
        company: null,
      },
    ]);
    const opts = { room: 2, candidateEmail: 'ada@example.com', taken: [] };
    expect(() => cleanReferees([ref('ADA@example.com')], opts)).toThrow(
      BadRequestException,
    );
    expect(() => cleanReferees([ref('a@x.com'), ref('A@x.com')], opts)).toThrow(
      BadRequestException,
    );
    expect(() =>
      cleanReferees([ref('a@x.com')], { ...opts, taken: ['a@x.com'] }),
    ).toThrow(BadRequestException);
    expect(() =>
      cleanReferees([ref('a@x.com'), ref('b@x.com'), ref('c@x.com')], opts),
    ).toThrow(BadRequestException);
    expect(() => cleanReferees([], opts)).toThrow(BadRequestException);
  });

  it('keeps each answer with its question, trimmed, empty ones as null', () => {
    expect(
      cleanAnswers(
        ['Quand ?', 'Son rôle ?', 'Points forts ?'],
        [' 2022 ', '  '],
      ),
    ).toEqual([
      { question: 'Quand ?', answer: '2022' },
      { question: 'Son rôle ?', answer: null },
      { question: 'Points forts ?', answer: null },
    ]);
    expect(() => cleanAnswers(['Quand ?'], ['a', 'b'])).toThrow(
      BadRequestException,
    );
  });

  it('cleans the recruiter’s questions: trimmed, no blank, no repeat, bounded', () => {
    expect(
      cleanQuestions(['  Son  rôle ? ', '', 'son rôle ?', 'Points forts ?']),
    ).toEqual(['Son rôle ?', 'Points forts ?']);
    expect(cleanQuestions([])).toEqual([]);
    expect(() => cleanQuestions(['x'.repeat(201)])).toThrow(
      BadRequestException,
    );
    expect(() =>
      cleanQuestions(Array.from({ length: 7 }, (_, i) => `Question ${i} ?`)),
    ).toThrow(BadRequestException);
    expect(defaultReferenceQuestions('fr')).toHaveLength(4);
    expect(defaultReferenceQuestions('en')[0]).toMatch(/^When/);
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
    title: 'Comptable',
    description: 'Tenir la comptabilité.',
    deleted_at: null,
    employer_id: 'biz-profile',
  },
  ...over,
});

function setup(
  opts: {
    app?: ReturnType<typeof application>;
    request?: unknown;
  } = {},
) {
  const app = opts.app ?? application();
  const prisma: any = {
    externalApplication: {
      findFirst: jest.fn().mockResolvedValue(app),
      findUnique: jest.fn().mockResolvedValue(app),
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
  const layout: any = {
    wrap: jest.fn((html: string) => Promise.resolve(html)),
  };
  const events: any = { emit: jest.fn() };
  const config: any = {
    getReferenceDays: jest.fn().mockResolvedValue({ reminder: 3, expiry: 10 }),
  };
  const service = new ReferencesService(prisma, mail, layout, events, config);
  return { service, prisma, mail, events };
}

const request = (
  references: unknown[] = [],
  count = 2,
  questions = ['Quand ?', 'Points forts ?'],
) => ({
  id: 'req-1',
  count,
  questions,
  created_at: new Date('2026-12-08T10:00:00Z'),
  references,
});

describe('ReferencesService — business', () => {
  it('asks a careers-page candidate, and tells them by e-mail with their status link', async () => {
    const { service, prisma, mail } = setup();
    await service.ask('biz-profile', APP, 2);
    // No questions given: the offer language's defaults on a first ask.
    expect(prisma.referenceRequest.upsert).toHaveBeenCalledWith({
      where: { external_application_id: APP },
      create: {
        external_application_id: APP,
        count: 2,
        questions: defaultReferenceQuestions('fr'),
      },
      update: { count: 2 },
    });
    expect(mail.sendMail).toHaveBeenCalledTimes(1);
    const sent = mail.sendMail.mock.calls[0][0];
    expect(sent.to).toBe('ada+test@example.com');
    expect(sent.html).toContain('/carrieres/suivi/');
    expect(sent.html).toContain('2 références');
  });

  it('sends the recruiter’s own questions, until someone is named', async () => {
    const { service, prisma } = setup();
    await service.ask('biz-profile', APP, 1, [' Son rôle ? ', '']);
    expect(prisma.referenceRequest.upsert.mock.calls[0][0]).toMatchObject({
      create: { questions: ['Son rôle ?'] },
      update: { count: 1, questions: ['Son rôle ?'] },
    });

    // Once a referee has the form, the questions stay; asking one more keeps them.
    const named = setup({ request: request([row()], 1) });
    await expect(
      named.service.ask('biz-profile', APP, 2, ['Autre chose ?']),
    ).rejects.toBeInstanceOf(BadRequestException);
    await named.service.ask('biz-profile', APP, 2);
    expect(
      named.prisma.referenceRequest.upsert.mock.calls[0][0].update,
    ).toEqual({
      count: 2,
    });
  });

  it('refuses an imported CV, an ended application, and fewer than those named', async () => {
    const imported = setup({ app: application({ origin: 'IMPORT' }) });
    await expect(
      imported.service.ask('biz-profile', APP, 1),
    ).rejects.toBeInstanceOf(BadRequestException);

    const refused = setup({ app: application({ status: 'REFUSED' }) });
    await expect(
      refused.service.ask('biz-profile', APP, 1),
    ).rejects.toBeInstanceOf(BadRequestException);

    const named = setup({ request: request([row(), row()], 2) });
    await expect(
      named.service.ask('biz-profile', APP, 1),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('ReferencesService — candidate', () => {
  it('mails each referee their own link, and answers the card', async () => {
    const { service, prisma, mail } = setup({ request: request([], 2) });
    await service.add(statusToken(APP), [
      { name: 'Jean', email: 'jean+ref@example.com', relationship: 'Collègue' },
    ]);
    expect(prisma.reference.create).toHaveBeenCalledTimes(1);
    const sent = mail.sendMail.mock.calls[0][0];
    expect(sent.to).toBe('jean+ref@example.com');
    expect(sent.html).toContain('/carrieres/reference/');
    expect(sent.html).toContain('Ada Lovelace');
  });

  it('refuses when nothing was asked, or the application ended', async () => {
    const none = setup();
    await expect(
      none.service.add(statusToken(APP), [
        { name: 'J', email: 'j@x.com', relationship: 'Collègue' },
      ]),
    ).rejects.toBeInstanceOf(BadRequestException);

    const ended = setup({
      app: application({ status: 'WITHDRAWN' }),
      request: request(),
    });
    await expect(
      ended.service.add(statusToken(APP), [
        { name: 'J', email: 'j@x.com', relationship: 'Collègue' },
      ]),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('gives the status page room for more only while the application is open', async () => {
    const { service } = setup({ request: request([row()], 3) });
    await expect(service.forCandidate(APP, true)).resolves.toMatchObject({
      asked: 3,
      room: 2,
    });
    await expect(service.forCandidate(APP, false)).resolves.toMatchObject({
      room: 0,
    });
  });
});

describe('ReferencesService — referee', () => {
  const withRef = (ref: Record<string, unknown> = {}, app = application()) => {
    const s = setup({ app });
    s.prisma.reference.findUnique.mockResolvedValue({
      ...(row(ref) as object),
      request: {
        questions: ['Quand ?', 'Points forts ?'],
        external_application: app,
      },
    });
    return s;
  };

  it('records the answer and tells the business, never the candidate', async () => {
    const { service, prisma, events, mail } = withRef();
    await service.answer(referenceToken(REF), {
      rehire: 'YES',
      answers: ['', ' Rigoureuse '],
    });
    const update = prisma.reference.updateMany.mock.calls[0][0];
    expect(update.where).toMatchObject({ id: REF, status: 'REQUESTED' });
    expect(update.data).toMatchObject({
      status: 'ANSWERED',
      rehire: 'YES',
      answers: [
        { question: 'Quand ?', answer: null },
        { question: 'Points forts ?', answer: 'Rigoureuse' },
      ],
    });
    expect(JSON.stringify(events.emit.mock.calls[0])).toContain(
      '"type":"REFERENCE_ANSWERED"',
    );
    expect(mail.sendMail).not.toHaveBeenCalled();
  });

  it('refuses a second answer, and any answer once the application ended', async () => {
    const twice = withRef();
    twice.prisma.reference.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      twice.service.decline(referenceToken(REF)),
    ).rejects.toBeInstanceOf(BadRequestException);

    const ended = withRef({}, application({ status: 'REFUSED' }));
    await expect(
      ended.service.answer(referenceToken(REF), { rehire: 'NO' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(ended.events.emit).not.toHaveBeenCalled();
  });

  it('shows the page closed once answered or lapsed', async () => {
    const done = withRef({ status: 'ANSWERED' });
    await expect(
      done.service.forReferee(referenceToken(REF)),
    ).resolves.toMatchObject({
      state: 'DONE',
      candidateName: 'Ada Lovelace',
      questions: ['Quand ?', 'Points forts ?'],
    });
    const lapsed = withRef({ expires_at: new Date(Date.now() - 1000) });
    await expect(
      lapsed.service.forReferee(referenceToken(REF)),
    ).resolves.toMatchObject({ state: 'CLOSED' });
  });
});

describe('ReferencesService.sweep', () => {
  it('cancels, expires, then reminds each due referee once', async () => {
    const { service, prisma, mail } = setup();
    const now = new Date('2026-12-08T12:00:00Z');
    prisma.reference.findMany.mockResolvedValue([
      {
        id: REF,
        name: 'Jean',
        email: 'jean+ref@example.com',
        expires_at: future(),
        request: { external_application: application() },
      },
    ]);
    await expect(service.sweep(now)).resolves.toBe(1);
    const [cancel, expire, claim] = prisma.reference.updateMany.mock.calls.map(
      (c: [{ where: unknown; data: unknown }]) => c[0],
    );
    expect(cancel.data).toEqual({ status: 'CANCELLED' });
    expect(expire).toMatchObject({
      where: { status: 'REQUESTED', expires_at: { lte: now } },
      data: { status: 'EXPIRED' },
    });
    expect(claim).toMatchObject({
      where: { id: REF, reminded_at: null },
      data: { reminded_at: now },
    });
    expect(prisma.reference.findMany.mock.calls[0][0].where).toMatchObject({
      created_at: { lte: new Date('2026-12-05T12:00:00Z') },
    });
    expect(mail.sendMail.mock.calls[0][0].subject).toMatch(/^Rappel/);
  });
});
