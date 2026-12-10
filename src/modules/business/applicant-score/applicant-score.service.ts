import { cardScore, testBadge } from '../careers/practical-test';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { AssignmentStatus } from '@prisma/client';
import { SystemConfigService } from '../../system-config/system-config.service';
import { RULES_DEFAULTS, rulesScore, type RulesScore } from './rules-score';
import { AnswerFilesService } from '../../answer-files/answer-files.service';
import { answerSnippet } from '../cv-screening/lenient-answer';
import { OnEvent } from '@nestjs/event-emitter';
import { AIMessage, HumanMessage } from '@langchain/core/messages';
import {
  ApplicationStatus,
  CvScreeningResumeStatus,
  ExternalApplicationStatus,
  JobOfferStatus,
  Prisma,
} from '@prisma/client';
import { QueueService } from '../../../common/services/queue/queue.service';
import { CareersService } from '../careers/careers.service';
import { enqueueCvAnalysis, type CvAnalysisJob } from './cv-analysis-jobs';
import {
  MAX_ANALYSIS_ATTEMPTS,
  claimable,
  retryDue,
} from './analysis-attempts';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { LlmService } from '../../rag/llm/llm.service';
import {
  BusinessSubscriptionService,
  cvBatchRoom,
} from '../subscription/business-subscription.service';
import {
  APPLICATION_SUBMITTED,
  type ApplicationSubmitted,
} from '../../application/application.events';
import {
  CvScreeningService,
  type CvUpload,
} from '../cv-screening/cv-screening.service';
import { TEXT_MIME } from '../cv-screening/cv-files';
import { applicantCvText } from './applicant-cv-text';
import { applicantFacts } from './applicant-facts';
import { CvGridService, type Grid } from '../cv-screening/cv-grid.service';
import { evaluate, scoreView } from '../cv-screening/cv-marking';
import {
  CV_GRID_RESCORE,
  type CvGridRescore,
} from '../cv-screening/cv-screening.events';
import { offerBrief } from '../cv-screening/offer-brief';
import { cvForApplication } from '../../profile-cv/profile-cv.rules';
import {
  applicantMessages,
  applicantScore,
  JSON_REMINDER,
  parseApplicantAssessment,
  reliabilityMark,
  type ApplicantAssessment,
} from './applicant-assessment';

/** Longest wait for one answer before the next model gets its turn. */
const LLM_TIMEOUT_MS = 45_000;
/** Applications scored per sweep: each is one model call of a few seconds. */
const PER_SWEEP = 20;
/** Older applications are not worth scoring any more. */
const RECENT_DAYS = 120;
/** How many waiting applications of each source a sweep looks at. */
const CATCH_UP_SCAN = 200;
/** A failed analysis is tried again after this: not at every sweep. */
const FAILED_RETRY_MS = 6 * 60 * 60 * 1000;
/** Older applications are not worth a « CV inclus » any more. */
const CATCH_UP_DAYS = 30;
/** A failed score is tried again after this… */
const SCORE_RETRY_MS = 6 * 60 * 60 * 1000;
/** …for this long after its first failure. */
const SCORE_RETRY_FOR_MS = 24 * 60 * 60 * 1000;

/**
 * Ranks the applicants of a business's offers like CV analysis ranks CVs:
 * each application is scored once, in the background, from the applicant's
 * profile against the offer. Included in every plan.
 */
@Injectable()
export class ApplicantScoreService {
  private readonly logger = new Logger(ApplicantScoreService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
    private readonly subscriptions: BusinessSubscriptionService,
    private readonly screenings: CvScreeningService,
    private readonly queue: QueueService,
    private readonly careers: CareersService,
    // Optional: the specs build it without; answers then read as plain text.
    @Optional() private readonly answerFiles?: AnswerFilesService,
    // Optional: the specs build it without; profiles then score as before.
    @Optional() private readonly grids?: CvGridService,
    // Optional: the specs build it without; the Score Rabotka then uses its defaults.
    @Optional() private readonly systemConfig?: SystemConfigService,
  ) {}

