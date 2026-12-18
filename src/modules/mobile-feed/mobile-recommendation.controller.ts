import {
  COUNTED_CONTACT,
  openApplicants,
} from '../business/subscription/applicant-access';
import { BusinessSubscriptionService } from '../business/subscription/business-subscription.service';
import {
  Controller,
  ForbiddenException,
  Get,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
  Optional,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  InteractionActor,
  InteractionKind,
  InteractionObject,
  InteractionSource,
  Prisma,
  ProfileType,
  ContactRecordOrigin,
  PaymentRequestType,
  PaymentRequestStatus,
  VerificationStatus,
} from '@prisma/client';
import { withCityFilter } from '../../common/queries/city-filter';
import {
  type CountryScope,
  countryRequestFromQuery,
  profileCountryWhere,
  resolveCountryScope,
  viewerCountry,
  withAnd,
} from '../../common/queries/country-scope';
import { PortfolioService } from '../portfolio/portfolio.service';
import {
  foldedText,
  pageAcross,
  pageByTier,
  searchClauses,
  searchTokens,
  sectorsOf,
  splitTiers,
} from '../../common/queries/text-search';
import {
  firstAcross,
  verifiedBeforeOthers,
  verifiedFirst,
  workerVerificationWhere,
} from '../auth/work-access/work-access';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { ProfileAuthGuard } from '../auth/guards/profile-auth.guard';
import { WorkAllowedGuard } from '../auth/guards/work-allowed.guard';
import { ActiveProfileGuard } from '../auth/guards/active-profile.guard';
import type { ProfileAuthenticatedRequest } from '../auth/guards/jwt-auth.guard';
import { MatchingService } from '../matching/matching.service';
import { siblingProfileIds } from '../person/person';
import { SystemConfigService } from '../system-config/system-config.service';
import { WalletService } from '../wallet/wallet.service';
import { WorkerSearchService } from '../worker-search/worker-search.service';
import type { Match } from '../worker-search/worker-document';
import { RecommendationContactService } from '../recommendation/recommendation-contact.service';
import { InteractionEventService } from '../recommendation-engine/interaction-event.service';
import { EngineRolloutService } from '../recommendation-engine/engine-rollout.service';
import { RecommendationEngineService } from '../recommendation-engine/recommendation-engine.service';
import { ProfileNotificationService } from '../profile-notification/profile-notification.service';

const WORKER_SELECT = {
  id: true,
  first_name: true,
  last_name: true,
  avatar_url: true,
  reliability_score: true,
  rating_avg: true,
  rating_count: true,
  description: true,
  portfolio_slug: true,
  // Address only — never phone or email. The public portfolio already shows it
  // (PortfolioHeader), whereas contact details are what the unlock fee buys.
  address: true,
  // Where the worker is, so a business looking past its own country sees it.
  country_code: true,
  country_name: true,
  city: true,
  verification_status: true,
  // Read for `hasLinkedin` only: the link itself goes with an application,
  // never into a search result.
  linkedin_url: true,
  // No `take: 1`: an employer choosing between workers needs every domain, and
  // truncating to one made a multi-skilled worker look like a specialist.
  categories: {
    select: { category: { select: { name: true } } },
  },
} as const;

/**
 * Which ranker produced the hits, for the diagnostic log only.
 *
 * `disabled` means no ranker ran at all because `matching.use_embeddings` is
 * off — distinct from a ranker that ran and matched nothing, which is what the
 * feed looked like from the outside before this was reported.
 */
type FeedEngine = 'v2' | 'legacy' | 'disabled';

/** Which of the three tiers actually answered. */
type FeedTier = 'ranked' | 'in_domain' | 'any_eligible';

