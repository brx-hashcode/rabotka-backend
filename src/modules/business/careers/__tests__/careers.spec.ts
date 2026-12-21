import { Logger, NotFoundException } from '@nestjs/common';
import { OfferQuestionKind } from '@prisma/client';
import {
  slugAfterRename,
  slugBase,
  slugFitsName,
  uniqueBusinessSlug,
} from '../careers-slug';
import { CareersService } from '../careers.service';

const business = {
  profile_id: 'p1',
  id: 'b1',
  email: 'rh@kamoa.cg',
  public_slug: 'kamoa',
  name: 'KAMOA',
  category: 'STARTUP',
  city: 'Brazzaville',
  website: null,
  description: 'Fintech',
  profile: { avatar_url: 'https://cdn/logo.png' },
};

const offer = {
  reference: 'RBT-AC5LF',
  title: 'Senior Full Stack Engineer',
  employment_type: 'MISSION',
  scheduled_at: null,
  is_remote: false,
  city: 'Brazzaville',
  country_name: 'Congo',
  quantity: 1,
  created_at: new Date('2026-10-30T08:00:00Z'),
  description: 'Le poste',
  amount: null,
  payment_flow: null,
  category: { name: 'Informatique' },
  questions: [
    {
      id: 'q1',
      kind: OfferQuestionKind.YES_NO,
      label: 'Avez-vous 5 ans ?',
      options: [],
      required: true,
      knockout: true,
      accepted: ['yes'],
      position: 0,
    },
  ],
};

const storage = {
  upload: jest.fn().mockResolvedValue({ key: 'cv-key' }),
  delete: jest.fn().mockResolvedValue(undefined),
};
const screenings = { create: jest.fn(), addToOffer: jest.fn() };
const queueAdd = jest.fn().mockResolvedValue({});
const queue = { getQueue: jest.fn(() => ({ add: queueAdd })) };
const subscriptions = {
  businessOf: jest.fn().mockResolvedValue('b1'),
  entitlements: jest.fn().mockResolvedValue({ cvBatchMax: 2, cvFileMaxMb: 5 }),
};
const sendMail = jest.fn().mockResolvedValue(undefined);
const wrap = jest.fn().mockResolvedValue('<html>');
const emit = jest.fn();
/** Answers read as their text; a « Fichier » answer stored as `<id>:<name>`. */
const answerFiles = {
  notes: jest.fn(
    (rows: { label: string; value: string; passed?: boolean | null }[]) =>
      Promise.resolve(
        rows.map((r) => ({
          question: r.label,
          answer: r.value,
          knockoutFailed: r.passed === false,
        })),
      ),
  ),
  upload: jest.fn((_offer: string, file: { originalname: string }) =>
    Promise.resolve({
      id: '11111111-1111-1111-1111-111111111111',
      name: file.originalname,
      value: `11111111-1111-1111-1111-111111111111:${file.originalname}`,
    }),
  ),
};

const serviceWith = (
  found: unknown,
  offers: unknown[] = [],
  one?: unknown,
  aiSignals = false,
) => {
  const prisma = {
    business: {
      findFirst: jest.fn().mockResolvedValue(found),
      // Who of the business is e-mailed: its holder, no team yet.
      findUnique: jest.fn().mockResolvedValue({
        id: 'b1',
        profile: { email: 'boss@kamoa.cg', first_name: 'Awa' },
      }),
    },
    businessMember: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    jobOffer: {
      findMany: jest.fn().mockResolvedValue(offers),
      findFirst: jest.fn().mockResolvedValue(one ?? null),
    },
    externalApplication: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'a1' }),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const service = new CareersService(
    prisma as never,
    storage as never,
    {
      get: jest.fn().mockResolvedValue('kyc-bucket'),
      getAiSignals: jest.fn().mockResolvedValue(aiSignals),
    } as never,
    { get: jest.fn() } as never,
    { sendMail } as never,
    { wrap } as never,
    { emit } as never,
    screenings as never,
    subscriptions as never,
    queue as never,
    answerFiles as never,
  );
  return { prisma, service };
};

