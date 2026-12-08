import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import {
  ApplicationStatus,
  ExternalApplicationStatus,
  JobOfferStatus,
} from '@prisma/client';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { ApplicationService } from '../../application/application.service';
import { notifyProfile } from '../../profile-notification/profile-notification.events';
import { NO_TEAM_ASSESSMENT } from '../candidate-notes/untouched';
import { CareersService } from '../careers/careers.service';
import { BusinessMessagesService } from '../messages/business-messages.service';
import { renderTemplate } from '../messages/render-template';
import {
  AUTO_REFUSE_ACTION,
  AUTO_REFUSE_BATCH,
  automationMessage,
  daysAgo,
  WAITING_DAYS,
} from './automations';

/** Raised by « Présélectionner » for the candidatures it just shortlisted. */
export const CANDIDATES_SHORTLISTED = 'business.candidates-shortlisted';
export type CandidatesShortlisted = {
  profileId: string;
  offerId: string;
  rabotka: string[];
  external: string[];
};

/** Offers whose candidates still wait for an answer. */
const LIVE_OFFER: JobOfferStatus[] = [
  JobOfferStatus.ACTIVE,
  JobOfferStatus.PARTIALLY_FILLED,
  JobOfferStatus.FILLED,
];

/** The organisation's automations, as the Organisation page edits them. */
export type BusinessAutomations = {
  /** « Message de présélection »; null: off. */
  shortlistMessage: string | null;
  /** « Rappel hebdomadaire ». */
  waitingReminder: boolean;
};

/**
 * The business's automations (ATS plan, item 8), all opt-in and off by
 * default:
 * - « Refus automatique », per offer: a candidate who failed an éliminatoire
 *   question is refused N days (3 at least) after applying, unless anyone in
 *   the team touched them meanwhile;
 * - « Message de présélection », for the organisation: sent as a candidate is
 *   shortlisted;
 * - « Rappel hebdomadaire », for the organisation: every Monday, how many
 *   candidates have waited more than 7 days.
 */
@Injectable()
export class AutomationsService {
  private readonly logger = new Logger(AutomationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly applications: ApplicationService,
    private readonly careers: CareersService,
    private readonly messages: BusinessMessagesService,
    private readonly events: EventEmitter2,
  ) {}

  // ── Settings ─────────────────────────────────────────────────────────

  async get(profileId: string): Promise<BusinessAutomations> {
    const b = await this.prisma.business.findUnique({
      where: { profile_id: profileId },
      select: { shortlist_message: true, waiting_reminder: true },
    });
    if (!b) throw new NotFoundException('Organisation introuvable.');
    return {
      shortlistMessage: b.shortlist_message,
      waitingReminder: b.waiting_reminder,
    };
  }

  async set(
    profileId: string,
    input: Partial<BusinessAutomations>,
  ): Promise<BusinessAutomations> {
    await this.get(profileId);
    await this.prisma.business.update({
      where: { profile_id: profileId },
      data: {
        ...(input.shortlistMessage !== undefined
          ? { shortlist_message: automationMessage(input.shortlistMessage) }
          : {}),
        ...(input.waitingReminder !== undefined
          ? { waiting_reminder: input.waitingReminder }
          : {}),
      },
    });
    return this.get(profileId);
  }

  // ── « Refus automatique » ────────────────────────────────────────────

  /**
   * Every offer with it on: its knocked-out candidates past the delay whom
   * nobody touched are refused, with the offer's message. Run every hour.
   */
  async refuseKnockedOut(now = new Date()): Promise<number> {
    const offers = await this.prisma.jobOffer.findMany({
      where: {
        auto_refuse_days: { not: null },
        deleted_at: null,
        status: { in: LIVE_OFFER },
      },
      select: {
        id: true,
        title: true,
        employer_id: true,
        auto_refuse_days: true,
        auto_refuse_message: true,
        employer: {
          select: { business: { select: { id: true, name: true } } },
        },
      },
    });
    let refused = 0;
    for (const offer of offers) {
      const business = offer.employer.business;
      if (!business || !offer.auto_refuse_days) continue;
      try {
        refused += await this.refuseOffer(
          offer,
          business,
          daysAgo(offer.auto_refuse_days, now),
        );
      } catch (err) {
        this.logger.warn(
          `Automatic refusal on offer ${offer.id} failed: ${String(err)}`,
        );
      }
    }
    return refused;
  }