type RecommendedWorker = {
  id: string;
  firstName: string;
  lastName: string;
  avatarUrl: string | null;
  reliabilityScore: number | null;
  ratingAvg: number | null;
  ratingCount: number;
  /** First domain, kept for the compact card. */
  categoryName: string | null;
  /** Every domain, for the detail page. */
  categoryNames: string[];
  description: string | null;
  address: string | null;
  /** ISO 3166-1 alpha-2; null when the worker gave none. */
  countryCode: string | null;
  countryName: string | null;
  city: string | null;
  /**
   * The « vérifié » badge. False is never spelled out as "not verified":
   * PENDING and REJECTED are moderation outcomes, and telling every employer
   * so punishes a worker for a review queue they do not control. Verified
   * workers are listed first.
   */
  isVerified: boolean;
  /**
   * The worker pasted a LinkedIn profile: a badge only. The link goes to the
   * employers of the jobs they apply to, not to everyone searching.
   */
  hasLinkedin: boolean;
  completedMissions: number;
  /**
   * How many times an employer paid to reach this worker, split by route.
   *
   * Demand rather than delivery: `completedMissions` says they finish what
   * they start, this says people want to hire them. Counts payments, not
   * distinct employers — a repeat client is a stronger signal, not a weaker
   * one.
   *
   * Split because the two routes mean different things. `mission` is an
   * employer who unlocked this worker through an application on a job they
   * posted; `direct` is one who went looking and paid to reach them cold. The
   * second is the purer demand signal, so a ranker should be able to weigh
   * them separately rather than being handed a total that hides the mix.
   */
  timesContacted: { total: number; mission: number; direct: number };
  portfolioSlug: string | null;
  /** Ranking order. Not a percentage to show — use `matchScore`. */
  score: number;
  /**
   * How well this worker fits the employer's trades, 0–1 (the « compatibilité »
   * to display). Null when there is no fit evidence: show nothing.
   */
  matchScore: number | null;
};

@ApiTags('Mobile — Recommendations')
@ApiBearerAuth()
@Controller('profile')
@UseGuards(ProfileAuthGuard)
export class MobileRecommendationController {
  private readonly logger = new Logger(MobileRecommendationController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly matching: MatchingService,
    private readonly systemConfig: SystemConfigService,
    private readonly wallet: WalletService,
    private readonly recommendationContact: RecommendationContactService,
    private readonly interactionEvents: InteractionEventService,
    private readonly rollout: EngineRolloutService,
    private readonly engine: RecommendationEngineService,
    private readonly portfolio: PortfolioService,
    // Appended: the specs construct this controller positionally.
    private readonly profileNotifications: ProfileNotificationService,
    @Optional()
    private readonly subscriptions?: BusinessSubscriptionService,
    // « Trouver des profils » on Typesense; absent → the Postgres search.
    @Optional()
    private readonly workerSearchIndex?: WorkerSearchService,
  ) {}

  @Get('worker-feed')
  @ApiOperation({
    summary: '[Mobile/EMPLOYER] Recommended worker profiles',
    description:
      'Semantic recommendations when similarity is enabled; otherwise workers in the domains this employer posts offers in, best reliability/rating first, then any eligible worker. Workers already contacted are still listed — an employer may pay to reach the same worker again.',
  })
  @ApiResponse({ status: 200, description: 'Ranked recommended workers' })
  @ApiResponse({ status: 403, description: 'Not an EMPLOYER profile' })
  async workerFeed(
    @Req() req: ProfileAuthenticatedRequest,
    @Query('limit') limit?: string,
  ): Promise<RecommendedWorker[]> {
    const profileId = req.user.profileId;
    await this.assertEmployer(profileId);

    const topN = this.parseLimit(limit, 20, 50);
    // Suggestions are the business's own country only, on every tier — the
    // fallbacks included. Other countries are a search filter, never a
    // suggestion.
    const scope = resolveCountryScope(
      await viewerCountry(this.prisma, profileId),
    );

    // Already-contacted workers are NOT excluded any more.
    //
    // An employer can reach the same worker as many times as they want, and
    // each unlock is a fresh payment — so hiding someone the moment they were
    // paid for once took the best-matched workers out of the feed permanently
    // and made a recurring hire harder than a first one. The ledger
    // (`contact_records`) is what records the repeats; the feed just ranks.
    //
    // A person's own other account (people): never suggested to itself.
    const {
      workers: served,
      engine,
      tier,
    } = await this.resolveWorkerFeed(
      profileId,
      topN,
      new Set(await siblingProfileIds(this.prisma, profileId)),
      scope,
    );

    // The feed degrades silently by design — every tier returns a plausible list
    // — so without this line a production feed serving `score: 0` from the SQL
    // fallback is indistinguishable from a ranker that genuinely scored everyone
    // 0. `engine=disabled tier=any_eligible` says "no ranker ran" at a glance.
    this.logger.log(
      `worker-feed profile=${profileId} engine=${engine} tier=${tier} count=${served.length} topScore=${served[0]?.score.toFixed(4) ?? 'n/a'}`,
    );

    // Recorded once on whatever tier actually answered, rather than at each of
    // the three exits. Without this the employer feed is frozen: the ranker
    // seen-suppresses on [PROFILE_VIEW, IMPRESSION_BATCH], and only workers
    // whose detail page was opened were ever suppressed — anyone merely
    // scrolled past resurfaced on every refresh.
    void this.interactionEvents.recordImpressions({
      actorId: profileId,
      actorType: InteractionActor.EMPLOYER,
      objectType: InteractionObject.WORKER_PROFILE,
      items: served.map((w) => ({ objectId: w.id })),
      surface: 'worker_feed',
      requestId: req.requestId,
    });

    return served;
  }

