import { ForbiddenException, Logger } from '@nestjs/common';
import { ProfileType } from '@prisma/client';
import { ContactedProfilesService } from '../../recommendation/contacted-profiles.service';
import { MobileRecommendationController } from '../mobile-recommendation.controller';
import { siblingProfileIds } from '../../person/person';

// The employer's own other account (people): none unless a test says so.
// Mocked at the module, since `profile.findMany` here serves the feed itself.
jest.mock('../../person/person', () => ({
  ...jest.requireActual('../../person/person'),
  siblingProfileIds: jest.fn().mockResolvedValue([]),
}));
const siblingsMock = siblingProfileIds as jest.MockedFunction<
  typeof siblingProfileIds
>;

type Req = { user: { profileId: string } };
const reqFor = (profileId: string): Req => ({ user: { profileId } });

/** Minimal row matching WORKER_SELECT. */
const workerRow = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  first_name: 'Awa',
  last_name: 'Menagere',
  avatar_url: null,
  reliability_score: 100,
  rating_avg: 4,
  rating_count: 2,
  description: 'Nettoyage',
  portfolio_slug: null,
  categories: [{ category: { name: 'Menage' } }],
  ...over,
});

/** $queryRaw answering the sector lookups and the search itself. */
function raw(
  sectors: { id: string }[],
  hits: { id: string; direct: boolean }[],
) {
  return jest.fn((strings: TemplateStringsArray) =>
    Promise.resolve(strings.join('').includes('WITH hits') ? sectors : hits),
  );
}