  /** Scores the applications that have none yet; returns how many were scored. */
  async sweep(now = new Date()): Promise<number> {
    const pending = await this.prisma.application.findMany({
      where: {
        // Never scored, or a failed try old enough to try again: every 6 h,
        // for a day after the first one (it used to retry the same batch
        // every 2 minutes, and the older ones waited behind it).
        OR: [
          { assessment: null },
          {
            assessment: {
              failed: true,
              updated_at: { lte: new Date(now.getTime() - SCORE_RETRY_MS) },
              created_at: {
                gte: new Date(now.getTime() - SCORE_RETRY_FOR_MS),
              },
            },
          },
        ],
        // A refused or cancelled application needs no score.
        status: {
          notIn: [ApplicationStatus.CANCELLED, ApplicationStatus.REJECTED],
        },
        created_at: { gte: new Date(now.getTime() - RECENT_DAYS * 86_400_000) },
        job_offer: {
          deleted_at: null,
          // Only for a business with a plan running: a model call each.
          employer: {
            is_business: true,
            business: {
              subscriptions: {
                some: {
                  status: { in: ['TRIAL', 'ACTIVE'] },
                  starts_at: { lte: now },
                  ends_at: { gt: now },
                },
              },
            },
          },
        },
      },
      orderBy: { created_at: 'desc' },
      take: PER_SWEEP,
      select: { id: true },
    });
    let done = 0;
    for (const { id } of pending) {
      if (await this.assess(id)) done++;
    }
    return done;
  }

  /**
   * What the scoring and the applicant's CV text both read: the offer, and the
   * candidate as Rabotka knows them (trades, missions, publications, answers,
   * and the text of « Mon CV » when they sent it, contacts removed).
   */
  facts(applicationId: string) {
    return applicantFacts(this.prisma, this.answerFiles, applicationId);
  }