describe('careers slug', () => {
  it('keeps letters and digits, without accents', () => {
    expect(slugBase('  Café du Port & Fils ')).toBe('cafe-du-port-fils');
  });

  it('falls back on a name with nothing to keep', () => {
    expect(slugBase('!!!')).toBe('entreprise');
  });

  it('numbers a slug already taken', async () => {
    const tx = {
      business: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { public_slug: 'kamoa' },
            { public_slug: 'kamoa-2' },
          ]),
      },
    };
    await expect(uniqueBusinessSlug(tx as never, 'Kamoa')).resolves.toBe(
      'kamoa-3',
    );
  });

  it("never hands out another business's old slug, but gives one back to its owner", async () => {
    const tx = {
      business: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'b1', public_slug: 'sna', previous_slugs: ['kamoa'] },
          ]),
      },
    };
    await expect(uniqueBusinessSlug(tx as never, 'Kamoa')).resolves.toBe(
      'kamoa-2',
    );
    await expect(uniqueBusinessSlug(tx as never, 'Kamoa', 'b1')).resolves.toBe(
      'kamoa',
    );
  });

  it('tells a slug made from the name', () => {
    expect(slugFitsName('kamoa', 'Kamoa')).toBe(true);
    expect(slugFitsName('kamoa-3', 'Kamoa')).toBe(true);
    expect(slugFitsName('rabotka-review', 'The Yellow Team')).toBe(false);
    expect(slugFitsName('kamoa-sarl', 'Kamoa')).toBe(false);
    expect(slugFitsName(null, 'Kamoa')).toBe(false);
  });

  it('follows a rename and keeps the old slug', async () => {
    const tx = { business: { findMany: jest.fn().mockResolvedValue([]) } };
    await expect(
      slugAfterRename(
        tx as never,
        { id: 'b1', public_slug: 'rabotka-review', previous_slugs: [] },
        'THE YELLOW TEAM',
      ),
    ).resolves.toEqual({
      public_slug: 'the-yellow-team',
      previous_slugs: ['rabotka-review'],
    });
  });

  it('changes nothing when the slug already fits the name', async () => {
    const tx = { business: { findMany: jest.fn() } };
    await expect(
      slugAfterRename(
        tx as never,
        { id: 'b1', public_slug: 'kamoa-2', previous_slugs: [] },
        'Kamoa',
      ),
    ).resolves.toBeNull();
    expect(tx.business.findMany).not.toHaveBeenCalled();
  });

  it('takes back its own old slug on a return to a former name', async () => {
    const tx = {
      business: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'b1',
            public_slug: 'the-yellow-team',
            previous_slugs: ['rabotka-review'],
          },
        ]),
      },
    };
    await expect(
      slugAfterRename(
        tx as never,
        {
          id: 'b1',
          public_slug: 'the-yellow-team',
          previous_slugs: ['rabotka-review'],
        },
        'Rabotka Review',
      ),
    ).resolves.toEqual({
      public_slug: 'rabotka-review',
      previous_slugs: ['the-yellow-team'],
    });
  });
});

