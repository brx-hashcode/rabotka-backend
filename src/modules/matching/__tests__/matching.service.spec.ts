import { MatchingService } from '../matching.service';
import { fitFactor } from '../../recommendation-engine/scoring';
import { INDEX_SCHEMA_VERSION } from '../../qdrant/qdrant.config';
import { jobCategories } from '../job-categories';
import { siblingProfileIds } from '../../person/person';

// The person's own other account (people): none unless a test says so. Mocked
// at the module, since `profile.findMany` here already answers the re-rank.
jest.mock('../../person/person', () => ({
  ...jest.requireActual('../../person/person'),
  siblingProfileIds: jest.fn(),
}));
const siblingsMock = siblingProfileIds as jest.MockedFunction<
  typeof siblingProfileIds
>;

// The offer's trades: its own category, else whatever the test says its title
// names (`guessed`).
let guessed: string[] = [];
jest.mock('../job-categories', () => ({ jobCategories: jest.fn() }));
const jobCategoriesMock = jobCategories as jest.MockedFunction<
  typeof jobCategories
>;

function makePrisma() {
  return {
    profile: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    application: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
    jobOffer: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    },
    assignment: { groupBy: jest.fn().mockResolvedValue([]) },
    jobCategory: { findMany: jest.fn().mockResolvedValue([]) },
  };
}

function makeQdrant() {
  return {
    ensureCollection: jest.fn().mockResolvedValue(undefined),
    ensureDenseCollection: jest.fn().mockResolvedValue(undefined),
    upsertHybrid: jest.fn().mockResolvedValue(undefined),
    upsertDense: jest.fn().mockResolvedValue(undefined),
    searchHybrid: jest.fn().mockResolvedValue([]),
    searchHybridWithFilter: jest.fn().mockResolvedValue([]),
    // No vector for the asker by default: re-ranking then has no similarity
    // evidence and must not invent any.
    similarityToPoint: jest.fn().mockResolvedValue(new Map()),
    recommendDense: jest.fn().mockResolvedValue([]),
    listPointIds: jest.fn().mockResolvedValue([]),
    deletePoints: jest.fn().mockResolvedValue(undefined),
  };
}

function makeSystemConfig(enabled = true) {
  return {
    isSimilarityEnabled: jest.fn().mockResolvedValue(enabled),
    getMatchingReliabilityThreshold: jest.fn().mockResolvedValue(50),
    getRecommendationContactFee: jest.fn().mockResolvedValue(100),
    // Must be stubbed: without it every search method throws inside its try and
    // returns [] via the catch, so assertions silently exercise the error path.
    getRecommendationMinScore: jest.fn().mockResolvedValue(0.3),
    // Null = "embeddings were never toggled", which keeps `reindexPending` on
    // its original null-stamp-only query. Tests that care override it.
    getEmbeddingsEnabledAt: jest.fn().mockResolvedValue(null),
    // Current by default, so geo filters are live and the reindex scan stays on
    // its narrow query. Tests that exercise the migration override it.
    getIndexSchemaVersion: jest.fn().mockResolvedValue(INDEX_SCHEMA_VERSION),
    setIndexSchemaVersion: jest.fn().mockResolvedValue(undefined),
  };
}

