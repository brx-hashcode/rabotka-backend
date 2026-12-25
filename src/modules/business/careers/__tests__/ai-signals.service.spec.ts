import { Readable } from 'node:stream';
import { Logger } from '@nestjs/common';
import { OfferQuestionKind, Prisma } from '@prisma/client';
import * as cvFiles from '../../cv-screening/cv-files';
import { AiSignalsService, withoutNames } from '../ai-signals.service';

const LONG =
  'Bien sûr, voici une réponse adaptée. Je suis Awa Samba, joignable au +242 06 123 45 67. ' +
  'Mon parcours démontre une capacité à relever des défis variés dans un environnement exigeant, avec rigueur et un sens aigu du service.';

const application = (over: object = {}) => ({
  created_at: new Date('2026-12-10T08:00:00Z'),
  first_name: 'Awa',
  last_name: 'Samba',
  answers: [
    { label: 'Pourquoi ?', kind: OfferQuestionKind.LONG_TEXT, value: LONG },
    { label: 'Voix', kind: OfferQuestionKind.VOICE, value: LONG },
  ],
  cv_mime_type: 'application/pdf',
  cv_storage_key: null,
  cv_storage_bucket: null,
  cv_removed_at: null,
  job_offer_id: 'o1',
  job_offer: {
    title: 'Caissière',
    description: 'Nous cherchons une caissière.',
  },
  ...over,
});

const reading = (id = 'q1') =>
  JSON.stringify({
    texts: [
      {
        id,
        level: 'HIGH',
        reasons: [{ quote: 'voici une réponse adaptée', why: 'reste d’IA' }],
      },
    ],
  });

