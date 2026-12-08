import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import {
  CandidateIdentityStatus,
  ExternalApplicationOrigin,
  ExternalApplicationStatus,
  IdentityCheckStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import {
  candidatePhone,
  IDENTITY_CHECK_SETTLED,
  IdentityCheckService,
  type IdentityCheckSettled,
} from '../../identity-check/identity-check.service';
import { LayoutService } from '../../mail/layout.service';
import { MailService } from '../../mail/mail.service';
import {
  externalApplicationSubject,
  identityRequestEmail,
  offerLanguage,
} from '../../mail/templates/external-application';
import { notifyProfile } from '../../profile-notification/profile-notification.events';
import { BusinessSubscriptionService } from '../subscription/business-subscription.service';
import { applicationOfStatusToken, statusUrl } from './status-link';

/** How long the candidate has to answer a « Vérifier l'identité ». */
export const IDENTITY_REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** WhatsApp requests a candidate may ask for, per request and per day. */
export const MAX_IDENTITY_SENDS_PER_DAY = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Where an application may be asked: still in the running. */
const ASKABLE: ExternalApplicationStatus[] = [
  ExternalApplicationStatus.PENDING,
  ExternalApplicationStatus.RETAINED,
];

type Outcome = Exclude<CandidateIdentityStatus, 'REQUESTED'>;

/** The recruiter's three outcomes, from the check's recommendation. */
const FROM_RECOMMENDATION: Record<string, Outcome> = {
  accept: CandidateIdentityStatus.VERIFIED,
  review: CandidateIdentityStatus.TO_REVIEW,
  reject: CandidateIdentityStatus.NOT_VERIFIED,
};

/** What the business sees: the outcome only, never the data nor the reason. */
export type BusinessIdentityView = {
  status: CandidateIdentityStatus;
  requestedAt: string;
  expiresAt: string;
  decidedAt: string | null;
} | null;

/**
 * What the candidate sees on their status page. Never whether a number has
 * an account, nor whether a WhatsApp message really went: whoever holds the
 * link could type any number.
 */
export type CandidateIdentityView = {
  status: 'REQUESTED' | 'ANSWERED';
  expiresAt: string;
  /** When they last asked for the WhatsApp message; null: not yet. */
  lastSentAt: string | null;
  sendsLeftToday: number;
  /** The number they applied with, to start from. */
  phone: string | null;
} | null;

/**
 * « Vérifier l'identité » of an outside candidate: the business asks, the
 * candidate confirms with their verified Rabotka account (WhatsApp consent,
 * then the app), and the business learns « Identité vérifiée », « À vérifier »
 * or « Non vérifiée ». A request uses one of the plan's checks; one never
 * answered gives it back.
 */
@Injectable()
export class CandidateIdentityService {
  private readonly logger = new Logger(CandidateIdentityService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly checks: IdentityCheckService,
    private readonly subscriptions: BusinessSubscriptionService,
    private readonly mail: MailService,
    private readonly layout: LayoutService,
    private readonly events: EventEmitter2,
  ) {}

  // ---------------------------------------------------------------------------
  // Business side
  // ---------------------------------------------------------------------------

  async request(
    profileId: string,
    applicationId: string,
  ): Promise<BusinessIdentityView> {
    const application = await this.prisma.externalApplication.findFirst({
      where: {
        id: applicationId,
        job_offer: { employer_id: profileId, deleted_at: null },
      },
      select: {
        id: true,
        origin: true,
        status: true,
        email: true,
        first_name: true,
        job_offer: { select: { title: true, description: true } },
      },
    });
    if (!application) throw new NotFoundException('Candidature introuvable.');
    if (
      application.origin !== ExternalApplicationOrigin.CAREERS ||
      !application.email
    ) {
      throw new BadRequestException(
        'La vérification d’identité est possible pour les candidats qui ont postulé depuis votre page carrières.',
      );
    }
    if (!ASKABLE.includes(application.status)) {
      throw new BadRequestException(
        'Cette candidature n’est plus en cours : son identité ne peut plus être demandée.',
      );
    }
    const business = await this.prisma.business.findUnique({
      where: { profile_id: profileId },
      select: { id: true, name: true },
    });
    if (!business) throw new ForbiddenException();

    const latest = await this.latest(application.id);
    if (latest?.status === CandidateIdentityStatus.VERIFIED) {
      throw new ConflictException(
        'L’identité de ce candidat est déjà vérifiée.',
      );
    }
    if (isOpen(latest)) {
      throw new ConflictException(
        'Une demande est déjà en cours : le candidat a reçu un e-mail.',
      );
    }

    const { subscriptionId } = await this.subscriptions.consumeIdentityCheck(
      business.id,
    );
    const now = new Date();
    let created: { id: string; created_at: Date; expires_at: Date };
    try {
      created = await this.prisma.$transaction(async (tx) => {
        // One open request per application, whatever two clicks do.
        await tx.$executeRaw`SELECT id FROM "external_applications" WHERE id = ${application.id}::uuid FOR UPDATE`;
        const open = await tx.candidateIdentityRequest.findFirst({
          where: {
            external_application_id: application.id,
            status: CandidateIdentityStatus.REQUESTED,
            expires_at: { gt: now },
          },
          select: { id: true },
        });
        if (open) {
          throw new ConflictException(
            'Une demande est déjà en cours : le candidat a reçu un e-mail.',
          );
        }
        return tx.candidateIdentityRequest.create({
          data: {
            business_id: business.id,
            external_application_id: application.id,
            subscription_id: subscriptionId,
            expires_at: new Date(now.getTime() + IDENTITY_REQUEST_TTL_MS),
          },
          select: { id: true, created_at: true, expires_at: true },
        });
      });
    } catch (err) {
      await this.subscriptions.releaseIdentityCheck(subscriptionId, now);
      throw err;
    }

    const url = statusUrl({
      id: application.id,
      origin: ExternalApplicationOrigin.CAREERS,
    });
    if (url) {
      const language = offerLanguage(application.job_offer);
      const subject = externalApplicationSubject.identity(
        business.name,
        language,
      );
      try {
        await this.mail.sendMail({
          to: application.email,
          subject,
          html: await this.layout.wrap(
            identityRequestEmail({
              firstName: application.first_name,
              businessName: business.name,
              jobTitle: application.job_offer.title,
              url,
              expiresAt: created.expires_at,
              language,
            }),
            { previewText: subject, product: 'business', language },
          ),
        });
      } catch (err) {
        this.logger.warn(`Identity request mail failed: ${String(err)}`);
      }
    }
    this.logger.log(
      `Identity requested for outside application ${application.id}`,
    );
    return {
      status: CandidateIdentityStatus.REQUESTED,
      requestedAt: created.created_at.toISOString(),
      expiresAt: created.expires_at.toISOString(),
      decidedAt: null,
    };
  }

  // ---------------------------------------------------------------------------
  // Candidate side (status page)
  // ---------------------------------------------------------------------------

  /** The status page's card; null when nothing was asked. */
  async forCandidate(
    applicationId: string,
    applicationStatus: ExternalApplicationStatus,
    phone: string | null,
  ): Promise<CandidateIdentityView> {
    const latest = await this.latest(applicationId);
    if (!latest) return null;
    if (isOpen(latest)) {
      // Withdrawn or decided meanwhile: nothing left to confirm.
      if (!ASKABLE.includes(applicationStatus)) return null;
      return {
        status: 'REQUESTED',
        expiresAt: latest.expires_at.toISOString(),
        lastSentAt: latest.last_consent_at?.toISOString() ?? null,
        sendsLeftToday: sendsLeft(latest),
        phone,
      };
    }
    // Answered: said so, without the outcome. Never answered: nothing to show.
    if (latest.outcome === 'approved' || latest.outcome === 'declined') {
      return {
        status: 'ANSWERED',
        expiresAt: latest.expires_at.toISOString(),
        lastSentAt: latest.last_consent_at?.toISOString() ?? null,
        sendsLeftToday: 0,
        phone: null,
      };
    }
    return null;
  }

  /**
   * « Recevoir la demande sur WhatsApp »: the same answer whether the number
   * has a verified account or not. Without one, nothing is sent and the page
   * says how to get one. Returns the status page's identity card as it now
   * stands, which says nothing about the account either.
   */
  async send(token: string, rawPhone: string): Promise<CandidateIdentityView> {
    const id = applicationOfStatusToken(token);
    const application = id
      ? await this.prisma.externalApplication.findUnique({
          where: { id },
          select: {
            id: true,
            origin: true,
            status: true,
            first_name: true,
            last_name: true,
            job_offer: { select: { deleted_at: true } },
          },
        })
      : null;
    if (
      !application ||
      application.origin !== ExternalApplicationOrigin.CAREERS ||
      application.job_offer.deleted_at
    ) {
      throw new NotFoundException('Ce lien n’est plus valable.');
    }
    const latest = await this.latest(application.id);
    if (!latest || !isOpen(latest) || !ASKABLE.includes(application.status)) {
      throw new BadRequestException(
        'Aucune vérification d’identité n’est en attente pour cette candidature.',
      );
    }
    const phone = candidatePhone(rawPhone);
    if (!phone) {
      throw new BadRequestException(
        'Ce numéro n’est pas valide. Indiquez-le avec l’indicatif du pays, par exemple +242 06 123 45 67.',
      );
    }

    // At most MAX_IDENTITY_SENDS_PER_DAY a day: one conditional statement,
    // so two clicks can't both take the last one.
    const now = new Date();
    const dayAgo = new Date(now.getTime() - DAY_MS);
    const counted = await this.prisma.$executeRaw`
      UPDATE "candidate_identity_requests"
      SET "consent_requests" = CASE
            WHEN "last_consent_at" IS NULL OR "last_consent_at" <= ${dayAgo} THEN 1
            ELSE "consent_requests" + 1
          END,
          "last_consent_at" = ${now},
          "updated_at" = ${now}
      WHERE "id" = ${latest.id}::uuid
        AND ("last_consent_at" IS NULL
             OR "last_consent_at" <= ${dayAgo}
             OR "consent_requests" < ${MAX_IDENTITY_SENDS_PER_DAY})`;
    if (counted === 0) {
      throw new BadRequestException(
        'Vous avez déjà demandé ce message plusieurs fois aujourd’hui. Réessayez demain.',
      );
    }
    await this.checks.openForCandidate(latest.id, phone, {
      firstName: application.first_name,
      lastName: application.last_name,
    });
    return this.forCandidate(application.id, application.status, phone);
  }

  // ---------------------------------------------------------------------------
  // Outcomes
  // ---------------------------------------------------------------------------

  /**
   * The candidate answered in the app. A check that expired unanswered
   * changes nothing: the request stays open and they may ask again.
   */
  @OnEvent(IDENTITY_CHECK_SETTLED, { async: true })
  async onCheckSettled({ checkId }: IdentityCheckSettled): Promise<void> {
    try {
      const check = await this.prisma.identityCheck.findUnique({
        where: { id: checkId },
        select: { status: true, declined: true, result: true },
      });
      if (!check || check.status === IdentityCheckStatus.PENDING_CONSENT) {
        return;
      }
      let status: Outcome;
      let outcome: string;
      if (check.status === IdentityCheckStatus.COMPLETED) {
        const recommendation = (check.result as { recommendation?: string })
          ?.recommendation;
        status =
          FROM_RECOMMENDATION[recommendation ?? ''] ??
          CandidateIdentityStatus.TO_REVIEW;
        outcome = 'approved';
      } else if (check.declined) {
        status = CandidateIdentityStatus.NOT_VERIFIED;
        outcome = 'declined';
      } else {
        return;
      }
      const request = await this.prisma.candidateIdentityRequest.findUnique({
        where: { identity_check_id: checkId },
        select: { id: true },
      });
      if (!request) return;
      await this.settle(request.id, status, outcome);
    } catch (err) {
      this.logger.error(
        `Identity outcome for check ${checkId} failed: ${String(err)}`,
      );
    }
  }

  /**
   * Requests nobody answered in time: « Non vérifiée » for the business, and
   * the plan's check given back. Run every hour.
   */
  async closeExpired(now = new Date()): Promise<number> {
    const expired = await this.prisma.candidateIdentityRequest.findMany({
      where: {
        status: CandidateIdentityStatus.REQUESTED,
        expires_at: { lte: now },
      },
      select: { id: true, subscription_id: true, created_at: true },
      take: 200,
    });
    let closed = 0;
    for (const r of expired) {
      if (
        await this.settle(r.id, CandidateIdentityStatus.NOT_VERIFIED, 'expired')
      ) {
        closed++;
        if (r.subscription_id) {
          await this.subscriptions.releaseIdentityCheck(
            r.subscription_id,
            r.created_at,
          );
        }
      }
    }
    return closed;
  }

  /** Records the outcome once, and tells the business. False: already done. */
  private async settle(
    requestId: string,
    status: Outcome,
    outcome: string,
  ): Promise<boolean> {
    const { count } = await this.prisma.candidateIdentityRequest.updateMany({
      where: { id: requestId, status: CandidateIdentityStatus.REQUESTED },
      data: { status, outcome, decided_at: new Date() },
    });
    if (count === 0) return false;
    const r = await this.prisma.candidateIdentityRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: {
        external_application: {
          select: {
            id: true,
            first_name: true,
            last_name: true,
            job_offer: {
              select: { id: true, title: true, employer_id: true },
            },
          },
        },
      },
    });
    const a = r.external_application;
    notifyProfile(this.events, {
      recipientId: a.job_offer.employer_id,
      actorId: a.job_offer.employer_id,
      input: {
        type: 'CANDIDATE_IDENTITY_RESULT',
        applicationId: a.id,
        jobOfferId: a.job_offer.id,
        jobTitle: a.job_offer.title,
        workerName: `${a.first_name} ${a.last_name}`.trim(),
        result: status,
      },
    });
    this.logger.log(`Identity request ${requestId}: ${status} (${outcome})`);
    return true;
  }

  private latest(applicationId: string) {
    return this.prisma.candidateIdentityRequest.findFirst({
      where: { external_application_id: applicationId },
      orderBy: { created_at: 'desc' },
      select: REQUEST_SELECT,
    });
  }
}

