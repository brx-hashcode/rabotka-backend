import { RULES_DEFAULTS } from '../../applicant-score/rules-settings';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ExternalApplicationOrigin, Prisma } from '@prisma/client';
import { CareersService, placeholderName } from '../careers.service';
import { fillImportedContact, splitName } from '../imported-contact';

const pdf = (name: string) => ({
  originalname: name,
  mimetype: 'application/pdf',
  size: 1000,
  buffer: Buffer.from('%PDF-1.7 a real enough start'),
});

const setup = (
  entitlements: Record<string, unknown> = {
    cvBatchMax: 10,
    cvRemaining: 3,
    cvFileMaxMb: 5,
    trialLocked: [],
  },
) => {
  const prisma = {
    jobOffer: { findFirst: jest.fn().mockResolvedValue({ id: 'o1' }) },
    externalApplication: { create: jest.fn().mockResolvedValue({}) },
  };
  const storage = {
    upload: jest.fn().mockResolvedValue({ key: 'cv-key' }),
    delete: jest.fn().mockResolvedValue(undefined),
  };
  const sendMail = jest.fn();
  const emit = jest.fn();
  const queueAdd = jest.fn().mockResolvedValue({});
  const service = new CareersService(
    prisma as never,
    storage as never,
    {
      get: jest.fn().mockResolvedValue('kyc-bucket'),
      getAiSignals: jest.fn().mockResolvedValue(false),
    } as never,
    { get: jest.fn() } as never,
    { sendMail } as never,
    { wrap: jest.fn() } as never,
    { emit } as never,
    {} as never,
    {
      businessOf: jest.fn().mockResolvedValue('b1'),
      entitlements: jest.fn().mockResolvedValue(entitlements),
    } as never,
    { getQueue: jest.fn(() => ({ add: queueAdd })) } as never,
  );
  return { prisma, storage, sendMail, emit, queueAdd, service };
};

describe('importing CVs into an offer', () => {
  it('makes each CV a candidate of the offer, queued for its analysis, telling nobody', async () => {
    const { prisma, sendMail, emit, queueAdd, service } = setup();
    await expect(
      service.importCvs('p1', 'o1', [
        { ...pdf('CV_Julien-Mbongolo.pdf'), source: 'import-device' },
        { ...pdf('grace.pdf'), source: 'import-gmail' },
      ]),
    ).resolves.toEqual({ imported: 2 });

    expect(prisma.jobOffer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'o1', employer_id: 'p1' }),
      }),
    );
    const rows = prisma.externalApplication.create.mock.calls.map(
      ([arg]: [{ data: Record<string, unknown> }]) => arg.data,
    );
    expect(rows[0]).toMatchObject({
      job_offer_id: 'o1',
      origin: ExternalApplicationOrigin.IMPORT,
      first_name: 'CV Julien Mbongolo',
      last_name: '',
      source: 'import-device',
      cv_mime_type: 'application/pdf',
    });
    expect(rows[0]).not.toHaveProperty('email');
    expect(rows[0]).not.toHaveProperty('consented_at');
    expect(rows[1]).toMatchObject({ source: 'import-gmail' });
    expect(queueAdd).toHaveBeenCalledTimes(2);
    expect(queueAdd.mock.calls[0][1]).toMatchObject({
      kind: 'careers',
      offerId: 'o1',
      employerId: 'p1',
    });
    expect(sendMail).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('refuses a batch above the CVs the plan has left, whole', async () => {
    const { prisma, service } = setup();
    await expect(
      service.importCvs(
        'p1',
        'o1',
        ['a', 'b', 'c', 'd'].map((n) => ({
          ...pdf(`${n}.pdf`),
          source: 'import-device' as const,
        })),
      ),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.externalApplication.create).not.toHaveBeenCalled();
  });

  it('refuses when the plan has no CV left', async () => {
    const { service } = setup({
      cvBatchMax: 10,
      cvRemaining: 0,
      cvFileMaxMb: 5,
      trialLocked: [],
    });
    await expect(
      service.importCvs('p1', 'o1', [
        { ...pdf('a.pdf'), source: 'import-device' },
      ]),
    ).rejects.toThrow(ForbiddenException);
  });

  it('refuses a file that is not a CV', async () => {
    const { prisma, service } = setup();
    await expect(
      service.importCvs('p1', 'o1', [
        {
          originalname: 'notes.txt',
          mimetype: 'text/plain',
          size: 10,
          buffer: Buffer.from('hello'),
          source: 'import-device',
        },
      ]),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.externalApplication.create).not.toHaveBeenCalled();
  });

  it('refuses an offer that is not the business’s, or no longer open', async () => {
    const { prisma, service } = setup();
    prisma.jobOffer.findFirst.mockResolvedValue(null);
    await expect(
      service.importCvs('p1', 'o1', [
        { ...pdf('a.pdf'), source: 'import-device' },
      ]),
    ).rejects.toThrow('Cette offre ne recrute plus.');
  });
});