describe('MobileRecommendationController — worker-feed tiers', () => {
  let controller: MobileRecommendationController;
  let prisma: {
    profile: { findUnique: jest.Mock; findMany: jest.Mock };
    jobOffer: { findMany: jest.Mock };
    application: { groupBy: jest.Mock };
    contactRecord: { groupBy: jest.Mock };
    walletTransaction: { findMany: jest.Mock };
    paymentRequest: { findMany: jest.Mock };
  };
  let matching: { findMatchingWorkersForEmployerProfile: jest.Mock };
  let systemConfig: {
    getFees: jest.Mock;
    isSimilarityEnabled: jest.Mock;
    unverifiedCanWork: jest.Mock;
  };
  let interactionEvents: { record: jest.Mock; recordImpressions: jest.Mock };
  let rollout: { versionFor: jest.Mock };
  let engine: { recommendWorkersForEmployer: jest.Mock };

  const mockType = (type: ProfileType | null) =>
    prisma.profile.findUnique.mockResolvedValue(
      type ? { profile_type: type } : null,
    );

  // profile.findMany serves two distinct queries: the eligibility scan and
  // hydrate's lookup by id (`id: { in }`). Tests must not conflate them. Both
  // name `profile_type` now — hydrate enforces it too (#862) — so the id list
  // is what tells them apart.
  const isEligibilityQuery = (where: {
    profile_type?: unknown;
    id?: { in?: unknown };
  }) => where.profile_type !== undefined && where.id?.in === undefined;

  const eligibilityWheres = () =>
    prisma.profile.findMany.mock.calls
      .map((c) => c[0].where)
      .filter(isEligibilityQuery);

  /** `where` of the last eligible-worker scan. */
  const lastProfileWhere = () => eligibilityWheres().at(-1);

  /**
   * Route the two queries independently: `eligible` receives the scan's `where`
   * and returns id rows; `hydrated` is what hydrate resolves them to.
   */
  const mockProfileQueries = (opts: {
    eligible?: (where: {
      categories?: unknown;
      id?: unknown;
    }) => { id: string }[];
    hydrated?: ReturnType<typeof workerRow>[];
  }) => {
    prisma.profile.findMany.mockImplementation((args: { where: never }) =>
      Promise.resolve(
        isEligibilityQuery(args.where)
          ? (opts.eligible?.(args.where) ?? [])
          : (opts.hydrated ?? []),
      ),
    );
  };

  beforeEach(() => {
    prisma = {
      profile: {
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
      },
      jobOffer: { findMany: jest.fn().mockResolvedValue([]) },
      application: { groupBy: jest.fn().mockResolvedValue([]) },
      contactRecord: { groupBy: jest.fn().mockResolvedValue([]) },
      walletTransaction: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    // Similarity off by default — the common production case.
    matching = {
      findMatchingWorkersForEmployerProfile: jest.fn().mockResolvedValue([]),
    };
    systemConfig = {
      getFees: jest.fn().mockResolvedValue({ reliabilityScoreMin: 50 }),
      // Off here, so the tier tests below see one query per tier; the
      // « unverified profiles may work » block turns it on.
      unverifiedCanWork: jest.fn().mockResolvedValue(false),
      // On by default so the tier-1 tests below actually reach a ranker. The
      // controller now short-circuits to `engine: 'disabled'` when this is
      // false, which is the prod case the `engine reporting` block covers.
      isSimilarityEnabled: jest.fn().mockResolvedValue(true),
    };

    interactionEvents = {
      record: jest.fn().mockResolvedValue(undefined),
      recordImpressions: jest.fn().mockResolvedValue(0),
    };
    // Legacy by default — the v2 ranker is behind a rollout flag.
    rollout = { versionFor: jest.fn().mockResolvedValue('legacy') };
    engine = { recommendWorkersForEmployer: jest.fn().mockResolvedValue([]) };

    controller = new MobileRecommendationController(
      prisma as never,
      matching as never,
      systemConfig as never,
      {} as never,
      {} as never,
      interactionEvents as never,
      rollout as never,
      engine as never,
      // Returns a slug so workerDetail() does not try to mint one; the
      // mint-on-demand path has its own test below.
      {
        ensurePortfolioSlug: jest.fn().mockResolvedValue('awa-a1b2c3'),
      } as never,
      { notifyProfileView: jest.fn().mockResolvedValue(undefined) } as never,
    );
  });

  it('403s for a WORKER', async () => {
    mockType(ProfileType.WORKER);
    await expect(controller.workerFeed(reqFor('w1') as never)).rejects.toThrow(
      ForbiddenException,
    );
    expect(
      matching.findMatchingWorkersForEmployerProfile,
    ).not.toHaveBeenCalled();
  });

  describe('tier 1 — semantic recommendations', () => {
    it('returns matched workers and carries the AI score', async () => {
      mockType(ProfileType.EMPLOYER);
      matching.findMatchingWorkersForEmployerProfile.mockResolvedValue([
        { id: 'w-9', score: 0.69 },
      ]);
      prisma.profile.findMany.mockResolvedValue([workerRow('w-9')]);

      const result = await controller.workerFeed(reqFor('e1') as never);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('w-9');
      expect(result[0].score).toBe(0.69);
      // Never reached the domain fallback.
      expect(prisma.jobOffer.findMany).not.toHaveBeenCalled();
    });

    it('excludes already-contacted workers', async () => {
      mockType(ProfileType.EMPLOYER);
      prisma.walletTransaction.findMany.mockResolvedValue([
        { reference_id: 'w-contacted' },
      ]);
      matching.findMatchingWorkersForEmployerProfile.mockResolvedValue([
        { id: 'w-contacted', score: 0.9 },
        { id: 'w-fresh', score: 0.8 },
      ]);
      prisma.profile.findMany.mockResolvedValue([workerRow('w-fresh')]);

      const result = await controller.workerFeed(reqFor('e1') as never);

      expect(result.map((w) => w.id)).toEqual(['w-fresh']);
    });

    it("never suggests the employer's own worker account", async () => {
      mockType(ProfileType.EMPLOYER);
      // The same person's worker profile (people).
      siblingsMock.mockResolvedValueOnce(['own-worker']);
      rollout.versionFor.mockResolvedValue('v2');
      engine.recommendWorkersForEmployer.mockResolvedValue([]);
      mockProfileQueries({ eligible: () => [] });

      await controller.workerFeed(reqFor('e1') as never);

      expect(siblingsMock).toHaveBeenCalledWith(prisma, 'e1');
      const [, , opts] = engine.recommendWorkersForEmployer.mock.calls[0];
      expect([...opts.exclude]).toEqual(['own-worker']);
      // The SQL fallback tiers keep it out as well.
      expect(lastProfileWhere().id).toEqual({ notIn: ['own-worker'] });
    });
  });

  /**
   * The prod incident this guards: every card came back `score: 0` because
   * `matching.use_embeddings` was off, so the ranker never ran and the SQL
   * fallback answered. From the response alone that is indistinguishable from a
   * ranker that ran and scored everyone 0 — the log line is the only thing that
   * separates them, so it is asserted rather than left to inspection.
   */
  describe('diagnostic reporting', () => {
    const logged = () =>
      (
        Logger.prototype.log as unknown as jest.Mock
      ).mock.calls.flat() as string[];

    beforeEach(() => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    });

    afterEach(() => {
      (Logger.prototype.log as unknown as jest.Mock).mockRestore();
    });

    it('reports engine=disabled and never consults a ranker when embeddings are off', async () => {
      mockType(ProfileType.EMPLOYER);
      systemConfig.isSimilarityEnabled.mockResolvedValue(false);
      mockProfileQueries({
        eligible: () => [{ id: 'w-1' }],
        hydrated: [workerRow('w-1')],
      });

      const result = await controller.workerFeed(reqFor('e1') as never);

      expect(
        matching.findMatchingWorkersForEmployerProfile,
      ).not.toHaveBeenCalled();
      expect(engine.recommendWorkersForEmployer).not.toHaveBeenCalled();
      // The exact prod signature: fallback tier, zeroed score, no ranker.
      expect(result[0].score).toBe(0);
      expect(logged().join(' ')).toContain('engine=disabled tier=any_eligible');
    });

    it('reports engine=legacy tier=ranked when the legacy ranker answers', async () => {
      mockType(ProfileType.EMPLOYER);
      matching.findMatchingWorkersForEmployerProfile.mockResolvedValue([
        { id: 'w-9', score: 0.48 },
      ]);
      prisma.profile.findMany.mockResolvedValue([workerRow('w-9')]);

      await controller.workerFeed(reqFor('e1') as never);

      const line = logged().join(' ');
      expect(line).toContain('engine=legacy tier=ranked');
      expect(line).toContain('topScore=0.4800');
    });

    it('reports engine=v2 when the rollout puts this employer on v2', async () => {
      mockType(ProfileType.EMPLOYER);
      rollout.versionFor.mockResolvedValue('v2');
      engine.recommendWorkersForEmployer.mockResolvedValue([
        { id: 'w-9', score: 0.62 },
      ]);
      prisma.profile.findMany.mockResolvedValue([workerRow('w-9')]);

      await controller.workerFeed(reqFor('e1') as never);

      expect(logged().join(' ')).toContain('engine=v2 tier=ranked');
    });

    it('keeps the engine label when the ranker ran but the fallback answered', async () => {
      mockType(ProfileType.EMPLOYER);
      // Ranker consulted, matched nothing — distinct from never running.
      matching.findMatchingWorkersForEmployerProfile.mockResolvedValue([]);
      prisma.jobOffer.findMany.mockResolvedValue([{ category_id: 'c1' }]);
      mockProfileQueries({
        eligible: () => [{ id: 'w-1' }],
        hydrated: [workerRow('w-1')],
      });

      await controller.workerFeed(reqFor('e1') as never);

      expect(logged().join(' ')).toContain('engine=legacy tier=in_domain');
    });
  });

  describe('tier 2 — the employer’s own domains', () => {
    it('falls through to offer categories when nothing is matched', async () => {
      mockType(ProfileType.EMPLOYER);
      prisma.jobOffer.findMany.mockResolvedValue([
        { category_id: 'c1' },
        { category_id: 'c2' },
      ]);
      mockProfileQueries({
        eligible: () => [{ id: 'w-1' }],
        hydrated: [workerRow('w-1')],
      });

      const result = await controller.workerFeed(reqFor('e1') as never);

      expect(lastProfileWhere()).toMatchObject({
        profile_type: ProfileType.WORKER,
        status: 'ACTIVE',
        verification_status: 'VERIFIED',
        deleted_at: null,
        reliability_score: { gte: 50 },
        categories: { some: { category_id: { in: ['c1', 'c2'] } } },
      });
      expect(result.map((w) => w.id)).toEqual(['w-1']);
      // No AI score in this tier — the card hides the badge at 0.
      expect(result[0].score).toBe(0);
    });

    it('ignores offers with no category', async () => {
      mockType(ProfileType.EMPLOYER);
      prisma.jobOffer.findMany.mockResolvedValue([
        { category_id: 'c1' },
        { category_id: null },
      ]);
      await controller.workerFeed(reqFor('e1') as never);
      // The domain scan is the first eligibility query (it finds nobody here, so
      // a second, unfiltered one follows).
      expect(eligibilityWheres()[0].categories).toEqual({
        some: { category_id: { in: ['c1'] } },
      });
    });

    // The feed used to hide anyone this employer had already paid to reach.
    // That took the best-matched workers out of it permanently and made hiring
    // the same person twice harder than hiring them once — while an unlock is a
    // fresh payment every time, so there is nothing to protect them from. The
    // repeats are recorded in `contact_records`; the feed just ranks.
    it('still lists workers this employer has already paid to contact', async () => {
      mockType(ProfileType.EMPLOYER);
      prisma.paymentRequest.findMany.mockResolvedValue([
        { recommendation_worker_id: 'w-contacted' },
      ]);
      prisma.jobOffer.findMany.mockResolvedValue([{ category_id: 'c1' }]);

      await controller.workerFeed(reqFor('e1') as never);

      expect(lastProfileWhere().id).toBeUndefined();
    });
  });

  describe('tier 3 — any eligible worker', () => {
    it('drops the category filter when the employer has no offers', async () => {
      mockType(ProfileType.EMPLOYER);
      prisma.jobOffer.findMany.mockResolvedValue([]);

      await controller.workerFeed(reqFor('e1') as never);

      expect(lastProfileWhere().categories).toBeUndefined();
      expect(lastProfileWhere()).toMatchObject({ status: 'ACTIVE' });
    });

    it('drops the category filter when the domain tier finds nobody', async () => {
      mockType(ProfileType.EMPLOYER);
      prisma.jobOffer.findMany.mockResolvedValue([{ category_id: 'c1' }]);
      // Nobody in the employer's domains; somebody once the filter is dropped.
      mockProfileQueries({
        eligible: (where) => (where.categories ? [] : [{ id: 'w-any' }]),
        hydrated: [workerRow('w-any')],
      });

      const result = await controller.workerFeed(reqFor('e1') as never);

      expect(eligibilityWheres()).toHaveLength(2);
      expect(lastProfileWhere().categories).toBeUndefined();
      expect(result.map((w) => w.id)).toEqual(['w-any']);
    });

    it('survives the matcher resolving undefined', async () => {
      mockType(ProfileType.EMPLOYER);
      matching.findMatchingWorkersForEmployerProfile.mockResolvedValue(
        undefined,
      );
      mockProfileQueries({
        eligible: () => [{ id: 'w-any' }],
        hydrated: [workerRow('w-any')],
      });

      const result = await controller.workerFeed(reqFor('e1') as never);
      expect(result.map((w) => w.id)).toEqual(['w-any']);
    });
  });

  describe('country scope', () => {
    /** An employer (or business) in Congo-Brazzaville. */
    const inCongo = () =>
      prisma.profile.findUnique.mockResolvedValue({
        profile_type: ProfileType.EMPLOYER,
        country_code: 'CG',
        business: { country_code: 'CG' },
      });
    const CONGO_OR_UNKNOWN = {
      OR: [{ country_code: { in: ['CG'] } }, { country_code: null }],
    };
    const hydrateWheres = () =>
      prisma.profile.findMany.mock.calls
        .map((c: any[]) => c[0].where)
        .filter((w: any) => w.id?.in !== undefined);

    it('a CG business is suggested CG workers only, on the fallback tiers too', async () => {
      inCongo();
      systemConfig.isSimilarityEnabled.mockResolvedValue(false);
      mockProfileQueries({ eligible: () => [], hydrated: [] });

      await controller.workerFeed(reqFor('e1') as never);

      const wheres = eligibilityWheres();
      expect(wheres.length).toBeGreaterThan(0);
      for (const where of wheres) {
        expect(where).toMatchObject(CONGO_OR_UNKNOWN);
      }
    });

    it('drops a ranked worker of another country, whatever the index said', async () => {
      inCongo();
      matching.findMatchingWorkersForEmployerProfile.mockResolvedValue([
        { id: 'w-cd', score: 0.9 },
      ]);
      mockProfileQueries({ hydrated: [] });

      await controller.workerFeed(reqFor('e1') as never);

      expect(hydrateWheres()[0]).toMatchObject(CONGO_OR_UNKNOWN);
    });

    it('searches the CG business’s own country by default', async () => {
      inCongo();
      // Nobody to list: the count still carries the search's `where`.
      prisma.profile.count = jest.fn().mockResolvedValue(0);

      const result = await controller.workerSearch(reqFor('e1') as never);

      expect(
        prisma.profile.count.mock.calls.at(-1)[0].where.AND,
      ).toContainEqual(CONGO_OR_UNKNOWN);
      expect(result.countries).toEqual(['CG']);
    });

    it('searches other countries only when asked to', async () => {
      inCongo();
      // Nobody to list: the count still carries the search's `where`.
      prisma.profile.count = jest.fn().mockResolvedValue(0);
      const search = (countries?: string, allCountries?: string) =>
        controller.workerSearch(
          reqFor('e1') as never,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          countries,
          allCountries,
        );

      const cd = await search('cd');
      expect(
        prisma.profile.count.mock.calls.at(-1)[0].where.AND,
      ).toContainEqual({
        OR: [{ country_code: { in: ['CD'] } }, { country_code: null }],
      });
      expect(cd.countries).toEqual(['CD']);

      const all = await search(undefined, 'true');
      expect(
        prisma.profile.count.mock.calls.at(-1)[0].where.AND,
      ).toBeUndefined();
      expect(all.countries).toBeNull();
    });

    it('refuses a malformed country filter', async () => {
      inCongo();
      await expect(
        controller.workerSearch(
          reqFor('e1') as never,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          'Congo',
        ),
      ).rejects.toThrow('Code pays invalide');
    });

    it('does not scope an employer with no country', async () => {
      mockType(ProfileType.EMPLOYER);
      prisma.profile.count = jest.fn().mockResolvedValue(0);
      const result = await controller.workerSearch(reqFor('e1') as never);
      expect(result.countries).toBeNull();
    });
  });

  describe('worker-search', () => {
    const searchWhere = () =>
      prisma.profile.findMany.mock.calls.at(-1)?.[0].where;

    it('lists the workers who say it, then their trade, keeping the city filter', async () => {
      mockType(ProfileType.EMPLOYER);
      prisma.profile.count = jest.fn().mockResolvedValue(1);
      prisma.$queryRaw = raw(
        [{ id: 'cat-plomberie' }],
        [
          { id: 'w-sector', direct: false },
          { id: 'w1', direct: true },
        ],
      );

      await controller.workerSearch(
        reqFor('e1') as never,
        'Mabialla plombir',
        undefined,
        undefined,
        undefined,
        'Brazzaville',
      );

      // The workers who say it, then the rest of their trade.
      const wheres = prisma.profile.findMany.mock.calls.map(
        (c: any[]) => c[0].where,
      );
      expect(wheres[0].id).toEqual({ in: ['w1'] });
      expect(wheres[1].id).toEqual({ in: ['w-sector'] });
      expect(wheres[0].AND).toHaveLength(1);
      const values = JSON.stringify(
        prisma.$queryRaw.mock.calls.at(-1).slice(1),
      );
      expect(values).toContain('cat-plomberie');
      expect(values).toContain('mabialla');
      expect(values).toContain('strict_word_similarity');
      expect(values).toContain('trades.names');
    });

    it('runs no search query for a blank text', async () => {
      mockType(ProfileType.EMPLOYER);
      prisma.profile.count = jest.fn().mockResolvedValue(0);
      await controller.workerSearch(reqFor('e1') as never, '   ');
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      const where = prisma.profile.count.mock.calls.at(-1)[0].where;
      expect(where.id).toBeUndefined();
      expect(where.NOT).toBeUndefined();
    });

    it("never lists the employer's own worker account", async () => {
      mockType(ProfileType.EMPLOYER);
      // The same person's worker profile (people).
      siblingsMock.mockResolvedValueOnce(['own-worker']);
      prisma.profile.count = jest.fn().mockResolvedValue(1);
      prisma.$queryRaw = raw([], [{ id: 'own-worker', direct: true }]);

      await controller.workerSearch(reqFor('e1') as never, 'Mabialla');

      // Kept through the search's id narrowing, count included.
      expect(searchWhere()).toMatchObject({
        id: { in: ['own-worker'] },
        NOT: { id: { in: ['own-worker'] } },
      });
      expect(prisma.profile.count.mock.calls[0][0].where.NOT).toEqual({
        id: { in: ['own-worker'] },
      });
    });
  });

  describe('worker-search on Typesense', () => {
    let ranked: { search: jest.Mock; exactIds: jest.Mock };
    let typesense: MobileRecommendationController;

    beforeEach(() => {
      ranked = { search: jest.fn(), exactIds: jest.fn() };
      typesense = new MobileRecommendationController(
        prisma as never,
        matching as never,
        systemConfig as never,
        {} as never,
        {} as never,
        interactionEvents as never,
        rollout as never,
        engine as never,
        { ensurePortfolioSlug: jest.fn().mockResolvedValue('s') } as never,
        { notifyProfileView: jest.fn() } as never,
        undefined,
        ranked as never,
      );
      mockType(ProfileType.EMPLOYER);
    });

    /** `findMany` answering the id checks (`select: { id }`) and the cards. */
    const profiles = (allowed: string[]) =>
      prisma.profile.findMany.mockImplementation(
        (args: { where: { id?: { in?: string[] } }; select: object }) => {
          const ids = (args.where.id?.in ?? []).filter((id) =>
            allowed.includes(id),
          );
          return Promise.resolve(
            Object.keys(args.select).length === 1
              ? ids.map((id) => ({ id }))
              : ids.map((id) => workerRow(id)),
          );
        },
      );

    it('keeps its order, through the same filters, every word first', async () => {
      ranked.search.mockResolvedValue([
        { id: 'w-exact', match: 'exact' },
        { id: 'w-hidden', match: 'exact' },
        { id: 'w-close', match: 'close' },
      ]);
      profiles(['w-close', 'w-exact']);

      const out = await typesense.workerSearch(
        reqFor('e1') as never,
        'developpeur frontend',
      );

      expect(ranked.search).toHaveBeenCalledWith('developpeur frontend', null);
      expect(out.items.map((i) => [i.id, i.match])).toEqual([
        ['w-exact', 'exact'],
        ['w-close', 'close'],
      ]);
      expect(out.total).toBe(2);
      expect(out.closeOnly).toBe(false);
      expect(out.widen).toBeNull();
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      // The filters are the Postgres search's own: a live, verified worker.
      expect(prisma.profile.findMany.mock.calls[0][0].where).toMatchObject({
        profile_type: ProfileType.WORKER,
        status: 'ACTIVE',
        verification_status: 'VERIFIED',
        id: { in: ['w-exact', 'w-hidden', 'w-close'] },
      });
    });

    it('pages across the ranked ids', async () => {
      ranked.search.mockResolvedValue(
        ['a', 'b', 'c'].map((id) => ({ id, match: 'exact' })),
      );
      profiles(['a', 'b', 'c']);
      const out = await typesense.workerSearch(
        reqFor('e1') as never,
        'plombier',
        undefined,
        undefined,
        undefined,
        undefined,
        '1',
        '2',
      );
      expect(out.items.map((i) => i.id)).toEqual(['c']);
      expect(out.total).toBe(3);
    });

    it('offers to widen when nothing has every word', async () => {
      ranked.search.mockResolvedValue([{ id: 'w-close', match: 'close' }]);
      ranked.exactIds.mockResolvedValue([['w-dev'], [], ['w-abroad']]);
      profiles(['w-close', 'w-dev', 'w-abroad']);

      const out = await typesense.workerSearch(
        reqFor('e1') as never,
        'developpeur frontend',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        'CD',
      );

      expect(out.closeOnly).toBe(true);
      expect(ranked.exactIds).toHaveBeenCalledWith([
        { q: 'developpeur', scope: ['CD'] },
        { q: 'frontend', scope: ['CD'] },
        { q: 'developpeur frontend', scope: ['CD'], outside: true },
      ]);
      expect(out.widen).toEqual({
        otherCountries: 1,
        words: [{ q: 'developpeur', count: 1 }],
      });
    });

    it('falls back to the Postgres search when Typesense cannot answer', async () => {
      ranked.search.mockResolvedValue(null);
      prisma.profile.count = jest.fn().mockResolvedValue(0);
      prisma.$queryRaw = raw([], []);
      const out = await typesense.workerSearch(
        reqFor('e1') as never,
        'plombier',
      );
      expect(prisma.$queryRaw).toHaveBeenCalled();
      expect(out).not.toHaveProperty('closeOnly');
    });
  });

  // Phase 3: unverified profiles may work (`profiles.unverified_can_work`).
  describe('unverified profiles may work', () => {
    beforeEach(() => systemConfig.unverifiedCanWork.mockResolvedValue(true));

    it('suggests unverified workers too, the verified ones first', async () => {
      mockType(ProfileType.EMPLOYER);
      mockProfileQueries({
        eligible: (where: { verification_status?: unknown }) =>
          where.verification_status === 'VERIFIED'
            ? [{ id: 'w-ok' }]
            : [{ id: 'w-new' }],
        // Hydrated in another order: the badge still ranks first.
        hydrated: [
          workerRow('w-new', { verification_status: 'PENDING' }),
          workerRow('w-ok', { verification_status: 'VERIFIED' }),
        ],
      });

      const result = await controller.workerFeed(reqFor('e1') as never);

      expect(eligibilityWheres().map((w) => w.verification_status)).toEqual([
        'VERIFIED',
        { not: 'VERIFIED' },
      ]);
      expect(result.map((w) => [w.id, w.isVerified])).toEqual([
        ['w-ok', true],
        ['w-new', false],
      ]);
    });

    it('searches unverified workers too, the verified ones first', async () => {
      mockType(ProfileType.EMPLOYER);
      prisma.profile.count = jest.fn().mockResolvedValue(1);
      prisma.$queryRaw = raw([], [{ id: 'w1', direct: true }]);

      await controller.workerSearch(reqFor('e1') as never, 'Mabialla');

      const wheres = prisma.profile.findMany.mock.calls.map(
        (c: any[]) => c[0].where,
      );
      expect(wheres.map((w) => w.verification_status)).toEqual([
        'VERIFIED',
        { not: 'VERIFIED' },
      ]);
      expect(wheres[0].id).toEqual({ in: ['w1'] });
      // The search query no longer asks for the badge.
      expect(JSON.stringify(prisma.$queryRaw.mock.calls.at(-1))).not.toContain(
        "verification_status = 'VERIFIED'",
      );
    });

    it('keeps unverified workers out once the switch is off', async () => {
      systemConfig.unverifiedCanWork.mockResolvedValue(false);
      mockType(ProfileType.EMPLOYER);
      prisma.profile.count = jest.fn().mockResolvedValue(0);

      await controller.workerSearch(reqFor('e1') as never);

      const wheres = prisma.profile.count.mock.calls.map(
        (c: any[]) => c[0].where,
      );
      expect(wheres).toHaveLength(1);
      expect(wheres[0].verification_status).toBe('VERIFIED');
    });
  });
});