describe('MatchingService', () => {
  let service: MatchingService;
  let prisma: ReturnType<typeof makePrisma>;
  let qdrant: ReturnType<typeof makeQdrant>;
  let systemConfig: ReturnType<typeof makeSystemConfig>;

  beforeEach(() => {
    jest.clearAllMocks();
    guessed = [];
    jobCategoriesMock.mockImplementation((_prisma, offer) =>
      Promise.resolve(offer.category_id ? [offer.category_id] : guessed),
    );
    siblingsMock.mockResolvedValue([]);
    prisma = makePrisma();
    qdrant = makeQdrant();
    systemConfig = makeSystemConfig(true);
    service = new MatchingService(
      prisma as any,
      qdrant as any,
      systemConfig as any,
    );
  });

  describe('when similarity is disabled', () => {
    beforeEach(() => {
      systemConfig.isSimilarityEnabled.mockResolvedValue(false);
    });

    it('indexWorkerProfile returns early', async () => {
      await service.indexWorkerProfile('profile-1');
      expect(prisma.profile.findUnique).not.toHaveBeenCalled();
    });

    it('indexJobOffer returns early', async () => {
      await service.indexJobOffer('jo-1');
      expect(prisma.jobOffer.findUnique).not.toHaveBeenCalled();
    });

    it('indexEmployerProfile returns early', async () => {
      await service.indexEmployerProfile('emp-1');
      expect(prisma.profile.findUnique).not.toHaveBeenCalled();
    });

    it('findMatchingWorkersForJob returns empty array', async () => {
      const result = await service.findMatchingWorkersForJob('jo-1');
      expect(result).toEqual([]);
    });

    it('findMatchingJobsForWorker returns empty array', async () => {
      const result = await service.findMatchingJobsForWorker('worker-1');
      expect(result).toEqual([]);
    });

    it('findMatchingWorkersForEmployer returns empty array', async () => {
      const result = await service.findMatchingWorkersForEmployer('emp-1');
      expect(result).toEqual([]);
    });

    it('findMatchingWorkersForEmployerProfile returns empty array', async () => {
      const result = await service.findMatchingWorkersForEmployerProfile(
        'emp-1',
        10,
      );
      expect(result).toEqual([]);
    });

    it('reindexPending returns early', async () => {
      await service.reindexPending();
      expect(prisma.jobOffer.findMany).not.toHaveBeenCalled();
    });
  });

  describe('indexWorkerProfile() - enabled', () => {
    it('returns early when profile not found', async () => {
      prisma.profile.findUnique.mockResolvedValue(null);
      await service.indexWorkerProfile('missing');
      expect(qdrant.upsertHybrid).not.toHaveBeenCalled();
    });

    it('returns early when profile is not WORKER', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'emp-1',
        first_name: 'Jean',
        last_name: 'Patron',
        description: null,
        address: null,
        profile_type: 'EMPLOYER',
        reliability_score: 90,
        categories: [],
        applications: [],
      });
      await service.indexWorkerProfile('emp-1');
      expect(qdrant.upsertHybrid).not.toHaveBeenCalled();
    });

    it('indexes worker profile when found', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'worker-1',
        first_name: 'Alice',
        last_name: 'Dupont',
        description: 'Expert plombier',
        address: 'Brazzaville',
        profile_type: 'WORKER',
        reliability_score: 90,
        categories: [
          {
            category_id: 'cat-1',
            category: { name: 'Plomberie', description: 'Desc' },
          },
        ],
        applications: [
          { job_offer: { title: 'Job', category: { name: 'Plomberie' } } },
        ],
      });
      prisma.application.count.mockResolvedValue(5);
      await service.indexWorkerProfile('worker-1');
      expect(qdrant.upsertHybrid).toHaveBeenCalled();
      expect(prisma.profile.update).toHaveBeenCalled();
    });

    it('handles qdrant error gracefully', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'worker-1',
        first_name: 'Alice',
        last_name: 'Dupont',
        description: null,
        address: null,
        profile_type: 'WORKER',
        reliability_score: 80,
        categories: [],
        applications: [],
      });
      prisma.application.count.mockResolvedValue(0);
      qdrant.upsertHybrid.mockRejectedValueOnce(new Error('qdrant error'));
      await service.indexWorkerProfile('worker-1'); // should not throw
    });
  });

  /**
   * Geo has to reach the INDEX, not just the score. Proximity is already a
   * scoring term, but a score cannot rescue a candidate retrieval never
   * returned — and on the notification path a candidate that does survive
   * costs a paid WhatsApp template.
   */
  describe('geo payload', () => {
    const payloadOf = () => qdrant.upsertHybrid.mock.calls[0][3];

    it('writes normalized countryCode and city for a worker', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'worker-1',
        first_name: 'Alice',
        last_name: 'Dupont',
        description: null,
        address: 'Poto-Poto',
        country_code: 'cg',
        city: 'Brazzaville',
        profile_type: 'WORKER',
        reliability_score: 90,
        categories: [],
        applications: [],
      });

      await service.indexWorkerProfile('worker-1');

      // Qdrant `match` is exact, so casing has to be settled at write time.
      expect(payloadOf()).toMatchObject({
        countryCode: 'CG',
        city: 'brazzaville',
      });
    });

    /**
     * Empty string, never omitted: Qdrant cannot match "field is null", and a
     * `must` clause on an absent key drops the point. Omitting would make every
     * ungeocoded worker invisible the moment any geo filter is applied.
     */
    it('writes empty strings rather than omitting when geo is unknown', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'worker-1',
        first_name: 'Alice',
        last_name: 'Dupont',
        description: null,
        address: null,
        country_code: null,
        city: null,
        profile_type: 'WORKER',
        reliability_score: 90,
        categories: [],
        applications: [],
      });

      await service.indexWorkerProfile('worker-1');

      const payload = payloadOf();
      expect(payload).toHaveProperty('countryCode', '');
      expect(payload).toHaveProperty('city', '');
    });

    it('falls back to the employer’s place for an offer with none of its own', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-1',
        title: 'Plombier',
        description: null,
        address: null,
        country_code: null,
        city: null,
        employer_id: 'emp-1',
        employer: { country_code: 'CG', city: 'Brazzaville' },
        category_id: 'cat-1',
        amount: null,
        payment_flow: 'DIRECT',
        quantity: 1,
        note: null,
        status: 'ACTIVE',
        created_at: new Date(),
        category: { name: 'Plomberie', description: null },
      });

      await service.indexJobOffer('jo-1');

      expect(payloadOf()).toMatchObject({
        countryCode: 'CG',
        city: 'brazzaville',
      });
    });
  });

  describe('country filter on the notification fan-out', () => {
    const job = (over: Record<string, unknown> = {}) => ({
      id: 'jo-1',
      title: 'Plombier',
      description: null,
      address: null,
      country_code: 'CG',
      city: 'Brazzaville',
      category_id: 'cat-1',
      category: { name: 'Plomberie', description: null },
      employer: { country_code: 'CG', city: 'Brazzaville' },
      ...over,
    });

    const filterOf = () => qdrant.searchHybridWithFilter.mock.calls[0][2];

    it('restricts retrieval to the offer’s country', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue(job());

      await service.findMatchingWorkersForJob('jo-1');

      // Ungeocoded workers ride along: unknown is not "elsewhere", and
      // excluding them would shrink the fan-out where geocoding is patchy.
      expect(filterOf().must).toContainEqual({
        key: 'countryCode',
        match: { any: ['CG', ''] },
      });
    });

    /**
     * The safety interlock. Old points have no `countryCode` key at all, and a
     * `must` on a missing key excludes the point — so filtering before the
     * rewrite would empty the fan-out silently instead of failing loudly.
     */
    it('does not filter while the index is behind the payload schema', async () => {
      systemConfig.getIndexSchemaVersion.mockResolvedValue(
        INDEX_SCHEMA_VERSION - 1,
      );
      prisma.jobOffer.findUnique.mockResolvedValue(job());

      await service.findMatchingWorkersForJob('jo-1');

      expect(filterOf().must).not.toContainEqual(
        expect.objectContaining({ key: 'countryCode' }),
      );
    });

    it('does not filter when the offer has no country', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue(
        job({
          country_code: null,
          employer: { country_code: null, city: null },
        }),
      );

      await service.findMatchingWorkersForJob('jo-1');

      expect(filterOf().must).not.toContainEqual(
        expect.objectContaining({ key: 'countryCode' }),
      );
    });

    it('takes an uncategorised offer to the trades its title names, in its country', async () => {
      guessed = ['cat-repair'];
      prisma.jobOffer.findUnique.mockResolvedValue(
        job({
          category_id: null,
          category: null,
          title: 'Réparation télévision',
        }),
      );

      await service.findMatchingWorkersForJob('jo-1');

      expect(qdrant.searchHybrid).not.toHaveBeenCalled();
      expect(filterOf().must).toContainEqual({
        key: 'categoryIds',
        match: { any: ['cat-repair'] },
      });
      expect(filterOf().must).toContainEqual({
        key: 'countryCode',
        match: { any: ['CG', ''] },
      });
    });

    it('suggests no one when the trade cannot be told', async () => {
      // A text search over every worker in the country returned whoever sat
      // closest — nursing students for a TV repair — and the floored
      // threshold could never drop them.
      prisma.jobOffer.findUnique.mockResolvedValue(
        job({ category_id: null, category: null, title: 'Urgent' }),
      );

      expect(await service.findMatchingWorkersForJob('jo-1')).toEqual([]);
      expect(qdrant.searchHybrid).not.toHaveBeenCalled();
      expect(qdrant.searchHybridWithFilter).not.toHaveBeenCalled();
    });

    it("never retrieves the employer's own worker account", async () => {
      siblingsMock.mockResolvedValue(['own-worker']);
      prisma.jobOffer.findUnique.mockResolvedValue(
        job({ employer_id: 'emp-1' }),
      );

      await service.findMatchingWorkersForJob('jo-1');

      expect(siblingsMock).toHaveBeenCalledWith(prisma, 'emp-1');
      expect(filterOf().must_not).toEqual([{ has_id: ['own-worker'] }]);
      // The trade's own exclusions stay where they were.
      expect(filterOf().must).toContainEqual({
        must_not: [{ key: 'rejectedCategoryIds', match: { any: ['cat-1'] } }],
      });
    });

    it('adds no exclusion for a person with a single account', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue(job());
      await service.findMatchingWorkersForJob('jo-1');
      expect(filterOf()).not.toHaveProperty('must_not');
    });
  });

  describe('indexJobOffer() - enabled', () => {
    it('returns early when job offer not found', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue(null);
      await service.indexJobOffer('missing');
      expect(qdrant.upsertHybrid).not.toHaveBeenCalled();
    });

    const makeJob = (overrides: Record<string, unknown> = {}) => ({
      id: 'jo-1',
      title: 'Plombier',
      description: 'Test',
      address: 'Brazzaville',
      employer_id: 'emp-1',
      category_id: 'cat-1',
      amount: 15000,
      payment_flow: 'DIRECT',
      quantity: 1,
      note: null,
      status: 'ACTIVE',
      created_at: new Date(),
      category: { name: 'Plomberie', description: 'Desc' },
      ...overrides,
    });

    it('indexes job offer when found', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue(makeJob());
      await service.indexJobOffer('jo-1');
      expect(qdrant.upsertHybrid).toHaveBeenCalled();
    });

    it('handles qdrant error gracefully', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue(
        makeJob({ category_id: null, category: null }),
      );
      prisma.profile.findUnique.mockResolvedValue({ categories: [] });
      qdrant.upsertHybrid.mockRejectedValueOnce(new Error('qdrant error'));
      await service.indexJobOffer('jo-1'); // should not throw
    });
  });

  describe('indexEmployerProfile() - enabled', () => {
    it('returns early when profile not found', async () => {
      prisma.profile.findUnique.mockResolvedValue(null);
      await service.indexEmployerProfile('missing');
      expect(qdrant.upsertDense).not.toHaveBeenCalled();
    });

    it('returns early when profile is not EMPLOYER', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'worker-1',
        first_name: 'Alice',
        last_name: 'Dupont',
        description: null,
        address: null,
        profile_type: 'WORKER',
        categories: [],
      });
      await service.indexEmployerProfile('worker-1');
      expect(qdrant.upsertHybrid).not.toHaveBeenCalled();
    });

    it('indexes employer profile when found', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'emp-1',
        first_name: 'Jean',
        last_name: 'Patron',
        description: 'CEO',
        address: 'Brazzaville',
        profile_type: 'EMPLOYER',
        categories: [{ category: { name: 'Plomberie', description: 'Desc' } }],
      });
      await service.indexEmployerProfile('emp-1');
      expect(qdrant.upsertHybrid).toHaveBeenCalled();
    });
  });

  /**
   * The employer feed used to pass `null` for the target category, which zeroed
   * the 0.1 category term for every candidate and capped the whole feed at
   * 0.8/0.9 = 88.9 %. No worker could score above 89 %, however well suited,
   * and `matching.recommendation_min_score` filtered against that squashed
   * range.
   */
  describe('country scope of the legacy rankers', () => {
    const CG_CLAUSE = { key: 'countryCode', match: { any: ['CG', ''] } };

    it('sends a remote offer to workers of every country', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-1',
        title: 'Plombier',
        description: null,
        address: null,
        country_code: null,
        city: null,
        is_remote: true,
        category_id: 'cat-1',
        category: { name: 'Plomberie', description: null },
        employer: { country_code: 'CG', city: 'Brazzaville' },
      });

      await service.findMatchingWorkersForJob('jo-1');

      expect(
        qdrant.searchHybridWithFilter.mock.calls[0][2].must,
      ).not.toContainEqual(expect.objectContaining({ key: 'countryCode' }));
    });

    it('indexes a remote offer with no place, so every country finds it', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-1',
        title: 'Développeur',
        description: null,
        address: null,
        country_code: null,
        city: null,
        is_remote: true,
        employer_id: 'emp-1',
        employer: { country_code: 'CG', city: 'Brazzaville' },
        category_id: 'cat-1',
        amount: null,
        payment_flow: 'DIRECT',
        quantity: 1,
        note: null,
        status: 'ACTIVE',
        created_at: new Date(),
        category: { name: 'Informatique', description: null },
      });

      await service.indexJobOffer('jo-1');

      const payload = qdrant.upsertHybrid.mock.calls.at(-1)[3];
      expect(payload).toMatchObject({ countryCode: '', city: '' });
    });

    it("retrieves a CG worker's offers in CG (and those with no country)", async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'w-1',
        first_name: 'Awa',
        last_name: 'K.',
        description: '',
        address: '',
        profile_type: 'WORKER',
        reliability_score: 100,
        country_code: 'CG',
        categories: [],
        applications: [],
      });

      await service.findMatchingJobsForWorker('w-1');

      expect(qdrant.searchHybrid).not.toHaveBeenCalled();
      expect(
        qdrant.searchHybridWithFilter.mock.calls[0][2].must,
      ).toContainEqual(CG_CLAUSE);
    });

    it("retrieves a CG business's workers in CG (and those with no country)", async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'emp-1',
        first_name: 'Ets',
        last_name: 'Congo',
        description: '',
        address: null,
        profile_type: 'EMPLOYER',
        country_code: 'CG',
        business: { country_code: 'CG' },
        categories: [],
      });

      await service.findMatchingWorkersForEmployerProfile('emp-1');

      expect(qdrant.searchHybrid).not.toHaveBeenCalled();
      expect(
        qdrant.searchHybridWithFilter.mock.calls[0][2].must,
      ).toContainEqual(CG_CLAUSE);
    });
  });

  describe('findMatchingWorkersForEmployerProfile() - category term', () => {
    const EMPLOYER = {
      id: 'emp-1',
      first_name: 'Ets',
      last_name: 'Congo',
      description: 'Recrute des plombiers',
      address: null,
      profile_type: 'EMPLOYER',
      categories: [
        {
          category_id: 'cat-1',
          category: { name: 'Plomberie', description: null },
        },
      ],
    };

    function givenSingleWorker(categoryIds: string[]) {
      prisma.profile.findUnique.mockResolvedValue(EMPLOYER);
      qdrant.searchHybrid.mockResolvedValue([
        { id: 'w-1', score: 0.9, payload: { profileId: 'w-1' } },
      ]);
      prisma.profile.findMany.mockResolvedValue([
        {
          id: 'w-1',
          reliability_score: 100,
          categories: categoryIds.map((id) => ({ category_id: id })),
        },
      ]);
      systemConfig.getRecommendationMinScore.mockResolvedValue(0);
    }

    // It used to: the top hit's rank stood in for similarity, so first place
    // read as a 1.0 — the « 100 % » employers saw on unrelated profiles.
    it('does not call a top hit a perfect match without similarity evidence', async () => {
      givenSingleWorker(['cat-1']);

      const result =
        await service.findMatchingWorkersForEmployerProfile('emp-1');

      // Trade match only: promising, not proven.
      expect(result[0].matchScore).toBeCloseTo(0.55, 5);
      expect(result[0].score).toBeCloseTo(fitFactor(0.55), 5);
    });

    it('measures fit with the real similarity, not the retrieval rank', async () => {
      givenSingleWorker(['cat-1']);
      // Calibrated 0.80 spreads to 0.2: a weak match, even ranked first.
      qdrant.similarityToPoint.mockResolvedValue(new Map([['w-1', 0.8]]));

      const result =
        await service.findMatchingWorkersForEmployerProfile('emp-1');

      expect(result[0].matchScore).toBeCloseTo(0.75 * 0.2 + 0.25, 5);
      expect(result[0].score).toBeLessThan(0.7);
    });

    // The old ceiling, now reached only by someone who genuinely does not work
    // in any of the employer's domains. This worker has no ratings and no
    // completed missions, so the quality term is dropped rather than scored,
    // and the mean divides by 0.7 instead of 0.9.
    it('caps a mismatched worker with no history at 0.6/0.7, then scales it by a poor fit', async () => {
      givenSingleWorker(['cat-other']);

      const result =
        await service.findMatchingWorkersForEmployerProfile('emp-1');

      expect(result[0].matchScore).toBeCloseTo(0.15, 5);
      expect(result[0].score).toBeCloseTo((0.6 / 0.7) * fitFactor(0.15), 5);
    });

    it('ranks a rated, experienced worker above an unproven one', async () => {
      prisma.profile.findUnique.mockResolvedValue(EMPLOYER);
      // Same retrieval rank for both, so only the quality prior can separate
      // them — this is the whole reason the term exists.
      qdrant.searchHybrid.mockResolvedValue([
        { id: 'proven', score: 0.9, payload: { profileId: 'proven' } },
        { id: 'unproven', score: 0.9, payload: { profileId: 'unproven' } },
      ]);
      prisma.profile.findMany.mockResolvedValue([
        {
          id: 'proven',
          reliability_score: 100,
          rating_avg: 4.8,
          rating_count: 15,
          categories: [{ category_id: 'cat-1' }],
        },
        {
          id: 'unproven',
          reliability_score: 100,
          rating_avg: null,
          rating_count: 0,
          categories: [{ category_id: 'cat-1' }],
        },
      ]);
      prisma.assignment.groupBy.mockResolvedValue([
        { worker_id: 'proven', _count: { _all: 15 } },
      ]);
      systemConfig.getRecommendationMinScore.mockResolvedValue(0);

      const result =
        await service.findMatchingWorkersForEmployerProfile('emp-1');

      expect(result[0].id).toBe('proven');
    });

    it('matches on any of several employer domains, not just the first', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        ...EMPLOYER,
        categories: [
          {
            category_id: 'cat-1',
            category: { name: 'Plomberie', description: null },
          },
          {
            category_id: 'cat-2',
            category: { name: 'Menuiserie', description: null },
          },
        ],
      });
      qdrant.searchHybrid.mockResolvedValue([
        { id: 'w-1', score: 0.9, payload: { profileId: 'w-1' } },
      ]);
      prisma.profile.findMany.mockResolvedValue([
        {
          id: 'w-1',
          reliability_score: 100,
          categories: [{ category_id: 'cat-2' }],
        },
      ]);
      systemConfig.getRecommendationMinScore.mockResolvedValue(0);

      const result =
        await service.findMatchingWorkersForEmployerProfile('emp-1');

      // Matched on the second domain: a trade match, scored as one.
      expect(result[0].matchScore).toBeCloseTo(0.55, 5);
    });

    it('selects the category id it needs to compare against', async () => {
      // The id was previously not even fetched — only the name, for the search
      // text — which is why the term could never fire.
      givenSingleWorker(['cat-1']);

      await service.findMatchingWorkersForEmployerProfile('emp-1');

      expect(prisma.profile.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            categories: expect.objectContaining({
              select: expect.objectContaining({ category_id: true }),
            }),
          }),
        }),
      );
    });
  });

  describe('findMatchingWorkersForJob() - enabled', () => {
    it('returns empty array when job not found', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue(null);
      const result = await service.findMatchingWorkersForJob('missing');
      expect(result).toEqual([]);
    });

    it('searches by category when job has category', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-1',
        title: 'Plombier',
        description: null,
        address: null,
        category_id: 'cat-1',
        category: { name: 'Plomberie', description: null },
      });
      qdrant.searchHybridWithFilter.mockResolvedValue([
        {
          id: 'w-1',
          score: 0.9,
          payload: { profileId: 'w-1', categoryIds: ['cat-1'] },
        },
      ]);
      prisma.profile.findMany.mockResolvedValue([
        { id: 'w-1', reliability_score: 90, profile_type: 'WORKER' },
      ]);
      const result = await service.findMatchingWorkersForJob('jo-1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('searches without filter when no category', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-1',
        title: 'Plombier',
        description: null,
        address: null,
        category_id: null,
        category: null,
      });
      qdrant.searchHybrid.mockResolvedValue([]);
      const result = await service.findMatchingWorkersForJob('jo-1');
      expect(result).toEqual([]);
    });

    it('returns empty array on qdrant error', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-1',
        title: 'Plombier',
        description: null,
        address: null,
        category_id: 'cat-1',
        category: { name: 'Plomberie', description: null },
      });
      qdrant.searchHybridWithFilter.mockRejectedValueOnce(
        new Error('qdrant error'),
      );
      const result = await service.findMatchingWorkersForJob('jo-1');
      expect(result).toEqual([]);
    });

    it('returns the top `topN`, not five', async () => {
      // Retrieval filters every candidate to the offer's own category, so they
      // all carry the same one. A per-category cap therefore capped the whole
      // fan-out: a categorised offer reached five workers however many good
      // matches existed, and whatever max_notification_workers was set to.
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-1',
        title: 'Plombier',
        description: null,
        address: null,
        category_id: 'cat-1',
        category: { name: 'Plomberie', description: null },
      });

      const ids = Array.from({ length: 12 }, (_, i) => `w-${i}`);
      qdrant.searchHybridWithFilter.mockResolvedValue(
        ids.map((id) => ({
          id,
          score: 0.9,
          payload: { profileId: id, categoryIds: ['cat-1'] },
        })),
      );
      prisma.profile.findMany.mockResolvedValue(
        ids.map((id) => ({
          id,
          reliability_score: 90,
          profile_type: 'WORKER',
          categories: [{ category_id: 'cat-1' }],
        })),
      );

      const result = await service.findMatchingWorkersForJob('jo-1', 10);

      expect(result).toHaveLength(10);
      // Still in rank order — the cap is gone, the ranking is not.
      expect(result[0].score).toBeGreaterThanOrEqual(result[9].score);
    });

    it('never returns more than topN', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-1',
        title: 'Plombier',
        description: null,
        address: null,
        category_id: 'cat-1',
        category: { name: 'Plomberie', description: null },
      });

      const ids = Array.from({ length: 12 }, (_, i) => `w-${i}`);
      qdrant.searchHybridWithFilter.mockResolvedValue(
        ids.map((id) => ({
          id,
          score: 0.9,
          payload: { profileId: id, categoryIds: ['cat-1'] },
        })),
      );
      prisma.profile.findMany.mockResolvedValue(
        ids.map((id) => ({
          id,
          reliability_score: 90,
          profile_type: 'WORKER',
          categories: [{ category_id: 'cat-1' }],
        })),
      );

      expect(await service.findMatchingWorkersForJob('jo-1', 3)).toHaveLength(
        3,
      );
    });
  });

  describe('findMatchingJobsForWorker() - enabled', () => {
    it('returns empty array when profile not found', async () => {
      prisma.profile.findUnique.mockResolvedValue(null);
      const result = await service.findMatchingJobsForWorker('missing');
      expect(result).toEqual([]);
    });

    it('returns empty when profile is not WORKER', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'emp-1',
        first_name: 'Jean',
        last_name: 'Patron',
        description: null,
        address: null,
        profile_type: 'EMPLOYER',
        categories: [],
      });
      const result = await service.findMatchingJobsForWorker('emp-1');
      expect(result).toEqual([]);
    });

    it('returns results for WORKER profile', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'w-1',
        first_name: 'Alice',
        last_name: 'Dupont',
        description: null,
        address: null,
        profile_type: 'WORKER',
        categories: [
          {
            category_id: 'cat-1',
            category: { name: 'Plomberie', description: null },
          },
        ],
      });
      qdrant.searchHybridWithFilter.mockResolvedValue([
        { id: 'jo-1', score: 0.85, payload: { jobOfferId: 'jo-1' } },
      ]);
      prisma.jobOffer.findMany.mockResolvedValue([
        { id: 'jo-1', employer_id: 'emp-1', category_id: 'cat-1' },
      ]);
      const result = await service.findMatchingJobsForWorker('w-1');
      expect(Array.isArray(result)).toBe(true);
    });

    it("drops the offers of the worker's own employer account", async () => {
      siblingsMock.mockResolvedValue(['own-emp']);
      prisma.profile.findUnique.mockResolvedValue({
        id: 'w-1',
        first_name: 'Alice',
        last_name: 'Dupont',
        description: null,
        address: null,
        profile_type: 'WORKER',
        categories: [
          { category_id: 'cat-1', category: { name: 'P', description: null } },
        ],
      });
      qdrant.searchHybridWithFilter.mockResolvedValue([
        { id: 'jo-own', score: 0.95, payload: { jobOfferId: 'jo-own' } },
        { id: 'jo-1', score: 0.85, payload: { jobOfferId: 'jo-1' } },
      ]);
      prisma.jobOffer.findMany.mockResolvedValue([
        {
          id: 'jo-own',
          employer_id: 'own-emp',
          category_id: 'cat-1',
          created_at: new Date(),
        },
        {
          id: 'jo-1',
          employer_id: 'emp-1',
          category_id: 'cat-1',
          created_at: new Date(),
        },
      ]);
      systemConfig.getRecommendationMinScore.mockResolvedValue(0);

      const result = await service.findMatchingJobsForWorker('w-1');

      expect(siblingsMock).toHaveBeenCalledWith(prisma, 'w-1');
      expect(result.map((r) => r.id)).toEqual(['jo-1']);
    });

    it('returns empty array on qdrant error', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'w-1',
        first_name: 'Alice',
        last_name: 'Dupont',
        description: null,
        address: null,
        profile_type: 'WORKER',
        categories: [
          { category_id: 'cat-1', category: { name: 'P', description: null } },
        ],
      });
      qdrant.searchHybridWithFilter.mockRejectedValueOnce(
        new Error('qdrant error'),
      );
      const result = await service.findMatchingJobsForWorker('w-1');
      expect(result).toEqual([]);
    });
  });

  describe('findMatchingWorkersForEmployer() - enabled', () => {
    it('returns empty array when employer profile not found', async () => {
      prisma.profile.findUnique.mockResolvedValue(null);
      const result = await service.findMatchingWorkersForEmployer('emp-1');
      expect(result).toEqual([]);
    });
  });

  describe('findMatchingWorkersForEmployerProfile() - enabled', () => {
    it('returns empty array when employer profile not found', async () => {
      prisma.profile.findUnique.mockResolvedValue(null);
      const result = await service.findMatchingWorkersForEmployerProfile(
        'emp-1',
        10,
      );
      expect(result).toEqual([]);
    });

    it('returns results for employer profile', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'emp-1',
        profile_type: 'EMPLOYER',
      });
      qdrant.recommendDense.mockResolvedValue([
        { id: 'w-1', score: 0.9, payload: { profileId: 'w-1' } },
      ]);
      prisma.profile.findMany.mockResolvedValue([
        { id: 'w-1', reliability_score: 90, profile_type: 'WORKER' },
      ]);
      const result = await service.findMatchingWorkersForEmployerProfile(
        'emp-1',
        10,
      );
      expect(Array.isArray(result)).toBe(true);
    });

    it("never suggests the employer's own worker account", async () => {
      siblingsMock.mockResolvedValue(['own-worker']);
      prisma.profile.findUnique.mockResolvedValue({
        id: 'emp-1',
        profile_type: 'EMPLOYER',
        categories: [],
      });
      qdrant.searchHybrid.mockResolvedValue([
        { id: 'own-worker', score: 0.95, payload: { profileId: 'own-worker' } },
        { id: 'w-1', score: 0.9, payload: { profileId: 'w-1' } },
      ]);
      prisma.profile.findMany.mockResolvedValue([
        { id: 'own-worker', reliability_score: 90, categories: [] },
        { id: 'w-1', reliability_score: 90, categories: [] },
      ]);
      systemConfig.getRecommendationMinScore.mockResolvedValue(0);

      const result = await service.findMatchingWorkersForEmployerProfile(
        'emp-1',
        10,
      );

      expect(siblingsMock).toHaveBeenCalledWith(prisma, 'emp-1');
      expect(result.map((r) => r.id)).toEqual(['w-1']);
    });
  });

  describe('reindexPending() - enabled', () => {
    it('processes pending items', async () => {
      prisma.jobOffer.findMany.mockResolvedValue([{ id: 'jo-1' }]);
      prisma.profile.findMany.mockResolvedValue([]);
      // indexJobOffer will be called - mock job offer lookup
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-1',
        title: 'Test',
        description: null,
        address: null,
        employer_id: 'emp-1',
        category_id: null,
        amount: 5000,
        payment_flow: 'DIRECT',
        quantity: 1,
        note: null,
        status: 'ACTIVE',
        created_at: new Date(),
        category: null,
      });
      prisma.profile.findUnique.mockResolvedValue({ categories: [] });
      await service.reindexPending();
      expect(prisma.jobOffer.findMany).toHaveBeenCalled();
    });

    /**
     * A payload change makes every point stale however recently it was written:
     * the vector is fine, the payload is missing fields filters now need. And a
     * Qdrant `must` on a key a point lacks EXCLUDES it, so shipping a geo filter
     * against a half-migrated index would silently return nothing.
     */
    describe('payload schema migration', () => {
      beforeEach(() => {
        prisma.jobOffer.findMany.mockResolvedValue([]);
        prisma.profile.findMany.mockResolvedValue([]);
      });

      it('rewrites every point when the stored version is behind', async () => {
        systemConfig.getIndexSchemaVersion.mockResolvedValue(
          INDEX_SCHEMA_VERSION - 1,
        );

        await service.reindexPending();

        // No staleness predicate at all — the whole corpus is in scope.
        const where = prisma.profile.findMany.mock.calls[0][0].where;
        expect(where.vector_indexed_at).toBeUndefined();
        expect(where.OR).toBeUndefined();
      });

      it('rewrites everything when the version was never recorded', async () => {
        systemConfig.getIndexSchemaVersion.mockResolvedValue(null);

        await service.reindexPending();

        expect(
          prisma.profile.findMany.mock.calls[0][0].where.vector_indexed_at,
        ).toBeUndefined();
      });

      it('records the new version only after the pass completes', async () => {
        systemConfig.getIndexSchemaVersion.mockResolvedValue(null);

        await service.reindexPending();

        expect(systemConfig.setIndexSchemaVersion).toHaveBeenCalledWith(
          INDEX_SCHEMA_VERSION,
        );
      });

      it('does not re-record the version on an ordinary pass', async () => {
        await service.reindexPending();
        expect(systemConfig.setIndexSchemaVersion).not.toHaveBeenCalled();
      });

      // Once the version is recorded, a scan only looks for null stamps: a
      // point that failed in the wide pass (a dropped connection) would keep
      // its old payload for good. It is retried before the version moves.
      it('retries what the wide pass missed, once, before recording', async () => {
        systemConfig.getIndexSchemaVersion.mockResolvedValue(
          INDEX_SCHEMA_VERSION - 1,
        );
        const index = jest
          .spyOn(service, 'indexJobOffer')
          .mockResolvedValue(undefined);
        prisma.jobOffer.findMany
          .mockResolvedValueOnce([{ id: 'jo-1' }, { id: 'jo-2' }]) // the pass
          .mockResolvedValueOnce([{ id: 'jo-2' }]) // still stamped before it
          .mockResolvedValueOnce([]); // after the retry

        await service.reindexPending();

        expect(index.mock.calls.map(([id]) => id)).toEqual([
          'jo-1',
          'jo-2',
          'jo-2',
        ]);
        const missedWhere = prisma.jobOffer.findMany.mock.calls[1][0].where;
        expect(missedWhere.OR).toEqual([
          { vector_indexed_at: null },
          { vector_indexed_at: { lt: expect.any(Date) } },
        ]);
        expect(systemConfig.setIndexSchemaVersion).toHaveBeenCalledWith(
          INDEX_SCHEMA_VERSION,
        );
      });

      it('names what still failed after the retry, and moves on', async () => {
        systemConfig.getIndexSchemaVersion.mockResolvedValue(
          INDEX_SCHEMA_VERSION - 1,
        );
        jest.spyOn(service, 'indexJobOffer').mockResolvedValue(undefined);
        const warn = jest
          .spyOn((service as any).logger, 'warn')
          .mockImplementation(() => undefined);
        prisma.jobOffer.findMany
          .mockResolvedValueOnce([{ id: 'jo-1' }])
          .mockResolvedValueOnce([{ id: 'jo-1' }])
          .mockResolvedValueOnce([{ id: 'jo-1' }]);

        await service.reindexPending();

        expect(warn).toHaveBeenCalledWith(expect.stringContaining('jo-1'));
        expect(systemConfig.setIndexSchemaVersion).toHaveBeenCalled();
      });

      it('does not look for misses on an ordinary pass', async () => {
        await service.reindexPending();
        expect(prisma.jobOffer.findMany).toHaveBeenCalledTimes(1);
      });
    });

    /**
     * The regression this guards: while embeddings are off the three indexers
     * stamp `vector_indexed_at` and return WITHOUT writing a vector. A scan that
     * only looks for a null stamp therefore finds nothing to do once the flag is
     * turned back on — every row looks indexed and none of them are, forever.
     */
    describe('reclaiming rows stamped while embeddings were off', () => {
      const enabledAt = new Date('2026-08-16T10:00:00.000Z');

      beforeEach(() => {
        systemConfig.getEmbeddingsEnabledAt.mockResolvedValue(enabledAt);
        prisma.jobOffer.findMany.mockResolvedValue([]);
        prisma.profile.findMany.mockResolvedValue([]);
      });

      it('queries for stamps older than the activation as well as null ones', async () => {
        await service.reindexPending();

        for (const call of [
          prisma.jobOffer.findMany.mock.calls[0][0],
          prisma.profile.findMany.mock.calls[0][0],
          prisma.profile.findMany.mock.calls[1][0],
        ]) {
          expect(call.where.OR).toEqual([
            { vector_indexed_at: null },
            { vector_indexed_at: { lt: enabledAt } },
          ]);
        }
      });

      it('keeps the other filters on each query intact', async () => {
        await service.reindexPending();

        expect(prisma.jobOffer.findMany.mock.calls[0][0].where).toMatchObject({
          status: { not: 'CANCELLED' },
        });
        expect(prisma.profile.findMany.mock.calls[0][0].where).toMatchObject({
          profile_type: 'WORKER',
          status: 'ACTIVE',
        });
        expect(prisma.profile.findMany.mock.calls[1][0].where).toMatchObject({
          profile_type: 'EMPLOYER',
          status: 'ACTIVE',
        });
      });

      it('falls back to null-only when embeddings were never toggled', async () => {
        systemConfig.getEmbeddingsEnabledAt.mockResolvedValue(null);

        await service.reindexPending();

        const where = prisma.profile.findMany.mock.calls[0][0].where;
        expect(where.OR).toBeUndefined();
        expect(where.vector_indexed_at).toBeNull();
      });
    });

    /**
     * Indexing is additive — nothing removes points — so an archived profile
     * keeps its vector and keeps being retrieved. Search cannot reveal this: it
     * only reports what matches, never what should not be there.
     */
    describe('orphan sweep', () => {
      // The pending scan and the sweep both query `profile.findMany`. Only the
      // sweep looks rows up BY ID, so that is the reliable discriminator — the
      // status filter is now common to both.
      const isSweepLookup = (args: any) => args.where.id !== undefined;

      beforeEach(() => {
        prisma.jobOffer.findMany.mockResolvedValue([]);
      });

      it('deletes points whose profile is gone or archived', async () => {
        qdrant.listPointIds.mockResolvedValue([
          'w-live',
          'w-archived',
          'w-gone',
        ]);
        prisma.profile.findMany.mockImplementation((args: any) =>
          Promise.resolve(isSweepLookup(args) ? [{ id: 'w-live' }] : []),
        );

        await service.reindexPending();

        expect(qdrant.deletePoints).toHaveBeenCalledWith(
          expect.stringContaining('workers'),
          ['w-archived', 'w-gone'],
        );
      });

      it('excludes soft-deleted profiles from the live set', async () => {
        qdrant.listPointIds.mockResolvedValue(['w-1']);
        prisma.profile.findMany.mockResolvedValue([]);

        await service.reindexPending();

        const sweepCall = prisma.profile.findMany.mock.calls.find(
          (c: any[]) => c[0].where.deleted_at === null,
        );
        expect(sweepCall).toBeDefined();
      });

      /**
       * Found on real data: `reindexPending` only rewrites ACTIVE rows, so a
       * SUSPENDED profile is never revisited. Its point survives every payload
       * migration and stays retrievable — which also makes the schema version
       * marker a lie, since the rewrite provably missed those points.
       */
      it('removes points for suspended profiles, not just deleted ones', async () => {
        qdrant.listPointIds.mockResolvedValue(['w-active', 'w-suspended']);
        prisma.profile.findMany.mockImplementation((args: any) =>
          Promise.resolve(isSweepLookup(args) ? [{ id: 'w-active' }] : []),
        );

        await service.reindexPending();

        const sweepWhere = prisma.profile.findMany.mock.calls.find((c: any[]) =>
          isSweepLookup(c[0]),
        )![0].where;
        expect(sweepWhere.status).toBe('ACTIVE');
        expect(qdrant.deletePoints).toHaveBeenCalledWith(
          expect.stringContaining('workers'),
          ['w-suspended'],
        );
      });

      /**
       * Without this a suspend→reactivate cycle makes someone permanently
       * invisible: the point is gone but the stamp says it exists, so the scan
       * skips them forever.
       */
      it('clears vector_indexed_at so a reactivated profile is re-indexed', async () => {
        qdrant.listPointIds.mockResolvedValue(['w-active', 'w-suspended']);
        prisma.profile.findMany.mockImplementation((args: any) =>
          Promise.resolve(isSweepLookup(args) ? [{ id: 'w-active' }] : []),
        );

        await service.reindexPending();

        expect(prisma.profile.updateMany).toHaveBeenCalledWith({
          where: { id: { in: ['w-suspended'] } },
          data: { vector_indexed_at: null },
        });
      });

      it('deletes nothing when every point is live', async () => {
        qdrant.listPointIds.mockResolvedValue(['w-1']);
        prisma.profile.findMany.mockImplementation((args: any) =>
          Promise.resolve(isSweepLookup(args) ? [{ id: 'w-1' }] : []),
        );

        await service.reindexPending();

        expect(qdrant.deletePoints).not.toHaveBeenCalled();
      });

      // The sweep runs after indexing has already succeeded; a Qdrant fault
      // here must not turn a completed scan into a failed one.
      it('survives a Qdrant failure', async () => {
        qdrant.listPointIds.mockRejectedValue(new Error('qdrant down'));
        prisma.profile.findMany.mockResolvedValue([]);

        await expect(service.reindexPending()).resolves.toBeUndefined();
      });
    });

    it('handles empty pending list', async () => {
      prisma.jobOffer.findMany.mockResolvedValue([]);
      prisma.profile.findMany.mockResolvedValue([]);
      await service.reindexPending();
      expect(qdrant.upsertHybrid).not.toHaveBeenCalled();
    });
  });

  describe('indexWorkerProfile() - with negative categories', () => {
    it('fetches negative category names when worker has rejected categories', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'worker-2',
        first_name: 'Bob',
        last_name: 'Smith',
        description: 'Description text',
        address: '123 Street',
        profile_type: 'WORKER',
        reliability_score: 60,
        categories: [],
        applications: [],
      });
      prisma.application.count
        .mockResolvedValueOnce(3) // completedCount
        .mockResolvedValueOnce(10); // totalTerminalCount
      // Simulates having negative categories via computeNegativeCategoryIds
      // The application.findMany is called by computeNegativeCategoryIds
      prisma.application.findMany
        .mockResolvedValueOnce([
          { job_offer: { category_id: 'cat-bad' } },
          { job_offer: { category_id: 'cat-bad' } },
          { job_offer: { category_id: 'cat-bad' } },
        ]) // rejected apps (3 times = above threshold)
        .mockResolvedValueOnce([]); // successful apps (none = not in success set)
      prisma.jobCategory.findMany.mockResolvedValue([
        { name: 'Mauvaise catégorie' },
      ]);
      await service.indexWorkerProfile('worker-2');
      expect(qdrant.upsertHybrid).toHaveBeenCalled();
    });

    it('does not fetch category names when no negative categories', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'worker-3',
        first_name: 'Carol',
        last_name: 'Jones',
        description: null,
        address: null,
        profile_type: 'WORKER',
        reliability_score: 75,
        categories: [
          {
            category_id: 'cat-1',
            category: { name: 'Tech', description: null },
          },
        ],
        applications: [],
      });
      prisma.application.count.mockResolvedValue(0);
      // No rejected apps
      prisma.application.findMany
        .mockResolvedValueOnce([]) // rejected
        .mockResolvedValueOnce([]); // successful
      await service.indexWorkerProfile('worker-3');
      expect(prisma.jobCategory.findMany).not.toHaveBeenCalled();
    });
  });

  describe('indexJobOffer() - with category and payment variants', () => {
    it('indexes job with no category_id (fetches employer categories)', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-2',
        title: 'Job without category',
        description: 'Desc',
        address: 'Addr',
        employer_id: 'emp-2',
        category_id: null,
        amount: { toNumber: () => 25000 },
        payment_flow: 'HOURLY',
        quantity: 5,
        note: 'Extra note',
        status: 'ACTIVE',
        created_at: new Date(),
        category: null,
      });
      prisma.profile.findUnique.mockResolvedValue({
        categories: [
          { category: { name: 'Finance', description: 'Finance desc' } },
        ],
      });
      await service.indexJobOffer('jo-2');
      expect(qdrant.upsertHybrid).toHaveBeenCalled();
    });

    it('indexes job with Decimal-like amount (toNumber)', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-3',
        title: 'Job Decimal',
        description: 'Desc',
        address: 'Addr',
        employer_id: 'emp-3',
        category_id: 'cat-1',
        amount: { toNumber: () => 3000 }, // petit budget
        payment_flow: 'MONTHLY',
        quantity: 1,
        note: null,
        status: 'ACTIVE',
        created_at: new Date(),
        category: { name: 'Tech', description: 'Tech desc' },
      });
      await service.indexJobOffer('jo-3');
      expect(qdrant.upsertHybrid).toHaveBeenCalled();
    });

    it('indexes job with amount 0 (inconnu)', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-4',
        title: 'Job zero amount',
        description: 'Desc',
        address: 'Addr',
        employer_id: 'emp-4',
        category_id: 'cat-1',
        amount: 0,
        payment_flow: 'DAILY',
        quantity: 2,
        note: null,
        status: 'ACTIVE',
        created_at: new Date(),
        category: { name: 'Health', description: null },
      });
      await service.indexJobOffer('jo-4');
      expect(qdrant.upsertHybrid).toHaveBeenCalled();
    });

    it('indexes job with null amount', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-5',
        title: 'Job null amount',
        description: 'Desc',
        address: 'Addr',
        employer_id: 'emp-5',
        category_id: 'cat-1',
        amount: null,
        payment_flow: null,
        quantity: null,
        note: null,
        status: 'ACTIVE',
        created_at: new Date(),
        category: { name: 'Health', description: 'Health desc' },
      });
      await service.indexJobOffer('jo-5');
      expect(qdrant.upsertHybrid).toHaveBeenCalled();
    });
  });

  describe('findMatchingWorkersForJob() - with actual worker hits and reranking', () => {
    it('re-ranks workers with category exact match and different reliability scores', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-1',
        title: 'Job',
        description: 'Desc',
        address: 'Addr',
        category_id: 'cat-1',
        category: { name: 'Tech', description: null },
      });
      qdrant.searchHybridWithFilter.mockResolvedValue([
        {
          id: 'w-excellent',
          score: 0.7,
          payload: { profileId: 'w-excellent', categoryIds: ['cat-1'] },
        },
        {
          id: 'w-reliable',
          score: 0.7,
          payload: { profileId: 'w-reliable', categoryIds: ['cat-1'] },
        },
        {
          id: 'w-low',
          score: 0.7,
          payload: { profileId: 'w-low', categoryIds: ['cat-2'] },
        },
        {
          id: 'w-nocat',
          score: 0.6,
          payload: { profileId: 'w-nocat', categoryIds: [] },
        },
      ]);
      prisma.profile.findMany.mockResolvedValue([
        {
          id: 'w-excellent',
          reliability_score: 95,
          categories: [{ category_id: 'cat-1' }],
        },
        {
          id: 'w-reliable',
          reliability_score: 80,
          categories: [{ category_id: 'cat-1' }],
        },
        {
          id: 'w-low',
          reliability_score: 60,
          categories: [{ category_id: 'cat-2' }],
        },
        { id: 'w-nocat', reliability_score: null, categories: [] },
      ]);
      const result = await service.findMatchingWorkersForJob('jo-1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('re-ranks workers without category match (null jobCategoryId)', async () => {
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-2',
        title: 'Job',
        description: 'Desc',
        address: 'Addr',
        category_id: null,
        category: null,
      });
      qdrant.searchHybrid.mockResolvedValue([
        { id: 'w-1', score: 0.8, payload: { profileId: 'w-1' } },
      ]);
      prisma.profile.findMany.mockResolvedValue([
        {
          id: 'w-1',
          reliability_score: 85,
          categories: [{ category_id: 'cat-x' }],
        },
      ]);
      const result = await service.findMatchingWorkersForJob('jo-2');
      expect(Array.isArray(result)).toBe(true);
    });
  });

  describe('findMatchingJobsForWorker() - no categories (uses searchHybrid)', () => {
    it('uses searchHybrid when worker has no categories', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'w-1',
        first_name: 'Alice',
        last_name: 'Dupont',
        description: null,
        address: null,
        profile_type: 'WORKER',
        reliability_score: null,
        categories: [],
        applications: [],
      });
      qdrant.searchHybrid.mockResolvedValue([
        { id: 'jo-1', score: 0.7, payload: { jobOfferId: 'jo-1' } },
      ]);
      prisma.jobOffer.findMany.mockResolvedValue([
        {
          id: 'jo-1',
          category_id: 'cat-1',
          created_at: new Date(Date.now() - 24 * 3600000),
        },
      ]);
      prisma.application.findMany.mockResolvedValue([]);
      const result = await service.findMatchingJobsForWorker('w-1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('downranks jobs with negative history', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'w-2',
        first_name: 'Bob',
        last_name: 'Jones',
        description: 'Expert',
        address: 'Brazzaville',
        profile_type: 'WORKER',
        reliability_score: 90,
        categories: [
          {
            category_id: 'cat-1',
            category: { name: 'Tech', description: null },
          },
        ],
        applications: [
          { job_offer: { title: 'Old Job', category: { name: 'Tech' } } },
        ],
      });
      qdrant.searchHybridWithFilter.mockResolvedValue([
        { id: 'jo-bad', score: 0.85, payload: { jobOfferId: 'jo-bad' } },
        { id: 'jo-good', score: 0.9, payload: { jobOfferId: 'jo-good' } },
      ]);
      prisma.jobOffer.findMany.mockResolvedValue([
        { id: 'jo-bad', category_id: 'cat-1', created_at: new Date() },
        { id: 'jo-good', category_id: 'cat-1', created_at: new Date() },
      ]);
      // negative application on jo-bad
      prisma.application.findMany.mockResolvedValue([
        { job_offer_id: 'jo-bad' },
      ]);
      const result = await service.findMatchingJobsForWorker('w-2');
      expect(Array.isArray(result)).toBe(true);
    });
  });

  describe('findMatchingWorkersForEmployerProfile() - enabled (correct signature)', () => {
    it('returns empty array when profile is not EMPLOYER', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'w-1',
        profile_type: 'WORKER',
        first_name: 'Alice',
        last_name: 'Dupont',
        description: null,
        address: null,
        categories: [],
      });
      const result = await service.findMatchingWorkersForEmployerProfile('w-1');
      expect(result).toEqual([]);
    });

    it('returns results and handles error gracefully', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'emp-1',
        profile_type: 'EMPLOYER',
        first_name: 'Jean',
        last_name: 'Patron',
        description: 'CEO',
        address: 'Brazzaville',
        categories: [{ category: { name: 'Tech', description: null } }],
      });
      qdrant.searchHybrid.mockRejectedValueOnce(new Error('qdrant error'));
      const result =
        await service.findMatchingWorkersForEmployerProfile('emp-1');
      expect(result).toEqual([]);
    });

    it('returns diverse workers from employer search', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'emp-2',
        profile_type: 'EMPLOYER',
        first_name: 'Marie',
        last_name: 'Dupont',
        description: null,
        address: null,
        categories: [],
      });
      qdrant.searchHybrid.mockResolvedValue([
        { id: 'w-1', score: 0.9, payload: { profileId: 'w-1' } },
        { id: 'w-2', score: 0.6, payload: { profileId: 'w-2' } },
      ]);
      prisma.profile.findMany.mockResolvedValue([
        {
          id: 'w-1',
          reliability_score: 90,
          categories: [{ category_id: 'cat-1' }],
        },
        { id: 'w-2', reliability_score: 70, categories: [] },
      ]);
      const result = await service.findMatchingWorkersForEmployerProfile(
        'emp-2',
        5,
      );
      expect(Array.isArray(result)).toBe(true);
    });
  });

  describe('indexWorkerProfile() - various buildWorkerText branches', () => {
    it('includes completion stats and success rate when both counts present', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'w-full',
        first_name: 'Dave',
        last_name: 'Brown',
        description: 'Skilled worker',
        address: '456 Avenue',
        profile_type: 'WORKER',
        reliability_score: 65, // Fiable bucket (70 > 65, "Faible")
        categories: [
          {
            category_id: 'cat-1',
            category: { name: 'Plomberie', description: 'Water systems' },
          },
          {
            category_id: 'cat-2',
            category: { name: 'Electric', description: null },
          },
        ],
        applications: [
          {
            job_offer: {
              title: 'Plumbing Job',
              category: { name: 'Plomberie' },
            },
          },
          { job_offer: { title: 'Another Job', category: null } },
        ],
      });
      prisma.application.count
        .mockResolvedValueOnce(8) // completedCount
        .mockResolvedValueOnce(10); // totalTerminalCount
      prisma.application.findMany
        .mockResolvedValueOnce([]) // rejected
        .mockResolvedValueOnce([]); // successful
      await service.indexWorkerProfile('w-full');
      expect(qdrant.upsertHybrid).toHaveBeenCalled();
    });
  });

  describe('reindexPending() - with multiple items', () => {
    it('processes multiple jobs and profiles', async () => {
      // Return workers and employers too
      prisma.jobOffer.findMany.mockResolvedValue([
        { id: 'jo-1' },
        { id: 'jo-2' },
      ]);
      prisma.profile.findMany
        .mockResolvedValueOnce([{ id: 'w-1' }]) // workers
        .mockResolvedValueOnce([{ id: 'emp-1' }]); // employers
      prisma.jobOffer.findUnique.mockResolvedValue({
        id: 'jo-1',
        title: 'Test',
        description: null,
        address: null,
        employer_id: 'emp-1',
        category_id: null,
        amount: null,
        payment_flow: null,
        quantity: null,
        note: null,
        status: 'ACTIVE',
        created_at: new Date(),
        category: null,
      });
      prisma.profile.findUnique
        .mockResolvedValueOnce({ categories: [] }) // for indexJobOffer employer lookup
        .mockResolvedValueOnce({
          id: 'w-1',
          first_name: 'W',
          last_name: 'One',
          description: null,
          address: null,
          profile_type: 'WORKER',
          reliability_score: 100,
          categories: [],
          applications: [],
        })
        .mockResolvedValueOnce({
          id: 'emp-1',
          first_name: 'E',
          last_name: 'One',
          description: null,
          address: null,
          profile_type: 'EMPLOYER',
          categories: [],
        });
      prisma.application.count.mockResolvedValue(0);
      prisma.application.findMany.mockResolvedValue([]);
      await service.reindexPending();
      expect(prisma.jobOffer.findMany).toHaveBeenCalled();
    });
  });
});