  private async refuseOffer(
    offer: {
      id: string;
      title: string;
      employer_id: string;
      auto_refuse_message: string | null;
    },
    business: { id: string; name: string },
    appliedBefore: Date,
  ): Promise<number> {
    // Untouched by the team, as far as the candidature itself says.
    const untouched = {
      knocked_out: true,
      created_at: { lte: appliedBefore },
      viewed_at: null,
      shortlisted_at: null,
      interviews: { none: {} },
      ...NO_TEAM_ASSESSMENT,
    };
    const [rabotka, external] = await Promise.all([
      this.prisma.application.findMany({
        where: {
          ...untouched,
          job_offer_id: offer.id,
          deleted_at: null,
          status: ApplicationStatus.PENDING,
          // A conversation opened with them: someone wrote.
          conversations: { none: {} },
        },
        select: { id: true, worker: { select: { first_name: true } } },
        take: AUTO_REFUSE_BATCH,
      }),
      this.prisma.externalApplication.findMany({
        where: {
          ...untouched,
          job_offer_id: offer.id,
          status: ExternalApplicationStatus.PENDING,
          identity_requests: { none: {} },
          offer_letters: { none: {} },
        },
        select: { id: true, first_name: true },
        take: AUTO_REFUSE_BATCH,
      }),
    ]);
    // …and as the team's activity says: any change made on it by a member.
    const ids = [...rabotka.map((a) => a.id), ...external.map((a) => a.id)];
    if (ids.length === 0) return 0;
    const touched = new Set(
      (
        await this.prisma.businessActivity.findMany({
          where: { business_id: business.id, target_id: { in: ids } },
          select: { target_id: true },
        })
      ).map((a) => a.target_id),
    );

    const say = (prenom: string) =>
      offer.auto_refuse_message
        ? renderTemplate(offer.auto_refuse_message, {
            prenom,
            poste: offer.title,
            entreprise: business.name,
          })
        : undefined;

    let refused = 0;
    for (const a of rabotka) {
      if (touched.has(a.id)) continue;
      try {
        await this.applications.reject(
          a.id,
          offer.employer_id,
          say(a.worker.first_name ?? ''),
          { automatic: true },
        );
        await this.mark(business.id, a.id);
        refused++;
      } catch (err) {
        // Decided meanwhile, or a message the worker check refused: skipped.
        this.logger.warn(`Automatic refusal of ${a.id}: ${String(err)}`);
      }
    }
    for (const a of external) {
      if (touched.has(a.id)) continue;
      try {
        const result = await this.careers.refuse(
          offer.employer_id,
          a.id,
          say(a.first_name),
          { automatic: true },
        );
        if (result.refused) {
          await this.mark(business.id, a.id);
          refused++;
        }
      } catch (err) {
        this.logger.warn(`Automatic refusal of ${a.id}: ${String(err)}`);
      }
    }
    if (refused > 0) {
      this.logger.log(`Offer ${offer.id}: ${refused} refused automatically`);
    }
    return refused;
  }

  /** The Historique's line, with no member: « Refus automatique ». */
  private mark(businessId: string, applicationId: string) {
    return this.prisma.businessActivity
      .create({
        data: {
          business_id: businessId,
          member_id: null,
          action: AUTO_REFUSE_ACTION,
          target_id: applicationId,
        },
      })
      .catch((err: unknown) =>
        this.logger.warn(`Activity not recorded: ${String(err)}`),
      );
  }

  // ── « Message de présélection » ──────────────────────────────────────

  @OnEvent(CANDIDATES_SHORTLISTED, { async: true })
  async onShortlisted(e: CandidatesShortlisted): Promise<void> {
    if (e.rabotka.length + e.external.length === 0) return;
    try {
      const business = await this.prisma.business.findUnique({
        where: { profile_id: e.profileId },
        select: { shortlist_message: true },
      });
      if (!business?.shortlist_message) return;
      // As if the business wrote it: the chat for Rabotka candidates, an
      // e-mail for the others, placeholders filled for each.
      await this.messages.send({ profileId: e.profileId }, e.offerId, {
        body: business.shortlist_message,
        rabotka: e.rabotka,
        external: e.external,
      });
    } catch (err) {
      // The shortlist is saved; a message that failed is not worth undoing it.
      this.logger.warn(
        `Présélection message on offer ${e.offerId} failed: ${String(err)}`,
      );
    }
  }

  // ── « Rappel hebdomadaire » ──────────────────────────────────────────

  /**
   * Every business with it on, told how many candidates of its live offers
   * have waited more than a week. Run every Monday morning.
   */
  async remindWaiting(now = new Date()): Promise<number> {
    const before = daysAgo(WAITING_DAYS, now);
    const businesses = await this.prisma.business.findMany({
      where: { waiting_reminder: true, deleted_at: null },
      select: { profile_id: true },
    });
    let told = 0;
    for (const b of businesses) {
      const offer = {
        employer_id: b.profile_id,
        deleted_at: null,
        status: { in: LIVE_OFFER },
      };
      const [rabotka, external] = await Promise.all([
        this.prisma.application.count({
          where: {
            job_offer: offer,
            deleted_at: null,
            status: {
              in: [ApplicationStatus.PENDING, ApplicationStatus.VIEWED],
            },
            created_at: { lte: before },
          },
        }),
        this.prisma.externalApplication.count({
          where: {
            job_offer: offer,
            status: ExternalApplicationStatus.PENDING,
            created_at: { lte: before },
          },
        }),
      ]);
      const count = rabotka + external;
      if (count === 0) continue;
      notifyProfile(this.events, {
        recipientId: b.profile_id,
        actorId: b.profile_id,
        input: { type: 'APPLICATIONS_WAITING', count, days: WAITING_DAYS },
      });
      told++;
    }
    return told;
  }
}
