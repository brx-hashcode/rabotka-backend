import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  ApplicationStatus,
  ExternalApplicationOrigin,
  Prisma,
  TestAttemptStatus,
  TestEndReason,
} from '@prisma/client';
import type Redis from 'ioredis';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { REDIS_CONNECTION } from '../../../common/services/redis/redis.constants';
import { LayoutService } from '../../mail/layout.service';
import { MailService } from '../../mail/mail.service';
import {
  externalApplicationSubject,
  offerLanguage,
  practicalTestEmail,
} from '../../mail/templates/external-application';
import { notifyProfile } from '../../profile-notification/profile-notification.events';
import { NotificationDispatcher } from '../../notification-dispatch/notification-dispatcher.service';
import { LlmService } from '../../rag/llm/llm.service';
import { isDatedMission } from '../../job-offer/utils/employment-type.util';
import { SystemConfigService } from '../../system-config/system-config.service';
import { BusinessSubscriptionService } from '../subscription/business-subscription.service';
import {
  candidateQuestions,
  cleanTest,
  cleanTestAnswers,
  deadlineFrom,
  gradeTest,
  readQuestions,
  readTestAnswers,
  TEST_LEAVE_LIMIT,
  testBadge,
  timeIsUp,
  type TestInput,
  type TestQuestion,
} from './practical-test';
import {
  parseSuggestions,
  SUGGEST_COUNT,
  SUGGEST_COUNT_MAX,
  suggestMessages,
} from './practical-test-suggest';
import { RABOTKA_APPLICATION_OPEN, REFERENCES_OPEN } from './references';
import {
  applicationOfRabotkaToken,
  applicationOfStatusToken,
  rabotkaToken,
  statusUrl,
} from './status-link';

const DAY_MS = 24 * 60 * 60 * 1000;
const LLM_TIMEOUT_MS = 45_000;
/** The time limit of a test the AI writes on publishing; the team can change it. */
const GENERATED_TIME_LIMIT = 20;

const APPLICATION_SELECT = {
  id: true,
  origin: true,
  status: true,
  email: true,
  first_name: true,
  last_name: true,
  job_offer_id: true,
  job_offer: {
    select: {
      title: true,
      description: true,
      deleted_at: true,
      employer_id: true,
      test: { select: { questions: true, time_limit_minutes: true } },
    },
  },
} satisfies Prisma.ExternalApplicationSelect;

type Application = Prisma.ExternalApplicationGetPayload<{
  select: typeof APPLICATION_SELECT;
}>;

/** A Rabotka applicant's application: the worker, reached in the app and on WhatsApp. */
const RABOTKA_SELECT = {
  id: true,
  status: true,
  deleted_at: true,
  job_offer_id: true,
  worker: {
    select: { id: true, first_name: true, last_name: true, phone: true },
  },
  job_offer: APPLICATION_SELECT.job_offer,
} satisfies Prisma.ApplicationSelect;

type RabotkaApplication = Prisma.ApplicationGetPayload<{
  select: typeof RABOTKA_SELECT;
}>;

/** Whose test: a careers-page candidate's, or a Rabotka applicant's. */
export type TestKind = 'careers' | 'rabotka';

/** The two kinds of application, as a test sees them. */
type Candidate = {
  kind: TestKind;
  id: string;
  firstName: string;
  lastName: string;
  /** Where its application stands lets it take a test. */
  open: boolean;
  /** Why it can never be sent one (an imported CV, no address); null: it can. */
  unreachable: string | null;
  /** A careers-page candidate's address. */
  email: string | null;
  origin: ExternalApplicationOrigin | null;
  /** A Rabotka applicant's profile and WhatsApp number. */
  workerId: string | null;
  phone: string | null;
  job_offer_id: string;
  job_offer: Application['job_offer'];
};

function careersCandidate(a: Application): Candidate {
  return {
    kind: 'careers',
    id: a.id,
    firstName: a.first_name,
    lastName: a.last_name,
    open: TEST_OPEN.includes(a.status),
    unreachable:
      a.origin !== ExternalApplicationOrigin.CAREERS || !a.email
        ? 'Le test se propose aux candidats qui ont postulé depuis votre page carrières.'
        : null,
    email: a.email,
    origin: a.origin,
    workerId: null,
    phone: null,
    job_offer_id: a.job_offer_id,
    job_offer: a.job_offer,
  };
}

function rabotkaCandidate(a: RabotkaApplication): Candidate {
  return {
    kind: 'rabotka',
    id: a.id,
    firstName: a.worker.first_name,
    lastName: a.worker.last_name,
    open: RABOTKA_TEST_OPEN.includes(a.status) && !a.deleted_at,
    unreachable: null,
    email: null,
    origin: null,
    workerId: a.worker.id,
    phone: a.worker.phone,
    job_offer_id: a.job_offer_id,
    job_offer: a.job_offer,
  };
}