const REQUEST_SELECT = {
  id: true,
  status: true,
  created_at: true,
  expires_at: true,
  decided_at: true,
  outcome: true,
  consent_requests: true,
  last_consent_at: true,
} satisfies Prisma.CandidateIdentityRequestSelect;

type RequestRow = Prisma.CandidateIdentityRequestGetPayload<{
  select: typeof REQUEST_SELECT;
}>;

function isOpen(r: RequestRow | null): boolean {
  return (
    !!r &&
    r.status === CandidateIdentityStatus.REQUESTED &&
    r.expires_at.getTime() > Date.now()
  );
}

function sendsLeft(r: RequestRow, now = Date.now()): number {
  if (!r.last_consent_at || r.last_consent_at.getTime() <= now - DAY_MS) {
    return MAX_IDENTITY_SENDS_PER_DAY;
  }
  return Math.max(0, MAX_IDENTITY_SENDS_PER_DAY - r.consent_requests);
}

/** The business's badge: the latest request, as the list shows it. */
export function businessIdentityView(
  r:
    | {
        status: CandidateIdentityStatus;
        created_at: Date;
        expires_at: Date;
        decided_at: Date | null;
      }
    | null
    | undefined,
): BusinessIdentityView {
  if (!r) return null;
  return {
    status: r.status,
    requestedAt: r.created_at.toISOString(),
    expiresAt: r.expires_at.toISOString(),
    decidedAt: r.decided_at?.toISOString() ?? null,
  };
}
