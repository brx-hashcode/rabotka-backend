import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  ExternalApplicationOrigin,
  ExternalApplicationStatus,
  InterviewMode,
  InterviewStatus,
} from '@prisma/client';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { offerLanguage } from '../../mail/templates/external-application';
import { notifyProfile } from '../../profile-notification/profile-notification.events';
import { CandidateIdentityService } from './candidate-identity.service';
import { OfferLetterService } from './offer-letter.service';
import { REFERENCES_OPEN } from './references';
import { ReferencesService } from './references.service';
import { PracticalTestService } from './practical-test.service';
import { CLOSED_OFFER_REFUSAL } from './refuse-closed-offer';
import { applicationOfStatusToken } from './status-link';

/**
 * Where the application stands, in the candidate's words. « Présélectionnée »
 * is never said: it is the team's own sorting.
 */
export type CandidateStatus =
  | 'RECEIVED'
  | 'REVIEWING'
  | 'RETAINED'
  | 'NOT_RETAINED'
  /** The offer closed before anyone decided. */
  | 'CLOSED'
  | 'WITHDRAWN';

export function candidateStatus(a: {
  status: ExternalApplicationStatus;
  refusal_message: string | null;
  viewed_at: Date | null;
  shortlisted_at: Date | null;
  /** Interviews proposed, cancelled ones left out. */
  interviews: number;
}): CandidateStatus {
  switch (a.status) {
    case ExternalApplicationStatus.WITHDRAWN:
      return 'WITHDRAWN';
    case ExternalApplicationStatus.RETAINED:
      return 'RETAINED';
    case ExternalApplicationStatus.REFUSED:
      return a.refusal_message === CLOSED_OFFER_REFUSAL
        ? 'CLOSED'
        : 'NOT_RETAINED';
    default:
      return a.viewed_at || a.shortlisted_at || a.interviews > 0
        ? 'REVIEWING'
        : 'RECEIVED';
  }
}

const ACTIVE_INTERVIEW = [
  InterviewStatus.PENDING,
  InterviewStatus.CONFIRMED,
  InterviewStatus.RESCHEDULE_REQUESTED,
];

/**
 * An outside candidate's status page, opened from the link in each e-mail:
 * the offer, where their application stands, their interviews, and
 * « Retirer ma candidature » while it is still being considered.
 */
@Injectable()
export class CandidateStatusService {
  private readonly logger = new Logger(CandidateStatusService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
    private readonly identity: CandidateIdentityService,
    private readonly letters: OfferLetterService,
    private readonly references: ReferencesService,
    private readonly tests: PracticalTestService,
  ) {}

  async view(token: string) {
    const a = await this.load(token);
    const business = await this.prisma.business.findUnique({
      where: { profile_id: a.job_offer.employer_id },
      select: {
        name: true,
        public_slug: true,
        profile: { select: { avatar_url: true } },
      },
    });
    const interviews = a.interviews.filter(
      (i) => i.status !== InterviewStatus.CANCELLED,
    );
    const status = candidateStatus({ ...a, interviews: interviews.length });
    const identity = await this.identity.forCandidate(a.id, a.status, a.phone);
    const offerLetter = await this.letters.forCandidate(a.id, a.status);
    const references = await this.references.forCandidate(
      a.id,
      REFERENCES_OPEN.includes(a.status),
    );
    return {
      firstName: a.first_name,
      appliedAt: a.created_at.toISOString(),
      status,
      /** When it was decided or withdrawn. */
      decidedAt:
        (
          a.withdrawn_at ??
          a.retained_at ??
          a.refused_at ??
          null
        )?.toISOString() ?? null,
      canWithdraw: a.status === ExternalApplicationStatus.PENDING,
      language: offerLanguage(a.job_offer),
      business: {
        name: business?.name ?? '',
        slug: business?.public_slug ?? null,
        logoUrl: business?.profile.avatar_url ?? null,
      },
      offer: {
        title: a.job_offer.title,
        reference: a.job_offer.reference,
        city: a.job_offer.city,
        isRemote: a.job_offer.is_remote,
      },
      interviews: interviews.map((i) => ({
        startsAt: i.starts_at.toISOString(),
        durationMinutes: i.duration_minutes,
        mode: i.mode,
        // The address of an interview on site; a video link stays in its e-mail.
        location: i.mode === InterviewMode.IN_PERSON ? i.location : null,
        status: i.status,
      })),
      /** « Vérifier l'identité » asked by the business; null: nothing asked. */
      identity,
      /** « Proposition d'emploi »: the latest one; null: none. */
      offerLetter,
      /** « Références » asked by the business; null: none. Never the answers. */
      references,
      /** « Test pratique »: whether there is one to take; never the score. */
      test: await this.tests.forCandidate(
        a.id,
        REFERENCES_OPEN.includes(a.status),
      ),
    };
  }

  /**
   * « Retirer ma candidature »: only while nobody has decided. The team keeps
   * it, marked « Retirée », and is told; its upcoming interviews are cancelled.
   */
  async withdraw(token: string) {
    const a = await this.load(token);
    if (a.status === ExternalApplicationStatus.WITHDRAWN) {
      return this.view(token);
    }
    const now = new Date();
    const { count } = await this.prisma.externalApplication.updateMany({
      where: { id: a.id, status: ExternalApplicationStatus.PENDING },
      data: { status: ExternalApplicationStatus.WITHDRAWN, withdrawn_at: now },
    });
    if (count === 0) {
      throw new BadRequestException(
        'Cette candidature a déjà reçu une réponse : elle ne peut plus être retirée.',
      );
    }
    await this.prisma.interview.updateMany({
      where: {
        external_application_id: a.id,
        status: { in: ACTIVE_INTERVIEW },
        starts_at: { gt: now },
      },
      data: { status: InterviewStatus.CANCELLED },
    });
    notifyProfile(this.events, {
      recipientId: a.job_offer.employer_id,
      actorId: a.job_offer.employer_id,
      input: {
        type: 'APPLICATION_WITHDRAWN',
        applicationId: a.id,
        jobOfferId: a.job_offer_id,
        jobTitle: a.job_offer.title,
        workerName: `${a.first_name} ${a.last_name}`.trim(),
      },
    });
    this.logger.log(`Outside application ${a.id} withdrawn by the candidate`);
    return this.view(token);
  }

  /** The application a link names; a made-up, altered or stale link is a 404. */
  private async load(token: string) {
    const id = applicationOfStatusToken(token);
    const a = id
      ? await this.prisma.externalApplication.findUnique({
          where: { id },
          select: {
            id: true,
            job_offer_id: true,
            origin: true,
            first_name: true,
            last_name: true,
            phone: true,
            status: true,
            refusal_message: true,
            created_at: true,
            viewed_at: true,
            shortlisted_at: true,
            retained_at: true,
            refused_at: true,
            withdrawn_at: true,
            job_offer: {
              select: {
                employer_id: true,
                title: true,
                description: true,
                reference: true,
                city: true,
                is_remote: true,
                deleted_at: true,
              },
            },
            interviews: {
              orderBy: { starts_at: 'asc' },
              select: {
                starts_at: true,
                duration_minutes: true,
                mode: true,
                location: true,
                status: true,
              },
            },
          },
        })
      : null;
    // An import never applied, and was never sent a link.
    if (
      !a ||
      a.origin !== ExternalApplicationOrigin.CAREERS ||
      a.job_offer.deleted_at
    ) {
      throw new NotFoundException('Ce lien n’est plus valable.');
    }
    return a;
  }
}