const make = (
  found: Record<string, unknown> = application(),
  replies: string[] = [reading()],
  { on = true, due = ['a1'] }: { on?: boolean; due?: string[] } = {},
) => {
  const prisma = {
    externalApplication: {
      findUnique: jest.fn().mockResolvedValue(found),
      findMany: jest.fn().mockResolvedValue([]),
    },
    externalApplicationSignals: {
      findMany: jest
        .fn()
        .mockResolvedValue(due.map((id) => ({ external_application_id: id }))),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const invoke = jest.fn();
  for (const r of replies) {
    invoke.mockResolvedValueOnce({ output: { content: r } });
  }
  const storage = {
    download: jest.fn(() =>
      Promise.resolve({ body: Readable.from([Buffer.from('pdf')]) }),
    ),
  };
  const service = new AiSignalsService(
    prisma as never,
    storage as never,
    { getAiSignals: jest.fn().mockResolvedValue(on) } as never,
    { invoke } as never,
  );
  const saved = () =>
    prisma.externalApplicationSignals.update.mock.calls.map(
      (c) => c[0].data as Record<string, unknown>,
    );
  return { service, prisma, invoke, storage, saved };
};

describe('AiSignalsService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('does nothing while the switch is off', async () => {
    const { service, prisma, invoke } = make(application(), [], { on: false });
    await expect(service.sweep()).resolves.toBe(0);
    expect(prisma.externalApplicationSignals.findMany).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('takes the recent waiting ones of a business with a plan running', async () => {
    const { service, prisma } = make();
    const now = new Date('2026-12-10T10:00:00Z');
    await expect(service.sweep(now)).resolves.toBe(1);
    const { where } = prisma.externalApplicationSignals.findMany.mock
      .calls[0][0] as { where: any };
    expect(where.checked_at).toBeNull();
    expect(where.created_at.gte).toEqual(new Date('2026-11-26T10:00:00Z'));
    expect(where.external_application.status).toBe('PENDING');
    // A closed or filled offer costs no model call.
    expect(where.external_application.job_offer.status).toEqual({
      in: ['ACTIVE', 'PARTIALLY_FILLED'],
    });
    expect(
      where.external_application.job_offer.employer.business.subscriptions.some
        .status,
    ).toEqual({ in: ['TRIAL', 'ACTIVE'] });
  });

  it('reads the written answers, without the name or the number', async () => {
    const { service, invoke, saved } = make();
    await expect(service.check('a1')).resolves.toBe(true);
    const sent = invoke.mock.calls[0][0][1].content as string;
    expect(JSON.parse(sent)).toHaveLength(1);
    expect(sent).not.toMatch(/Awa|Samba|123 45 67/);
    expect(saved()[1]).toMatchObject({
      checked_at: expect.any(Date),
      cv_reading: Prisma.DbNull,
      answer_readings: [{ label: 'Pourquoi ?', level: 'HIGH' }],
    });
  });

  it('reads the CV’s text too', async () => {
    jest.spyOn(cvFiles, 'extractCvText').mockResolvedValue(LONG);
    const { service, saved } = make(
      application({ answers: [], cv_storage_key: 'k' }),
      [reading('cv')],
    );
    await service.check('a1');
    expect(saved()[1]).toMatchObject({
      cv_reading: { level: 'HIGH' },
      answer_readings: [],
    });
  });

  it('keeps nothing of a CV deleted while it was being read', async () => {
    jest.spyOn(cvFiles, 'extractCvText').mockResolvedValue(LONG);
    const found = application({ answers: [], cv_storage_key: 'k' });
    const { service, prisma, saved } = make(found, [reading('cv')]);
    prisma.externalApplication.findUnique
      .mockResolvedValueOnce(found)
      .mockResolvedValueOnce({
        cv_storage_key: 'k',
        cv_removed_at: new Date(),
      });
    await service.check('a1');
    expect(saved()[1].cv_reading).toBe(Prisma.DbNull);
  });

  it('calls no model when there is too little to read (a scan, short answers)', async () => {
    jest.spyOn(cvFiles, 'extractCvText').mockResolvedValue('');
    const { service, invoke, saved } = make(
      application({
        cv_storage_key: 'k',
        answers: [
          {
            label: 'Ville',
            kind: OfferQuestionKind.SHORT_TEXT,
            value: 'Dolisie',
          },
        ],
      }),
    );
    await expect(service.check('a1')).resolves.toBe(true);
    expect(invoke).not.toHaveBeenCalled();
    expect(saved()[1].checked_at).toBeInstanceOf(Date);
  });

  it('reads no deleted CV', async () => {
    const { service, storage } = make(
      application({ cv_storage_key: 'k', cv_removed_at: new Date() }),
    );
    await service.check('a1');
    expect(storage.download).not.toHaveBeenCalled();
  });

  it('keeps what it found alike even when the model fails, and is tried again', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { service, prisma, invoke, saved } = make(application(), []);
    prisma.externalApplication.findMany.mockResolvedValue([
      { id: 'x1', answers: application().answers },
    ]);
    invoke.mockRejectedValue(new Error('down'));
    await expect(service.sweep()).resolves.toBe(0);
    expect(saved()).toEqual([
      {
        attempts: { increment: 1 },
        similar: [{ label: 'Pourquoi ?', applicationId: 'x1', percent: 100 }],
      },
    ]);
  });

  it('asks once more for JSON, then leaves it for later', async () => {
    const again = make(application(), ['Oui, je pense.', reading()]);
    await expect(again.service.check('a1')).resolves.toBe(true);
    expect(again.invoke).toHaveBeenCalledTimes(2);

    const never = make(application(), ['Oui.', 'Non.']);
    await expect(never.service.check('a1')).resolves.toBe(false);
    expect(never.saved()).toHaveLength(1);
  });
});

describe('withoutNames', () => {
  it('takes whole words only, whatever the case', () => {
    expect(withoutNames('AWA samba, Sambava', ['Awa', 'Samba'])).toBe(
      '… …, Sambava',
    );
    expect(withoutNames('Jo a écrit', ['Jo', ''])).toBe('Jo a écrit');
    expect(withoutNames('Élodie (dite)', ['Élodie', 'D(i'])).toBe('… (dite)');
  });
});
