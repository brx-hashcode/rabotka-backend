import {
  BUSINESS_IDENTITY_SELECT,
  publicEmployerName,
} from '../business/public-employer';
import {
  type CountryScope,
  offerCountrySql,
  resolveCountryScope,
  viewerCountry,
} from '../../common/queries/country-scope';
import { seatsFull, statusForSeats, takenSeats } from './utils/offer-seats';
import {
  AdminCacheService,
  ADMIN_LIST_TTL_SECONDS,
} from '../../common/services/cache/admin-cache.service';
import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  InternalServerErrorException,
  Inject,
  Optional,
} from '@nestjs/common';
import {
  autoRefuseColumns,
  autoRefuseView,
} from '../business/automations/automations';
import { normalizeQuestions, ownerQuestion } from './offer-questions';
import { rescoreAnswers } from './answer-rescore';
import { BusinessSubscriptionService } from '../business/subscription/business-subscription.service';
import Redis from 'ioredis';
import { REDIS_CONNECTION } from '../../common/services/redis/redis.constants';
import { JobNotificationProcessor } from './notification/job-notification.processor';
import { deletedAtFilter } from '../../common/utils/soft-delete.util';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { assertCanWork } from '../auth/work-access/work-access';
import {
  isWorkerHardBlocked,
  hardBlockMessage,
} from '../penalty/penalty.utils';
import { MailService } from '../mail/mail.service';
import { SystemConfigService } from '../system-config/system-config.service';
import { WalletService } from '../wallet/wallet.service';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { JOB_OFFER_CLOSED, type JobOfferClosedEvent } from './job-offer.events';
import {
  DATE_NOT_AHEAD_MESSAGE,
  MIN_HOURS_FROM_NOW,
} from './job-offer.constants';
import { AdminNotificationEvent } from '../../common/events/admin-notification.events';
import { BotNotificationService } from '../bot/services/bot-notification.service';
import { MatchingService } from '../matching/matching.service';
import type { Coordinates } from '../../common/services/geocoding/geocoding.service';
import {
  haversineKm,
  proximityScore,
  urgencyScore,
  URGENCY_HALF_LIFE_HOURS,
} from '../../common/services/geocoding/geo.utils';
import { CreateJobOfferDto } from './dto/create-job-offer.dto';
import { AdminUpdateJobOfferDto } from './dto/admin-update-job-offer.dto';
import { UpdateJobOfferDto } from './dto/update-job-offer.dto';
import {
  describeJobOfferChanges,
  type JobOfferTerms,
} from './utils/job-offer-changes.util';
import {
  generateJobReference,
  isValidReferenceShape,
  normalizeJobReference,
} from './utils/job-reference.util';
import { closesOnFill, isDatedMission } from './utils/employment-type.util';
import { TERMINAL_JOB_OFFER_STATUSES } from './utils/job-offer-status.util';
import { offerNotificationLinks } from './utils/offer-notification-links';
import { isEmployerCoveredAtJobLevel } from '../contact-unlock/employer-coverage';
import {
  AccountStatus,
  ApplicationStatus,
  AssignmentStatus,
  EmploymentType,
  JobOfferStatus,
  PaymentFlow,
  Prisma,
  ApplicationCancelledBy,
  ExternalApplicationStatus,
  RejectionSource,
} from '@prisma/client';
import { cancellationPatch } from '../application/application.constants';
import { GeoService } from '../geo/geo.service';
import { ExchangeRateService } from '../../common/services/fx/exchange-rate.service';
import { isCfa } from '../../common/services/fx/local-price';
import {
  formatOfferMoney,
  OFFER_CURRENCIES,
  offerCurrencyFor,
} from '../../common/services/fx/offer-currency';
import { siblingProfileIds } from '../person/person';
import { InteractionEventService } from '../recommendation-engine/interaction-event.service';
import {
  InteractionActor,
  InteractionKind,
  InteractionObject,
  InteractionSource,
} from '@prisma/client';
import {
  PROFILES_ARCHIVED,
  PROFILES_RESTORED,
  type ProfilesArchivedEvent,
  type ProfilesRestoredEvent,
} from '../profile/profile-lifecycle.events';
import {
  hiddenWhilePending,
  OFFER_APPROVAL_REQUESTED_EVENT,
  offerApproval,
  type OfferActor,
  publishStatus,
} from './offer-approval';

const REFERENCE_MAX_ATTEMPTS = 5;

/**
 * Statuses from which an employer may delete their own offer: it is either still
 * open (ACTIVE) or dead (EXPIRED) — never engaged (filled / in progress /
 * completed). The no-candidate / no-assignment guard is enforced on top.
 */
const EMPLOYER_DELETABLE_JOB_OFFER_STATUSES: JobOfferStatus[] = [
  JobOfferStatus.ACTIVE,
  JobOfferStatus.EXPIRED,
];

/**
 * Applications that commit the employer to a worker: a contact unlock in
 * flight, a hire, a started or finished mission. Any one of them blocks an
 * employer delete. Candidates still waiting (PENDING / VIEWED) do not — they
 * are closed with the offer and told so.
 */
const EMPLOYER_DELETE_BLOCKING_APPLICATION_STATUSES: ApplicationStatus[] = [
  ApplicationStatus.WAITING_PAYMENT,
  ApplicationStatus.ACCEPTED,
  ApplicationStatus.STARTED,
  ApplicationStatus.END,
];

/**
 * Applications holding a slot on an offer — the same set `accept()` counts
 * against `quantity`, plus STARTED. An edit may not lower `quantity` below it.
 */
const SLOT_HOLDING_APPLICATION_STATUSES: ApplicationStatus[] = [
  ApplicationStatus.WAITING_PAYMENT,
  ApplicationStatus.ACCEPTED,
  ApplicationStatus.STARTED,
];

/** Candidates told when an edit changes the pay, date or place. */
const EDIT_NOTIFIED_APPLICATION_STATUSES: ApplicationStatus[] = [
  ApplicationStatus.PENDING,
  ApplicationStatus.VIEWED,
  ApplicationStatus.WAITING_PAYMENT,
  ApplicationStatus.ACCEPTED,
];

/** Assignments that mean a worker was actually engaged on the offer. */
const EMPLOYER_DELETE_BLOCKING_ASSIGNMENT_STATUSES: AssignmentStatus[] = [
  AssignmentStatus.CONFIRMED,
  AssignmentStatus.COMPLETED,
];

/**
 * Keyset cursor for the open-slots feed. Carries every column the query orders
 * by, so paging can resume at an exact position instead of guessing from an id.
 */
type OpenSlotsCursor = {
  /** Null for an offer with no closing date — those sort last. */
  scheduledAt: Date | null;
  createdAt: Date;
  id: string;
};

function encodeOpenSlotsCursor(row: {
  scheduled_at: Date | null;
  created_at: Date;
  id: string;
}): string {
  // An empty first segment encodes "no closing date". It has to be
  // representable: undated offers sort last, so a cursor landing on one must be
  // able to say so, or the next page restarts from the dated rows.
  const raw = `${row.scheduled_at?.toISOString() ?? ''}|${row.created_at.toISOString()}|${row.id}`;
  return Buffer.from(raw, 'utf8').toString('base64url');
}

/**
 * Returns null for anything unparseable — including the old id-only cursors,
 * which have no meaning under keyset paging. A bad cursor restarts from the
 * first page rather than throwing at a user mid-scroll.
 */
function decodeOpenSlotsCursor(cursor?: string): OpenSlotsCursor | null {
  if (!cursor) return null;
  try {
    const [scheduledAt, createdAt, id] = Buffer.from(cursor, 'base64url')
      .toString('utf8')
      .split('|');
    // `scheduledAt` may legitimately be empty — that is the undated marker.
    if (scheduledAt === undefined || !createdAt || !id) return null;
    const scheduled = scheduledAt === '' ? null : new Date(scheduledAt);
    const created = new Date(createdAt);
    if (
      (scheduled !== null && Number.isNaN(scheduled.getTime())) ||
      Number.isNaN(created.getTime())
    ) {
      return null;
    }
    return { scheduledAt: scheduled, createdAt: created, id };
  } catch {
    return null;
  }
}
const TITLE_MIN = 5;
const TITLE_MAX = 100;
const DESCRIPTION_MIN = 20;
// The DTO's bound, and the offer writer's: an AI-written offer (six parts)
// runs past 1 000 characters and must still publish.
const DESCRIPTION_MAX = 2500;
// A floor that catches typos (« 5 » for 5 000). There is no ceiling: an
// offer's pay is the employer's to set, and a senior contract can be worth
// many times a mission's. Only the column's size (the DTO's @Max) bounds it.
const AMOUNT_MIN_FCFA = 1000;

/** What an offer's pay may be, in its own currency: at least `min`. */
export type AmountRules = {
  currency: string;
  min: number;
};
/** The rules for an offer's pay, with the currencies the employer may pick. */
export type OfferAmountRules = AmountRules & { choices: string[] };
const FCFA_RULES: AmountRules = {
  currency: 'XAF',
  min: AMOUNT_MIN_FCFA,
};
const ADDRESS_MIN = 10;
const NOTE_MAX = 500;
const QUANTITY_MIN = 1;
const QUANTITY_MAX = 100;

export type AdminJobOfferListItem = {
  id: string;
  reference: string;
  title: string;
  category: { id: string; name: string } | null;
  description: string;
  /** Null for an offer with no closing date — CDI/CDD/STAGE. */
  scheduledAt: string | null;
  employmentType: EmploymentType;
  /**
   * Null when the employer named no price — «Laisser vide si pas de prix fixe».
   * This was `number`, and the mappers coerced with `Number(offer.amount)`,
   * which turns null into 0. The back office then showed «0 FCFA» for an
   * open price, and saving the form wrote that 0 back over the null.
   */
  amount: number | null;
  /** The currency `amount` is in (USD in the DRC, XAF/XOF in the CFA zone). */
  currency: string;
  paymentFlow: PaymentFlow | null;
  /** Null for a remote job — render `isRemote` instead of an empty line. */
  address: string | null;
  isRemote: boolean;
  /** The structured location. Absent here, the admin form's country and city
      selects rendered empty for an offer that has both. */
  city: string | null;
  countryCode: string | null;
  countryName: string | null;
  note: string | null;
  quantity: number | null;
  status: string;
  employerName: string;
  employerEmail: string | null;
  employerPhone: string;
  employerAvatarUrl: string | null;
  employerId: string;
  /** Posted by a business account (business.rabotka.work), not the app. */
  employerIsBusiness: boolean;
  applicationsCount: number;
  createdAt: string;
  updatedAt: string;
  /**
   * Set when the offer was deleted (by its employer) or archived (by an
   * admin). `status` is left as it was, so this is the only field that says
   * the offer is gone.
   */
  deletedAt: string | null;
  vectorIndexedAt: string | null;

  /**
   * Everything the offer touches, aggregated per offer.
   *
   * An offer read on its own says what was asked for, never what came of it —
   * whether anyone applied, whether anyone was hired, whether the contact was
   * ever paid for. These carry that, and they are what the analytics export
   * turns into a funnel.
   */
  applicationsPending: number;
  applicationsAccepted: number;
  applicationsRejected: number;
  applicationsCancelled: number;
  /** Assignments: the applications that became actual engagements. */
  hiredCount: number;
  completedCount: number;
  cancelledAssignmentsCount: number;
  noShowCount: number;
  /** Names of the workers assigned to this offer, in assignment order. */
  workerNames: string[];
  /** Contact unlocks — the paid connection between employer and worker. */
  unlockAttempts: number;
  unlocksCompleted: number;
  unlockEmployerPaid: number;
  unlockWorkerPaid: number;
  unlockRevenue: number;
  /** The employer's own unlock fee for the offer, paid up front. */
  employerUnlockPaid: boolean;
  /** Penalties raised on this offer's applications. */
  penaltiesCount: number;
  unpaidPenaltiesCount: number;
  penaltiesAmount: number;
  /** Ratings left on this offer's assignments, both directions. */
  ratingAvg: number | null;
  ratingCount: number;
};

/**
 * The per-offer aggregates, split out from the list item so the list and the
 * detail endpoint fill them the same way instead of each growing its own
 * counting logic.
 */
type JobOfferAggregates = Pick<
  AdminJobOfferListItem,
  | 'applicationsPending'
  | 'applicationsAccepted'
  | 'applicationsRejected'
  | 'applicationsCancelled'
  | 'hiredCount'
  | 'completedCount'
  | 'cancelledAssignmentsCount'
  | 'noShowCount'
  | 'workerNames'
  | 'unlockAttempts'
  | 'unlocksCompleted'
  | 'unlockEmployerPaid'
  | 'unlockWorkerPaid'
  | 'unlockRevenue'
  | 'penaltiesCount'
  | 'unpaidPenaltiesCount'
  | 'penaltiesAmount'
  | 'ratingAvg'
  | 'ratingCount'
>;