  /** The three tiers, best first: ranked → in-domain → any eligible worker. */
  private async resolveWorkerFeed(
    profileId: string,
    topN: number,
    contactedIds: Set<string>,
    scope: CountryScope,
  ): Promise<{
    workers: RecommendedWorker[];
    engine: FeedEngine;
    tier: FeedTier;
  }> {
    const { hits, engine } = await this.rankWorkers(
      profileId,
      topN,
      contactedIds,
    );
    // Re-checked here as well as at retrieval: the legacy index drops its
    // country filter while it is being rewritten (`countryMustClause`).
    const recommended = (
      await this.hydrate(
        hits.filter((h) => !contactedIds.has(h.id)),
        {
          scope,
        },
      )
    ).slice(0, topN);
    if (recommended.length > 0) {
      return { workers: recommended, engine, tier: 'ranked' };
    }

    const categoryIds = await this.employerCategoryIds(profileId);
    if (categoryIds.length > 0) {
      const inDomain = await this.hydrate(
        await this.eligibleWorkerHits(categoryIds, contactedIds, topN, scope),
      );
      if (inDomain.length > 0) {
        return { workers: inDomain, engine, tier: 'in_domain' };
      }
    }

    return {
      workers: await this.hydrate(
        await this.eligibleWorkerHits([], contactedIds, topN, scope),
      ),
      engine,
      tier: 'any_eligible',
    };
  }

  private async rankWorkers(
    profileId: string,
    topN: number,
    contactedIds: Set<string>,
  ): Promise<{
    hits: { id: string; score: number; matchScore?: number | null }[];
    engine: FeedEngine;
  }> {
    // Reported separately from the tier because the two answer different
    // questions: the tier says which list the employer got, `engine` says
    // whether a ranker was ever consulted. `disabled` is the one that matters —
    // the legacy ranker returns an empty array on its first line when
    // `matching.use_embeddings` is off, which is indistinguishable from
    // "nothing matched" everywhere downstream.
    if (!(await this.systemConfig.isSimilarityEnabled())) {
      return { hits: [], engine: 'disabled' };
    }

    if ((await this.rollout.versionFor(profileId)) === 'v2') {
      try {
        const ranked = await this.engine.recommendWorkersForEmployer(
          profileId,
          topN,
          { exclude: contactedIds },
        );
        if (ranked.length > 0) {
          return {
            hits: ranked.map((r) => ({
              id: r.id,
              score: r.score,
              matchScore: r.matchScore,
            })),
            engine: 'v2',
          };
        }
      } catch (err) {
        this.logger.warn(`v2 worker ranker failed for ${profileId}`, err);
      }
    }
    return {
      hits:
        (await this.matching.findMatchingWorkersForEmployerProfile(
          profileId,
          topN + contactedIds.size,
        )) ?? [],
      engine: 'legacy',
    };
  }

  private async employerCategoryIds(employerId: string): Promise<string[]> {
    const rows = await this.prisma.jobOffer.findMany({
      where: {
        employer_id: employerId,
        deleted_at: null,
        category_id: { not: null },
      },
      select: { category_id: true },
      distinct: ['category_id'],
    });
    return rows
      .map((r) => r.category_id)
      .filter((id): id is string => id !== null);
  }