describe('names until the CV is read', () => {
  it('reads the file name as words', () => {
    expect(placeholderName('CV_Julien-Mbongolo_2026.pdf')).toBe(
      'CV Julien Mbongolo 2026',
    );
    expect(placeholderName('.pdf')).toBe('CV');
  });

  it('splits a full name on its first word', () => {
    expect(splitName(' Julien  MBONGOLO ')).toEqual({
      first: 'Julien',
      last: 'MBONGOLO',
    });
    expect(splitName('Grace')).toEqual({ first: 'Grace', last: '' });
  });
});

describe('the contact an analysis read', () => {
  const prismaWith = (
    application: unknown,
    taken: unknown = null,
  ): {
    externalApplication: { findFirst: jest.Mock; update: jest.Mock };
  } => ({
    externalApplication: {
      findFirst: jest
        .fn()
        .mockResolvedValueOnce(application)
        .mockResolvedValueOnce(taken),
      update: jest.fn().mockResolvedValue({}),
    },
  });
  const imported = { id: 'a1', job_offer_id: 'o1', email: null, phone: null };

  it('becomes the imported candidate’s', async () => {
    const prisma = prismaWith(imported);
    await fillImportedContact(prisma as never, 'r1', {
      name: 'Julien MBONGOLO',
      email: ' Julien@Mail.CG ',
      phone: '+242 06 000 00 00',
    });
    expect(prisma.externalApplication.findFirst.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        where: { cv_resume_id: 'r1', origin: ExternalApplicationOrigin.IMPORT },
      }),
    );
    expect(prisma.externalApplication.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: {
        first_name: 'Julien',
        last_name: 'MBONGOLO',
        email: 'julien@mail.cg',
        phone: '+242 06 000 00 00',
      },
    });
  });

  it('never takes an address another candidate of the offer has', async () => {
    const prisma = prismaWith(imported, { id: 'a2' });
    await fillImportedContact(prisma as never, 'r1', {
      name: 'Julien MBONGOLO',
      email: 'julien@mail.cg',
      phone: null,
    });
    expect(prisma.externalApplication.update.mock.calls[0][0].data).toEqual({
      first_name: 'Julien',
      last_name: 'MBONGOLO',
    });
  });

  it('keeps the rest when the address is taken meanwhile', async () => {
    const prisma = prismaWith(imported);
    prisma.externalApplication.update
      .mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('unique', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      )
      .mockResolvedValueOnce({});
    await fillImportedContact(prisma as never, 'r1', {
      name: 'Julien MBONGOLO',
      email: 'julien@mail.cg',
      phone: null,
    });
    expect(prisma.externalApplication.update).toHaveBeenCalledTimes(2);
    expect(prisma.externalApplication.update.mock.calls[1][0].data).toEqual({
      first_name: 'Julien',
      last_name: 'MBONGOLO',
    });
  });

  it('leaves a careers application as its candidate typed it', async () => {
    const prisma = prismaWith(null);
    await fillImportedContact(prisma as never, 'r1', {
      name: 'Someone Else',
      email: 'x@y.cg',
      phone: null,
    });
    expect(prisma.externalApplication.update).not.toHaveBeenCalled();
  });

  it('keeps the name a spreadsheet gave, and fills only what is missing', async () => {
    const prisma = prismaWith(
      { ...imported, phone: '06 111 22 33', source: 'import-sheet' },
      null,
    );
    await fillImportedContact(prisma as never, 'r1', {
      name: 'Julien MBONGOLO',
      email: 'julien@mail.cg',
      phone: '+242 06 000 00 00',
    });
    expect(prisma.externalApplication.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { email: 'julien@mail.cg' },
    });
  });
});