/** An offer nothing has happened to yet — zeros, not absent fields. */
const emptyJobOfferAggregates = (): JobOfferAggregates => ({
  applicationsPending: 0,
  applicationsAccepted: 0,
  applicationsRejected: 0,
  applicationsCancelled: 0,
  hiredCount: 0,
  completedCount: 0,
  cancelledAssignmentsCount: 0,
  noShowCount: 0,
  workerNames: [],
  unlockAttempts: 0,
  unlocksCompleted: 0,
  unlockEmployerPaid: 0,
  unlockWorkerPaid: 0,
  unlockRevenue: 0,
  penaltiesCount: 0,
  unpaidPenaltiesCount: 0,
  penaltiesAmount: 0,
  ratingAvg: null,
  ratingCount: 0,
});

export type AdminJobOfferApplicationItem = {
  id: string;
  workerName: string;
  workerEmail: string | null;
  workerPhone: string;
  workerAvatarUrl: string | null;
  workerId: string;
  status: string;
  penaltyApplied: boolean;
  penaltyAmount: number | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  createdAt: string;
};

export type AdminJobOfferDetailResponse = AdminJobOfferListItem & {
  applications: AdminJobOfferApplicationItem[];
};

/**
 * Filters behind the admin job list. Named rather than inlined because the
 * cached wrapper and the loader underneath it have to agree on the shape — the
 * cache key is derived from this object, so a field that reaches only one of
 * the two would be a filter that silently serves the wrong cached page.
 */
export type AdminJobOfferListParams = {
  page: number;
  limit: number;
  q?: string;
  status?: JobOfferStatus[];
  employment_type?: EmploymentType[];
  payment_flow?: PaymentFlow[];
  /** ISO 3166-1 alpha-2. */
  country_code?: string[];
  amount_min?: number;
  amount_max?: number;
  deleted?: boolean;
};

/** One value of a breakdown and how many live offers have it; null: not set. */
export type AdminJobOfferCount<T extends string> = {
  value: T | null;
  count: number;
};

/** `GET admin/job-offers/stats`: the Missions page's cards, over live offers. */
export type AdminJobOfferStats = {
  total: number;
  status: AdminJobOfferCount<JobOfferStatus>[];
  paymentFlow: AdminJobOfferCount<PaymentFlow>[];
  employmentType: AdminJobOfferCount<EmploymentType>[];
  /** By country, the most first; remote offers have none. */
  country: AdminJobOfferCount<string>[];
};

export type JobOfferListItem = {
  id: string;
  reference: string;
  title: string;
  description: string;
  scheduled_at: Date | null;
  amount: number | null;
  /** The currency `amount` is in (USD in the DRC, XAF/XOF in the CFA zone). */
  currency: string;
  payment_flow: PaymentFlow | null;
  /** Null for a remote job — render `is_remote` instead of an empty line. */
  address: string | null;
  is_remote: boolean;
  employment_type: EmploymentType;
  /** Where the job actually is. An address alone hides the city and country. */
  city: string | null;
  country_name: string | null;
  note: string | null;
  quantity: number | null;
  acceptedCount: number;
  status: string;
  /** Set when the employer closed it themselves, cleared on republishing. */
  closedAt: Date | null;
  employer_id: string;
  created_at: Date;
};

/** Everyone an offer's « N/M postes » counts. */
const HIRED_APPLICATION_STATUSES: ApplicationStatus[] = [
  ApplicationStatus.WAITING_PAYMENT,
  ApplicationStatus.ACCEPTED,
  ApplicationStatus.STARTED,
  ApplicationStatus.END,
];

/**
 * An offer as a WORKER may see it.
 *
 * The employer's phone used to be here. `findById` backs the worker's job feed,
 * job detail and saved jobs, and `toWorkerJobShape` spreads the whole object
 * into the response — so every worker received the phone of the employer
 * behind every offer they scrolled past, without applying, let alone paying.
 * Removed from the type as well as the query, so putting it back fails to
 * compile instead of shipping.
 */
export type JobOfferDetail = JobOfferListItem & {
  /** For the employer's edit form, which needs the ids behind the labels. */
  category_id: string | null;
  country_code: string | null;
  /** « Photo de l'offre »; set through its own upload route. */
  cover_url: string | null;
  /**
   * « Questions aux candidats », with what the owner set as accepted. Only
   * the owner may see `knockout` / `accepted`: other readers get
   * `candidateQuestion` (see the controller).
   */
  questions?: ReturnType<typeof ownerQuestion>[];
  employer?: {
    id: string;
    first_name: string;
    last_name: string;
    reliability_score: number | null;
    avatar_url: string | null;
    rating_avg: number | null;
    rating_count: number;
  };
};

@Injectable()
export class JobOfferService {
  private readonly logger = new Logger(JobOfferService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    private readonly systemConfigService: SystemConfigService,
    private readonly walletService: WalletService,
    private readonly botNotification: BotNotificationService,
    private readonly eventEmitter: EventEmitter2,
    private readonly matchingService: MatchingService,
    @Inject(REDIS_CONNECTION) private readonly redis: Redis,
    private readonly cache: AdminCacheService,
    private readonly geo: GeoService,
    private readonly jobNotification: JobNotificationProcessor,
    private readonly interactionEvents: InteractionEventService,
    // Appended and optional: the specs build this service positionally.
    @Optional()
    private readonly subscriptions?: BusinessSubscriptionService,
    @Optional()
    private readonly fx?: ExchangeRateService,
  ) {}

  /**
   * The currency an employer's offers pay in: its organisation's country's
   * (a business), else its own (dollars in the DRC, FCFA in the CFA zone).
   */
  async employerCurrency(employerId: string): Promise<string> {
    const [business, profile] = await Promise.all([
      this.prisma.business.findUnique({
        where: { profile_id: employerId },
        select: { country_code: true },
      }),
      this.prisma.profile.findUnique({
        where: { id: employerId },
        select: { country_code: true },
      }),
    ]);
    return offerCurrencyFor(
      business?.country_code ?? profile?.country_code ?? null,
    );
  }

  /**
   * The FCFA floor of an offer's pay (1 000), said in its currency at the
   * day's rate, rounded up to a whole figure the form can show. With no rate,
   * any positive pay. No ceiling.
   */
  async amountRules(currency: string): Promise<AmountRules> {
    if (isCfa(currency)) return { ...FCFA_RULES, currency };
    const rate = await this.fx?.rate(currency).catch(() => null);
    if (!rate) {
      return { currency, min: 1 };
    }
    return {
      currency,
      min: Math.max(1, Math.ceil(AMOUNT_MIN_FCFA * rate.perXaf)),
    };
  }

  /**
   * The currencies an offer's pay may be in: every supported one, the
   * currency of the country the job is in (its « Pays ») first — the default
   * — then US dollars. A remote job, with no country, starts with its
   * organisation's country's.
   */
  async currencyChoices(
    employerId: string,
    country: string | null | undefined,
  ): Promise<string[]> {
    const local = country
      ? offerCurrencyFor(country)
      : await this.employerCurrency(employerId);
    return [...new Set([local, 'USD', ...OFFER_CURRENCIES])];
  }

  /**
   * The currency of an offer's pay: the one the employer picked, when it is
   * among the choices for that country, else that country's own.
   */
  async offerCurrency(
    employerId: string,
    country: string | null | undefined,
    picked: string | null | undefined,
  ): Promise<string> {
    const choices = await this.currencyChoices(employerId, country);
    if (picked && !choices.includes(picked.toUpperCase())) {
      throw new BadRequestException(`Devise non prise en charge : ${picked}`);
    }
    return picked ? picked.toUpperCase() : choices[0];
  }

  /**
   * The rules for the pay of an offer this employer is writing, for the
   * country the job is in and the currency it picked (its default otherwise).
   */
  async amountRulesFor(
    employerId: string,
    opts: { country?: string | null; currency?: string | null } = {},
  ): Promise<OfferAmountRules> {
    const choices = await this.currencyChoices(employerId, opts.country);
    const wanted = opts.currency?.toUpperCase();
    const currency = wanted && choices.includes(wanted) ? wanted : choices[0];
    return { ...(await this.amountRules(currency)), choices };
  }

  /**
   * The location columns for a new offer: whatever it declares, else the
   * employer's.
   *
   * Inheriting is all-or-nothing on purpose. Mixing a declared country with an
   * inherited city would silently produce a city that does not belong to the
   * country stored beside it.
   */
  private offerLocation(
    dto: { countryCode?: string; city?: string },
    employer: {
      country_code: string | null;
      country_name: string | null;
      city: string | null;
    },
  ): { country_code?: string; country_name?: string; city?: string } {
    if (dto.countryCode !== undefined || dto.city !== undefined) {
      return this.geo.resolveLocation(dto);
    }
    return {
      country_code: employer.country_code ?? undefined,
      country_name: employer.country_name ?? undefined,
      city: employer.city ?? undefined,
    };
  }

  async create(
    employerId: string,
    dto: CreateJobOfferDto,
    /** The business member publishing (its token's `mid`); none for the holder. */
    actor?: OfferActor,
  ): Promise<JobOfferListItem> {
    const employer = await this.prisma.profile.findUnique({
      where: { id: employerId },
      select: {
        id: true,
        status: true,
        profile_type: true,
        reliability_score: true,
        verification_status: true,
        // The fallback when the offer does not declare its own location.
        country_code: true,
        country_name: true,
        city: true,
        is_business: true,
      },
    });
    if (!employer) {
      throw new NotFoundException('Employeur introuvable');
    }
    if (employer.status !== AccountStatus.ACTIVE) {
      throw new ForbiddenException(
        'Le profil doit être actif pour publier des offres',
      );
    }
    if (employer.profile_type !== 'EMPLOYER') {
      throw new ForbiddenException(
        "Seuls les employeurs peuvent publier des offres d'emploi",
      );
    }
    // Mirrors WorkAllowedGuard for the WhatsApp path (publish-job.flow.ts),
    // which reaches this service without passing through any HTTP guard.
    await assertCanWork(this.systemConfigService, employer);

    const fees = await this.systemConfigService.getFees();
    const employerScore = employer.reliability_score ?? 100;
    if (employerScore <= fees.reliabilityScoreMin) {
      throw new ForbiddenException(
        "Votre compte est pénalisé. Vous ne pouvez pas publier d'offres pour le moment.",
      );
    }

    const hardBlocked = await isWorkerHardBlocked(
      this.prisma,
      employerId,
      fees.penaltyHardBlockDays,
    );
    if (hardBlocked) {
      throw new ForbiddenException(
        hardBlockMessage(fees.penaltyHardBlockDays, 'publier une offre'),
      );
    }

    // Where the job is: what it declares, else the employer's own location;
    // nowhere for a remote job.
    const location = dto.isRemote ? null : this.offerLocation(dto, employer);
    // The pay's currency: the one picked, among that country's and dollars;
    // by default the job's country's (its organisation's for a remote job).
    const currency = await this.offerCurrency(
      employerId,
      location?.country_code ?? null,
      dto.currency,
    );
    this.validateCreateDto(
      dto,
      employer.is_business,
      await this.amountRules(currency),
    );
    const questions = normalizeQuestions(dto.questions ?? []);
    // A business publishes within its plan's offers for the period.
    await this.subscriptions?.assertCanPublishOffer(employerId);
    const priorityUntil =
      (await this.subscriptions?.priorityUntil(employerId)) ?? null;

    const scheduledAt = dto.scheduled_at ? new Date(dto.scheduled_at) : null;
    const now = new Date();
    const minDate = new Date(
      now.getTime() + MIN_HOURS_FROM_NOW * 60 * 60 * 1000,
    );
    if (scheduledAt !== null && scheduledAt < minDate) {
      throw new BadRequestException(DATE_NOT_AHEAD_MESSAGE);
    }

    const approval = await offerApproval(
      this.prisma,
      employerId,
      actor,
      dto.hiring_manager_member_id,
    );
    const baseData = {
      employer_id: employerId,
      // « Refus automatique »: a business's ATS setting only.
      ...(employer.is_business && dto.autoRefuse
        ? autoRefuseColumns(dto.autoRefuse)
        : {}),
      title: dto.title.trim(),
      description: dto.description.trim(),
      scheduled_at: scheduledAt,
      employment_type: dto.employment_type ?? EmploymentType.MISSION,
      amount: dto.amount,
      currency,
      payment_flow: dto.payment_flow,
      is_remote: dto.isRemote ?? false,
      // A remote job stores NO location at all — not the employer's, not a
      // blank string. Inheriting one would put it in a city it has nothing to
      // do with and let a city filter surface it as local work.
      ...(dto.isRemote
        ? { address: null, country_code: null, country_name: null, city: null }
        : {
            // Null rather than "" when nothing was given: an empty string
            // would read as "an address exists and is blank" everywhere that
            // checks this column, including the offer card.
            address: dto.address?.trim() || null,
            // An offer that says nothing about where it is inherits the
            // employer's own location. Most people recruit where they are, and
            // a null here would drop the offer out of the proximity term
            // entirely — the blind spot this column exists to close. An offer
            // that DOES declare a location always wins, because recruiting for
            // a site away from your base is exactly the case the employer's
            // address gets wrong.
            ...location,
          }),
      note: dto.note?.trim() ?? null,
      // A business may leave the number of posts open (null: no limit);
      // anyone else's offer says it, 1 when the caller does not.
      quantity: employer.is_business
        ? (dto.quantity ?? null)
        : (dto.quantity ?? 1),
      // A Recruteur's offer waits for an Administrateur when the organisation asks (item 13).
      status: publishStatus(approval.pending),
      created_by_member_id: approval.createdBy,
      hiring_manager_member_id: approval.managerId,
      priority_until: priorityUntil,
      ...(dto.category_id ? { category_id: dto.category_id } : {}),
    };

    // A business's offer counts against its plan for the period, charged
    // right before it is saved and given back if it can't be.
    const charged =
      (await this.subscriptions?.consumeOffer(employerId)) ?? null;
    let offer: Awaited<ReturnType<typeof this.prisma.jobOffer.create>> | null =
      null;
    try {
      for (let attempt = 0; attempt < REFERENCE_MAX_ATTEMPTS; attempt++) {
        try {
          offer = await this.prisma.jobOffer.create({
            data: { ...baseData, reference: generateJobReference() },
          });
          break;
        } catch (err) {
          if (
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2002' &&
            Array.isArray(err.meta?.target) &&
            (err.meta?.target as string[]).includes('reference')
          ) {
            continue;
          }
          throw err;
        }
      }
      if (!offer) {
        throw new InternalServerErrorException(
          "Impossible de générer une référence unique pour l'offre",
        );
      }
      if (questions.length > 0) {
        const offerId = offer.id;
        await this.prisma.offerQuestion.createMany({
          data: questions.map((q) => ({ ...q, job_offer_id: offerId })),
        });
      }
    } catch (err) {
      if (charged)
        await this.subscriptions?.releaseOffer(charged.subscriptionId);
      throw err;
    }

    this.eventEmitter.emit(AdminNotificationEvent.JOB_OFFER_CREATED, {
      event: AdminNotificationEvent.JOB_OFFER_CREATED,
      title: 'New job offer',
      message: `New job offer created: ${offer.title}`,
      entityType: 'job-offer',
      entityId: String(offer.id),
      timestamp: new Date().toISOString(),
    });

    // No geocoding pass: both an offer and a profile declare a country and a
    // city, and `placeProximityScore` ranks off those directly. Resolving an
    // address to coordinates bought a finer distance than the data supports,
    // at the cost of a Nominatim round trip on every create whose silent
    // failure left the offer permanently unlocated.
    void this.matchingService
      .indexJobOffer(offer.id)
      .catch((err: unknown) =>
        this.logger.warn(
          `index failed for offer ${offer.id}`,
          err instanceof Error ? err.message : String(err),
        ),
      );

    // What this employer actually hires for, in their own actions.
    //
    // Until now their category affinity could only come from the categories
    // they ticked once at signup: the ranker reads `interaction_events` and
    // publishing emitted none, so an employer who signed up under one trade and
    // then posted thirty offers in another was still ranked on the first.
    // Carries `category_id`, which is the whole point — `deriveFeatures` folds
    // it straight into `categoryAffinity`, decayed by age like every other
    // signal, so a change of trade shows up on its own.
    //
    // Fire-and-forget, like every other `record` call: a ranking signal must
    // never be able to fail a publish.
    void this.interactionEvents.record({
      actorId: employerId,
      actorType: InteractionActor.EMPLOYER,
      kind: InteractionKind.PUBLISH,
      objectType: InteractionObject.JOB_OFFER,
      objectId: offer.id,
      categoryId: offer.category_id,
      source: InteractionSource.SERVER,
      surface: 'job_offer_create',
    });

    // Waiting for approval: the administrators are told; workers hear of it
    // once it is approved (OfferApprovalService).
    if (approval.pending) {
      this.eventEmitter.emit(OFFER_APPROVAL_REQUESTED_EVENT, {
        offerId: offer.id,
      });
      return this.toListItem(offer);
    }

    // Queued rather than chained onto the index above, so an indexing failure
    // no longer takes the notification down with it and the fan-out survives a
    // restart.
    await this.jobNotification.enqueue(offer.id);

    return this.toListItem(offer);
  }