  private async eligibleWorkerHits(
    categoryIds: string[],
    contactedIds: Set<string>,
    take: number,
    scope: CountryScope,
  ): Promise<{ id: string; score: number; matchScore?: number | null }[]> {
    const fees = await this.systemConfig.getFees();
    const where: Prisma.ProfileWhereInput = {
      ...profileCountryWhere(scope),
      profile_type: ProfileType.WORKER,
      status: 'ACTIVE',
      ...(await workerVerificationWhere(this.systemConfig)),
      deleted_at: null,
      reliability_score: { gte: fees.reliabilityScoreMin },
      ...(contactedIds.size > 0 ? { id: { notIn: [...contactedIds] } } : {}),
      ...(categoryIds.length > 0
        ? { categories: { some: { category_id: { in: categoryIds } } } }
        : {}),
    };
    // Verified first: the badge is what an employer trusts.
    const rows = await firstAcross(verifiedFirst(where), take, (w, t) =>
      this.prisma.profile.findMany({
        where: w,
        orderBy: [{ reliability_score: 'desc' }, { rating_avg: 'desc' }],
        take: t,
        select: { id: true },
      }),
    );
    return rows.map((r) => ({ id: r.id, score: 0 }));
  }

  @Get('worker-feed/:workerId')
  @ApiOperation({
    summary: '[Mobile/EMPLOYER] Recommended worker detail (+ contact fee)',
  })
  @ApiResponse({ status: 200, description: 'Worker detail' })
  @ApiResponse({ status: 404, description: 'Worker not found' })
  async workerDetail(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('workerId') workerId: string,
  ) {
    const profileId = req.user.profileId;
    await this.assertEmployer(profileId, workerId);

    // The employer pays it: their country's fee (contact-fees.ts).
    const employer = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { country_code: true },
    });
    const [hydrated, recommendationFee, walletBalance] = await Promise.all([
      this.hydrate([{ id: workerId, score: 0 }], { skipEligibility: true }),
      this.systemConfig.getRecommendationContactFee(employer?.country_code),
      this.wallet.getProfileWalletBalance(profileId),
    ]);
    const worker = hydrated[0];
    if (!worker) {
      throw new NotFoundException('Travailleur introuvable');
    }

    // Workers who predate slug-on-signup have none, because it used to be
    // minted only on the first realization upload — so the employer saw no
    // "Voir le portfolio" at all. `ensurePortfolioSlug` exists for exactly this
    // and is idempotent. A failure leaves the button hidden, which is a far
    // smaller problem than a detail page that will not load.
    if (!worker.portfolioSlug) {
      worker.portfolioSlug = await this.portfolio
        .ensurePortfolioSlug(workerId)
        .catch((err) => {
          this.logger.warn(
            `Could not mint a portfolio slug for worker=${workerId}`,
            err,
          );
          return null;
        });
    }

    void this.interactionEvents.record({
      actorId: profileId,
      actorType: InteractionActor.EMPLOYER,
      kind: InteractionKind.PROFILE_VIEW,
      objectType: InteractionObject.WORKER_PROFILE,
      objectId: workerId,
      source: InteractionSource.SERVER,
      surface: 'worker_detail',
      requestId: req.requestId,
    });
    // Tells the worker. Deduplicated per employer/worker per day inside, which
    // matters here: the contact drawer and every refetch hit this endpoint too.
    void this.profileNotifications.notifyProfileView(profileId, workerId);

    return { worker, recommendationFee, walletBalance };
  }

  @Post('recommended-workers/:workerId/contact/pay-wallet')
  @UseGuards(ActiveProfileGuard, WorkAllowedGuard)
  @ApiOperation({
    summary: '[Mobile/EMPLOYER] Pay a recommended worker contact via wallet',
  })
  async payWallet(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('workerId') workerId: string,
    @Query('countries') countries?: string,
    @Query('allCountries') allCountries?: string,
  ) {
    const profileId = req.user.profileId;
    await this.assertEmployer(profileId);
    return this.recommendationContact.payWithWallet(
      profileId,
      workerId,
      countryRequestFromQuery({ countries, allCountries }),
    );
  }

  @Post('recommended-workers/:workerId/contact/pay-mobile')
  @UseGuards(ActiveProfileGuard, WorkAllowedGuard)
  @ApiOperation({
    summary:
      '[Mobile/EMPLOYER] Create a mobile-money payment for a recommended worker contact',
  })
  async payMobile(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('workerId') workerId: string,
    @Query('countries') countries?: string,
    @Query('allCountries') allCountries?: string,
  ) {
    const profileId = req.user.profileId;
    await this.assertEmployer(profileId);
    return this.recommendationContact.createMobilePaymentUrl(
      profileId,
      workerId,
      countryRequestFromQuery({ countries, allCountries }),
    );
  }

  @Get('worker-search')
  @ApiOperation({
    summary:
      '[Mobile/EMPLOYER] Search all workers (name/description + filters)',
  })
  @ApiResponse({ status: 200, description: 'Paginated worker search results' })
  @ApiResponse({ status: 403, description: 'Not an EMPLOYER profile' })
  async workerSearch(
    @Req() req: ProfileAuthenticatedRequest,
    @Query('q') q?: string,
    @Query('categoryId') categoryId?: string,
    @Query('minReliability') minReliability?: string,
    @Query('minRating') minRating?: string,
    @Query('city') city?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('countries') countries?: string,
    @Query('allCountries') allCountries?: string,
  ): Promise<{
    items: (RecommendedWorker & {
      /** `exact`: every word found; `close`: some of them, or near in meaning. */
      match?: Match;
    })[];
    total: number;
    /** The countries searched; null for every country. */
    countries: string[] | null;
    /** Results, but none with every word: the page shows « Profils proches ». */
    closeOnly?: boolean;
    /**
     * When nothing has every word: how many would, searched wider. Each is a
     * one-click way out of an empty or close-only page.
     */
    widen?: {
      otherCountries: number;
      words: { q: string; count: number }[];
    } | null;
  }> {
    await this.assertEmployer(req.user.profileId);
    const own = await siblingProfileIds(this.prisma, req.user.profileId);
    // The business's own country unless it asked for others, explicitly.
    const scope = resolveCountryScope(
      await viewerCountry(this.prisma, req.user.profileId),
      countryRequestFromQuery({ countries, allCountries }),
    );

    const take = this.parseLimit(pageSize, 20, 100);
    const pageNum = Math.max(0, Number.parseInt(page ?? '0', 10) || 0);
    const skip = pageNum * take;

    let where: Prisma.ProfileWhereInput = {
      profile_type: ProfileType.WORKER,
      status: 'ACTIVE',
      ...(await workerVerificationWhere(this.systemConfig)),
      deleted_at: null,
      // A person's own other account (people): never suggested to itself.
      ...(own.length > 0 ? { NOT: { id: { in: own } } } : {}),
    };
    if (categoryId) {
      where.categories = { some: { category_id: categoryId } };
    }
    const rel = Number(minReliability);
    if (minReliability && Number.isFinite(rel)) {
      where.reliability_score = { gte: rel };
    }
    const rating = Number(minRating);
    if (minRating && Number.isFinite(rating)) {
      where.rating_avg = { gte: rating };
    }
    // Every filter but the country: the « other countries » count reads it.
    const anyCountryWhere = withCityFilter(where, city);
    where = withAnd(where, profileCountryWhere(scope));
    // Structured `city` first, free-text `address` as the fallback.
    where = withCityFilter(where, city);

    const find = (w: Prisma.ProfileWhereInput, s: number, t: number) =>
      this.prisma.profile.findMany({
        where: w,
        select: WORKER_SELECT,
        skip: s,
        take: t,
        orderBy: [{ reliability_score: 'desc' }, { rating_avg: 'desc' }],
      });

    // Forgiving text search over name, trades and description — accents,
    // word order, partial words, other forms and misspellings — then the
    // rest of the sector: « developpeur » also lists the workers of
    // Informatique (common/queries/text-search.ts).
    let profiles: Awaited<ReturnType<typeof find>>;
    let total: number;
    const tokens = searchTokens(q);
    // Ranked on Typesense when it answers: every word first, then close ones
    // (some words, or near in meaning). It only orders: the filters above are
    // applied here, on its ids, and the cards come from Postgres.
    const ranked =
      tokens.length > 0 && q && this.workerSearchIndex
        ? await this.workerSearchIndex.search(q, scope)
        : null;
    let matchById: Map<string, Match> | null = null;
    let widen: {
      otherCountries: number;
      words: { q: string; count: number }[];
    } | null = null;
    if (ranked) {
      const allowed = await this.idsWhere(
        where,
        ranked.map((r) => r.id),
      );
      const kept = ranked.filter((r) => allowed.has(r.id));
      matchById = new Map(kept.map((r) => [r.id, r.match]));
      total = kept.length;
      const pageIds = kept.slice(skip, skip + take).map((r) => r.id);
      const order = new Map(pageIds.map((id, i) => [id, i]));
      profiles =
        pageIds.length === 0
          ? []
          : (await find({ id: { in: pageIds } }, 0, pageIds.length)).sort(
              (a, b) => order.get(a.id)! - order.get(b.id)!,
            );
      if (!kept.some((r) => r.match === 'exact')) {
        widen = await this.widenCounts(
          q!,
          tokens,
          scope,
          where,
          anyCountryWhere,
        );
      }
    } else if (tokens.length > 0) {
      const { match, direct } = searchClauses(
        tokens,
        {
          // Names and trades are short: a misspelling still finds them
          // (« Mabialla », « plombir »).
          fuzzy: foldedText(
            Prisma.sql`p.first_name`,
            Prisma.sql`p.last_name`,
            Prisma.sql`trades.names`,
          ),
          exact: [foldedText(Prisma.sql`p.description`)],
        },
        await sectorsOf(this.prisma, tokens),
        (ids) => Prisma.sql`EXISTS (
          SELECT 1 FROM profile_categories pc
          WHERE pc.profile_id = p.id AND pc.category_id::text IN (${ids})
        )`,
      );
      const verifiedSql = (await this.systemConfig.unverifiedCanWork())
        ? Prisma.sql`TRUE`
        : Prisma.sql`p.verification_status = 'VERIFIED'`;
      const hits = await this.prisma.$queryRaw<
        { id: string; direct: boolean }[]
      >`
        SELECT p.id, ${direct} AS direct
        FROM profiles p
        LEFT JOIN LATERAL (
          SELECT string_agg(c.name, ' ') AS names
          FROM profile_categories pc
          JOIN job_categories c ON c.id = pc.category_id
          WHERE pc.profile_id = p.id
        ) trades ON true
        WHERE p.deleted_at IS NULL
          AND p.profile_type = 'WORKER'
          AND p.status = 'ACTIVE'
          AND ${verifiedSql}
          AND ${match}
      `;
      // By id, so the search composes with the filters above — the city
      // filter included, which also lives in `where.AND`.
      // Each relevance tier verified first: the badge is what an employer
      // trusts, the match still comes before it.
      const within = (ids: string[]) => ({ ...where, id: { in: ids } });
      ({ rows: profiles, total } = await pageAcross(
        splitTiers(hits)
          .filter((ids) => ids.length > 0)
          .flatMap((ids) => verifiedFirst(within(ids))),
        skip,
        take,
        {
          count: (w) => this.prisma.profile.count({ where: w }),
          rows: (w, s, t) => find(w, s, t),
        },
      ));
    } else {
      ({ rows: profiles, total } = await pageAcross(
        verifiedFirst(where),
        skip,
        take,
        {
          count: (w) => this.prisma.profile.count({ where: w }),
          rows: (w, s, t) => find(w, s, t),
        },
      ));
    }

    const ids = profiles.map((p) => p.id);
    const [endCounts, contactCounts] =
      ids.length === 0
        ? [[], []]
        : await Promise.all([
            this.prisma.application.groupBy({
              by: ['worker_id'],
              where: { worker_id: { in: ids }, status: 'END' },
              _count: { _all: true },
            }),
            this.prisma.contactRecord.groupBy({
              by: ['worker_id', 'origin'],
              where: { worker_id: { in: ids }, ...COUNTED_CONTACT },
              _count: { _all: true },
            }),
          ]);
    const endById = new Map(endCounts.map((c) => [c.worker_id, c._count._all]));
    const contactedById = this.tallyContacts(contactCounts);

    const items = profiles.map((p) =>
      this.toCard(
        p,
        endById.get(p.id) ?? 0,
        0,
        contactedById.get(p.id) ?? { total: 0, mission: 0, direct: 0 },
      ),
    );
    if (!matchById) {
      return { items, total, countries: scope ? [...scope] : null };
    }
    return {
      items: items.map((item) => ({
        ...item,
        match: matchById.get(item.id) ?? 'exact',
      })),
      total,
      countries: scope ? [...scope] : null,
      closeOnly: total > 0 && ![...matchById.values()].includes('exact'),
      widen,
    };
  }

  /** Which of `ids` pass `where`. */
  private async idsWhere(
    where: Prisma.ProfileWhereInput,
    ids: string[],
  ): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.prisma.profile.findMany({
      where: { ...where, id: { in: ids } },
      select: { id: true },
    });
    return new Set(rows.map((r) => r.id));
  }

  /**
   * How many profiles have every word when the search is widened: each word
   * alone (a search of several), and the same search in every other country.
   * Counted through the same filters as the page. Null: nothing to offer.
   */
  private async widenCounts(
    q: string,
    tokens: string[],
    scope: CountryScope,
    where: Prisma.ProfileWhereInput,
    anyCountryWhere: Prisma.ProfileWhereInput,
  ): Promise<{
    otherCountries: number;
    words: { q: string; count: number }[];
  } | null> {
    if (!this.workerSearchIndex) return null;
    const words = tokens.length > 1 ? tokens : [];
    const lists = await this.workerSearchIndex.exactIds([
      ...words.map((w) => ({ q: w, scope })),
      ...(scope ? [{ q, scope, outside: true }] : []),
    ]);
    if (!lists) return null;
    const counts = await Promise.all(
      lists.map(
        async (ids, i) =>
          (await this.idsWhere(i < words.length ? where : anyCountryWhere, ids))
            .size,
      ),
    );
    const out = {
      otherCountries: scope ? counts[words.length] : 0,
      words: words
        .map((w, i) => ({ q: w, count: counts[i] }))
        .filter((w) => w.count > 0),
    };
    return out.otherCountries > 0 || out.words.length > 0 ? out : null;
  }

  // --- helpers ---

  private async hydrate(
    hits: { id: string; score: number; matchScore?: number | null }[],
    opts: { skipEligibility?: boolean; scope?: CountryScope } = {},
  ): Promise<RecommendedWorker[]> {
    if (hits.length === 0) return [];
    const ids = hits.map((h) => h.id);

    // Whatever the caller: a WORKER that is live and not archived. The detail
    // route skips only the feed's quality bar (verification, reliability) —
    // it used to skip everything, and returned any profile by id, employers
    // and archived accounts included, address and all (pentest A2-F06, #862).
    const always = {
      id: { in: ids },
      profile_type: 'WORKER' as const,
      deleted_at: null,
      status: 'ACTIVE' as const,
      ...profileCountryWhere(opts.scope ?? null),
    };
    const where = opts.skipEligibility
      ? always
      : {
          ...always,
          // Archiving a profile only writes `deleted_at` — it leaves `status`
          // and `verification_status` untouched (`bulkSoftDeleteProfiles`). The
          // SQL fallback tiers filter on it, but tier 1's ids come from Qdrant,
          // where a point outlives the profile until the next sweep. Without
          // this an archived worker keeps being recommended, and the employer
          // pays a contact fee to reach someone who is gone. (`deleted_at` and
          // `status` now come from `always` above.)
          ...(await workerVerificationWhere(this.systemConfig)),
          reliability_score: {
            gte: (await this.systemConfig.getFees()).reliabilityScoreMin,
          },
        };

    const [profiles, endCounts, contactCounts] = await Promise.all([
      this.prisma.profile.findMany({ where, select: WORKER_SELECT }),
      this.prisma.application.groupBy({
        by: ['worker_id'],
        where: { worker_id: { in: ids }, status: 'END' },
        _count: { _all: true },
      }),
      // Grouped, not counted per worker: a feed of 50 would otherwise be 50
      // round-trips for a number shown on a card. Grouped by origin too, so
      // the split costs the same single query as the total.
      this.prisma.contactRecord.groupBy({
        by: ['worker_id', 'origin'],
        where: { worker_id: { in: ids }, ...COUNTED_CONTACT },
        _count: { _all: true },
      }),
    ]);

    const endById = new Map(endCounts.map((c) => [c.worker_id, c._count._all]));
    const contactedById = this.tallyContacts(contactCounts);
    const byId = new Map(profiles.map((p) => [p.id, p]));
    const scoreById = new Map(hits.map((h) => [h.id, h.score]));
    const matchById = new Map(hits.map((h) => [h.id, h.matchScore ?? null]));

    return verifiedBeforeOthers(
      ids
        .map((id) => byId.get(id))
        .filter((p): p is NonNullable<typeof p> => Boolean(p)),
    ).map((p) =>
      this.toCard(
        p,
        endById.get(p.id) ?? 0,
        scoreById.get(p.id) ?? 0,
        contactedById.get(p.id) ?? { total: 0, mission: 0, direct: 0 },
        matchById.get(p.id) ?? null,
      ),
    );
  }

  private toCard(
    p: {
      id: string;
      first_name: string;
      last_name: string;
      avatar_url: string | null;
      reliability_score: number | null;
      rating_avg: number | null;
      rating_count: number;
      description: string | null;
      portfolio_slug: string | null;
      address?: string | null;
      country_code?: string | null;
      country_name?: string | null;
      city?: string | null;
      verification_status?: string | null;
      linkedin_url?: string | null;
      categories: { category: { name: string } | null }[];
    },
    completedMissions: number,
    score: number,
    timesContacted: { total: number; mission: number; direct: number },
    matchScore: number | null = null,
  ): RecommendedWorker {
    return {
      id: p.id,
      firstName: p.first_name,
      lastName: p.last_name,
      avatarUrl: p.avatar_url,
      reliabilityScore: p.reliability_score,
      ratingAvg: p.rating_avg,
      ratingCount: p.rating_count,
      categoryName: p.categories[0]?.category?.name ?? null,
      categoryNames: p.categories
        .map((c) => c.category?.name)
        .filter((n): n is string => Boolean(n)),
      description: p.description,
      address: p.address ?? null,
      countryCode: p.country_code ?? null,
      countryName: p.country_name ?? null,
      city: p.city ?? null,
      isVerified: p.verification_status === VerificationStatus.VERIFIED,
      hasLinkedin: Boolean(p.linkedin_url),
      completedMissions,
      timesContacted,
      portfolioSlug: p.portfolio_slug,
      score,
      matchScore,
    };
  }

  /** groupBy([worker_id, origin]) rows → per-worker {total, mission, direct}. */
  private tallyContacts(
    rows: {
      worker_id: string;
      origin: ContactRecordOrigin;
      _count: { _all: number };
    }[],
  ): Map<string, { total: number; mission: number; direct: number }> {
    const byWorker = new Map<
      string,
      { total: number; mission: number; direct: number }
    >();
    for (const r of rows) {
      const entry = byWorker.get(r.worker_id) ?? {
        total: 0,
        mission: 0,
        direct: 0,
      };
      const n = r._count._all;
      entry.total += n;
      if (r.origin === ContactRecordOrigin.MISSION) entry.mission += n;
      else entry.direct += n;
      byWorker.set(r.worker_id, entry);
    }
    return byWorker;
  }

  private parseLimit(value: string | undefined, fallback: number, max: number) {
    const n = Number.parseInt(value ?? '', 10);
    if (Number.isNaN(n) || n <= 0) return fallback;
    return Math.min(n, max);
  }

  /** `workerId`: the one profile read, open to a business they applied to. */
  private async assertEmployer(
    profileId: string,
    workerId?: string,
  ): Promise<void> {
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { profile_type: true },
    });
    if (!profile) {
      throw new ForbiddenException('Profil introuvable');
    }
    if (profile.profile_type !== ProfileType.EMPLOYER) {
      throw new ForbiddenException('Réservé aux employeurs');
    }
    if (
      workerId &&
      this.subscriptions &&
      (await openApplicants(this.prisma, profileId, [workerId])).size > 0
    ) {
      return;
    }
    // A business uses the preselection when its plan includes it.
    await this.subscriptions?.assertFeature(profileId, 'preselection');
  }
}