describe('CareersService', () => {
  it('lists hiring businesses, the busiest first', async () => {
    const { prisma, service } = serviceWith(null);
    (prisma.jobOffer as { groupBy?: jest.Mock }).groupBy = jest
      .fn()
      .mockResolvedValue([
        { employer_id: 'p1', _count: { _all: 1 } },
        { employer_id: 'p2', _count: { _all: 3 } },
      ]);
    (prisma.business as { findMany?: jest.Mock }).findMany = jest
      .fn()
      .mockResolvedValue([
        business,
        { ...business, profile_id: 'p2', public_slug: 'sna', name: 'SNA' },
      ]);

    const list = await service.companies();

    expect(list.map((c) => [c.slug, c.openOffers])).toEqual([
      ['sna', 3],
      ['kamoa', 1],
    ]);
    expect(
      (prisma.business as unknown as { findMany: jest.Mock }).findMany.mock
        .calls[0][0].where,
    ).toMatchObject({ verification_status: 'VERIFIED', deleted_at: null });
    expect(JSON.stringify(list)).not.toContain('rh@kamoa.cg');
  });

  it('only serves a verified, live business', async () => {
    const { prisma, service } = serviceWith(null);

    await expect(service.company('kamoa')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.business.findFirst.mock.calls[0][0].where).toMatchObject({
      public_slug: 'kamoa',
      deleted_at: null,
      verification_status: 'VERIFIED',
    });
  });

  it('finds a business by a slug it had before a rename', async () => {
    const { prisma, service } = serviceWith(null);
    prisma.business.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(business);

    const page = await service.company('rabotka-review');

    expect(page.company.slug).toBe('kamoa');
    expect(prisma.business.findFirst.mock.calls[1][0].where).toMatchObject({
      previous_slugs: { has: 'rabotka-review' },
      deleted_at: null,
      verification_status: 'VERIFIED',
    });
  });

  it('lists only open offers past no closing date', async () => {
    const { prisma, service } = serviceWith(business, [offer]);

    const page = await service.company('kamoa');

    expect(page.offers).toHaveLength(1);
    expect(prisma.jobOffer.findMany.mock.calls[0][0].where).toMatchObject({
      employer_id: 'p1',
      status: { in: ['ACTIVE', 'PARTIALLY_FILLED'] },
      deleted_at: null,
    });
  });

  describe('an offer as its card shows it', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const now = new Date('2026-12-10T12:00:00Z');
    beforeAll(() => jest.useFakeTimers({ now, doNotFake: ['nextTick'] }));
    afterAll(() => jest.useRealTimers());

    async function card(extra: Record<string, unknown>) {
      const { service } = serviceWith(business, [{ ...offer, ...extra }]);
      return (await service.company('kamoa')).offers[0];
    }

    it('carries its photo, a few lines, its pay as figures and its trade', async () => {
      const shown = await card({
        cover_url: 'https://cdn/careers/offre.jpg',
        description:
          'Qui sommes-nous\nKAMOA est une fintech.\n\nLe poste\n**Vous construirez** notre application de paiement.',
        amount: { toString: () => '350000' },
        currency: 'XAF',
        payment_flow: 'MONTHLY',
        category: { name: 'Informatique', icon: '💻', slug: 'informatique' },
      });

      expect(shown).toMatchObject({
        coverUrl: 'https://cdn/careers/offre.jpg',
        summary: 'Vous construirez notre application de paiement.',
        amount: 350000,
        currency: 'XAF',
        paymentFlow: 'MONTHLY',
        category: { name: 'Informatique', icon: '💻', slug: 'informatique' },
      });
    });

    it('reads what the card needs: photo, text and trade', async () => {
      const { prisma, service } = serviceWith(business, [offer]);
      await service.company('kamoa');
      const select = prisma.jobOffer.findMany.mock.calls[0][0].select;
      expect(select).toMatchObject({ cover_url: true, description: true });
      expect(select.category).toEqual({
        select: { name: true, icon: true, slug: true },
      });
    });

    it('dates it from its approval when it waited for one', async () => {
      const approved = new Date(now.getTime() - 2 * DAY);
      const shown = await card({
        created_at: new Date(now.getTime() - 20 * DAY),
        approved_at: approved,
      });
      expect(shown.publishedAt).toBe(approved.toISOString());
      expect(shown.isNew).toBe(true);
    });

    it('is new for 7 days', async () => {
      expect(
        (await card({ created_at: new Date(now.getTime() - 6 * DAY) })).isNew,
      ).toBe(true);
      expect(
        (await card({ created_at: new Date(now.getTime() - 8 * DAY) })).isNew,
      ).toBe(false);
    });

    it('counts the days left before it closes, rounded up', async () => {
      expect((await card({ scheduled_at: null })).closesInDays).toBeNull();
      expect(
        (await card({ scheduled_at: new Date(now.getTime() + 2.5 * DAY) }))
          .closesInDays,
      ).toBe(3);
      expect(
        (await card({ scheduled_at: new Date(now.getTime() + 3 * 3600_000) }))
          .closesInDays,
      ).toBe(1);
    });
  });

  it('answers 404 for a closed offer', async () => {
    const { service } = serviceWith(business);

    await expect(service.offer('kamoa', 'RBT-X')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('never shows which answers a question accepts', async () => {
    const { service } = serviceWith(business, [], offer);

    const { offer: shown } = await service.offer('kamoa', 'RBT-AC5LF');

    expect(shown.questions[0]).toEqual({
      id: 'q1',
      kind: OfferQuestionKind.YES_NO,
      label: 'Avez-vous 5 ans ?',
      options: [],
      required: true,
    });
    expect(JSON.stringify(shown)).not.toContain('accepted');
    expect(JSON.stringify(shown)).not.toContain('knockout');
  });

  it('says the language the offer is written in, for its page to speak it', async () => {
    const { service } = serviceWith(business, [], {
      ...offer,
      title: 'Delivery driver',
      description:
        'We are looking for a delivery driver to bring orders to our customers. You will drive around the city.',
    });
    const { offer: english } = await service.offer('kamoa', 'RBT-AC5LF');
    expect(english.language).toBe('en');

    const { service: fr } = serviceWith(business, [], {
      ...offer,
      title: 'Livreur',
      description:
        'Nous recherchons un livreur pour apporter les commandes à nos clients dans la ville.',
    });
    const { offer: french } = await fr.offer('kamoa', 'RBT-AC5LF');
    expect(french.language).toBe('fr');
  });

  it('never puts the name a candidate gave their file in a header', async () => {
    const { prisma, service } = serviceWith(business);
    prisma.externalApplication.findFirst.mockResolvedValue({
      id: 'abcdef12-0000',
      cv_storage_key: 'key',
      cv_storage_bucket: 'bucket',
      cv_mime_type: 'application/pdf',
      cv_file_name: 'mon "cv" — 2026.pdf',
      viewed_at: new Date(),
    });
    (storage as { download?: jest.Mock }).download = jest
      .fn()
      .mockResolvedValue({ body: 'bytes' });

    const file = await service.cvFile('p1', 'abcdef12-0000');

    expect(file.filename).toBe('cv-abcdef12.pdf');
  });

  describe('analyse', () => {
    const due = (id: string) => ({
      id,
      first_name: 'Awa',
      last_name: 'Ngoma',
      cv_mime_type: 'application/pdf',
      cv_size_bytes: 3,
      cv_storage_key: 'key',
      cv_storage_bucket: 'bucket',
    });
    const withDue = (open: { id: string } | null, ids = ['a1', 'a2']) => {
      const made = serviceWith(business);
      const prisma = made.prisma as unknown as {
        externalApplication: Record<string, jest.Mock>;
        cvScreening: Record<string, jest.Mock>;
        cvScreeningResume: Record<string, jest.Mock>;
      };
      prisma.externalApplication.findMany = jest
        .fn()
        .mockResolvedValue(ids.map(due));
      prisma.externalApplication.count = jest.fn().mockResolvedValue(3);
      // The claim: taken by this run (the read-back returns the same rows).
      prisma.externalApplication.updateMany = jest
        .fn()
        .mockResolvedValue({ count: ids.length });
      prisma.cvScreening = {
        findFirst: jest.fn().mockResolvedValue(open),
        update: jest.fn().mockResolvedValue({}),
      };
      prisma.cvScreeningResume = { update: jest.fn().mockResolvedValue({}) };
      (storage as { download?: jest.Mock }).download = jest
        .fn()
        .mockImplementation(() =>
          Promise.resolve({
            body: (async function* () {
              yield Buffer.from('cv!');
            })(),
          }),
        );
      screenings.addToOffer.mockResolvedValue({
        screeningId: 's1',
        resumeIds: new Map(ids.map((id) => [id, `r-${id}`])),
      });
      return { service: made.service, prisma };
    };

    beforeEach(() => jest.clearAllMocks());

    it('adds the CVs to the offer’s screening and links each to its resume', async () => {
      const { service, prisma } = withDue(null);

      const result = await service.analyse('p1', 'o1');

      expect(result).toEqual({ screeningId: 's1', analysed: 2, left: 1 });
      const [, offerId, files] = screenings.addToOffer.mock.calls[0];
      expect(offerId).toBe('o1');
      expect(files.map((f: { tag: string }) => f.tag)).toEqual(['a1', 'a2']);
      expect(
        prisma.externalApplication.update.mock.calls.map(
          ([call]) => call.data.cv_resume_id,
        ),
      ).toEqual(['r-a1', 'r-a2']);
    });

    it('only takes what the plan allows at once, not yet read and waiting', async () => {
      const { service, prisma } = withDue(null);

      await service.analyse('p1', 'o1');

      const query = prisma.externalApplication.findMany.mock.calls[0][0];
      expect(query.take).toBe(2);
      expect(query.where).toMatchObject({
        job_offer_id: 'o1',
        job_offer: { employer_id: 'p1' },
        status: 'PENDING',
        OR: [{ cv_resume_id: null }],
        // Never one above the plan's file size: it would be refused.
        cv_size_bytes: { lte: 5 * 1024 * 1024 },
      });
    });

    it('claims the CVs before charging them, and lets them go after', async () => {
      const { service, prisma } = withDue(null);

      await service.analyse('p1', 'o1');

      const [claim, release] = prisma.externalApplication.updateMany.mock.calls;
      expect(claim[0].where.id).toEqual({ in: ['a1', 'a2'] });
      expect(claim[0].data.analysis_claimed_at).toBeInstanceOf(Date);
      expect(release[0].data).toEqual({ analysis_claimed_at: null });
      // Each linked try counts.
      expect(prisma.externalApplication.update.mock.calls[0][0].data).toEqual({
        cv_resume_id: 'r-a1',
        analysis_attempts: { increment: 1 },
      });
    });

    it('takes none another run already holds', async () => {
      const { service, prisma } = withDue(null);
      prisma.externalApplication.findMany
        .mockResolvedValueOnce([due('a1')])
        .mockResolvedValueOnce([]); // the claim went to the other run

      await expect(service.analyse('p1', 'o1')).rejects.toThrow('Aucun CV');
      expect(screenings.addToOffer).not.toHaveBeenCalled();
    });

    it('never takes more CVs than the « CV inclus » left', async () => {
      const { service, prisma } = withDue(null);
      subscriptions.entitlements.mockResolvedValueOnce({
        cvBatchMax: 2,
        cvRemaining: 1,
        cvFileMaxMb: 5,
      });

      await service.analyse('p1', 'o1');

      expect(prisma.externalApplication.findMany.mock.calls[0][0].take).toBe(1);
    });

    it('says so when there is nothing to read', async () => {
      const { service } = withDue(null, []);

      await expect(service.analyse('p1', 'o1')).rejects.toThrow('Aucun CV');
      expect(screenings.addToOffer).not.toHaveBeenCalled();
    });
  });

  describe('decisions', () => {
    const application = {
      id: 'a1',
      status: 'PENDING',
      email: 'awa@example.com',
      first_name: 'Awa',
      job_offer: { title: 'Dev' },
    };
    const owned = (status: string) => {
      const made = serviceWith(business);
      made.prisma.externalApplication.findFirst.mockResolvedValue({
        ...application,
        status,
      });
      (made.prisma.business as { findUnique?: jest.Mock }).findUnique = jest
        .fn()
        .mockResolvedValue({ name: 'KAMOA' });
      return made;
    };

    beforeEach(() => jest.clearAllMocks());

    it('does not retain someone already refused', async () => {
      const { service } = owned('REFUSED');

      await expect(service.retain('p1', 'a1')).rejects.toThrow('refusée');
    });

    it('does not refuse someone already retained, and says so', async () => {
      const { prisma, service } = owned('RETAINED');

      await expect(service.refuse('p1', 'a1')).rejects.toThrow(
        'annulez d’abord',
      );

      expect(prisma.externalApplication.update).not.toHaveBeenCalled();
    });

    it('writes to an applicant in the language of the job, and French otherwise', async () => {
      const english = owned('PENDING');
      english.prisma.externalApplication.findFirst.mockResolvedValue({
        ...application,
        status: 'PENDING',
        job_offer: {
          title: 'Cashier',
          description:
            'We are looking for a cashier to join our team. You will welcome customers and handle payments.',
        },
      });
      await english.service.refuse('p1', 'a1', 'Merci pour votre temps');
      await new Promise((resolve) => setImmediate(resolve));
      const sent = sendMail.mock.calls.at(-1)![0];
      expect(sent.subject).toBe('Your application at KAMOA');
      const [html, options] = wrap.mock.calls.at(-1)!;
      expect(html).toContain('Hello');
      expect(options.language).toBe('en');
      // The recruiter's own words are never translated.
      expect(html).toContain('Merci pour votre temps');

      const french = owned('PENDING');
      await french.service.refuse('p1', 'a1');
      await new Promise((resolve) => setImmediate(resolve));
      expect(sendMail.mock.calls.at(-1)![0].subject).toBe(
        'Votre candidature chez KAMOA',
      );
    });

    describe('taking a retention back', () => {
      const retained = (
        offer: Record<string, unknown>,
        seatsAfter: { rabotka: number; outside: number },
      ) => {
        const made = owned('RETAINED');
        const tx = {
          $executeRaw: jest.fn().mockResolvedValue(1),
          jobOffer: {
            findUnique: jest.fn().mockResolvedValue({
              status: 'FILLED',
              quantity: 2,
              deleted_at: null,
              ...offer,
            }),
            update: jest.fn().mockResolvedValue({}),
          },
          application: {
            count: jest.fn().mockResolvedValue(seatsAfter.rabotka),
          },
          externalApplication: {
            count: jest.fn().mockResolvedValue(seatsAfter.outside),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
        };
        (made.prisma as unknown as { $transaction: jest.Mock }).$transaction =
          jest.fn((run: (t: typeof tx) => Promise<unknown>) => run(tx));
        return { ...made, tx };
      };

      it('frees the post, reopens the offer and tells the candidate', async () => {
        const { service, tx } = retained({}, { rabotka: 1, outside: 0 });

        await expect(service.unretain('p1', 'a1')).resolves.toEqual({
          retained: false,
        });
        await new Promise((resolve) => setImmediate(resolve));

        expect(tx.externalApplication.updateMany.mock.calls[0][0]).toEqual({
          where: { id: 'a1', status: 'RETAINED' },
          data: { status: 'PENDING', retained_at: null },
        });
        expect(tx.jobOffer.update.mock.calls[0][0].data.status).toBe(
          'PARTIALLY_FILLED',
        );
        expect(sendMail.mock.calls[0][0].to).toBe('awa@example.com');
      });

      it('puts the offer back online when no post is taken any more', async () => {
        const { service, tx } = retained({}, { rabotka: 0, outside: 0 });

        await service.unretain('p1', 'a1');

        expect(tx.jobOffer.update.mock.calls[0][0].data.status).toBe('ACTIVE');
      });

      it('refuses on an offer past recruiting, or a candidate not retained', async () => {
        const ended = retained(
          { status: 'IN_PROGRESS' },
          { rabotka: 0, outside: 0 },
        );
        await expect(ended.service.unretain('p1', 'a1')).rejects.toThrow(
          'ne recrute',
        );
        expect(ended.tx.externalApplication.updateMany).not.toHaveBeenCalled();

        const { service } = owned('PENDING');
        await expect(service.unretain('p1', 'a1')).rejects.toThrow(
          "n'est pas retenue",
        );
      });
    });

    describe('retaining fills a post', () => {
      const withOffer = (
        offer: Record<string, unknown>,
        seats: { rabotka: number; outside: number },
      ) => {
        const made = owned('PENDING');
        const tx = {
          $executeRaw: jest.fn().mockResolvedValue(1),
          jobOffer: {
            findUnique: jest.fn().mockResolvedValue({
              status: 'ACTIVE',
              quantity: 2,
              deleted_at: null,
              ...offer,
            }),
            update: jest.fn().mockResolvedValue({}),
          },
          application: {
            count: jest.fn().mockResolvedValue(seats.rabotka),
          },
          externalApplication: {
            count: jest.fn().mockResolvedValue(seats.outside),
            update: jest.fn().mockResolvedValue({}),
          },
        };
        (made.prisma as unknown as { $transaction: jest.Mock }).$transaction =
          jest.fn((run: (t: typeof tx) => Promise<unknown>) => run(tx));
        return { ...made, tx };
      };

      it('retains a candidate and tells them', async () => {
        const { service, tx } = withOffer({}, { rabotka: 0, outside: 0 });

        await service.retain('p1', 'a1');
        await new Promise((resolve) => setImmediate(resolve));

        expect(tx.externalApplication.update.mock.calls[0][0].data.status).toBe(
          'RETAINED',
        );
        expect(sendMail.mock.calls[0][0].to).toBe('awa@example.com');
      });

      it('leaves the offer partly filled while posts remain', async () => {
        const { service, tx } = withOffer({}, { rabotka: 0, outside: 0 });

        await service.retain('p1', 'a1');

        expect(tx.jobOffer.update.mock.calls[0][0].data.status).toBe(
          'PARTIALLY_FILLED',
        );
      });

      it('fills the offer on the last post, Rabotka hires included', async () => {
        const { service, tx } = withOffer({}, { rabotka: 1, outside: 0 });

        await service.retain('p1', 'a1');

        expect(tx.jobOffer.update.mock.calls[0][0].data.status).toBe('FILLED');
      });

      it('refuses past the quantity', async () => {
        const { service, tx } = withOffer({}, { rabotka: 1, outside: 1 });

        await expect(service.retain('p1', 'a1')).rejects.toThrow('pourvus');
        expect(tx.externalApplication.update).not.toHaveBeenCalled();
      });

      it('has no last post when the offer sets no number', async () => {
        const { service, tx } = withOffer(
          { quantity: null },
          { rabotka: 4, outside: 7 },
        );

        await service.retain('p1', 'a1');

        expect(tx.externalApplication.update).toHaveBeenCalled();
        expect(tx.jobOffer.update.mock.calls[0][0].data.status).toBe(
          'PARTIALLY_FILLED',
        );
      });

      it('refuses on an offer that ended', async () => {
        const { service, tx } = withOffer(
          { status: 'EXPIRED' },
          { rabotka: 0, outside: 0 },
        );

        await expect(service.retain('p1', 'a1')).rejects.toThrow('ne recrute');
        expect(tx.externalApplication.update).not.toHaveBeenCalled();
      });
    });

    it('refuses those still waiting when the offer closes', async () => {
      const { prisma, service } = owned('PENDING');
      const outside = prisma.externalApplication as unknown as {
        findMany: jest.Mock;
        updateMany: jest.Mock;
      };
      outside.findMany = jest.fn().mockResolvedValue([
        {
          id: 'a1',
          email: 'awa@example.com',
          first_name: 'Awa',
          job_offer: {
            title: 'Comptable',
            employer: { business: { name: 'KAMOA' } },
          },
        },
      ]);
      outside.updateMany = jest.fn().mockResolvedValue({ count: 1 });

      await service.refuseWaiting({ jobOfferId: 'o1', employerId: 'p1' });

      expect(outside.updateMany.mock.calls[0][0].data.status).toBe('REFUSED');
      expect(outside.findMany.mock.calls[0][0].where.job_offer_id).toBe('o1');
    });
  });

  describe('apply', () => {
    const pdf = {
      buffer: Buffer.from('%PDF-1.7 a real enough start'),
      mimetype: 'application/pdf',
      originalname: 'cv.pdf',
      size: 26,
    } as Express.Multer.File;
    const dto = {
      firstName: ' Awa ',
      lastName: 'Ngoma',
      email: 'Awa@Example.com',
      phone: '+242061234567',
      consent: 'true',
    };
    const open = { ...offer, id: 'o1' };
    const answers = JSON.stringify([{ questionId: 'q1', value: 'no' }]);

    beforeEach(() => jest.clearAllMocks());

    it('keeps a wrong « éliminatoire » answer, flagged', async () => {
      const { prisma, service } = serviceWith(business, [], open);

      await service.apply('kamoa', 'RBT-AC5LF', pdf, { ...dto, answers });

      expect(
        prisma.externalApplication.create.mock.calls[0][0].data,
      ).toMatchObject({
        first_name: 'Awa',
        email: 'awa@example.com',
        knocked_out: true,
        cv_storage_key: 'cv-key',
      });
    });

    it('notes how the answers were typed only while the hints are on', async () => {
      const withText = {
        ...open,
        questions: [
          ...open.questions,
          {
            id: 'q2',
            kind: OfferQuestionKind.LONG_TEXT,
            label: 'Pourquoi vous ?',
            options: [],
            required: true,
            knockout: false,
            accepted: [],
            position: 1,
          },
        ],
      };
      const typed = JSON.stringify([
        { questionId: 'q1', value: 'yes' },
        {
          questionId: 'q2',
          value: 'Parce que',
          typing: { pasted: 99.6 },
        },
      ]);
      const on = serviceWith(business, [], withText, true);
      await on.service.apply('kamoa', 'RBT-AC5LF', pdf, {
        ...dto,
        answers: typed,
      });
      const { data } = on.prisma.externalApplication.create.mock.calls[0][0];
      expect(data.signals).toEqual({
        create: {
          typing: [{ label: 'Pourquoi vous ?', pasted: 100 }],
        },
      });
      // Never among the answers themselves.
      expect(JSON.stringify(data.answers)).not.toContain('typing');

      const off = serviceWith(business, [], withText);
      await off.service.apply('kamoa', 'RBT-AC5LF', pdf, {
        ...dto,
        answers: typed,
      });
      expect(
        off.prisma.externalApplication.create.mock.calls[0][0].data,
      ).not.toHaveProperty('signals');
    });

    it('stores a « Fichier » answer’s file once every answer is valid', async () => {
      const withFile = {
        ...open,
        questions: [
          ...open.questions,
          {
            id: 'q2',
            kind: OfferQuestionKind.FILE,
            label: 'Votre diplôme',
            options: [],
            required: true,
            knockout: false,
            accepted: [],
            position: 1,
          },
        ],
      };
      const { prisma, service } = serviceWith(business, [], withFile);
      const diploma = { ...pdf, originalname: 'diplome.pdf' };

      await service.apply(
        'kamoa',
        'RBT-AC5LF',
        pdf,
        {
          ...dto,
          answers: JSON.stringify([
            { questionId: 'q1', value: 'yes' },
            { questionId: 'q2', value: 'file:0' },
          ]),
        },
        [diploma],
      );

      expect(answerFiles.upload).toHaveBeenCalledWith(
        'o1',
        diploma,
        { attached: true },
        'FILE',
      );
      const stored = prisma.externalApplication.create.mock.calls[0][0].data
        .answers as { kind: string; value: string }[];
      expect(stored[1]).toMatchObject({
        kind: 'FILE',
        value: '11111111-1111-1111-1111-111111111111:diplome.pdf',
      });
    });

    it('stores no file when another answer is wrong', async () => {
      const { service } = serviceWith(business, [], open);
      await expect(
        service.apply(
          'kamoa',
          'RBT-AC5LF',
          pdf,
          {
            ...dto,
            answers: JSON.stringify([{ questionId: 'q1', value: 'maybe' }]),
          },
          [pdf],
        ),
      ).rejects.toThrow();
      expect(answerFiles.upload).not.toHaveBeenCalled();
    });

    it('keeps where the candidate came from', async () => {
      const { prisma, service } = serviceWith(business, [], open);

      await service.apply('kamoa', 'RBT-AC5LF', pdf, {
        ...dto,
        answers,
        source: 'jooble',
      });

      expect(
        prisma.externalApplication.create.mock.calls[0][0].data.source,
      ).toBe('jooble');
    });

    it('queues the CV for analysis as it arrives, and never fails the application for it', async () => {
      const { service } = serviceWith(business, [], open);
      queueAdd.mockRejectedValueOnce(new Error('redis down'));

      await expect(
        service.apply('kamoa', 'RBT-AC5LF', pdf, { ...dto, answers }),
      ).resolves.toMatchObject({ sent: true });

      expect(queueAdd).toHaveBeenCalledWith(
        'cv-analysis-queue',
        {
          kind: 'careers',
          applicationId: expect.any(String),
          offerId: 'o1',
          employerId: 'p1',
        },
        expect.objectContaining({
          jobId: expect.stringMatching(/^careers-/),
          removeOnComplete: true,
          removeOnFail: true,
        }),
      );
    });

    it('tells the business and the candidate', async () => {
      const { service } = serviceWith(business, [], open);

      await service.apply('kamoa', 'RBT-AC5LF', pdf, { ...dto, answers });
      for (let i = 0; i < 5; i++) {
        await new Promise((resolve) => setImmediate(resolve));
      }

      expect(emit).toHaveBeenCalled();
      // The candidate, then the team (the holder's address, not the
      // organisation's contact one).
      expect(sendMail.mock.calls.map(([mail]) => mail.to)).toEqual([
        'awa@example.com',
        'boss@kamoa.cg',
      ]);
    });

    it('lets someone apply again when only the offer had closed', async () => {
      const { service, prisma } = serviceWith(business, [], open);
      prisma.externalApplication.findFirst.mockResolvedValue({
        id: 'old',
        status: 'REFUSED',
        refusal_message: 'Cette offre est maintenant fermée.',
        cv_storage_key: 'old-key',
        cv_storage_bucket: null,
      });
      (prisma.externalApplication as unknown as { delete: jest.Mock }).delete =
        jest.fn().mockResolvedValue({});

      await service.apply('kamoa', 'RBT-AC5LF', pdf, { ...dto, answers });

      expect(prisma.externalApplication.create).toHaveBeenCalled();
      expect(storage.delete).toHaveBeenCalledWith('old-key', {
        bucket: undefined,
      });
    });

    it('keeps refusing someone the business turned down', async () => {
      const { service, prisma } = serviceWith(business, [], open);
      prisma.externalApplication.findFirst.mockResolvedValue({
        id: 'old',
        status: 'REFUSED',
        refusal_message: 'Profil trop junior',
      });

      await expect(
        service.apply('kamoa', 'RBT-AC5LF', pdf, { ...dto, answers }),
      ).rejects.toThrow('déjà postulé');
    });

    it('refuses a second application with the same email', async () => {
      const { prisma, service } = serviceWith(business, [], open);
      prisma.externalApplication.findFirst.mockResolvedValue({ id: 'a0' });

      await expect(
        service.apply('kamoa', 'RBT-AC5LF', pdf, { ...dto, answers }),
      ).rejects.toThrow('déjà postulé');
      expect(storage.upload).not.toHaveBeenCalled();
      expect(prisma.externalApplication.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { job_offer_id: 'o1', email: 'awa@example.com' },
        }),
      );
    });

    it('takes a phone without an e-mail, and sends the candidate nothing', async () => {
      const { prisma, service } = serviceWith(business, [], open);

      const result = await service.apply('kamoa', 'RBT-AC5LF', pdf, {
        ...dto,
        email: undefined,
        answers,
      });

      expect(result).toMatchObject({ sent: true });
      expect(result).toHaveProperty('statusUrl');
      expect(
        prisma.externalApplication.create.mock.calls[0][0].data,
      ).toMatchObject({ email: null, phone: '+242061234567' });
      await new Promise((r) => setImmediate(r));
      expect(sendMail.mock.calls.map(([mail]) => mail.to)).not.toContain(
        'awa@example.com',
      );
    });

    it('takes an e-mail without a phone', async () => {
      const { prisma, service } = serviceWith(business, [], open);

      await service.apply('kamoa', 'RBT-AC5LF', pdf, {
        ...dto,
        phone: undefined,
        answers,
      });

      expect(
        prisma.externalApplication.create.mock.calls[0][0].data,
      ).toMatchObject({ email: 'awa@example.com', phone: null });
    });

    it('needs a phone or an e-mail', async () => {
      const { service } = serviceWith(business, [], open);

      await expect(
        service.apply('kamoa', 'RBT-AC5LF', pdf, {
          ...dto,
          email: undefined,
          phone: undefined,
          answers,
        }),
      ).rejects.toThrow('téléphone ou une adresse e-mail');
      expect(storage.upload).not.toHaveBeenCalled();
    });

    it('refuses a second application from the same number when there is no e-mail', async () => {
      const { prisma, service } = serviceWith(business, [], open);
      prisma.externalApplication.findFirst.mockResolvedValue({ id: 'a0' });

      await expect(
        service.apply('kamoa', 'RBT-AC5LF', pdf, {
          ...dto,
          email: undefined,
          answers,
        }),
      ).rejects.toThrow('déjà postulé');
      expect(prisma.externalApplication.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { job_offer_id: 'o1', phone: '+242061234567' },
        }),
      );
    });

    it('takes a photo of a paper CV', async () => {
      const { prisma, service } = serviceWith(business, [], open);
      const photo = {
        ...pdf,
        buffer: Buffer.from([
          0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1,
        ]),
        mimetype: 'image/jpeg',
        originalname: 'cv.jpg',
      } as Express.Multer.File;

      await service.apply('kamoa', 'RBT-AC5LF', photo, { ...dto, answers });

      expect(
        prisma.externalApplication.create.mock.calls[0][0].data,
      ).toMatchObject({ cv_mime_type: 'image/jpeg' });
    });

    it('refuses a file that is not a PDF, a Word document or a photo', async () => {
      const { service } = serviceWith(business, [], open);

      await expect(
        service.apply(
          'kamoa',
          'RBT-AC5LF',
          { ...pdf, buffer: Buffer.from('not a cv at all') },
          { ...dto, answers },
        ),
      ).rejects.toThrow('PDF');
      expect(storage.upload).not.toHaveBeenCalled();
    });

    it('needs the CV', async () => {
      const { service } = serviceWith(business, [], open);

      await expect(
        service.apply('kamoa', 'RBT-AC5LF', undefined, dto),
      ).rejects.toThrow('CV');
    });

    it('drops what a bot sends, says it worked, and logs it without the address', async () => {
      const { prisma, service } = serviceWith(business, [], open);
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      await expect(
        service.apply('kamoa', 'RBT-AC5LF', pdf, {
          ...dto,
          email: 'Awa.Kone@Example.com',
          website: 'x',
        }),
      ).resolves.toEqual({ sent: true });
      expect(prisma.externalApplication.create).not.toHaveBeenCalled();
      const line = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(line).toContain('Careers honeypot filled on kamoa/RBT-AC5LF');
      expect(line).toContain('@example.com');
      expect(line).not.toMatch(/awa/i);
      warn.mockRestore();
    });

    it('answers 404 for a closed offer', async () => {
      const { service } = serviceWith(business);

      await expect(
        service.apply('kamoa', 'RBT-X', pdf, dto),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});

describe('sitemap', () => {
  it('lists only distributing businesses that have an open offer', async () => {
    const { prisma, service } = serviceWith(null);
    (prisma.business as unknown as { findMany: jest.Mock }).findMany = jest
      .fn()
      .mockResolvedValue([
        { public_slug: 'kamoa', profile_id: 'p1', updated_at: new Date() },
        { public_slug: 'idle', profile_id: 'p2', updated_at: new Date() },
      ]);
    prisma.jobOffer.findMany.mockResolvedValue([
      { reference: 'RBT-1', employer_id: 'p1', updated_at: new Date() },
    ]);

    const map = await service.sitemap();

    const where = (prisma.business as unknown as { findMany: jest.Mock })
      .findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      distribute_offers: true,
      verification_status: 'VERIFIED',
    });
    expect(map.companies.map((c) => c.slug)).toEqual(['kamoa']);
    expect(map.offers).toEqual([
      expect.objectContaining({ slug: 'kamoa', reference: 'RBT-1' }),
    ]);
  });
});

describe('reserved slugs', () => {
  it('never hands out a slug the API uses', async () => {
    const tx = { business: { findMany: jest.fn().mockResolvedValue([]) } };
    await expect(uniqueBusinessSlug(tx as never, 'Sitemap')).resolves.toBe(
      'sitemap-2',
    );
  });
});

describe('job board', () => {
  const card = (id: string) => ({
    ...offer,
    id,
    reference: `RBT-${id}`,
    cover_url: null,
    country_code: 'CM',
    currency: 'XAF',
    approved_at: null,
    category: { name: 'Finance', icon: null, slug: 'finance' },
    employer: {
      avatar_url: 'https://cdn/logo.png',
      business: { public_slug: 'kamoa', name: 'KAMOA' },
    },
  });

  const board = (rows: unknown[]) => {
    const made = serviceWith(null, rows);
    const jobOffer = made.prisma.jobOffer as unknown as {
      findMany: jest.Mock;
      groupBy: jest.Mock;
    };
    jobOffer.groupBy = jest
      .fn()
      .mockImplementation(({ by }: { by: string[] }) =>
        Promise.resolve(
          by[0] === 'city'
            ? [{ city: 'Douala', _count: { _all: 2 } }]
            : by[0] === 'employment_type'
              ? [{ employment_type: 'CDI', _count: { _all: 2 } }]
              : [{ category_id: 'c1', _count: { _all: 2 } }],
        ),
      );
    (made.prisma as unknown as { jobCategory: unknown }).jobCategory = {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'c1', slug: 'finance', name: 'Finance' }]),
    };
    return { ...made, jobOffer };
  };

  it('lists only open offers of verified, distributing businesses', async () => {
    const { service, jobOffer } = board([card('1')]);

    await service.jobBoard({ city: 'Douala' });

    const where = jobOffer.findMany.mock.calls[0][0].where;
    expect(where.AND[0]).toMatchObject({
      deleted_at: null,
      employer: {
        business: {
          public_slug: { not: null },
          deleted_at: null,
          verification_status: 'VERIFIED',
          distribute_offers: true,
        },
      },
    });
    expect(where.AND[1]).toEqual({
      city: { equals: 'Douala', mode: 'insensitive' },
    });
    // The facets count the whole board, not the filtered page.
    expect(jobOffer.groupBy.mock.calls[0][0].where).toBe(where.AND[0]);
  });

  it('shows each card with its company and pages on from the last one', async () => {
    const { service, jobOffer } = board([card('1'), card('2'), card('3')]);

    const page = await service.jobBoard({ limit: 2, cursor: 'c0' });

    expect(jobOffer.findMany.mock.calls[0][0]).toMatchObject({
      take: 3,
      cursor: { id: 'c0' },
      skip: 1,
    });
    expect(page.items.map((i) => i.reference)).toEqual(['RBT-1', 'RBT-2']);
    expect(page.items[0].company).toEqual({
      slug: 'kamoa',
      name: 'KAMOA',
      logoUrl: 'https://cdn/logo.png',
    });
    expect(page.items[0]).not.toHaveProperty('employer');
    expect(page.items[0].language).toBe('fr');
    expect(page.nextCursor).toBe('2');
    expect(page.facets).toEqual({
      cities: [{ value: 'Douala', count: 2 }],
      contracts: [{ value: 'CDI', count: 2 }],
      categories: [{ slug: 'finance', name: 'Finance', count: 2 }],
    });
  });
});