  /**
   * Worker-facing offers must still have at least one free slot.
   * Status can lag (e.g. ACTIVE while acceptedCount === quantity); we filter on counts.
   */
  private offerHasOpenSlots(
    quantity: number | null,
    acceptedCount: number,
  ): boolean {
    const accepted = Number.isFinite(acceptedCount) ? acceptedCount : 0;
    return !seatsFull(accepted, quantity);
  }

  /**
   * Fetches worker's top applied-to category IDs (up to 3), ordered by
   * application count descending. Used to boost category-matched offers.
   */
  async getWorkerTopCategories(workerId: string): Promise<string[]> {
    const rows = await this.prisma.application.groupBy({
      by: ['job_offer_id'],
      where: { worker_id: workerId },
      _count: { job_offer_id: true },
      orderBy: { _count: { job_offer_id: 'desc' } },
      take: 20,
    });
    if (rows.length === 0) return [];

    const offerIds = rows.map((r) => r.job_offer_id);
    const offers = await this.prisma.jobOffer.findMany({
      where: { id: { in: offerIds }, category_id: { not: null } },
      select: { category_id: true },
    });

    const counts = new Map<string, number>();
    for (const o of offers) {
      if (!o.category_id) continue;
      counts.set(o.category_id, (counts.get(o.category_id) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([id]) => id);
  }

  /**
   * Single-query replacement for the old batch-loop approach.
   * Uses a raw SQL HAVING clause to filter out full offers directly in Postgres,
   * avoiding up to 25 round-trips.
   */
  private async queryOpenSlots(params: {
    take: number;
    cursor?: OpenSlotsCursor | null;
    excludeWorkerId?: string;
    minScheduledAt: Date;
    countryScope?: CountryScope;
  }): Promise<
    Array<{
      id: string;
      reference: string;
      title: string;
      description: string;
      scheduled_at: Date | null;
      amount: unknown;
      payment_flow: PaymentFlow | null;
      address: string | null;
      is_remote: boolean;
      employment_type: EmploymentType;
      city: string | null;
      country_name: string | null;
      latitude: number | null;
      longitude: number | null;
      note: string | null;
      quantity: number | null;
      status: string;
      employer_id: string;
      category_id: string | null;
      created_at: Date;
      accepted_count: bigint;
    }>
  > {
    const { take, cursor, excludeWorkerId, minScheduledAt } = params;
    const notOwn = await this.notOwnOffersSql(excludeWorkerId);
    const inCountry = offerCountrySql(params.countryScope ?? null);

    // Keyset predicate must mirror `ORDER BY scheduled_at ASC, created_at DESC`
    // exactly. It is written out longhand rather than as a row comparison
    // because the directions are mixed — `(a,b,c) > (x,y,z)` only holds when
    // every column sorts the same way. The previous `jo.id > cursor` compared a
    // column the query never ordered by, so paging both skipped and repeated
    // offers regardless of the in-memory re-sort below.
    //
    // Two branches, because the sort is `scheduled_at ASC NULLS LAST`: an
    // undated offer sorts after every dated one, and SQL's three-valued logic
    // will not express that on its own — `NULL > x` is unknown, not false, so a
    // single predicate silently drops rows.
    const keyset = !cursor
      ? Prisma.empty
      : cursor.scheduledAt === null
        ? // Already inside the undated block: only later undated rows remain.
          Prisma.sql`AND jo.scheduled_at IS NULL AND (
            jo.created_at < ${cursor.createdAt}
            OR (jo.created_at = ${cursor.createdAt} AND jo.id > ${cursor.id}::uuid)
          )`
        : // Still in the dated block: later dated rows, then all undated ones.
          Prisma.sql`AND (
            jo.scheduled_at IS NULL
            OR jo.scheduled_at > ${cursor.scheduledAt}
            OR (jo.scheduled_at = ${cursor.scheduledAt} AND jo.created_at < ${cursor.createdAt})
            OR (jo.scheduled_at = ${cursor.scheduledAt} AND jo.created_at = ${cursor.createdAt} AND jo.id > ${cursor.id}::uuid)
          )`;

    // Prisma doesn't support HAVING on aggregates in findMany so we use $queryRaw.
    // Parameters are passed positionally as $1, $2, … to prevent SQL injection.
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        reference: string;
        title: string;
        description: string;
        scheduled_at: Date | null;
        amount: unknown;
        payment_flow: PaymentFlow | null;
        address: string | null;
        is_remote: boolean;
        employment_type: EmploymentType;
        city: string | null;
        country_name: string | null;
        latitude: number | null;
        longitude: number | null;
        note: string | null;
        quantity: number | null;
        status: string;
        employer_id: string;
        category_id: string | null;
        created_at: Date;
        accepted_count: bigint;
      }>
    >`
      SELECT
        jo.id,
        jo.reference,
        jo.title,
        jo.description,
        jo.scheduled_at,
        jo.amount,
        jo.payment_flow,
        jo.address,
        jo.is_remote,
        jo.employment_type,
        jo.city,
        jo.country_name,
        jo.latitude,
        jo.longitude,
        jo.note,
        jo.quantity,
        jo.status,
        jo.employer_id,
        jo.category_id,
        jo.created_at,
        COUNT(a.id) FILTER (WHERE a.status = 'ACCEPTED') AS accepted_count
      FROM job_offers jo
      LEFT JOIN applications a ON a.job_offer_id = jo.id
      WHERE
        jo.status IN ('ACTIVE', 'PARTIALLY_FILLED')
        -- An undated offer has no closing date to be past, so the floor
        -- cannot apply to it. Without the IS NULL branch it would be excluded
        -- from the entire open feed.
        AND (jo.scheduled_at IS NULL OR jo.scheduled_at > ${minScheduledAt})
        ${keyset}
        ${
          excludeWorkerId
            ? Prisma.sql`AND NOT EXISTS (
                SELECT 1 FROM applications ex
                WHERE ex.job_offer_id = jo.id
                  AND ex.worker_id = ${excludeWorkerId}::uuid
              )`
            : Prisma.empty
        }
        ${notOwn}
        ${inCountry}
      GROUP BY jo.id
      -- No number of posts (a business offer that does not say): never full.
      HAVING jo.quantity IS NULL
          OR COUNT(a.id) FILTER (WHERE a.status = 'ACCEPTED') < jo.quantity
      ORDER BY jo.scheduled_at ASC NULLS LAST, jo.created_at DESC
      LIMIT ${take}
    `;

    return rows;
  }

  /** The country scope of a viewer, or none when no viewer is given. */
  private async countryScopeOf(
    profileId: string | null | undefined,
  ): Promise<CountryScope> {
    if (!profileId) return null;
    return resolveCountryScope(await viewerCountry(this.prisma, profileId));
  }

  /**
   * A person's own other account (people): never suggested to itself. The
   * offers the worker's own employer account posted, as a SQL predicate on
   * `jo`; empty without a worker or a sibling.
   */
  private async notOwnOffersSql(
    workerId: string | null | undefined,
  ): Promise<Prisma.Sql> {
    const own = workerId ? await siblingProfileIds(this.prisma, workerId) : [];
    return own.length > 0
      ? Prisma.sql`AND jo.employer_id NOT IN (${Prisma.join(
          own.map((id) => Prisma.sql`${id}::uuid`),
        )})`
      : Prisma.empty;
  }

  /**
   * Combien de missions ouvertes — le nombre, et rien d'autre.
   *
   * Existe pour VoVa, qui doit pouvoir répondre « il y a *4 missions* en
   * plomberie » ou « *2 missions* à Pointe-Noire » sans rien révéler du contenu
   * des offres. Renvoyer un compte plutôt qu'une liste n'est pas une économie :
   * c'est ce qui garantit que l'assistant ne PEUT pas divulguer un titre, un
   * montant ou une adresse, quoi qu'on lui demande ensuite. On ne peut pas
   * fuiter ce qu'on n'a pas reçu.
   *
   * Les deux critères sont optionnels et se combinent. Compter en base plutôt
   * que filtrer une page est ce qui distingue « il n'y en a aucune » de « il
   * n'y en a aucune parmi les dix plus imminentes » — la seconde est une
   * réponse fausse, et c'est celle que la version précédente donnait.
   *
   * Le prédicat est copié sur `queryOpenSlots` — mêmes statuts, même plancher de
   * date, même `HAVING accepted_count < quantity`. Un compte qui ne dirait pas
   * la même chose que la liste que la personne ouvre juste après serait pire que
   * pas de compte du tout : elle verrait le désaccord, pas nous.
   */
  async countOpenOffers(params: {
    categoryId?: string | null;
    city?: string | null;
    excludeWorkerId?: string | null;
    /** Only offers in this profile's country (and remote ones). */
    inCountryOf?: string | null;
  }): Promise<number> {
    const { categoryId, city, excludeWorkerId } = params;
    // Shown until applications close: an urgent mission is open to the end.
    const minScheduledAt = new Date();
    const notOwn = await this.notOwnOffersSql(excludeWorkerId);
    const inCountry = offerCountrySql(
      await this.countryScopeOf(params.inCountryOf),
    );

    const rows = await this.prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(*)::bigint AS count FROM (
        SELECT jo.id
        FROM job_offers jo
        LEFT JOIN applications a ON a.job_offer_id = jo.id
        WHERE
          jo.status IN ('ACTIVE', 'PARTIALLY_FILLED')
          AND (jo.scheduled_at IS NULL OR jo.scheduled_at > ${minScheduledAt})
          ${
            categoryId
              ? Prisma.sql`AND jo.category_id = ${categoryId}::uuid`
              : Prisma.empty
          }
          ${city ? Prisma.sql`AND jo.city ILIKE ${`%${city}%`}` : Prisma.empty}
          ${
            excludeWorkerId
              ? Prisma.sql`AND NOT EXISTS (
                  SELECT 1 FROM applications ex
                  WHERE ex.job_offer_id = jo.id
                    AND ex.worker_id = ${excludeWorkerId}::uuid
                )`
              : Prisma.empty
          }
          ${notOwn}
          ${inCountry}
        GROUP BY jo.id
        -- No number of posts (a business offer that does not say): never full.
      HAVING jo.quantity IS NULL
          OR COUNT(a.id) FILTER (WHERE a.status = 'ACCEPTED') < jo.quantity
      ) t
    `;

    return Number(rows[0]?.count ?? 0);
  }

  async findActive(
    limit = 20,
    cursor?: string,
    excludeAppliedByWorkerId?: string,
    workerCoords?: Coordinates | null,
    workerCategoryIds?: string[],
    /** Only offers in this profile's country (and remote ones). */
    inCountryOf?: string | null,
  ): Promise<{
    data: JobOfferListItem[];
    nextCursor: string | null;
  }> {
    const targetCount = limit + 1;
    // Shown until applications close: an urgent mission is open to the end.
    const minScheduledAt = new Date();

    const rows = await this.queryOpenSlots({
      take: targetCount,
      cursor: decodeOpenSlotsCursor(cursor),
      excludeWorkerId: excludeAppliedByWorkerId,
      minScheduledAt,
      countryScope: await this.countryScopeOf(inCountryOf),
    });

    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;

    // Derive the cursor from SQL order, BEFORE the display re-sort below.
    // Reading it off the re-sorted array (as this did) yields an arbitrary row's
    // position and breaks the next page.
    const lastInQueryOrder = slice.at(-1);
    const nextCursor =
      hasMore && lastInQueryOrder
        ? encodeOpenSlotsCursor(lastInQueryOrder)
        : null;

    // Rank the page for display: proximity (when coords are known) + urgency +
    // category affinity. This is per-page, not global — the page is chosen by
    // `scheduled_at` and only then reordered. Global ranking needs the
    // recommendation engine, which doesn't cursor-paginate.
    const categorySet = new Set(workerCategoryIds ?? []);
    const ordered = workerCoords || categorySet.size > 0 ? [...slice] : slice;
    if (ordered !== slice) {
      // One clock for the whole sort. `scoreOf` runs inside the comparator, so
      // a `Date.now()` read in there was re-read on every comparison — not just
      // a tie-break wobble but an inconsistent comparator, which a sort is
      // entitled to turn into an arbitrary order.
      const now = Date.now();
      ordered.sort((a, b) => {
        const scoreOf = (o: (typeof rows)[number]): number => {
          const prox =
            workerCoords && o.latitude != null && o.longitude != null
              ? proximityScore(
                  haversineKm(workerCoords, {
                    lat: o.latitude,
                    lng: o.longitude,
                  }),
                )
              : 0.5;
          // This is a simple weighted display re-sort, not the v2 ranker's
          // null-redistributing mean — there is nowhere to redistribute to, so
          // an undated offer takes the neutral midpoint rather than 0, which
          // would sink it beneath every dated offer for no reason.
          const urgency =
            o.scheduled_at === null
              ? 0.5
              : urgencyScore(o.scheduled_at, URGENCY_HALF_LIFE_HOURS, now);
          const category =
            o.category_id && categorySet.has(o.category_id) ? 1.0 : 0.0;
          return 0.45 * prox + 0.3 * urgency + 0.25 * category;
        };
        return scoreOf(b) - scoreOf(a);
      });
    }

    const data = ordered.map((o) =>
      this.toListItem(o, Number(o.accepted_count)),
    );

    return { data, nextCursor };
  }

  /**
   * « Refus automatique » for the owner's edit form. Kept out of findById:
   * the worker feed spreads that shape, and a candidate must not learn it.
   */
  async autoRefuseFor(id: string) {
    const offer = await this.prisma.jobOffer.findUnique({
      where: { id },
      select: { auto_refuse_days: true, auto_refuse_message: true },
    });
    return offer ? autoRefuseView(offer) : null;
  }

  /**
   * `viewerId`: who reads it. An offer waiting for approval (item 13) exists
   * only for its own employer; to everyone else it is not found.
   */
  async findById(
    id: string,
    viewerId?: string | null,
  ): Promise<JobOfferDetail | null> {
    const offer = await this.prisma.jobOffer.findFirst({
      where: { id, deleted_at: null, ...hiddenWhilePending(viewerId) },
      include: {
        questions: { orderBy: { position: 'asc' } },
        employer: {
          select: {
            id: true,
            first_name: true,
            last_name: true,
            reliability_score: true,
            avatar_url: true,
            rating_avg: true,
            rating_count: true,
            ...BUSINESS_IDENTITY_SELECT,
          },
        },
        _count: {
          select: {
            applications: { where: { status: 'ACCEPTED' } },
          },
        },
      },
    });
    if (!offer) return null;

    return {
      ...this.toListItem(offer, offer._count.applications),
      category_id: offer.category_id,
      country_code: offer.country_code,
      cover_url: offer.cover_url,
      questions: (offer.questions ?? []).map(ownerQuestion),
      employer: offer.employer
        ? {
            id: offer.employer.id,
            // A business shows as itself to the workers reading its offer.
            ...publicEmployerName(offer.employer),
            reliability_score: offer.employer.reliability_score,
            avatar_url: offer.employer.avatar_url,
            rating_avg: offer.employer.rating_avg,
            rating_count: offer.employer.rating_count,
          }
        : undefined,
    };
  }

  /** Never an offer waiting for approval: read by workers and VoVa only. */
  async findByReference(ref: string): Promise<JobOfferDetail | null> {
    const normalized = normalizeJobReference(ref);
    if (!isValidReferenceShape(normalized)) return null;
    const offer = await this.prisma.jobOffer.findFirst({
      where: { reference: normalized, ...hiddenWhilePending(null) },
      include: {
        employer: {
          select: {
            id: true,
            first_name: true,
            last_name: true,
            reliability_score: true,
            avatar_url: true,
            rating_avg: true,
            rating_count: true,
            ...BUSINESS_IDENTITY_SELECT,
          },
        },
        _count: {
          select: {
            applications: { where: { status: 'ACCEPTED' } },
          },
        },
      },
    });
    if (!offer) return null;

    return {
      ...this.toListItem(offer, offer._count.applications),
      category_id: offer.category_id,
      country_code: offer.country_code,
      cover_url: offer.cover_url,
      employer: offer.employer
        ? {
            id: offer.employer.id,
            // A business shows as itself to the workers reading its offer.
            ...publicEmployerName(offer.employer),
            reliability_score: offer.employer.reliability_score,
            avatar_url: offer.employer.avatar_url,
            rating_avg: offer.employer.rating_avg,
            rating_count: offer.employer.rating_count,
          }
        : undefined,
    };
  }

  async findByEmployerId(employerId: string): Promise<JobOfferListItem[]>;
  async findByEmployerId(
    employerId: string,
    pagination: {
      page: number;
      pageSize: number;
      /** Narrow to these statuses. Must be applied here, not client-side: a
       *  post-pagination filter yields short pages and a wrong `total`. */
      statuses?: JobOfferStatus[];
      /** A title or reference to find, applied before pagination too. */
      q?: string;
    },
  ): Promise<{ items: JobOfferListItem[]; total: number }>;
  async findByEmployerId(
    employerId: string,
    pagination?: {
      page: number;
      pageSize: number;
      statuses?: JobOfferStatus[];
      q?: string;
    },
  ): Promise<
    JobOfferListItem[] | { items: JobOfferListItem[]; total: number }
  > {
    // Newest first, counting everyone hired so the "N/M postes" filled count
    // holds for an offer past ACCEPTED, and for hires from the careers page.
    const acceptedCount = {
      _count: {
        select: {
          applications: {
            where: { status: { in: HIRED_APPLICATION_STATUSES } },
          },
          external_applications: {
            where: { status: ExternalApplicationStatus.RETAINED },
          },
        },
      },
    } as const;
    const hires = (o: {
      _count: { applications: number; external_applications: number };
    }) => o._count.applications + o._count.external_applications;

    // Hide soft-deleted offers from the employer's own list.
    const where: Prisma.JobOfferWhereInput = {
      employer_id: employerId,
      deleted_at: null,
      ...(pagination?.statuses?.length
        ? { status: { in: pagination.statuses } }
        : {}),
      ...(pagination?.q?.trim()
        ? {
            OR: [
              { title: { contains: pagination.q.trim(), mode: 'insensitive' } },
              {
                reference: {
                  contains: pagination.q.trim(),
                  mode: 'insensitive',
                },
              },
            ],
          }
        : {}),
    };

    if (!pagination) {
      const offers = await this.prisma.jobOffer.findMany({
        where,
        orderBy: { created_at: 'desc' },
        include: acceptedCount,
      });
      return offers.map((o) => this.toListItem(o, hires(o)));
    }

    const { page, pageSize } = pagination;
    const skip = page * pageSize;
    const [offers, total] = await Promise.all([
      this.prisma.jobOffer.findMany({
        where,
        orderBy: { created_at: 'desc' },
        include: acceptedCount,
        skip,
        take: pageSize,
      }),
      this.prisma.jobOffer.count({ where }),
    ]);
    return {
      items: offers.map((o) => this.toListItem(o, hires(o))),
      total,
    };
  }

  /**
   * When an offer is moved to a terminal status, reject the applicants still
   * waiting on it (PENDING / VIEWED / WAITING_PAYMENT → REJECTED) and WhatsApp
   * each worker. No-op for non-terminal statuses. Idempotent — REJECTED is
   * terminal, so re-running rejects nothing.
   */
  private async closeApplicantsIfTerminal(
    jobOfferId: string,
    status: JobOfferStatus,
  ): Promise<void> {
    if (!TERMINAL_JOB_OFFER_STATUSES.includes(status)) return;

    const ids = await this.rejectWaitingApplicants(this.prisma, jobOfferId, [
      ApplicationStatus.PENDING,
      ApplicationStatus.VIEWED,
      ApplicationStatus.WAITING_PAYMENT,
    ]);
    this.notifyClosedApplicants(ids, 'closeApplicantsIfTerminal');
  }

  /**
   * Rejects an offer's applicants still in `statuses` as an automatic close
   * (not an employer decision — see RejectionSource) and returns their ids.
   * Takes the client so a caller can run it inside its own transaction.
   */
  private async rejectWaitingApplicants(
    db: Prisma.TransactionClient,
    jobOfferId: string,
    statuses: ApplicationStatus[],
  ): Promise<string[]> {
    const leftovers = await db.application.findMany({
      where: { job_offer_id: jobOfferId, status: { in: statuses } },
      select: { id: true },
    });
    if (leftovers.length === 0) return [];

    const ids = leftovers.map((a) => a.id);
    await db.application.updateMany({
      where: { id: { in: ids } },
      data: {
        status: ApplicationStatus.REJECTED,
        rejected_at: new Date(),
        rejection_source: RejectionSource.AUTO_FILL,
      },
    });
    return ids;
  }

  /**
   * Bell notifications that lead to these offers or their applications keep
   * their text but lose their link: the page behind it is gone, and tapping
   * one used to land on a 404. Both sides — the employer's « nouvelle
   * candidature », the worker's « candidature acceptée », a recommendation.
   */
  private async unlinkOfferNotifications(
    db: Prisma.TransactionClient,
    offerIds: string[],
  ): Promise<void> {
    if (offerIds.length === 0) return;
    const applications = await db.application.findMany({
      where: { job_offer_id: { in: offerIds } },
      select: { id: true },
    });
    await db.profileNotification.updateMany({
      where: {
        link: {
          in: offerNotificationLinks(
            offerIds,
            applications.map((a) => a.id),
          ),
        },
      },
      data: { link: null },
    });
  }

  /** Tells each closed applicant (bell + WhatsApp). Fire-and-forget. */
  private notifyClosedApplicants(ids: string[], context: string): void {
    for (const appId of ids) {
      this.botNotification
        .sendApplicationRejectedToWorker(appId)
        .catch((err: unknown) =>
          this.logger.warn(`[${context}] notify failed for ${appId}:`, err),
        );
    }
  }

  /**
   * Reopens an expired offer at a new date.
   *
   * Previously this existed only inside the WhatsApp republish flow, so an
   * employer who ignored the expiry message had no way to reopen the offer at
   * all. The flow now delegates here so both channels share one implementation.
   *
   * The bot flow got ownership and status correctness implicitly — it only ever
   * walks a queue it built from that employer's own expired offers. A REST
   * caller supplies an arbitrary id, so both are checked explicitly.
   */
  async republish(
    id: string,
    actorProfileId: string,
    scheduledAt: Date | null,
    /** The business member republishing: a Recruteur may have to wait for approval. */
    member?: OfferActor,
  ): Promise<JobOfferListItem> {
    const [offer, actor] = await Promise.all([
      this.prisma.jobOffer.findUnique({ where: { id } }),
      this.prisma.profile.findUnique({
        where: { id: actorProfileId },
        select: {
          verification_status: true,
          status: true,
          is_business: true,
        },
      }),
    ]);
    if (!offer || offer.deleted_at) {
      throw new NotFoundException("Offre d'emploi introuvable");
    }
    if (offer.employer_id !== actorProfileId) {
      throw new ForbiddenException('Non autorisé à modifier cette offre');
    }
    // Republishing puts a live offer back on the market, so it needs the same
    // gate as creating one. Also reached from the bot (republish-expired-job.flow).
    if (!actor) {
      throw new NotFoundException('Employeur introuvable');
    }
    // The account check `create()` has always had, which this path was missing:
    // a suspended employer could reopen an expired offer and be back on the
    // market, which is exactly what suspending them was meant to stop.
    if (actor.status !== AccountStatus.ACTIVE) {
      throw new ForbiddenException(
        'Le profil doit être actif pour publier des offres',
      );
    }
    await assertCanWork(this.systemConfigService, actor);
    // Expired, or closed by hand with posts still free (closing an offer with
    // a hire made it FILLED, and it could never recruit again).
    const seatsTaken =
      offer.status === JobOfferStatus.FILLED
        ? await takenSeats(this.prisma, id)
        : 0;
    const reopenable =
      offer.status === JobOfferStatus.EXPIRED ||
      (offer.status === JobOfferStatus.FILLED &&
        offer.closed_at !== null &&
        !seatsFull(seatsTaken, offer.quantity));
    if (!reopenable) {
      throw new BadRequestException(
        offer.status === JobOfferStatus.FILLED
          ? 'Tous les postes de cette offre sont pourvus : augmentez le nombre de postes ou publiez une nouvelle offre.'
          : 'Seule une offre expirée ou fermée peut être republiée',
      );
    }
    await this.subscriptions?.assertCanPublishOffer(actorProfileId);
    const priorityUntil =
      (await this.subscriptions?.priorityUntil(actorProfileId)) ?? null;
    if (
      scheduledAt === null &&
      (isDatedMission(offer.employment_type) || !actor.is_business)
    ) {
      throw new BadRequestException('Une date est requise');
    }
    if (scheduledAt && Number.isNaN(scheduledAt.getTime())) {
      throw new BadRequestException('Date invalide');
    }

    const minDate = new Date(Date.now() + MIN_HOURS_FROM_NOW * 60 * 60 * 1000);
    if (scheduledAt && scheduledAt < minDate) {
      throw new BadRequestException(DATE_NOT_AHEAD_MESSAGE);
    }

    // Republishing is publishing: approved again when the organisation asks.
    const approval = await offerApproval(this.prisma, actorProfileId, member);
    // It counts for the period too.
    const charged =
      (await this.subscriptions?.consumeOffer(actorProfileId)) ?? null;
    let updated: Awaited<ReturnType<typeof this.prisma.jobOffer.update>>;
    try {
      updated = await this.prisma.jobOffer.update({
        where: { id },
        data: {
          scheduled_at: scheduledAt,
          status: publishStatus(approval.pending, seatsTaken),
          ...(approval.pending
            ? { approved_at: null, refused_at: null, refusal_reason: null }
            : {}),
          priority_until: priorityUntil,
          closed_at: null,
        },
      });
    } catch (err) {
      if (charged)
        await this.subscriptions?.releaseOffer(charged.subscriptionId);
      throw err;
    }

    this.eventEmitter.emit(AdminNotificationEvent.JOB_OFFER_STATUS_CHANGED, {
      event: AdminNotificationEvent.JOB_OFFER_STATUS_CHANGED,
      title: 'Job offer republished',
      message: `The job offer "${updated.title}" was republished`,
      entityType: 'job-offer',
      entityId: String(updated.id),
      timestamp: new Date().toISOString(),
    });
    if (approval.pending) {
      this.eventEmitter.emit(OFFER_APPROVAL_REQUESTED_EVENT, {
        offerId: updated.id,
      });
    }

    return this.toListItem(updated);
  }

  /**
   * « Valider l'offre » (ATS plan, item 13): an offer waiting for approval
   * goes online, and what publishing skipped runs now — the vector index
   * (its payload carries the status) and the workers' « nouvelle offre ».
   * Who may approve is the caller's (OfferApprovalService) to check.
   */
  async approve(id: string, employerId: string): Promise<JobOfferListItem> {
    const { count } = await this.prisma.jobOffer.updateMany({
      where: {
        id,
        employer_id: employerId,
        deleted_at: null,
        status: JobOfferStatus.PENDING_APPROVAL,
      },
      data: {
        status: JobOfferStatus.ACTIVE,
        approved_at: new Date(),
        refused_at: null,
        refusal_reason: null,
      },
    });
    if (count === 0) {
      throw new BadRequestException("Cette offre n'attend pas de validation.");
    }
    const offer = await this.prisma.jobOffer.findUniqueOrThrow({
      where: { id },
    });
    void this.matchingService
      .indexJobOffer(offer.id)
      .catch((err: unknown) =>
        this.logger.warn(
          `index failed for offer ${offer.id}`,
          err instanceof Error ? err.message : String(err),
        ),
      );
    await this.jobNotification.enqueue(offer.id);
    return this.toListItem(offer);
  }

  async updateStatusByAdmin(
    id: string,
    status: JobOfferStatus,
  ): Promise<JobOfferListItem> {
    const offer = await this.prisma.jobOffer.findUnique({
      where: { id },
    });
    if (!offer) {
      throw new NotFoundException("Offre d'emploi introuvable");
    }

    // Setting COMPLETED here only flips the offer: the hired workers would stay
    // ACCEPTED with their missions open and nobody could rate. The complete
    // route settles them.
    if (status === JobOfferStatus.COMPLETED && offer.status !== status) {
      throw new BadRequestException(
        'Pour clôturer une offre, utilisez « Mark as completed » : il solde aussi les travailleurs retenus.',
      );
    }

    // Admin status changes are otherwise unconstrained on purpose — this is the
    // escape hatch when something has gone wrong. But reopening a COMPLETED
    // offer is not an escape hatch, it is a corruption: closing it moved every
    // hired application to END and its assignments to COMPLETED, and putting
    // the offer back to recruiting leaves those workers attached to a live post
    // in a state no other code expects. Nothing here can undo that half.
    if (
      offer.status === JobOfferStatus.COMPLETED &&
      !TERMINAL_JOB_OFFER_STATUSES.includes(status)
    ) {
      throw new BadRequestException(
        'Cette offre est clôturée : ses candidats ont déjà été soldés. Republiez-la ou créez-en une nouvelle plutôt que de la rouvrir.',
      );
    }

    const updated = await this.prisma.jobOffer.update({
      where: { id },
      data: { status },
    });

    await this.closeApplicantsIfTerminal(id, status);

    this.eventEmitter.emit(AdminNotificationEvent.JOB_OFFER_STATUS_CHANGED, {
      event: AdminNotificationEvent.JOB_OFFER_STATUS_CHANGED,
      title: 'Job offer status changed',
      message: `The job offer "${updated.title}" changed status to ${status}`,
      entityType: 'job-offer',
      entityId: String(updated.id),
      timestamp: new Date().toISOString(),
    });

    return this.toListItem(updated);
  }

  validateCreateDto(
    dto: CreateJobOfferDto,
    isBusiness = false,
    amount: AmountRules = FCFA_RULES,
  ): void {
    if (
      !dto.title ||
      dto.title.trim().length < TITLE_MIN ||
      dto.title.trim().length > TITLE_MAX
    ) {
      throw new BadRequestException(
        `Le titre doit contenir entre ${TITLE_MIN} et ${TITLE_MAX} caractères`,
      );
    }
    if (
      !dto.description ||
      dto.description.trim().length < DESCRIPTION_MIN ||
      dto.description.trim().length > DESCRIPTION_MAX
    ) {
      throw new BadRequestException(
        `La description doit contenir entre ${DESCRIPTION_MIN} et ${DESCRIPTION_MAX} caractères`,
      );
    }
    // Every offer needs this date, but it means two different things, so the
    // message names the one the employer is actually being asked for. Demanding
    // "la date de clôture" on a CDI is how you get an employer inventing one.
    //
    // The exception is a business's CDD, CDI or stage: it closes those itself
    // from its dashboard. Other employers have no such button, and an undated
    // offer of theirs with a hire could never close.
    const openEnded = isBusiness && !isDatedMission(dto.employment_type);
    if (!dto.scheduled_at && !openEnded) {
      throw new BadRequestException(
        isDatedMission(dto.employment_type)
          ? 'La date de la mission est requise'
          : 'La date de clôture des candidatures est requise',
      );
    }
    const scheduledAt = dto.scheduled_at ? new Date(dto.scheduled_at) : null;
    if (scheduledAt !== null && Number.isNaN(scheduledAt.getTime())) {
      throw new BadRequestException('Format de date invalide');
    }
    // A contract (CDI, CDD, stage…) is paid per month or per year; a mission
    // per task, hour, day or month.
    if (dto.payment_flow) {
      const mission =
        (dto.employment_type ?? EmploymentType.MISSION) ===
        EmploymentType.MISSION;
      const allowed: PaymentFlow[] = mission
        ? [
            PaymentFlow.TASK,
            PaymentFlow.HOURLY,
            PaymentFlow.DAILY,
            PaymentFlow.MONTHLY,
          ]
        : [PaymentFlow.MONTHLY, PaymentFlow.YEARLY];
      if (!allowed.includes(dto.payment_flow)) {
        throw new BadRequestException(
          mission
            ? 'Une mission se paie à la tâche, à l’heure, à la journée ou au mois'
            : 'Un contrat se paie au mois ou à l’année',
        );
      }
    }
    if (dto.amount != null && dto.amount < amount.min) {
      throw new BadRequestException(
        `Le montant doit être d’au moins ${formatOfferMoney(amount.min, amount.currency)}`,
      );
    }
    /**
     * AN ADDRESS IS NEVER REQUIRED — only well-formed when given.
     *
     * It used to be mandatory for anything not remote, on the assumption that
     * on-site work means the worker travels to a street address. Most of the
     * informal work on this platform is the other way round: a tailor, a
     * mechanic, a hairdresser works at their own place and the client comes to
     * them. Those offers have no address to give, and demanding one left them
     * unpostable or filled the column with "chez moi".
     *
     * The city and country still carry the geography — they are inherited from
     * the employer when the offer does not declare them, which is what the
     * proximity term actually reads. The address was only ever the last line of
     * detail on top of that.
     */
    if (
      dto.address != null &&
      dto.address.trim().length > 0 &&
      dto.address.trim().length < ADDRESS_MIN
    ) {
      throw new BadRequestException(
        `L'adresse doit contenir au moins ${ADDRESS_MIN} caractères`,
      );
    }
    if (dto.note != null && dto.note.length > NOTE_MAX) {
      throw new BadRequestException(
        `La note ne peut pas dépasser ${NOTE_MAX} caractères`,
      );
    }
    // Only a business may leave the number of posts open.
    if (dto.quantity == null && !isBusiness) {
      throw new BadRequestException('Au moins 1 personne requise');
    }
    if (
      dto.quantity != null &&
      (!Number.isInteger(dto.quantity) ||
        dto.quantity < QUANTITY_MIN ||
        dto.quantity > QUANTITY_MAX)
    ) {
      throw new BadRequestException(
        `Le nombre de personnes doit être entre ${QUANTITY_MIN} et ${QUANTITY_MAX}`,
      );
    }
  }

  async getJobOffersForAdmin(params: AdminJobOfferListParams): Promise<{
    data: AdminJobOfferListItem[];
    total: number;
    page: number;
    limit: number;
  }> {
    return this.cache.wrap(
      this.cache.listKey('jobs', params),
      ADMIN_LIST_TTL_SECONDS,
      () => this.loadGetJobOffersForAdmin(params),
    );
  }

  /**
   * The Missions page's cards: live offers by status, payment flow, type and
   * country, most first. Cached with the list: an offer write drops both.
   */
  async getJobOfferStatsForAdmin(): Promise<AdminJobOfferStats> {
    return this.cache.wrap(
      this.cache.listKey('jobs', { stats: true }),
      ADMIN_LIST_TTL_SECONDS,
      () => this.loadJobOfferStatsForAdmin(),
    );
  }

  private async loadJobOfferStatsForAdmin(): Promise<AdminJobOfferStats> {
    const where = { deleted_at: null };
    const [total, status, paymentFlow, employmentType, country] =
      await Promise.all([
        this.prisma.jobOffer.count({ where }),
        this.prisma.jobOffer.groupBy({
          by: ['status'],
          where,
          _count: { _all: true },
        }),
        this.prisma.jobOffer.groupBy({
          by: ['payment_flow'],
          where,
          _count: { _all: true },
        }),
        this.prisma.jobOffer.groupBy({
          by: ['employment_type'],
          where,
          _count: { _all: true },
        }),
        this.prisma.jobOffer.groupBy({
          by: ['country_code'],
          where,
          _count: { _all: true },
        }),
      ]);
    const most = <T extends string>(
      rows: { value: T | null; count: number }[],
    ) =>
      rows
        .filter((r) => r.count > 0)
        // The most first; « not set » last, whatever its size.
        .sort(
          (a, b) =>
            Number(a.value === null) - Number(b.value === null) ||
            b.count - a.count,
        );
    return {
      total,
      status: most(
        status.map((r) => ({ value: r.status, count: r._count._all })),
      ),
      paymentFlow: most(
        paymentFlow.map((r) => ({
          value: r.payment_flow,
          count: r._count._all,
        })),
      ),
      employmentType: most(
        employmentType.map((r) => ({
          value: r.employment_type,
          count: r._count._all,
        })),
      ),
      country: most(
        country.map((r) => ({ value: r.country_code, count: r._count._all })),
      ),
    };
  }

  private async loadGetJobOffersForAdmin(
    params: AdminJobOfferListParams,
  ): Promise<{
    data: AdminJobOfferListItem[];
    total: number;
    page: number;
    limit: number;
  }> {
    const {
      page,
      limit,
      q,
      status,
      employment_type,
      payment_flow,
      country_code,
      amount_min,
      amount_max,
      deleted,
    } = params;
    const skip = (page - 1) * limit;

    // Active rows by default; the admin "Deleted" filter flips to archived rows.
    const where: Prisma.JobOfferWhereInput = {
      deleted_at: deletedAtFilter(deleted),
    };

    const searchTrimmed = q?.trim() ?? '';
    if (searchTrimmed.length > 0) {
      where.OR = [
        { title: { contains: searchTrimmed, mode: 'insensitive' } },
        { description: { contains: searchTrimmed, mode: 'insensitive' } },
        { address: { contains: searchTrimmed, mode: 'insensitive' } },
      ];
    }

    if (status != null && status.length > 0) {
      where.status = { in: status };
    }

    if (employment_type != null && employment_type.length > 0) {
      where.employment_type = { in: employment_type };
    }

    if (payment_flow != null && payment_flow.length > 0) {
      where.payment_flow = { in: payment_flow };
    }

    if (country_code != null && country_code.length > 0) {
      where.country_code = { in: country_code };
    }

    // Only one bound may be given, so the two are applied independently rather
    // than as a pair. Note this also drops offers with no amount set: Prisma
    // translates gte/lte to SQL comparisons, and NULL fails both. That is the
    // intended reading — an offer with no price is not "between 0 and 50,000".
    if (amount_min != null || amount_max != null) {
      where.amount = {
        ...(amount_min != null ? { gte: amount_min } : {}),
        ...(amount_max != null ? { lte: amount_max } : {}),
      };
    }

    const [offers, total] = await Promise.all([
      this.prisma.jobOffer.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip,
        take: limit,
        include: {
          category: {
            select: {
              id: true,
              name: true,
            },
          },
          employer: {
            select: {
              id: true,
              first_name: true,
              last_name: true,
              email: true,
              phone: true,
              avatar_url: true,
              is_business: true,
            },
          },
          _count: {
            select: { applications: true },
          },
        },
      }),
      this.prisma.jobOffer.count({ where }),
    ]);

    // Aggregated over the whole page in a handful of queries, never one query
    // per offer — same shape as the profile list's unpaid-penalty count. The
    // list DTO caps `limit` at 100 and the export pages at 100, so this reads
    // at most 100 offers' worth of relations at a time.
    const aggregates = await this.loadJobOfferAggregates(
      offers.map((o) => o.id),
    );

    const data: AdminJobOfferListItem[] = offers.map((o) => ({
      id: o.id,
      reference: o.reference,
      title: o.title,
      category:
        o.category == null
          ? null
          : { id: o.category.id, name: o.category.name },
      description: o.description,
      scheduledAt: o.scheduled_at?.toISOString() ?? null,
      employmentType: o.employment_type,
      amount: o.amount == null ? null : Number(o.amount),
      currency: o.currency ?? 'XAF',
      paymentFlow: o.payment_flow,
      address: o.address,
      isRemote: o.is_remote,
      city: o.city,
      countryCode: o.country_code,
      countryName: o.country_name,
      note: o.note,
      quantity: o.quantity,
      status: o.status,
      employerName:
        `${o.employer.first_name ?? ''} ${o.employer.last_name ?? ''}`.trim() ||
        '—',
      employerEmail: o.employer.email,
      employerPhone: o.employer.phone,
      employerAvatarUrl: o.employer.avatar_url ?? null,
      employerId: o.employer_id,
      employerIsBusiness: o.employer.is_business ?? false,
      applicationsCount: o._count.applications,
      createdAt: o.created_at.toISOString(),
      updatedAt: o.updated_at.toISOString(),
      deletedAt: o.deleted_at?.toISOString() ?? null,
      vectorIndexedAt: o.vector_indexed_at?.toISOString() ?? null,
      employerUnlockPaid: o.employer_unlock_paid,
      ...(aggregates.get(o.id) ?? emptyJobOfferAggregates()),
    }));

    return { data, total, page, limit };
  }

  /**
   * What became of each offer: applications by outcome, who was hired, whether
   * the contact was paid for, what it cost anyone in penalties, how it was
   * rated.
   *
   * Five queries for a whole page. Doing it per offer would turn one export —
   * which walks every page — into thousands of round trips.
   */
  private async loadJobOfferAggregates(
    offerIds: string[],
  ): Promise<Map<string, JobOfferAggregates>> {
    const byOffer = new Map<string, JobOfferAggregates>();
    if (offerIds.length === 0) return byOffer;

    const at = (id: string): JobOfferAggregates => {
      const existing = byOffer.get(id);
      if (existing) return existing;
      const fresh = emptyJobOfferAggregates();
      byOffer.set(id, fresh);
      return fresh;
    };

    const [applications, assignments, unlocks, penalties, ratings] =
      await Promise.all([
        this.prisma.application.groupBy({
          by: ['job_offer_id', 'status'],
          where: { job_offer_id: { in: offerIds } },
          _count: { _all: true },
        }),
        this.prisma.assignment.findMany({
          where: { job_offer_id: { in: offerIds } },
          orderBy: { created_at: 'asc' },
          select: {
            job_offer_id: true,
            status: true,
            worker: { select: { first_name: true, last_name: true } },
          },
        }),
        this.prisma.contactUnlockAttempt.findMany({
          where: { job_offer_id: { in: offerIds } },
          select: {
            job_offer_id: true,
            employer_paid: true,
            worker_paid: true,
            unlocked_at: true,
            employer_amount: true,
            worker_amount: true,
            job_offer: {
              select: { quantity: true, employer_unlock_paid: true },
            },
          },
        }),
        // A deleted penalty is not a penalty: it was withdrawn, and counting it
        // would overstate what this offer actually cost its workers.
        this.prisma.penalty.findMany({
          where: {
            deleted_at: null,
            application: { job_offer_id: { in: offerIds } },
          },
          select: {
            amount: true,
            paid_at: true,
            application: { select: { job_offer_id: true } },
          },
        }),
        this.prisma.rating.findMany({
          where: { assignment: { job_offer_id: { in: offerIds } } },
          select: {
            score: true,
            assignment: { select: { job_offer_id: true } },
          },
        }),
      ]);

    for (const row of applications) {
      const agg = at(row.job_offer_id);
      const count = row._count._all;
      // PENDING, VIEWED and WAITING_PAYMENT are all "still open" from the
      // employer's side — the export reads them as one pending bucket.
      if (
        row.status === ApplicationStatus.PENDING ||
        row.status === ApplicationStatus.VIEWED ||
        row.status === ApplicationStatus.WAITING_PAYMENT
      ) {
        agg.applicationsPending += count;
      } else if (row.status === ApplicationStatus.ACCEPTED) {
        agg.applicationsAccepted += count;
      } else if (row.status === ApplicationStatus.REJECTED) {
        agg.applicationsRejected += count;
      } else if (row.status === ApplicationStatus.CANCELLED) {
        agg.applicationsCancelled += count;
      }
    }

    for (const a of assignments) {
      const agg = at(a.job_offer_id);
      agg.hiredCount += 1;
      if (a.status === AssignmentStatus.COMPLETED) agg.completedCount += 1;
      if (a.status === AssignmentStatus.NO_SHOW) agg.noShowCount += 1;
      if (
        a.status === AssignmentStatus.CANCELLED_BY_WORKER ||
        a.status === AssignmentStatus.CANCELLED_BY_EMPLOYER
      ) {
        agg.cancelledAssignmentsCount += 1;
      }
      const name =
        `${a.worker.first_name ?? ''} ${a.worker.last_name ?? ''}`.trim();
      if (name) agg.workerNames.push(name);
    }

    // A multi-seat offer is paid for once by the employer, and that single
    // payment flips `employer_paid` on every candidate's attempt. Counting the
    // fee per attempt would report N x what was actually collected, so credit
    // a job-level payment the first time we meet its offer.
    const employerFeeAlreadyCredited = new Set<string>();

    for (const u of unlocks) {
      const agg = at(u.job_offer_id);
      agg.unlockAttempts += 1;
      if (u.unlocked_at) agg.unlocksCompleted += 1;
      // Revenue is what was actually paid, side by side: an attempt where only
      // one party paid still earned that half.
      if (u.employer_paid) {
        agg.unlockEmployerPaid += 1;
        const paidAtJobLevel = isEmployerCoveredAtJobLevel(
          u.job_offer?.quantity,
          u.job_offer?.employer_unlock_paid ?? false,
        );
        if (!paidAtJobLevel) {
          agg.unlockRevenue += Number(u.employer_amount);
        } else if (!employerFeeAlreadyCredited.has(u.job_offer_id)) {
          employerFeeAlreadyCredited.add(u.job_offer_id);
          agg.unlockRevenue += Number(u.employer_amount);
        }
      }
      if (u.worker_paid) {
        agg.unlockWorkerPaid += 1;
        agg.unlockRevenue += Number(u.worker_amount);
      }
    }

    for (const p of penalties) {
      const offerId = p.application?.job_offer_id;
      if (!offerId) continue;
      const agg = at(offerId);
      agg.penaltiesCount += 1;
      agg.penaltiesAmount += Number(p.amount);
      if (!p.paid_at) agg.unpaidPenaltiesCount += 1;
    }

    const ratingSums = new Map<string, number>();
    for (const r of ratings) {
      const offerId = r.assignment.job_offer_id;
      const agg = at(offerId);
      agg.ratingCount += 1;
      ratingSums.set(offerId, (ratingSums.get(offerId) ?? 0) + r.score);
    }
    for (const [offerId, sum] of ratingSums) {
      const agg = at(offerId);
      // Rounded to one decimal: the raw mean of a handful of integer scores is
      // a long float that means nothing more than 4,3 does.
      agg.ratingAvg =
        agg.ratingCount > 0
          ? Math.round((sum / agg.ratingCount) * 10) / 10
          : null;
    }

    return byOffer;
  }

  async getJobOfferDetailForAdmin(
    id: string,
  ): Promise<AdminJobOfferDetailResponse> {
    const offer = await this.prisma.jobOffer.findUnique({
      where: { id },
      include: {
        category: {
          select: {
            id: true,
            name: true,
          },
        },
        employer: {
          select: {
            id: true,
            first_name: true,
            last_name: true,
            email: true,
            phone: true,
            avatar_url: true,
            is_business: true,
          },
        },
        applications: {
          orderBy: { created_at: 'desc' },
          include: {
            worker: {
              select: {
                id: true,
                first_name: true,
                last_name: true,
                email: true,
                phone: true,
                avatar_url: true,
              },
            },
          },
        },
        _count: {
          select: { applications: true },
        },
      },
    });

    if (!offer) {
      throw new NotFoundException("Offre d'emploi introuvable");
    }

    // The detail response extends the list item, so it owes the same
    // aggregates — one shared loader rather than a second counting path that
    // could disagree with the list for the same offer.
    const aggregates = await this.loadJobOfferAggregates([offer.id]);

    return {
      id: offer.id,
      reference: offer.reference,
      title: offer.title,
      category:
        offer.category == null
          ? null
          : { id: offer.category.id, name: offer.category.name },
      description: offer.description,
      scheduledAt: offer.scheduled_at?.toISOString() ?? null,
      employmentType: offer.employment_type,
      amount: offer.amount == null ? null : Number(offer.amount),
      currency: offer.currency ?? 'XAF',
      paymentFlow: offer.payment_flow,
      address: offer.address,
      isRemote: offer.is_remote,
      city: offer.city,
      countryCode: offer.country_code,
      countryName: offer.country_name,
      note: offer.note,
      quantity: offer.quantity,
      status: offer.status,
      employerName:
        `${offer.employer.first_name ?? ''} ${offer.employer.last_name ?? ''}`.trim() ||
        '—',
      employerEmail: offer.employer.email,
      employerPhone: offer.employer.phone,
      employerAvatarUrl: offer.employer.avatar_url ?? null,
      employerId: offer.employer_id,
      employerIsBusiness: offer.employer.is_business ?? false,
      applicationsCount: offer._count.applications,
      createdAt: offer.created_at.toISOString(),
      updatedAt: offer.updated_at.toISOString(),
      deletedAt: offer.deleted_at?.toISOString() ?? null,
      vectorIndexedAt: offer.vector_indexed_at?.toISOString() ?? null,
      employerUnlockPaid: offer.employer_unlock_paid,
      ...(aggregates.get(offer.id) ?? emptyJobOfferAggregates()),
      applications: offer.applications.map((a) => ({
        id: a.id,
        workerName:
          `${a.worker.first_name ?? ''} ${a.worker.last_name ?? ''}`.trim() ||
          '—',
        workerEmail: a.worker.email,
        workerPhone: a.worker.phone,
        workerAvatarUrl: a.worker.avatar_url ?? null,
        workerId: a.worker_id,
        status: a.status,
        penaltyApplied: a.penalty_applied,
        penaltyAmount:
          a.penalty_amount == null ? null : Number(a.penalty_amount),
        cancelledAt: a.cancelled_at?.toISOString() ?? null,
        cancellationReason: a.cancellation_reason,
        createdAt: a.created_at.toISOString(),
      })),
    };
  }

  async deleteJobOfferByAdmin(id: string): Promise<void> {
    const offer = await this.prisma.jobOffer.findFirst({
      where: { id, deleted_at: null },
      select: { id: true, title: true },
    });
    if (!offer) {
      throw new NotFoundException("Offre d'emploi introuvable");
    }

    // Soft delete (archive) — reversible, preserves history.
    await this.prisma.jobOffer.update({
      where: { id },
      data: { deleted_at: new Date() },
    });
    await this.unlinkOfferNotifications(this.prisma, [id]);
    await this.cache.invalidate('jobs');

    // Remove from vector index — fire-and-forget, non-fatal
    void this.matchingService
      .deleteJobFromIndex(id)
      .catch((err) =>
        this.logger.error(
          `Failed to remove job offer ${id} from vector index after deletion`,
          err,
        ),
      );

    this.eventEmitter.emit(AdminNotificationEvent.JOB_OFFER_DELETED, {
      event: AdminNotificationEvent.JOB_OFFER_DELETED,
      title: 'Job offer deleted',
      message: `The job offer "${offer.title}" was deleted`,
      entityType: 'job-offer',
      entityId: String(id),
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Employer-facing delete. An employer may remove one of their own offers only
   * while nobody is engaged on it: ACTIVE or EXPIRED status, no application in
   * {@link EMPLOYER_DELETE_BLOCKING_APPLICATION_STATUSES} and no confirmed or
   * completed assignment. Candidates still waiting are closed with the offer
   * (automatic rejection) and notified; rejected / cancelled ones, and
   * cancelled assignments, no longer stand in the way. Soft delete (reversible,
   * preserves history) mirroring {@link deleteJobOfferByAdmin}.
   */
  /**
   * The employer stops recruiting. With nobody hired it expires, and can be
   * republished; with hires it is filled, and they carry on. Candidates still
   * waiting are told, on Rabotka here and from the careers page by the event.
   */
  async closeByEmployer(id: string, actorProfileId: string): Promise<void> {
    const offer = await this.prisma.jobOffer.findFirst({
      where: { id, deleted_at: null },
      select: { id: true, employer_id: true, status: true },
    });
    if (!offer) {
      throw new NotFoundException('Offre introuvable');
    }
    if (offer.employer_id !== actorProfileId) {
      throw new ForbiddenException(
        "Vous n'êtes pas l'employeur de cette offre",
      );
    }
    if (
      offer.status !== JobOfferStatus.ACTIVE &&
      offer.status !== JobOfferStatus.PARTIALLY_FILLED
    ) {
      throw new BadRequestException('Cette offre est déjà fermée.');
    }

    const closedIds = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const paying = await tx.application.count({
        where: {
          job_offer_id: id,
          deleted_at: null,
          status: ApplicationStatus.WAITING_PAYMENT,
        },
      });
      if (paying > 0) {
        throw new BadRequestException(
          "Un candidat retenu n'a pas encore confirmé : attendez sa réponse avant de fermer cette offre.",
        );
      }
      const waiting = await tx.application.findMany({
        where: {
          job_offer_id: id,
          status: {
            in: [ApplicationStatus.PENDING, ApplicationStatus.VIEWED],
          },
        },
        select: { id: true },
      });
      const ids = waiting.map((a) => a.id);
      if (ids.length > 0) {
        await tx.application.updateMany({
          where: { id: { in: ids } },
          // Cancelled by the system, as on expiry: a rejection would bar these
          // candidates from applying again if the offer is republished.
          data: {
            ...cancellationPatch({
              by: ApplicationCancelledBy.SYSTEM,
              at: now,
              reason: 'Offre fermée par l’employeur',
            }),
            rejection_source: RejectionSource.AUTO_FILL,
          },
        });
      }
      await tx.jobOffer.update({
        where: { id },
        data: {
          closed_at: now,
          status:
            offer.status === JobOfferStatus.PARTIALLY_FILLED
              ? JobOfferStatus.FILLED
              : JobOfferStatus.EXPIRED,
        },
      });
      return ids;
    });

    await this.cache.invalidate('jobs');
    this.notifyClosedApplicants(closedIds, 'closeByEmployer');
    this.eventEmitter.emit(JOB_OFFER_CLOSED, {
      jobOfferId: id,
      employerId: actorProfileId,
    } satisfies JobOfferClosedEvent);
  }

  async deleteByEmployer(id: string, actorProfileId: string): Promise<void> {
    const offer = await this.prisma.jobOffer.findFirst({
      where: { id, deleted_at: null },
      select: { id: true, employer_id: true, status: true },
    });
    if (!offer) {
      throw new NotFoundException('Offre introuvable');
    }
    if (offer.employer_id !== actorProfileId) {
      throw new ForbiddenException(
        "Vous n'êtes pas l'employeur de cette offre",
      );
    }
    if (!EMPLOYER_DELETABLE_JOB_OFFER_STATUSES.includes(offer.status)) {
      throw new BadRequestException(
        'Cette offre ne peut plus être supprimée car elle est en cours ou terminée.',
      );
    }

    // Checked inside the transaction so an accept landing between the check
    // and the delete cannot leave a hired worker on a deleted offer.
    const closedIds = await this.prisma.$transaction(async (tx) => {
      const [engagedApplications, engagedAssignments] = await Promise.all([
        tx.application.count({
          where: {
            job_offer_id: id,
            deleted_at: null,
            status: { in: EMPLOYER_DELETE_BLOCKING_APPLICATION_STATUSES },
          },
        }),
        tx.assignment.count({
          where: {
            job_offer_id: id,
            status: { in: EMPLOYER_DELETE_BLOCKING_ASSIGNMENT_STATUSES },
          },
        }),
      ]);
      if (engagedApplications > 0 || engagedAssignments > 0) {
        throw new BadRequestException(
          'Impossible de supprimer : un candidat est déjà engagé sur cette offre.',
        );
      }

      const ids = await this.rejectWaitingApplicants(tx, id, [
        ApplicationStatus.PENDING,
        ApplicationStatus.VIEWED,
      ]);
      const now = new Date();
      await this.unlinkOfferNotifications(tx, [id]);
      // Its applications go with it — every one is closed by now (anything
      // engaged refused the delete above). Soft, like the offer, so neither
      // side keeps listing a candidature whose offer page no longer exists.
      await tx.application.updateMany({
        where: { job_offer_id: id, deleted_at: null },
        data: { deleted_at: now },
      });
      await tx.jobOffer.update({
        where: { id },
        data: { deleted_at: now },
      });
      return ids;
    });
    await this.cache.invalidate('jobs');
    this.notifyClosedApplicants(closedIds, 'deleteByEmployer');

    // Remove from vector index — fire-and-forget, non-fatal
    void this.matchingService
      .deleteJobFromIndex(id)
      .catch((err) =>
        this.logger.error(
          `Failed to remove job offer ${id} from vector index after deletion`,
          err,
        ),
      );
  }

  /**
   * When each of these offers was deleted, for the archived ones. Read before a
   * restore clears it — see {@link restoreApplicationsDeletedWith}.
   */
  async archivedAt(ids: string[]): Promise<{ id: string; deletedAt: Date }[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.jobOffer.findMany({
      where: { id: { in: ids }, deleted_at: { not: null } },
      select: { id: true, deleted_at: true },
    });
    return rows.map((r) => ({ id: r.id, deletedAt: r.deleted_at! }));
  }

  /**
   * After restoring offers, brings back the applications that were deleted
   * WITH them — {@link deleteByEmployer} stamps both with the same instant.
   * An application deleted on its own, at another time, stays deleted.
   */
  async restoreApplicationsDeletedWith(
    offers: { id: string; deletedAt: Date }[],
  ): Promise<number> {
    let restored = 0;
    for (const offer of offers) {
      const { count } = await this.prisma.application.updateMany({
        where: { job_offer_id: offer.id, deleted_at: offer.deletedAt },
        data: { deleted_at: null },
      });
      restored += count;
    }
    return restored;
  }

  /**
   * An archived employer's recruiting offers are archived with it, at the same
   * instant so a restore can find exactly those (pentest A2-F14, #870). Offers
   * with someone already hired (FILLED, IN_PROGRESS) are left alone.
   */
  @OnEvent(PROFILES_ARCHIVED)
  async archiveOffersOfArchivedEmployers(
    event: ProfilesArchivedEvent,
  ): Promise<void> {
    const offers = await this.prisma.jobOffer.findMany({
      where: {
        employer_id: { in: event.ids },
        deleted_at: null,
        status: {
          in: [JobOfferStatus.ACTIVE, JobOfferStatus.PARTIALLY_FILLED],
        },
      },
      select: { id: true },
    });
    if (offers.length === 0) return;
    await this.bulkSoftDeleteByAdmin(
      offers.map((o) => o.id),
      event.at,
    );
  }

  /** Brings back the offers archived together with their employer. */
  @OnEvent(PROFILES_RESTORED)
  async restoreOffersOfRestoredEmployers(
    event: ProfilesRestoredEvent,
  ): Promise<void> {
    for (const { id, at } of event.restored) {
      await this.prisma.jobOffer.updateMany({
        where: { employer_id: id, deleted_at: at },
        data: { deleted_at: null },
      });
    }
    await this.cache.invalidate('jobs');
  }

  /** Archive many offers at once (admin bulk delete). Returns the count archived. */
  async bulkSoftDeleteByAdmin(
    ids: string[],
    at: Date = new Date(),
  ): Promise<{ count: number }> {
    if (ids.length === 0) return { count: 0 };
    const { count } = await this.prisma.jobOffer.updateMany({
      where: { id: { in: ids }, deleted_at: null },
      data: { deleted_at: at },
    });
    // Its waiting applicants are told it is over, as when the employer deletes
    // it — not left pending on an offer nobody can act on (#858).
    const closedIds: string[] = [];
    for (const id of ids) {
      closedIds.push(
        ...(await this.rejectWaitingApplicants(this.prisma, id, [
          ApplicationStatus.PENDING,
          ApplicationStatus.VIEWED,
        ])),
      );
    }
    this.notifyClosedApplicants(closedIds, 'bulkSoftDeleteByAdmin');
    await this.unlinkOfferNotifications(this.prisma, ids);
    await this.cache.invalidate('jobs');
    // Remove each from the vector index so archived offers stop being matched.
    for (const id of ids) {
      void this.matchingService.deleteJobFromIndex(id).catch(() => undefined);
    }
    return { count };
  }

  async updateJobOfferByAdmin(
    id: string,
    dto: AdminUpdateJobOfferDto,
  ): Promise<AdminJobOfferDetailResponse> {
    const offer = await this.prisma.jobOffer.findUnique({
      where: { id },
      select: { id: true, status: true, currency: true, payment_flow: true },
    });
    if (!offer) {
      throw new NotFoundException("Offre d'emploi introuvable");
    }
    if (offer.status !== JobOfferStatus.ACTIVE) {
      throw new BadRequestException('Only active job offers can be edited');
    }
    if (dto.amount != null) {
      const rules = await this.amountRules(offer.currency);
      if (dto.amount < rules.min) {
        throw new BadRequestException(
          `Le montant doit être d’au moins ${formatOfferMoney(rules.min, rules.currency)}`,
        );
      }
    }

    const data: Prisma.JobOfferUpdateInput = {};
    if (dto.title !== undefined) data.title = dto.title.trim();
    if (dto.description !== undefined)
      data.description = dto.description.trim();
    // Explicit null clears the closing date — the only way to turn a dated
    // offer into an open-ended one. `undefined` still means "leave alone".
    if (dto.scheduledAt !== undefined) {
      data.scheduled_at =
        dto.scheduledAt === null ? null : new Date(dto.scheduledAt);
    }
    if (dto.employmentType !== undefined) {
      data.employment_type = dto.employmentType;
    }
    if (dto.amount !== undefined) data.amount = dto.amount ?? null;
    if (dto.paymentFlow !== undefined)
      data.payment_flow = dto.paymentFlow ?? null;
    if (dto.categoryId !== undefined) {
      if (dto.categoryId === null) {
        data.category = { disconnect: true };
      } else {
        data.category = { connect: { id: dto.categoryId } };
      }
    }
    if (dto.isRemote !== undefined) data.is_remote = dto.isRemote;
    if (dto.isRemote) {
      // Same rule as creation: flipping an offer to remote drops its location
      // rather than leaving a stale one behind for filters to trip over.
      data.address = null;
      data.country_code = null;
      data.country_name = null;
      data.city = null;
    } else {
      // Clearing it is allowed now that it is optional: sending "" on an offer
      // that had one removes it, rather than storing a blank.
      if (dto.address !== undefined) data.address = dto.address.trim() || null;
      Object.assign(data, this.geo.resolveLocation(dto));
    }
    if (dto.note !== undefined) data.note = dto.note.trim() || null;
    if (dto.quantity != null) data.quantity = dto.quantity;

    const updatedOffer = await this.prisma.jobOffer.update({
      where: { id },
      data,
      select: { title: true },
    });

    await this.afterJobOfferEdited(id, updatedOffer.title, 'un admin');

    return this.getJobOfferDetailForAdmin(id);
  }

  /**
   * An employer's edit of their own offer, allowed while it is ACTIVE.
   *
   * The merged result is held to the same rules as creation, so an edit can
   * never produce an offer `create()` would have refused. On top of that:
   * - a new date must still be to come (an unchanged one is left alone,
   *   however close it now is);
   * - the type of engagement is locked once anyone has applied, since it
   *   changes what they applied for;
   * - `quantity` cannot drop below the slots already taken.
   *
   * Candidates still on the offer are told when the pay, date or place
   * changes. The new-offer fan-out is NOT re-sent: this is the same offer.
   */
  async updateByEmployer(
    id: string,
    actorProfileId: string,
    dto: UpdateJobOfferDto,
  ): Promise<JobOfferListItem> {
    const offer = await this.prisma.jobOffer.findFirst({
      where: { id, deleted_at: null },
    });
    if (!offer) {
      throw new NotFoundException('Offre introuvable');
    }
    if (offer.employer_id !== actorProfileId) {
      throw new ForbiddenException(
        "Vous n'êtes pas l'employeur de cette offre",
      );
    }
    // Still recruiting, with some posts already filled, it can be edited too:
    // a description to fix, a post to add. And while it waits for approval
    // (item 13): a Recruteur fixes what an Administrateur sent back.
    const pending = offer.status === JobOfferStatus.PENDING_APPROVAL;
    if (
      offer.status !== JobOfferStatus.ACTIVE &&
      offer.status !== JobOfferStatus.PARTIALLY_FILLED &&
      !pending
    ) {
      throw new BadRequestException(
        'Seule une offre en ligne peut être modifiée.',
      );
    }

    const currentAmount = offer.amount == null ? null : Number(offer.amount);
    // The pay keeps its currency unless the employer picks another, among the
    // job's country's (after this edit) and dollars.
    const currency =
      dto.currency === undefined
        ? offer.currency
        : await this.offerCurrency(
            actorProfileId,
            (dto.isRemote ?? offer.is_remote)
              ? null
              : (dto.countryCode ?? offer.country_code),
            dto.currency,
          );
    const undated = dto.scheduled_at === null || !offer.scheduled_at;
    // Whether it is a business's: an undated contract and an open number of
    // posts are theirs only.
    const quantity = dto.quantity !== undefined ? dto.quantity : offer.quantity;
    const owner =
      undated || quantity === null
        ? await this.prisma.profile.findUnique({
            where: { id: actorProfileId },
            select: { is_business: true },
          })
        : null;
    this.validateCreateDto(
      {
        title: dto.title ?? offer.title,
        description: dto.description ?? offer.description,
        employment_type: dto.employment_type ?? offer.employment_type,
        scheduled_at:
          dto.scheduled_at === null
            ? undefined
            : (dto.scheduled_at ?? offer.scheduled_at?.toISOString()),
        amount:
          dto.amount !== undefined ? dto.amount : (currentAmount ?? undefined),
        // Checked against the type only when the rhythm itself changes: an
        // older contract paid per day can still be edited otherwise.
        ...(dto.payment_flow ? { payment_flow: dto.payment_flow } : {}),
        address: dto.address ?? offer.address ?? undefined,
        note: dto.note ?? offer.note ?? undefined,
        quantity,
      },
      owner?.is_business ?? false,
      await this.amountRules(currency),
    );

    const scheduledAt = dto.scheduled_at
      ? new Date(dto.scheduled_at)
      : undefined;
    if (
      scheduledAt &&
      scheduledAt.getTime() !== offer.scheduled_at?.getTime() &&
      scheduledAt < new Date(Date.now() + MIN_HOURS_FROM_NOW * 60 * 60 * 1000)
    ) {
      throw new BadRequestException(DATE_NOT_AHEAD_MESSAGE);
    }

    const applications = await this.prisma.application.findMany({
      where: {
        job_offer_id: id,
        deleted_at: null,
        status: {
          notIn: [ApplicationStatus.CANCELLED, ApplicationStatus.REJECTED],
        },
      },
      select: { id: true, status: true },
    });
    if (
      dto.employment_type !== undefined &&
      dto.employment_type !== offer.employment_type &&
      applications.length > 0
    ) {
      throw new BadRequestException(
        'Le type de contrat ne peut plus être modifié : des candidats ont déjà postulé.',
      );
    }
    // Rabotka hires and careers-page candidates retained alike.
    const slotsTaken = await takenSeats(this.prisma, id);
    if (dto.quantity != null && dto.quantity < slotsTaken) {
      throw new BadRequestException(
        `Le nombre de personnes ne peut pas être inférieur aux ${slotsTaken} candidat(s) déjà retenu(s).`,
      );
    }
    if (dto.category_id) {
      const category = await this.prisma.jobCategory.findUnique({
        where: { id: dto.category_id },
        select: { id: true },
      });
      if (!category) {
        throw new BadRequestException('Catégorie introuvable');
      }
    }

    const data: Prisma.JobOfferUpdateInput = {};
    if (dto.title !== undefined) data.title = dto.title.trim();
    if (dto.description !== undefined)
      data.description = dto.description.trim();
    if (scheduledAt) data.scheduled_at = scheduledAt;
    if (dto.scheduled_at === null) data.scheduled_at = null;
    if (dto.employment_type !== undefined)
      data.employment_type = dto.employment_type;
    if (dto.amount !== undefined) data.amount = dto.amount ?? null;
    if (currency !== offer.currency) data.currency = currency;
    if (dto.payment_flow !== undefined)
      data.payment_flow = dto.payment_flow ?? null;
    if (dto.category_id) data.category = { connect: { id: dto.category_id } };
    if (dto.note !== undefined) data.note = dto.note.trim() || null;
    if (dto.quantity !== undefined) {
      data.quantity = dto.quantity;
    }
    // The posts taken against the new number: full, partly, or none yet. An
    // offer waiting for approval keeps waiting: editing never publishes it.
    if (dto.quantity !== undefined && !pending) {
      data.status = statusForSeats(slotsTaken, dto.quantity);
    }
    if (dto.isRemote !== undefined) data.is_remote = dto.isRemote;
    if (dto.isRemote) {
      // Same rule as creation: a remote job keeps no location at all.
      data.address = null;
      data.country_code = null;
      data.country_name = null;
      data.city = null;
    } else {
      // "" clears the address, as on creation; omitted leaves it alone.
      if (dto.address !== undefined) data.address = dto.address.trim() || null;
      Object.assign(
        data,
        this.geo.resolveLocation({
          countryCode: dto.countryCode,
          city: dto.city,
        }),
      );
      // A city alone is snapped against the offer's own country.
      if (dto.city && dto.countryCode === undefined) {
        data.city = this.geo.canonicalCity(offer.country_code, dto.city);
      }
    }

    if (dto.autoRefuse !== undefined) {
      Object.assign(data, autoRefuseColumns(dto.autoRefuse));
    }
    const questions =
      dto.questions === undefined ? null : normalizeQuestions(dto.questions);
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.jobOffer.update({ where: { id }, data });
      // The list replaces the offer's questions. Answers already given keep
      // their own copy of the question (and lose only the link).
      if (questions) {
        await tx.offerQuestion.deleteMany({ where: { job_offer_id: id } });
        if (questions.length > 0) {
          await tx.offerQuestion.createMany({
            data: questions.map((q) => ({ ...q, job_offer_id: id })),
          });
        }
      }
      return row;
    });
    // The points may have changed: the answers already given follow.
    if (questions) {
      await rescoreAnswers(this.prisma, id).catch((err: unknown) =>
        this.logger.warn(
          `[updateByEmployer] rescoring answers failed for ${id}:`,
          err,
        ),
      );
    }

    await this.afterJobOfferEdited(id, updated.title, "l'employeur");

    const changes = describeJobOfferChanges(
      this.termsOf(offer),
      this.termsOf(updated),
    );
    if (changes.length > 0) {
      for (const app of applications) {
        if (!EDIT_NOTIFIED_APPLICATION_STATUSES.includes(app.status)) continue;
        this.botNotification
          .sendJobOfferUpdatedToWorker(app.id, changes)
          .catch((err: unknown) =>
            this.logger.warn(
              `[updateByEmployer] notify failed for ${app.id}:`,
              err,
            ),
          );
      }
    }

    return this.toListItem(updated, slotsTaken);
  }

  private termsOf(offer: {
    amount: unknown;
    scheduled_at: Date | null;
    is_remote: boolean;
    address: string | null;
    city: string | null;
    country_code: string | null;
  }): JobOfferTerms {
    return {
      amount: offer.amount == null ? null : Number(offer.amount),
      scheduled_at: offer.scheduled_at,
      is_remote: offer.is_remote,
      address: offer.address,
      city: offer.city,
      country_code: offer.country_code,
    };
  }

  /**
   * What every edit must do once the row is written, whoever made it. The
   * admin path used to skip the re-index, so matching kept ranking the offer
   * on its old title, pay and place until something else touched it.
   */
  private async afterJobOfferEdited(
    id: string,
    title: string,
    editor: string,
  ): Promise<void> {
    await this.cache.invalidate('jobs');
    void this.matchingService
      .indexJobOffer(id)
      .catch((err: unknown) =>
        this.logger.warn(
          `re-index failed for edited offer ${id}`,
          err instanceof Error ? err.message : String(err),
        ),
      );
    this.eventEmitter.emit(AdminNotificationEvent.JOB_OFFER_UPDATED, {
      event: AdminNotificationEvent.JOB_OFFER_UPDATED,
      title: 'Job offer updated',
      message: `The job offer "${title}" was updated by ${editor}`,
      entityType: 'job-offer',
      entityId: String(id),
      timestamp: new Date().toISOString(),
    });
  }

  private toListItem(
    offer: {
      id: string;
      reference: string;
      title: string;
      description: string;
      scheduled_at: Date | null;
      amount: unknown;
      currency?: string;
      payment_flow: PaymentFlow | null;
      address: string | null;
      is_remote?: boolean;
      // Required, not optional-with-a-default: an `?? MISSION` fallback here
      // silently relabelled every CDI/CDD/STAGE as a mission whenever a caller's
      // `select` forgot the column. Let the compiler catch that instead.
      employment_type: EmploymentType;
      city: string | null;
      country_name: string | null;
      note: string | null;
      quantity: number | null;
      status: string;
      employer_id: string;
      created_at: Date;
      closed_at?: Date | null;
    },
    acceptedCount = 0,
  ): JobOfferListItem {
    return {
      id: offer.id,
      reference: offer.reference,
      title: offer.title,
      description: offer.description,
      scheduled_at: offer.scheduled_at,
      amount: offer.amount == null ? null : Number(offer.amount),
      currency: offer.currency ?? 'XAF',
      payment_flow: offer.payment_flow,
      address: offer.address,
      is_remote: offer.is_remote ?? false,
      employment_type: offer.employment_type,
      city: offer.city,
      country_name: offer.country_name,
      note: offer.note,
      quantity: offer.quantity,
      acceptedCount,
      status: offer.status,
      closedAt: offer.closed_at ?? null,
      employer_id: offer.employer_id,
      created_at: offer.created_at,
    };
  }
}