  /** One application; false when the provider failed (tried again next sweep). */
  async assess(applicationId: string): Promise<boolean> {
    const loaded = await this.facts(applicationId);
    if (!loaded) return false;
    const { offer, applicant } = loaded;
    const w = loaded.app.worker;

    let read: ApplicantAssessment | null;
    try {
      const grid = await this.gridOf(loaded.app.job_offer);
      if (grid) return await this.assessOnGrid(grid, loaded);
      read = await this.ask(applicantMessages(offer, applicant), applicationId);
    } catch (err) {
      this.logger.warn(
        `Applicant score failed for ${applicationId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      // Recorded, so the next sweep takes the others first; tried again later.
      await this.prisma.applicationAssessment
        .upsert({
          where: { application_id: applicationId },
          create: { application_id: applicationId, failed: true },
          update: { failed: true },
        })
        .catch(() => undefined);
      return false;
    }

    const reliability = reliabilityMark({
      reliabilityScore: w.reliability_score,
      ratingAvg: w.rating_avg,
      ratingCount: w.rating_count,
    });
    const criteria = read
      ? { ...read.criteria, ...(reliability !== null ? { reliability } : {}) }
      : null;
    const data = read
      ? {
          score: applicantScore(criteria!),
          criteria: criteria as Prisma.InputJsonValue,
          summary: read.summary,
          strengths: read.strengths,
          gaps: read.gaps,
          failed: false,
        }
      : { failed: true };
    await this.prisma.applicationAssessment.upsert({
      where: { application_id: applicationId },
      create: { application_id: applicationId, ...data },
      update: data,
    });
    return true;
  }

  /** The offer's grid; null: it uses the previous formula. */
  private async gridOf(
    offer: NonNullable<
      Awaited<ReturnType<typeof applicantFacts>>
    >['app']['job_offer'],
  ): Promise<Grid | null> {
    if (!this.grids) return null;
    const businessId = await this.subscriptions.businessOf(offer.employer_id);
    return businessId
      ? this.grids.forJob(businessId, { offerId: offer.id }, offerBrief(offer))
      : null;
  }

  /**
   * The profile marked on the offer's grid, as a CV is: the two compare, and
   * the analysis that comes later takes over without changing the formula. The
   * reliability and the ratings stay beside the score: a candidate from the
   * careers page has none.
   */
  private async assessOnGrid(
    grid: Grid,
    loaded: NonNullable<Awaited<ReturnType<typeof applicantFacts>>>,
  ): Promise<boolean> {
    const { app, applicant } = loaded;
    // Nothing of who they are: the name is not theirs to be judged on.
    const text = applicantCvText('Candidat', applicant);
    const read = await this.screenings.mark(
      grid,
      offerBrief(app.job_offer),
      { kind: 'text', text },
      `applicant-score:${app.id}`,
      applicant.answers ?? [],
    );
    const e = read && evaluate(grid.items, read.reading);
    const data = e
      ? {
          score: e.score,
          criteria: Prisma.DbNull,
          grid_id: grid.id,
          reading: read.reading as unknown as Prisma.InputJsonObject,
          musts_missing: e.missing,
          summary: read.summary,
          strengths: read.strengths,
          gaps: read.gaps,
          failed: false,
        }
      : { failed: true };
    await this.prisma.applicationAssessment.upsert({
      where: { application_id: app.id },
      create: { application_id: app.id, ...data },
      update: data,
    });
    return true;
  }

  /** « Ré-analyser »: the profiles, in the background, one at a time. */
  @OnEvent(CV_GRID_RESCORE)
  async onRescore({ applicationIds }: CvGridRescore): Promise<void> {
    for (const id of applicationIds) {
      await this.assess(id).catch((err) =>
        this.logger.warn(
          `Applicant ${id} not scored again: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
  }

  /**
   * The waiting applications to business offers that have no CV analysis: those
   * that came while the plan had no « CV inclus », before analysis on arrival,
   * or whose analysis failed a while ago. Only for businesses that can pay for
   * them now, and never more than they can: one business out of « CV inclus »
   * never holds up the others. Queued (deduplicated by application), not run
   * here; returns how many were queued.
   */
  async queueWaitingAnalyses(now = new Date()): Promise<number> {
    const since = new Date(now.getTime() - CATCH_UP_DAYS * 86_400_000);
    const failedBefore = new Date(now.getTime() - FAILED_RETRY_MS);
    const recruiting = {
      deleted_at: null,
      status: { in: [JobOfferStatus.ACTIVE, JobOfferStatus.PARTIALLY_FILLED] },
      employer: { is_business: true },
    };
    const [rabotka, careers] = await Promise.all([
      this.prisma.application.findMany({
        where: {
          OR: [
            { cv_resume_id: null },
            {
              cv_resume: {
                status: CvScreeningResumeStatus.FAILED,
                updated_at: { lte: failedBefore },
              },
              analysis_attempts: { lt: MAX_ANALYSIS_ATTEMPTS },
            },
          ],
          deleted_at: null,
          cv_removed_at: null,
          status: { in: [ApplicationStatus.PENDING, ApplicationStatus.VIEWED] },
          created_at: { gte: since },
          job_offer: recruiting,
        },
        orderBy: { created_at: 'desc' },
        take: CATCH_UP_SCAN,
        select: {
          id: true,
          job_offer_id: true,
          job_offer: { select: { employer_id: true } },
          analysis_attempts: true,
          cv_resume: { select: { updated_at: true } },
        },
      }),
      // A careers CV that failed is tried again like a Rabotka one (it
      // never was): it was given back, and is still waiting for a score.
      this.prisma.externalApplication.findMany({
        where: {
          OR: [
            { cv_resume_id: null },
            {
              cv_resume: {
                status: CvScreeningResumeStatus.FAILED,
                updated_at: { lte: failedBefore },
              },
              analysis_attempts: { lt: MAX_ANALYSIS_ATTEMPTS },
            },
          ],
          cv_storage_key: { not: null },
          cv_removed_at: null,
          status: ExternalApplicationStatus.PENDING,
          created_at: { gte: since },
          job_offer: recruiting,
        },
        orderBy: { created_at: 'desc' },
        take: CATCH_UP_SCAN,
        select: {
          id: true,
          job_offer_id: true,
          job_offer: { select: { employer_id: true } },
          analysis_attempts: true,
          cv_size_bytes: true,
          cv_resume: { select: { updated_at: true } },
        },
      }),
    ]);
    // A failed one waits longer after each try (6 h, 12 h), and stops at the
    // maximum: each try is a model call, charged then given back.
    const due = (a: {
      analysis_attempts: number;
      cv_resume: { updated_at: Date } | null;
    }) =>
      !a.cv_resume ||
      retryDue(a.analysis_attempts, a.cv_resume.updated_at, now);

    // By business, newest first, so the « CV inclus » left go to who just applied.
    const byEmployer = new Map<string, CvAnalysisJob[]>();
    const push = (job: CvAnalysisJob) => {
      const list = byEmployer.get(job.employerId) ?? [];
      list.push(job);
      byEmployer.set(job.employerId, list);
    };
    for (const a of rabotka.filter(due)) {
      push({
        kind: 'rabotka',
        applicationId: a.id,
        offerId: a.job_offer_id,
        employerId: a.job_offer.employer_id,
      });
    }
    // A CV above the plan's file size is never sent (it would be refused
    // every 2 minutes, taking another CV's turn): the business sees it unread.
    const sizes = new Map(careers.map((a) => [a.id, a.cv_size_bytes]));
    for (const a of careers.filter(due)) {
      push({
        kind: 'careers',
        applicationId: a.id,
        offerId: a.job_offer_id,
        employerId: a.job_offer.employer_id,
      });
    }

    let queued = 0;
    for (const [employerId, jobs] of byEmployer) {
      const businessId = await this.subscriptions.businessOf(employerId);
      if (!businessId) continue;
      const e = await this.subscriptions.entitlements(businessId);
      const maxBytes = e.cvFileMaxMb * 1024 * 1024;
      const sendable = jobs.filter(
        (j) =>
          j.kind !== 'careers' || (sizes.get(j.applicationId) ?? 0) <= maxBytes,
      );
      // One « CV inclus » each: as many as are left (all, on an unlimited plan).
      const room = e.cvQuota === 0 ? 0 : (e.cvRemaining ?? sendable.length);
      for (const job of sendable.slice(0, room)) {
        await enqueueCvAnalysis(this.queue, job);
        queued++;
      }
    }
    return queued;
  }

  /**
   * A Rabotka application to a business offer is queued for analysis as it
   * arrives, like a careers-page CV: on the plan's « CV inclus », so every
   * candidate can be compared at once.
   */
  @OnEvent(APPLICATION_SUBMITTED, { async: true })
  async analyseOnArrival({
    applicationId,
    jobOfferId,
    employerId,
  }: ApplicationSubmitted): Promise<void> {
    const employer = await this.prisma.profile.findUnique({
      where: { id: employerId },
      select: { is_business: true },
    });
    if (!employer?.is_business) return;
    await enqueueCvAnalysis(this.queue, {
      kind: 'rabotka',
      applicationId,
      offerId: jobOfferId,
      employerId,
    }).catch((err) =>
      this.logger.warn(
        `CV analysis of application ${applicationId} not queued: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }

  /**
   * One queued analysis. What the business cannot have — no « CV inclus »
   * left, the offer closed, the application already read — ends the job: it is
   * queued again once that changes. Anything else (the network, the storage)
   * throws, and the queue tries again.
   */
  async runAnalysisJob(job: CvAnalysisJob, now = new Date()): Promise<void> {
    try {
      if (job.kind === 'rabotka') {
        await this.analyse(
          job.employerId,
          job.offerId,
          job.applicationId,
          undefined,
          new Date(now.getTime() - FAILED_RETRY_MS),
        );
      } else {
        await this.careers.analyse(
          job.employerId,
          job.offerId,
          job.applicationId,
          new Date(now.getTime() - FAILED_RETRY_MS),
        );
      }
    } catch (err) {
      if (err instanceof HttpException && err.getStatus() < 500) {
        this.logger.debug(
          `CV analysis of ${job.kind} ${job.applicationId} not run: ${err.message}`,
        );
        return;
      }
      throw err;
    }
  }

  /**
   * Runs CV analysis on Rabotka applicants: one, or those of the offer not yet
   * read, up to what the plan takes at once. Each uses one « CV inclus », and
   * joins the offer's screening beside the careers-page CVs, so it can be asked
   * about and compared. What is read is `applicantCvText`, never a file with
   * the contacts on it.
   */
  async analyse(
    profileId: string,
    offerId: string,
    applicationId?: string,
    /** Only those that applied before: leaves the newest to analysis on arrival. */
    appliedBefore?: Date,
    /** Also those whose analysis failed before then: tried again, not forever. */
    retryFailedBefore?: Date,
    /** This one application again, whatever its last analysis (a new CV). */
    again = false,
  ) {
    const businessId = await this.subscriptions.businessOf(profileId);
    if (!businessId) {
      throw new ForbiddenException('Espace réservé aux comptes entreprise.');
    }
    const e = await this.subscriptions.entitlements(businessId);
    const room = cvBatchRoom(e);
    if (room === 0) {
      throw new ForbiddenException(
        'Vous avez utilisé tous les CV inclus dans votre formule pour cette période. Changez de formule pour en analyser davantage.',
      );
    }
    const where: Prisma.ApplicationWhereInput = {
      job_offer_id: offerId,
      // Only while the offer recruits, as for a careers-page CV.
      job_offer: {
        employer_id: profileId,
        deleted_at: null,
        status: {
          in: [JobOfferStatus.ACTIVE, JobOfferStatus.PARTIALLY_FILLED],
        },
      },
      deleted_at: null,
      // « Supprimer le CV »: only a new CV, asked for, is read again.
      ...(again ? {} : { cv_removed_at: null }),
      OR: [
        { cv_resume_id: null },
        ...(again && applicationId ? [{ id: applicationId }] : []),
        ...(retryFailedBefore
          ? [
              {
                cv_resume: {
                  status: CvScreeningResumeStatus.FAILED,
                  updated_at: { lte: retryFailedBefore },
                },
                analysis_attempts: { lt: MAX_ANALYSIS_ATTEMPTS },
              },
            ]
          : []),
      ],
      status: applicationId
        ? { notIn: [ApplicationStatus.CANCELLED, ApplicationStatus.REJECTED] }
        : { in: [ApplicationStatus.PENDING, ApplicationStatus.VIEWED] },
      ...(applicationId ? { id: applicationId } : {}),
      ...(appliedBefore ? { created_at: { lte: appliedBefore } } : {}),
    };
    const now = new Date();
    const [found, total] = await Promise.all([
      this.prisma.application.findMany({
        where: { ...where, AND: [claimable(now)] },
        orderBy: { created_at: 'desc' },
        take: room,
        select: { id: true, cv_resume_id: true },
      }),
      this.prisma.application.count({ where }),
    ]);
    // Claimed before anything is charged: « Analyser tout » and a queued job
    // running together would each have charged (and analysed) the same CV.
    const ids = found.map((a) => a.id);
    if (ids.length > 0) {
      await this.prisma.application.updateMany({
        where: { id: { in: ids }, AND: [claimable(now)] },
        data: { analysis_claimed_at: now },
      });
    }
    const mine = new Set(
      ids.length === 0
        ? []
        : (
            await this.prisma.application.findMany({
              where: { id: { in: ids }, analysis_claimed_at: now },
              select: { id: true },
            })
          ).map((a) => a.id),
    );
    const due = found.filter((a) => mine.has(a.id));
    if (due.length === 0) {
      throw new BadRequestException('Aucun candidat à analyser.');
    }
    const release = () =>
      this.prisma.application.updateMany({
        where: { id: { in: [...mine] }, analysis_claimed_at: now },
        data: { analysis_claimed_at: null },
      });

    try {
      return await this.analyseClaimed(profileId, offerId, due, total);
    } finally {
      // Linked ones no longer need it; the others are free for a next try.
      await release().catch(() => undefined);
    }
  }

  /**
   * The candidate added or replaced their CV after applying: the application
   * now carries that CV, its score is made again (free), and so is its CV
   * analysis when it had one (1 « CV inclus », like the first). Only with a
   * CV they chose to send (« Mon CV » sent with their applications).
   */
  async reanalyse(profileId: string, offerId: string, applicationId: string) {
    const businessId = await this.subscriptions.businessOf(profileId);
    if (!businessId) {
      throw new ForbiddenException('Espace réservé aux comptes entreprise.');
    }
    const app = await this.prisma.application.findFirst({
      where: {
        id: applicationId,
        job_offer_id: offerId,
        deleted_at: null,
        job_offer: { employer_id: profileId, deleted_at: null },
      },
      select: {
        worker_id: true,
        status: true,
        profile_cv_id: true,
        cv_resume_id: true,
      },
    });
    if (!app) throw new NotFoundException('Candidature introuvable.');
    if (
      app.status === ApplicationStatus.CANCELLED ||
      app.status === ApplicationStatus.REJECTED
    ) {
      throw new BadRequestException('Cette candidature n’est plus en cours.');
    }
    const cvId = await cvForApplication(this.prisma, app.worker_id);
    if (!cvId || cvId === app.profile_cv_id) {
      throw new BadRequestException(
        'Le candidat n’a pas ajouté de nouveau CV depuis sa candidature.',
      );
    }
    await this.prisma.application.update({
      where: { id: applicationId },
      // A new CV: the one the business deleted is not this one.
      data: { profile_cv_id: cvId, cv_removed_at: null },
    });

    // The score: in the background (a model call, up to twice), so the page
    // shows it as pending until the next refresh brings it.
    await this.prisma.applicationAssessment
      .deleteMany({ where: { application_id: applicationId } })
      .catch(() => undefined);
    void this.assess(applicationId).catch((err) =>
      this.logger.warn(
        `Applicant score after a new CV failed for ${applicationId}: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );

    let analysis: 'started' | 'no-room' | 'none' = 'none';
    if (app.cv_resume_id) {
      try {
        await this.analyse(
          profileId,
          offerId,
          applicationId,
          undefined,
          undefined,
          true,
        );
        analysis = 'started';
      } catch (err) {
        // No « CV inclus » left (or one already running): the score still
        // reads the new CV; the analysis waits for the business.
        if (err instanceof HttpException && err.getStatus() < 500) {
          analysis = 'no-room';
        } else {
          throw err;
        }
      }
    }
    return { cv: true, analysis };
  }

  /** The CVs of applications this run holds the claim on: sent, then linked. */
  private async analyseClaimed(
    profileId: string,
    offerId: string,
    due: { id: string; cv_resume_id: string | null }[],
    total: number,
  ) {
    const files: (CvUpload & { tag: string })[] = [];
    for (const { id } of due) {
      const loaded = await this.facts(id);
      if (!loaded) continue;
      const w = loaded.app.worker;
      const name = `${w.first_name} ${w.last_name}`.trim() || 'Candidat';
      const buffer = Buffer.from(
        applicantCvText(name, loaded.applicant),
        'utf8',
      );
      files.push({
        originalname: `${name} ${id}.txt`,
        mimetype: TEXT_MIME,
        internalType: TEXT_MIME,
        size: buffer.length,
        buffer,
        tag: id,
        // Beside the CV, not inside it: the analysis reads them as answers.
        answers: loaded.applicant.answers,
      });
    }

    const screening = await this.screenings.addToOffer(
      profileId,
      offerId,
      files,
    );
    for (const { id, cv_resume_id: failed } of due) {
      const resumeId = screening.resumeIds.get(id);
      if (!resumeId) continue;
      await this.prisma.application.update({
        where: { id },
        data: { cv_resume_id: resumeId, analysis_attempts: { increment: 1 } },
      });
      // The failed try it replaces: gone, rather than a dead row in the screening.
      if (failed) {
        await this.prisma.cvScreeningResume
          .delete({ where: { id: failed } })
          .catch(() => undefined);
      }
    }
    return {
      screeningId: screening.screeningId,
      analysed: files.length,
      left: total - due.length,
    };
  }

  /** The scores of an offer's applicants, for the business that owns it. */
  async forOffer(profileId: string, offerId: string) {
    const businessId = await this.subscriptions.businessOf(profileId);
    if (!businessId) {
      throw new ForbiddenException('Espace réservé aux comptes entreprise.');
    }
    const offer = await this.prisma.jobOffer.findFirst({
      where: { id: offerId, employer_id: profileId, deleted_at: null },
      select: {
        id: true,
        category_id: true,
        is_remote: true,
        country_code: true,
        city: true,
        latitude: true,
        longitude: true,
      },
    });
    if (!offer) throw new NotFoundException('Offre introuvable.');
    const apps = await this.prisma.application.findMany({
      where: { job_offer_id: offer.id },
      select: {
        id: true,
        worker_id: true,
        answers_score: true,
        worker: {
          select: {
            category_id: true,
            categories: { select: { category_id: true } },
            country_code: true,
            city: true,
            latitude: true,
            longitude: true,
            reliability_score: true,
            rating_avg: true,
            rating_count: true,
          },
        },
        assessment: {
          include: {
            grid: { select: { id: true, version: true, items: true } },
          },
        },
        test_attempt: {
          select: { status: true, score: true, expires_at: true },
        },
        cv_resume: { select: { status: true, score: true } },
      },
    });
    const now = new Date();
    const withTests = apps.map((a) => ({
      ...a,
      testScore: testBadge(a.test_attempt, now)?.score ?? null,
    }));
    const [rules, { cvWeight }] = await Promise.all([
      this.rulesFor(offer, withTests),
      this.systemConfig?.getTestSettings() ?? { cvWeight: 30 },
    ]);
    const rulesById = new Map(rules.map((r) => [r.applicationId, r.score]));
    return {
      /** The Score Rabotka of every application: no model, never waited for. */
      rules,
      assessments: apps
        .filter((a) => a.assessment && !a.assessment.failed)
        .map((a) => ({
          applicationId: a.id,
          score: a.assessment!.score,
          criteria: a.assessment!.criteria,
          summary: a.assessment!.summary,
          strengths: a.assessment!.strengths,
          gaps: a.assessment!.gaps,
          /** Marked on the offer's grid; null on the previous formula. */
          scoring: scoreView(a.assessment!),
        })),
      /**
       * The score each card shows and the offer ranks by, as a careers-page
       * candidate's: the CV analysis (mixed with the test once graded), else
       * the Score Rabotka. `kind` says which; null when nothing is scored.
       */
      cards: withTests.map((a) => ({
        applicationId: a.id,
        ...cardScore(
          {
            cvScore:
              a.cv_resume?.status === 'SCORED'
                ? (a.cv_resume.score ?? null)
                : null,
            testScore: a.testScore,
            rulesScore: rulesById.get(a.id) ?? null,
          },
          cvWeight,
        ),
      })),
      /** Applications still waiting for their score (a sweep runs every 2 minutes). */
      pending: apps.filter((a) => !a.assessment).length,
    };
  }

  /**
   * The Score Rabotka of an offer's applications, from what Rabotka knows:
   * one query for the missions they completed, the rest already loaded.
   */
  private async rulesFor(
    offer: {
      category_id: string | null;
      is_remote: boolean;
      country_code: string | null;
      city: string | null;
      latitude: number | null;
      longitude: number | null;
    },
    apps: {
      id: string;
      worker_id: string;
      answers_score: number | null;
      /** Its « Test pratique » out of 100, once handed in. */
      testScore?: number | null;
      worker: {
        category_id: string | null;
        categories: { category_id: string }[];
        country_code: string | null;
        city: string | null;
        latitude: number | null;
        longitude: number | null;
        reliability_score: number | null;
        rating_avg: number | null;
        rating_count: number;
      };
    }[],
  ): Promise<({ applicationId: string } & RulesScore)[]> {
    if (apps.length === 0) return [];
    const [settings, missions] = await Promise.all([
      this.systemConfig?.getRulesScoreSettings() ?? RULES_DEFAULTS,
      this.prisma.assignment.findMany({
        where: {
          worker_id: { in: [...new Set(apps.map((a) => a.worker_id))] },
          status: AssignmentStatus.COMPLETED,
        },
        select: {
          worker_id: true,
          job_offer: { select: { category_id: true } },
        },
      }),
    ]);
    const done = new Map<string, (string | null)[]>();
    for (const m of missions) {
      done.set(m.worker_id, [
        ...(done.get(m.worker_id) ?? []),
        m.job_offer.category_id,
      ]);
    }
    const forOffer = {
      categoryId: offer.category_id,
      isRemote: offer.is_remote,
      countryCode: offer.country_code,
      city: offer.city,
      latitude: offer.latitude,
      longitude: offer.longitude,
    };
    return apps.map((a) => {
      const w = a.worker;
      return {
        applicationId: a.id,
        ...rulesScore(
          forOffer,
          {
            categoryIds: [
              ...new Set(
                [
                  w.category_id,
                  ...w.categories.map((c) => c.category_id),
                ].filter((c): c is string => !!c),
              ),
            ],
            countryCode: w.country_code,
            city: w.city,
            latitude: w.latitude,
            longitude: w.longitude,
            reliabilityScore: w.reliability_score,
            ratingAvg: w.rating_avg,
            ratingCount: w.rating_count,
            completedMissions: done.get(a.worker_id) ?? [],
            answersScore: a.answers_score,
            testScore: a.testScore ?? null,
          },
          settings,
        ),
      };
    });
  }

  private async ask(
    messages: ReturnType<typeof applicantMessages>,
    applicationId: string,
  ): Promise<ApplicantAssessment | null> {
    const options = {
      tier: 'document' as const,
      timeoutMs: LLM_TIMEOUT_MS,
      correlationId: `applicant-score:${applicationId}`,
    };
    const first = text(
      (await this.llm.invoke(messages, options)).output.content,
    );
    const parsed = parseApplicantAssessment(first);
    if (parsed) return parsed;
    const second = text(
      (
        await this.llm.invoke(
          [...messages, new AIMessage(first), new HumanMessage(JSON_REMINDER)],
          options,
        )
      ).output.content,
    );
    const read = parseApplicantAssessment(second);
    if (!read) {
      this.logger.warn(
        `Applicant score unreadable for ${applicationId}: ${answerSnippet(second)}`,
      );
    }
    return read;
  }
}

function text(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part: unknown) =>
        typeof part === 'string'
          ? part
          : part &&
              typeof part === 'object' &&
              'text' in part &&
              typeof part.text === 'string'
            ? part.text
            : '',
      )
      .join('');
  }
  return '';
}