const ownerOf = (c: Pick<Candidate, 'kind' | 'id'>) =>
  c.kind === 'careers'
    ? { external_application_id: c.id }
    : { application_id: c.id };

const ATTEMPT_SELECT = {
  id: true,
  questions: true,
  time_limit_minutes: true,
  status: true,
  subscription_id: true,
  sent_at: true,
  expires_at: true,
  started_at: true,
  deadline_at: true,
  submitted_at: true,
  answers: true,
  score: true,
  points: true,
  max_points: true,
  left_count: true,
  end_reason: true,
} satisfies Prisma.TestAttemptSelect;

type Attempt = Prisma.TestAttemptGetPayload<{ select: typeof ATTEMPT_SELECT }>;

/** Whether the edited test is the offer's test as saved (nothing to save). */
function sameTest(
  saved: {
    questions: Prisma.JsonValue;
    time_limit_minutes: number | null;
  } | null,
  edited: { questions: TestQuestion[]; timeLimitMinutes: number | null },
): boolean {
  return (
    saved !== null &&
    saved.time_limit_minutes === edited.timeLimitMinutes &&
    JSON.stringify(readQuestions(saved.questions)) ===
      JSON.stringify(edited.questions)
  );
}

const fullName = (c: { firstName: string; lastName: string }) =>
  `${c.firstName} ${c.lastName}`.trim();

/** The open applications a test can be sent to, and stays takeable for. */
const TEST_OPEN = REFERENCES_OPEN;
/** The same for a Rabotka applicant. */
export const RABOTKA_TEST_OPEN = RABOTKA_APPLICATION_OPEN;

/** A test over, that can be sent again; the new one starts afresh. */
const RESENDABLE: TestAttemptStatus[] = [
  TestAttemptStatus.EXPIRED,
  TestAttemptStatus.CANCELLED,
  TestAttemptStatus.SUBMITTED,
];

/**
 * « Test pratique » (ATS plan, item 11). The team writes an offer's test
 * (or copies another offer's, or asks the AI for suggestions), then sends it
 * to the candidates it chooses, within the plan's tests per period: a
 * careers-page candidate takes it from their status page, a Rabotka applicant
 * from the link sent in the app and on WhatsApp. The candidate: the questions show
 * once they press « Commencer », their answers are saved as they go, and the
 * time keeps running if they leave. Graded by rules into points out of 100,
 * part of their Score Rabotka; the right answers never reach them.
 */
@Injectable()
export class PracticalTestService {
  private readonly logger = new Logger(PracticalTestService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly layout: LayoutService,
    private readonly events: EventEmitter2,
    private readonly config: SystemConfigService,
    private readonly subscriptions: BusinessSubscriptionService,
    private readonly llm: LlmService,
    @Inject(REDIS_CONNECTION) private readonly redis: Redis,
    private readonly dispatcher: NotificationDispatcher,
  ) {}

  // ---------------------------------------------------------------------------
  // The offer's test
  // ---------------------------------------------------------------------------

  /** The offer's test, and the business's other offers that have one (to copy). */
  async offerTest(profileId: string, offerId: string) {
    const offer = await this.ownedOffer(profileId, offerId);
    const others = await this.prisma.offerTest.findMany({
      where: {
        job_offer: {
          employer_id: profileId,
          deleted_at: null,
          id: { not: offer.id },
        },
      },
      select: {
        questions: true,
        time_limit_minutes: true,
        job_offer: { select: { id: true, title: true } },
      },
      orderBy: { updated_at: 'desc' },
      take: 50,
    });
    return {
      test: offer.test
        ? {
            questions: readQuestions(offer.test.questions),
            timeLimitMinutes: offer.test.time_limit_minutes,
            updatedAt: offer.test.updated_at.toISOString(),
          }
        : null,
      /** « Reprendre le test d'une autre offre »: whole, to edit before saving. */
      others: others.map((o) => ({
        offerId: o.job_offer.id,
        title: o.job_offer.title,
        questions: readQuestions(o.questions),
        timeLimitMinutes: o.time_limit_minutes,
      })),
    };
  }

  /**
   * Saves the offer's test. A test already sent keeps the questions it was
   * sent with: editing never changes what a candidate is taking.
   */
  async saveOfferTest(profileId: string, offerId: string, input: TestInput) {
    const offer = await this.ownedOffer(profileId, offerId);
    const test = cleanTest(input);
    await this.prisma.offerTest.upsert({
      where: { job_offer_id: offer.id },
      create: {
        job_offer_id: offer.id,
        questions: test.questions,
        time_limit_minutes: test.timeLimitMinutes,
      },
      update: {
        questions: test.questions,
        time_limit_minutes: test.timeLimitMinutes,
      },
    });
    return this.offerTest(profileId, offer.id);
  }