describe('adding the CV of a candidate imported from a spreadsheet', () => {
  const withRow = (
    row: Record<string, unknown> | null,
    count = 1,
    entitlements?: Record<string, unknown>,
  ) => {
    const t = setup(entitlements);
    Object.assign(t.prisma.externalApplication, {
      findFirst: jest.fn().mockResolvedValue(
        row && {
          id: 'a1',
          job_offer_id: 'o1',
          origin: ExternalApplicationOrigin.IMPORT,
          cv_file_name: null,
          job_offer: { title: 'Chauffeur', description: '' },
          ...row,
        },
      ),
      updateMany: jest.fn().mockResolvedValue({ count }),
    });
    return t as typeof t & {
      prisma: { externalApplication: { updateMany: jest.Mock } };
    };
  };

  it('stores it on the candidate and queues its analysis, telling nobody', async () => {
    const { prisma, queueAdd, sendMail, service } = withRow({});
    await expect(
      service.attachCv('p1', 'a1', pdf('CV Grâce.pdf')),
    ).resolves.toEqual({
      id: 'a1',
      hasCv: true,
      cvFileName: 'CV Grâce.pdf',
      cvMimeType: 'application/pdf',
      analysisQueued: true,
    });
    expect(prisma.externalApplication.updateMany).toHaveBeenCalledWith({
      where: { id: 'a1', cv_file_name: null },
      data: expect.objectContaining({
        cv_file_name: 'CV Grâce.pdf',
        cv_storage_key: 'cv-key',
        cv_size_bytes: 1000,
      }),
    });
    expect(queueAdd.mock.calls[0][1]).toMatchObject({
      kind: 'careers',
      applicationId: 'a1',
      offerId: 'o1',
    });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('keeps it unread when the plan has no CV left', async () => {
    const { queueAdd, service } = withRow({}, 1, {
      cvBatchMax: 10,
      cvRemaining: 0,
      cvFileMaxMb: 5,
      trialLocked: [],
    });
    await expect(
      service.attachCv('p1', 'a1', pdf('a.pdf')),
    ).resolves.toMatchObject({ analysisQueued: false });
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it('refuses a candidate who has a CV, or applied themselves', async () => {
    for (const row of [
      { cv_file_name: 'cv.pdf' },
      { origin: ExternalApplicationOrigin.CAREERS },
    ]) {
      const { storage, service } = withRow(row);
      await expect(service.attachCv('p1', 'a1', pdf('a.pdf'))).rejects.toThrow(
        BadRequestException,
      );
      expect(storage.upload).not.toHaveBeenCalled();
    }
  });

  it('drops the file when another upload got there first', async () => {
    const { storage, service } = withRow({}, 0);
    await expect(service.attachCv('p1', 'a1', pdf('a.pdf'))).rejects.toThrow(
      BadRequestException,
    );
    expect(storage.delete).toHaveBeenCalledWith('cv-key', {
      bucket: 'kyc-bucket',
    });
  });
});

describe('deleting imported CVs', () => {
  const make = (rows: unknown[]) => {
    const prisma = {
      externalApplication: {
        findMany: jest.fn().mockResolvedValue(rows),
        deleteMany: jest.fn().mockReturnValue('delete-applications'),
      },
      cvScreeningResume: {
        deleteMany: jest.fn().mockReturnValue('delete-resumes'),
      },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    const storage = { delete: jest.fn().mockResolvedValue(undefined) };
    const service = new CareersService(
      prisma as never,
      storage as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { prisma, storage, service };
  };

  it('only ever looks at the business’s imports that are not retained', async () => {
    const { prisma, service } = make([]);
    await expect(service.deleteImported('p1', ['a1'])).resolves.toEqual({
      deleted: 0,
      kept: 1,
    });
    expect(prisma.externalApplication.findMany.mock.calls[0][0].where).toEqual(
      expect.objectContaining({
        id: { in: ['a1'] },
        origin: ExternalApplicationOrigin.IMPORT,
        status: { not: 'RETAINED' },
        job_offer: { employer_id: 'p1' },
      }),
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('removes the candidate, its analysis and both files', async () => {
    const { prisma, storage, service } = make([
      {
        id: 'a1',
        cv_storage_key: 'ext/a1.pdf',
        cv_storage_bucket: 'kyc',
        cv_resume: {
          id: 'r1',
          storage_key: 'cv/r1.pdf',
          storage_bucket: 'kyc',
        },
      },
      {
        id: 'a2',
        cv_storage_key: 'ext/a2.pdf',
        cv_storage_bucket: 'kyc',
        cv_resume: null,
      },
    ]);
    await expect(
      service.deleteImported('p1', ['a1', 'a2', 'careers-1']),
    ).resolves.toEqual({ deleted: 2, kept: 1 });
    expect(prisma.externalApplication.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['a1', 'a2'] } },
    });
    expect(prisma.cvScreeningResume.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['r1'] } },
    });
    expect(storage.delete.mock.calls.map((c) => c[0])).toEqual([
      'ext/a1.pdf',
      'ext/a2.pdf',
      'cv/r1.pdf',
    ]);
  });
});

describe('a CV on its way to its analysis', () => {
  const make = (
    rows: Record<string, unknown>[],
    queuedIds: string[],
    findFirst: unknown = null,
    aiSignals = false,
  ) => {
    const getJob = jest.fn((id: string) =>
      Promise.resolve(queuedIds.includes(id) ? { id } : undefined),
    );
    const prisma = {
      externalApplication: {
        findMany: jest.fn().mockResolvedValue(rows),
        findFirst: jest.fn().mockResolvedValue(findFirst),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const service = new CareersService(
      prisma as never,
      {} as never,
      {
        get: jest.fn(),
        getAiSignals: jest.fn().mockResolvedValue(aiSignals),
        getRulesScoreSettings: jest.fn().mockResolvedValue(RULES_DEFAULTS),
        getTestSettings: jest.fn().mockResolvedValue({
          answerDays: 7,
          suggestionsPerDay: 20,
          cvWeight: 30,
        }),
      } as never,
      { get: jest.fn() } as never,
      {} as never,
      { wrap: jest.fn() } as never,
      { emit: jest.fn() } as never,
      {} as never,
      { businessOf: jest.fn().mockResolvedValue(null) } as never,
      { getQueue: jest.fn(() => ({ getJob })) } as never,
    );
    return { service, getJob, prisma };
  };
  const row = (over: Record<string, unknown>) => ({
    id: 'a1',
    first_name: 'CV Grace',
    last_name: '',
    email: null,
    phone: null,
    status: 'PENDING',
    answers: [],
    knocked_out: false,
    source: 'import-device',
    origin: ExternalApplicationOrigin.IMPORT,
    cv_storage_key: 'cv-key',
    cv_file_name: 'grace.pdf',
    cv_mime_type: 'application/pdf',
    created_at: new Date(),
    viewed_at: null,
    shortlisted_at: null,
    analysis_claimed_at: null,
    job_offer: { id: 'o1', title: 'Comptable', status: 'ACTIVE' },
    cv_resume: null,
    identity_requests: [],
    offer_letters: [],
    ...over,
  });

  it('is listed as queued while its job waits, or while it is being read', async () => {
    const { service, getJob } = make(
      [
        row({ id: 'a1' }),
        row({ id: 'a2', analysis_claimed_at: new Date() }),
        row({ id: 'a3' }),
        row({
          id: 'a4',
          cv_resume: { id: 'r4', status: 'SCORED', score: 70 },
        }),
      ],
      ['careers-a1'],
    );
    const list = await service.listForBusiness('p1', 'o1');
    expect(list.map((a) => [a.id, a.analysisQueued])).toEqual([
      ['a1', true],
      ['a2', true],
      ['a3', false],
      ['a4', false],
    ]);
    // Only the unread ones are looked up.
    expect(getJob).toHaveBeenCalledTimes(3);
  });

  it('says who already applied to another offer, by e-mail or number', async () => {
    const { service, prisma } = make(
      [
        row({ id: 'a1', job_offer_id: 'o1', phone: '06 123 45 67' }),
        row({ id: 'a2', job_offer_id: 'o1', email: 'jo@example.com' }),
      ],
      [],
    );
    prisma.$queryRaw.mockResolvedValue([
      {
        id: 'x1',
        job_offer_id: 'o2',
        title: 'Caissière',
        created_at: new Date('2026-03-02'),
        email: null,
        phone: '+242061234567',
      },
    ]);
    const list = await service.listForBusiness('p1', 'o1');
    expect(
      list.map((a) => [a.id, a.alsoApplied.map((x) => x.offerTitle)]),
    ).toEqual([
      ['a1', ['Caissière']],
      ['a2', []],
    ]);
    // Postgres gets the regex « \D » (a template literal would cook a lone « \D » into « D »).
    const sql = (prisma.$queryRaw.mock.calls[0][0] as string[]).join('?');
    expect(sql).toContain(String.raw`regexp_replace(ea.phone, '\D', '', 'g')`);
    const [, , emails, phones] = prisma.$queryRaw.mock.calls[0];
    expect(emails).toEqual(['jo@example.com']);
    expect(phones).toEqual(['061234567']);
  });

  it('looks for no one when nobody listed has a contact', async () => {
    const { service, prisma } = make([row({ id: 'a1' })], []);
    const [a] = await service.listForBusiness('p1', 'o1');
    expect(a.alsoApplied).toEqual([]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('hands the hints on the writing only while the switch is on', async () => {
    const value = 'Je travaille depuis dix ans dans la vente. '.repeat(5);
    const rows = [
      row({
        id: 'a1',
        answers: [{ label: 'Pourquoi ?', kind: 'LONG_TEXT', value }],
        signals: {
          typing: [{ label: 'Pourquoi ?', pasted: 100 }],
          similar: [],
          cv_reading: null,
          answer_readings: null,
        },
      }),
      row({ id: 'a2', signals: null }),
    ];
    const on = await make(rows, [], null, true).service.listForBusiness(
      'p1',
      'o1',
    );
    expect(on.map((a) => a.signals)).toEqual([
      {
        answers: [
          { label: 'Pourquoi ?', pasted: 100, similarTo: [], ai: null },
        ],
        cv: null,
      },
      null,
    ]);
    const off = await make(rows, []).service.listForBusiness('p1', 'o1');
    expect(off.map((a) => a.signals)).toEqual([null, null]);
  });

  it('is never queued when the queue is out of reach', async () => {
    const { service, getJob } = make([row({ id: 'a1' })], []);
    getJob.mockRejectedValue(new Error('redis down'));
    const [a] = await service.listForBusiness('p1', 'o1');
    expect(a.analysisQueued).toBe(false);
  });

  it('says so when « Analyser » is pressed on a CV already on its way', async () => {
    const { service } = make([], ['careers-a1'], {
      id: 'a1',
      cv_resume_id: null,
      analysis_claimed_at: null,
    });
    await expect(service.analyseRequested('p1', 'o1', 'a1')).rejects.toThrow(
      /déjà en cours d’analyse/,
    );
  });

  it('analyses it when it is not on its way', async () => {
    const { service } = make([], [], {
      id: 'a1',
      cv_resume_id: null,
      analysis_claimed_at: null,
    });
    // On to the analysis itself, which here finds no organisation.
    await expect(service.analyseRequested('p1', 'o1', 'a1')).rejects.toThrow(
      'Organisation introuvable.',
    );
  });
});