  async deleteOfferTest(profileId: string, offerId: string) {
    const offer = await this.ownedOffer(profileId, offerId);
    await this.prisma.offerTest.deleteMany({
      where: { job_offer_id: offer.id },
    });
    return this.offerTest(profileId, offer.id);
  }

  /**
   * « Suggérer des questions »: the AI's questions for this offer, not
   * saved. `avoid`: the questions already in the editor. A few a day per
   * business (business.test_suggestions_per_day).
   */
  async suggest(
    profileId: string,
    offerId: string,
    avoid: string[],
    ask: { instructions?: string | null; count?: number } = {},
  ) {
    const businessId = await this.subscriptions.businessOf(profileId);
    if (!businessId) {
      throw new ForbiddenException('Espace réservé aux comptes entreprise.');
    }
    const offer = await this.ownedOffer(profileId, offerId);
    const { suggestionsPerDay } = await this.config.getTestSettings();
    const key = `test-suggest:${businessId}:${new Date().toISOString().slice(0, 10)}`;
    const used = await this.redis.incr(key);
    if (used === 1) await this.redis.expire(key, 2 * 24 * 60 * 60);
    if (used > suggestionsPerDay) {
      throw new HttpException(
        'Vous avez demandé beaucoup de suggestions aujourd’hui : réessayez demain, ou écrivez vos questions.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const kept = avoid
      .map((a) => a.trim())
      .filter(Boolean)
      .slice(0, 40);
    const questions = await this.askAi(offer, kept, ask);
    if (!questions || questions.length === 0) {
      // Not the business's fault: this one does not count.
      await this.redis.decr(key);
      throw new ServiceUnavailableException(
        'Les suggestions n’ont pas abouti. Réessayez dans un instant.',
      );
    }
    return { questions };
  }

  /**
   * A business offer just published (any type but MISSION) gets its test
   * written by the AI in the background, ready to edit and send. Never over
   * a test the team already has; outside the daily suggestions. False when
   * nothing was saved.
   */
  async generateForOffer(offerId: string): Promise<boolean> {
    const offer = await this.prisma.jobOffer.findFirst({
      where: { id: offerId, deleted_at: null, test: null },
      select: {
        id: true,
        title: true,
        description: true,
        employment_type: true,
        currency: true,
        city: true,
        country_name: true,
        category: { select: { name: true } },
        employer: { select: { is_business: true } },
      },
    });
    if (
      !offer ||
      !offer.employer.is_business ||
      isDatedMission(offer.employment_type)
    ) {
      return false;
    }
    const questions = await this.askAi(offer, []);
    if (!questions || questions.length === 0) {
      // Thrown so the queue tries again a little later.
      throw new Error(`No test questions came back for offer ${offer.id}`);
    }
    try {
      await this.prisma.offerTest.create({
        data: {
          job_offer_id: offer.id,
          questions: questions,
          time_limit_minutes: GENERATED_TIME_LIMIT,
        },
      });
    } catch (err) {
      // The team saved its own meanwhile: theirs stays.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return false;
      }
      throw err;
    }
    return true;
  }

  /** The AI's questions for this offer, checked; null when none came back. */
  private async askAi(
    offer: {
      id: string;
      title: string;
      description: string;
      currency: string;
      city: string | null;
      country_name: string | null;
      category: { name: string } | null;
    },
    avoid: string[],
    ask: { instructions?: string | null; count?: number } = {},
  ): Promise<TestQuestion[] | null> {
    const messages = suggestMessages(
      {
        title: offer.title,
        description: offer.description,
        trade: offer.category?.name ?? null,
        currency: offer.currency,
        place:
          [offer.city, offer.country_name].filter(Boolean).join(', ') || null,
      },
      offerLanguage(offer),
      avoid,
      Math.min(SUGGEST_COUNT_MAX, Math.max(1, ask.count ?? SUGGEST_COUNT)),
      ask.instructions,
    );
    try {
      const out = await this.llm.invoke(messages, {
        tier: 'writing',
        timeoutMs: LLM_TIMEOUT_MS,
        correlationId: `test-suggest:${offer.id}`,
      });
      return parseSuggestions(contentText(out.output.content), avoid);
    } catch (err) {
      this.logger.warn(
        `Test suggestions failed for offer ${offer.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // A candidate's test, from the business
  // ---------------------------------------------------------------------------

  async forBusiness(
    profileId: string,
    applicationId: string,
    kind: TestKind = 'careers',
  ) {
    const a = await this.owned(profileId, applicationId, kind);
    const attempt = await this.attemptOf(a);
    return {
      /**
       * The offer's test as it is now, to edit before sending; null: the
       * offer has none yet (the dialog then asks the AI for questions).
       */
      offerTest: a.job_offer.test
        ? {
            questions: readQuestions(a.job_offer.test.questions),
            timeLimitMinutes: a.job_offer.test.time_limit_minutes,
          }
        : null,
      attempt: attempt ? businessAttemptView(attempt) : null,
      /** Why « Envoyer le test » is unavailable; null: it can go. */
      blocked: this.whyNot(a, attempt),
    };
  }

  /**
   * « Envoyer le test »: one of the period's tests; the candidate is told by
   * e-mail. `input`: the questions as edited in the dialog, saved first as
   * the offer's test so the next candidates get the same ones (their scores
   * stay comparable). Without it, the offer's test as it is.
   */
  async send(
    profileId: string,
    applicationId: string,
    input?: TestInput,
    kind: TestKind = 'careers',
  ) {
    const a = await this.owned(profileId, applicationId, kind);
    const existing = await this.attemptOf(a);
    const blocked = this.whyNot(a, existing);
    if (blocked) throw new BadRequestException(blocked);
    const edited = input ? cleanTest(input) : null;
    if (!edited && !a.job_offer.test) {
      throw new BadRequestException(
        'Cette offre n’a pas encore de test : ajoutez des questions.',
      );
    }
    const test = edited
      ? {
          questions: edited.questions,
          time_limit_minutes: edited.timeLimitMinutes,
        }
      : a.job_offer.test!;
    const questions = edited ? edited.questions : readQuestions(test.questions);
    const businessId = await this.subscriptions.businessOf(profileId);
    if (!businessId) {
      throw new ForbiddenException('Espace réservé aux comptes entreprise.');
    }
    if (edited && !sameTest(a.job_offer.test, edited)) {
      await this.prisma.offerTest.upsert({
        where: { job_offer_id: a.job_offer_id },
        create: {
          job_offer_id: a.job_offer_id,
          questions: edited.questions,
          time_limit_minutes: edited.timeLimitMinutes,
        },
        update: {
          questions: edited.questions,
          time_limit_minutes: edited.timeLimitMinutes,
        },
      });
    }
    const { subscriptionId } = await this.subscriptions.consumeTest(businessId);
    const { answerDays } = await this.config.getTestSettings();
    const now = new Date();
    const fresh = {
      questions: questions as unknown as Prisma.InputJsonValue,
      time_limit_minutes: test.time_limit_minutes,
      status: TestAttemptStatus.SENT,
      subscription_id: subscriptionId,
      sent_at: now,
      expires_at: new Date(now.getTime() + answerDays * DAY_MS),
      started_at: null,
      deadline_at: null,
      submitted_at: null,
      answers: Prisma.DbNull,
      score: null,
      points: null,
      max_points: null,
      // A new try: the departures of the last one must not end this one.
      left_count: 0,
      end_reason: null,
    };
    try {
      // Again only once the last one is over: lapsed, cancelled, or handed
      // in (« Renvoyer le test »: the new one replaces its answers and score).
      const { count } = existing
        ? await this.prisma.testAttempt.updateMany({
            where: {
              id: existing.id,
              OR: [
                { status: { in: RESENDABLE } },
                // Lapsed unstarted, the sweep not past yet.
                { status: TestAttemptStatus.SENT, expires_at: { lte: now } },
              ],
            },
            data: fresh,
          })
        : await this.prisma.testAttempt
            .create({ data: { ...ownerOf(a), ...fresh } })
            .then(() => ({ count: 1 }));
      if (count === 0) {
        throw new BadRequestException('Ce test est déjà envoyé.');
      }
      // The lapsed one's test goes back to the plan, as the sweep would.
      if (existing?.status === TestAttemptStatus.SENT) {
        await this.giveBack(existing);
      }
    } catch (err) {
      await this.subscriptions.releaseTest(subscriptionId, now);
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new BadRequestException('Ce test est déjà envoyé.');
      }
      throw err;
    }
    if (a.kind === 'careers') {
      await this.mailCandidate(
        a,
        questions.length,
        test.time_limit_minutes,
        fresh.expires_at,
      );
    } else {
      await this.tellWorker(a, fresh.expires_at);
    }
    return this.forBusiness(profileId, a.id, a.kind);
  }

  // ---------------------------------------------------------------------------
  // The candidate (their status token)
  // ---------------------------------------------------------------------------

  /** The status page's card; null: no test sent, or it was cancelled. */
  async forCandidate(applicationId: string, open: boolean) {
    const attempt = await this.attemptOf({
      kind: 'careers',
      id: applicationId,
    });
    if (!attempt || attempt.status === TestAttemptStatus.CANCELLED) {
      return null;
    }
    return {
      state: candidateState(attempt, open),
      questions: readQuestions(attempt.questions).length,
      timeLimitMinutes: attempt.time_limit_minutes,
      expiresAt: attempt.expires_at.toISOString(),
    };
  }

  /** The test page: before « Commencer », only how long and how many. */
  async take(token: string) {
    const a = await this.byToken(token);
    let attempt = await this.attemptOf(a);
    if (!attempt || attempt.status === TestAttemptStatus.CANCELLED) {
      throw new NotFoundException(
        'Aucun test n’est proposé pour cette candidature.',
      );
    }
    if (attempt.status === TestAttemptStatus.STARTED && timeIsUp(attempt)) {
      // The time ran out before the sweep came by: graded now.
      await this.finish(
        a,
        attempt,
        readTestAnswers(attempt.answers),
        'TIME_UP',
      );
      attempt = (await this.attemptOf(a))!;
    }
    const state = candidateState(attempt, a.open);
    const questions = readQuestions(attempt.questions);
    const business = await this.businessOf(a);
    return {
      state,
      /** careers: on the business site, with a status page; rabotka: in the app. */
      kind: a.kind,
      business,
      jobTitle: a.job_offer.title,
      language: offerLanguage(a.job_offer),
      questionCount: questions.length,
      timeLimitMinutes: attempt.time_limit_minutes,
      expiresAt: attempt.expires_at.toISOString(),
      deadlineAt: attempt.deadline_at?.toISOString() ?? null,
      /** Only once started, and never their right answers. */
      questions: state === 'STARTED' ? candidateQuestions(questions) : null,
      answers: state === 'STARTED' ? readTestAnswers(attempt.answers) : null,
      /** Times they left the page; at `leaveLimit` the test ends. */
      leftCount: attempt.left_count,
      leaveLimit: TEST_LEAVE_LIMIT,
      /** Why it ended, once DONE (null on tests ended before this was kept). */
      endedBy: state === 'DONE' ? attempt.end_reason : null,
    };
  }

  /** « Commencer »: the clock starts. Leaving the page counts (see `left`). */
  async start(token: string) {
    const a = await this.byToken(token);
    const attempt = await this.attemptOf(a);
    if (!attempt || !a.open) {
      throw new BadRequestException('Ce test n’est plus disponible.');
    }
    const now = new Date();
    if (attempt.status === TestAttemptStatus.SENT) {
      if (attempt.expires_at <= now) {
        throw new BadRequestException(
          'La date pour passer ce test est passée.',
        );
      }
      await this.prisma.testAttempt.updateMany({
        where: { id: attempt.id, status: TestAttemptStatus.SENT },
        data: {
          status: TestAttemptStatus.STARTED,
          started_at: now,
          deadline_at: deadlineFrom(
            now,
            attempt.time_limit_minutes,
            attempt.expires_at,
          ),
        },
      });
    }
    return this.take(token);
  }

  /** Saved as they go, so the time running out still grades what they did. */
  async save(token: string, answers: unknown[]) {
    const { attempt } = await this.running(token);
    await this.prisma.testAttempt.updateMany({
      where: { id: attempt.id, status: TestAttemptStatus.STARTED },
      data: {
        answers: cleanTestAnswers(readQuestions(attempt.questions), answers),
      },
    });
    return { savedAt: new Date().toISOString() };
  }

  /** « Terminer le test »: graded at once; the team is told. */
  async submit(token: string, answers: unknown[]) {
    const { a, attempt } = await this.running(token);
    await this.finish(
      a,
      attempt,
      cleanTestAnswers(readQuestions(attempt.questions), answers),
      'SUBMITTED',
    );
    return this.take(token);
  }

  /**
   * The candidate left the page (the browser sends it as the page hides):
   * their answers are kept and it counts. At TEST_LEAVE_LIMIT the test ends
   * and the saved answers are graded; before, they are warned on return.
   */
  async left(token: string, answers: unknown[]) {
    const { a, attempt } = await this.running(token);
    const kept = cleanTestAnswers(readQuestions(attempt.questions), answers);
    await this.prisma.testAttempt.updateMany({
      where: { id: attempt.id, status: TestAttemptStatus.STARTED },
      data: { answers: kept, left_count: { increment: 1 } },
    });
    const now = await this.attemptOf(a);
    if (
      now?.status === TestAttemptStatus.STARTED &&
      now.left_count >= TEST_LEAVE_LIMIT
    ) {
      await this.finish(a, now, kept, TestEndReason.LEFT_PAGE);
    }
    return this.take(token);
  }

  // ---------------------------------------------------------------------------
  // Sweep
  // ---------------------------------------------------------------------------

  /**
   * Tests whose application ended: CANCELLED (an unstarted one given back to
   * the plan). Unstarted past their date: EXPIRED, given back. Started and
   * out of time: graded on their saved answers. Returns how many graded.
   */
  async sweep(now = new Date()): Promise<number> {
    const ended = await this.prisma.testAttempt.findMany({
      where: {
        status: { in: [TestAttemptStatus.SENT, TestAttemptStatus.STARTED] },
        OR: [
          { external_application: { status: { notIn: TEST_OPEN } } },
          {
            application: {
              OR: [
                { status: { notIn: RABOTKA_TEST_OPEN } },
                { deleted_at: { not: null } },
              ],
            },
          },
        ],
      },
      select: { id: true, status: true, subscription_id: true, sent_at: true },
      take: 500,
    });
    for (const t of ended) {
      const { count } = await this.prisma.testAttempt.updateMany({
        where: { id: t.id, status: t.status },
        data: { status: TestAttemptStatus.CANCELLED },
      });
      if (count > 0 && t.status === TestAttemptStatus.SENT) {
        await this.giveBack(t);
      }
    }

    const lapsed = await this.prisma.testAttempt.findMany({
      where: { status: TestAttemptStatus.SENT, expires_at: { lte: now } },
      select: { id: true, subscription_id: true, sent_at: true },
      take: 500,
    });
    for (const t of lapsed) {
      const { count } = await this.prisma.testAttempt.updateMany({
        where: { id: t.id, status: TestAttemptStatus.SENT },
        data: { status: TestAttemptStatus.EXPIRED },
      });
      if (count > 0) await this.giveBack(t);
    }

    const graceAgo = new Date(now.getTime() - 60_000);
    const due = await this.prisma.testAttempt.findMany({
      where: {
        status: TestAttemptStatus.STARTED,
        OR: [
          { deadline_at: { lte: graceAgo } },
          { deadline_at: null, expires_at: { lte: graceAgo } },
        ],
      },
      select: {
        ...ATTEMPT_SELECT,
        external_application: { select: APPLICATION_SELECT },
        application: { select: RABOTKA_SELECT },
      },
      take: 200,
    });
    let graded = 0;
    for (const t of due) {
      const c = t.external_application
        ? careersCandidate(t.external_application)
        : t.application
          ? rabotkaCandidate(t.application)
          : null;
      if (!c) continue;
      if (await this.finish(c, t, readTestAnswers(t.answers), 'TIME_UP')) {
        graded++;
      }
    }
    return graded;
  }

  /**
   * Grades the handed-in tests again with today's rules, so a change in how
   * answers are read (« 10 000 000 FCFA » now counts) reaches the scores
   * already stored. Writes only what changed and tells no one. Returns how
   * many changed.
   */
  async regradeSubmitted(): Promise<number> {
    const PAGE = 500;
    let changed = 0;
    let cursor: string | undefined;
    for (;;) {
      const page = await this.prisma.testAttempt.findMany({
        where: { status: TestAttemptStatus.SUBMITTED },
        select: {
          id: true,
          questions: true,
          answers: true,
          score: true,
          points: true,
          max_points: true,
        },
        orderBy: { id: 'asc' },
        take: PAGE,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      });
      for (const t of page) {
        const graded = gradeTest(
          readQuestions(t.questions),
          readTestAnswers(t.answers),
        );
        if (
          graded.score === t.score &&
          graded.points === t.points &&
          graded.maxPoints === t.max_points
        ) {
          continue;
        }
        const { count } = await this.prisma.testAttempt.updateMany({
          where: { id: t.id, status: TestAttemptStatus.SUBMITTED },
          data: {
            score: graded.score,
            points: graded.points,
            max_points: graded.maxPoints,
          },
        });
        changed += count;
      }
      if (page.length < PAGE) return changed;
      cursor = page[page.length - 1].id;
    }
  }

  // ---------------------------------------------------------------------------

  private async finish(
    a: Candidate,
    attempt: Attempt,
    answers: (string | null)[],
    result: TestEndReason,
  ): Promise<boolean> {
    const graded = gradeTest(readQuestions(attempt.questions), answers);
    const { count } = await this.prisma.testAttempt.updateMany({
      where: { id: attempt.id, status: TestAttemptStatus.STARTED },
      data: {
        status: TestAttemptStatus.SUBMITTED,
        submitted_at: new Date(),
        end_reason: result,
        answers: answers,
        score: graded.score,
        points: graded.points,
        max_points: graded.maxPoints,
      },
    });
    if (count === 0) return false;
    notifyProfile(this.events, {
      recipientId: a.job_offer.employer_id,
      actorId: a.job_offer.employer_id,
      input: {
        type: 'TEST_SUBMITTED',
        attemptId: attempt.id,
        sentAt: attempt.sent_at.toISOString(),
        applicationId: a.id,
        jobOfferId: a.job_offer_id,
        jobTitle: a.job_offer.title,
        workerName: fullName(a),
        score: graded.score,
        result,
      },
    });
    return true;
  }

  private async giveBack(t: { subscription_id: string | null; sent_at: Date }) {
    if (t.subscription_id) {
      await this.subscriptions.releaseTest(t.subscription_id, t.sent_at);
    }
  }

  /** A started test still within its time (and the grace). */
  private async running(token: string) {
    const a = await this.byToken(token);
    const attempt = await this.attemptOf(a);
    if (!attempt || attempt.status !== TestAttemptStatus.STARTED || !a.open) {
      throw new BadRequestException('Ce test n’est pas en cours.');
    }
    if (timeIsUp(attempt)) {
      throw new BadRequestException(
        'Le temps est écoulé : vos réponses enregistrées sont notées.',
      );
    }
    return { a, attempt };
  }

  private whyNot(a: Candidate, attempt: Attempt | null): string | null {
    if (a.unreachable) return a.unreachable;
    if (!a.open) {
      return 'Cette candidature n’est plus en cours.';
    }
    if (a.job_offer.deleted_at) return 'Cette offre a été supprimée.';
    // Being taken (sent, not lapsed, or started): not twice at once.
    if (
      attempt &&
      !RESENDABLE.includes(attempt.status) &&
      !(
        attempt.status === TestAttemptStatus.SENT &&
        attempt.expires_at <= new Date()
      )
    ) {
      return 'Le test est déjà envoyé à ce candidat.';
    }
    return null;
  }

  private async mailCandidate(
    a: Candidate,
    questions: number,
    timeLimitMinutes: number | null,
    expiresAt: Date,
  ) {
    const url = a.origin ? statusUrl({ id: a.id, origin: a.origin }) : null;
    if (!url || !a.email) return;
    const business = await this.businessOf(a);
    const language = offerLanguage(a.job_offer);
    const subject = externalApplicationSubject.practicalTest(
      business.name,
      language,
    );
    try {
      await this.mail.sendMail({
        to: a.email,
        subject,
        html: await this.layout.wrap(
          practicalTestEmail({
            firstName: a.firstName,
            businessName: business.name,
            jobTitle: a.job_offer.title,
            questions,
            timeLimitMinutes,
            expiresAt,
            url: `${url}/test`,
            language,
          }),
          { previewText: subject, product: 'business', language },
        ),
      });
    } catch (err) {
      this.logger.warn(`Practical test mail failed: ${String(err)}`);
    }
  }

  /**
   * A Rabotka applicant: a notice in the app and a WhatsApp message, both
   * opening the test in the app (rabotka-client `/practical-test/:token`).
   * A failed WhatsApp is not a failed send: the notice is there.
   */
  private async tellWorker(a: Candidate, expiresAt: Date) {
    if (!a.workerId) return;
    const business = await this.businessOf(a);
    const path = rabotkaTestPath(a.id);
    const until = expiresAt.toLocaleDateString('fr-FR', {
      day: 'numeric',
      month: 'long',
      timeZone: 'Africa/Brazzaville',
    });
    notifyProfile(this.events, {
      recipientId: a.workerId,
      actorId: a.job_offer.employer_id,
      input: {
        type: 'TEST_RECEIVED',
        applicationId: a.id,
        businessName: business.name,
        jobTitle: a.job_offer.title,
        until,
        path: `/${path}`,
      },
    });
    if (!a.phone) return;
    const words = practicalTestWhatsApp({
      firstName: a.firstName,
      businessName: business.name,
      jobTitle: a.job_offer.title,
      until,
    });
    try {
      await this.dispatcher.send({
        phone: a.phone,
        profileId: a.workerId,
        freeForm: { body: words.body, buttonText: words.button, path },
        template: {
          key: 'practicalTest',
          params: {
            firstName: a.firstName,
            businessName: business.name,
            jobTitle: a.job_offer.title,
            until,
            path,
          },
        },
        body: words.body,
      });
    } catch (err) {
      this.logger.warn(
        `Practical test WhatsApp for ${a.id} not sent: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async businessOf(a: Pick<Candidate, 'job_offer'>) {
    const b = await this.prisma.business.findUnique({
      where: { profile_id: a.job_offer.employer_id },
      select: { name: true, profile: { select: { avatar_url: true } } },
    });
    return { name: b?.name ?? '', logoUrl: b?.profile.avatar_url ?? null };
  }

  private attemptOf(c: Pick<Candidate, 'kind' | 'id'>) {
    return this.prisma.testAttempt.findUnique({
      where: ownerOf(c),
      select: ATTEMPT_SELECT,
    });
  }

  private async ownedOffer(profileId: string, offerId: string) {
    const offer = await this.prisma.jobOffer.findFirst({
      where: { id: offerId, employer_id: profileId, deleted_at: null },
      select: {
        id: true,
        title: true,
        description: true,
        currency: true,
        city: true,
        country_name: true,
        category: { select: { name: true } },
        test: {
          select: {
            questions: true,
            time_limit_minutes: true,
            updated_at: true,
          },
        },
      },
    });
    if (!offer) throw new NotFoundException('Offre introuvable.');
    return offer;
  }

  private async owned(
    profileId: string,
    applicationId: string,
    kind: TestKind,
  ): Promise<Candidate> {
    const where = {
      id: applicationId,
      job_offer: { employer_id: profileId },
    };
    const a =
      kind === 'careers'
        ? await this.prisma.externalApplication
            .findFirst({ where, select: APPLICATION_SELECT })
            .then((x) => x && careersCandidate(x))
        : await this.prisma.application
            .findFirst({
              where: { ...where, deleted_at: null },
              select: RABOTKA_SELECT,
            })
            .then((x) => x && rabotkaCandidate(x));
    if (!a) throw new NotFoundException('Candidature introuvable.');
    return a;
  }

  /** The candidate a test link is for: a careers status token, or a Rabotka test token. */
  private async byToken(token: string): Promise<Candidate> {
    const careersId = applicationOfStatusToken(token);
    if (careersId) {
      const a = await this.prisma.externalApplication.findUnique({
        where: { id: careersId },
        select: APPLICATION_SELECT,
      });
      if (
        a &&
        a.origin === ExternalApplicationOrigin.CAREERS &&
        !a.job_offer.deleted_at
      ) {
        return careersCandidate(a);
      }
    }
    const rabotkaId = applicationOfRabotkaToken(token);
    if (rabotkaId) {
      const a = await this.prisma.application.findUnique({
        where: { id: rabotkaId },
        select: RABOTKA_SELECT,
      });
      if (a && !a.deleted_at && !a.job_offer.deleted_at) {
        return rabotkaCandidate(a);
      }
    }
    throw new NotFoundException('Ce lien n’est plus valable.');
  }
}

/**
 * The app path a Rabotka applicant takes their test at (rabotka-client,
 * through the same public test routes as a careers-page candidate). No
 * leading slash: the WhatsApp button and its login code take it so.
 */
export function rabotkaTestPath(applicationId: string): string {
  return `practical-test/${rabotkaToken(applicationId)}`;
}

/**
 * The WhatsApp message, free-form inside the 24 h window: word for word the
 * `practicalTest` template's body, so no one can tell which path was taken.
 */
export function practicalTestWhatsApp(p: {
  firstName: string;
  businessName: string;
  jobTitle: string;
  until: string;
}) {
  return {
    body:
      `Bonjour ${p.firstName},\n\n` +
      `${p.businessName} vous envoie un test pratique pour votre candidature « ${p.jobTitle} ». ` +
      `Passez-le avant le ${p.until}.\n\n` +
      'Restez sur la page pendant le test : si vous la quittez deux fois, le test se termine.',
    button: 'Passer le test',
  };
}

/**
 * Where the candidate stands: TODO (not started), STARTED, DONE (handed in),
 * CLOSED (lapsed, or the application ended first).
 */
function candidateState(
  t: { status: TestAttemptStatus; expires_at: Date; deadline_at: Date | null },
  open: boolean,
  now = new Date(),
): 'TODO' | 'STARTED' | 'DONE' | 'CLOSED' {
  if (t.status === TestAttemptStatus.SUBMITTED) return 'DONE';
  if (!open) return 'CLOSED';
  if (t.status === TestAttemptStatus.STARTED) {
    return timeIsUp(t, now) ? 'DONE' : 'STARTED';
  }
  if (t.status === TestAttemptStatus.SENT && t.expires_at > now) return 'TODO';
  return 'CLOSED';
}

/** What the team reads: each question with its right answer and theirs. */
export function businessAttemptView(t: Attempt, now = new Date()) {
  const questions = readQuestions(t.questions);
  const answers = readTestAnswers(t.answers);
  const badge = testBadge(t, now)!;
  const done = badge.status === TestAttemptStatus.SUBMITTED;
  const graded = done ? gradeTest(questions, answers) : null;
  return {
    status: badge.status,
    sentAt: t.sent_at.toISOString(),
    expiresAt: t.expires_at.toISOString(),
    startedAt: t.started_at?.toISOString() ?? null,
    submittedAt: t.submitted_at?.toISOString() ?? null,
    timeLimitMinutes: t.time_limit_minutes,
    score: done ? t.score : null,
    points: done ? t.points : null,
    maxPoints: done ? t.max_points : null,
    /** Why it ended (null before, and on tests ended before it was kept). */
    endReason: done ? t.end_reason : null,
    /** Times they left the page while taking it. */
    leftCount: t.left_count,
    /** Shown once handed in: the questions, the right answers, theirs. */
    rows: graded
      ? questions.map((q, i) => ({
          question: q,
          answer: graded.rows[i].answer,
          right: graded.rows[i].right,
          points: graded.rows[i].points,
        }))
      : null,
  };
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) =>
        typeof c === 'string'
          ? c
          : c && typeof c === 'object' && 'text' in c
            ? String((c as { text: unknown }).text)
            : '',
      )
      .join('');
  }
  return '';
}
