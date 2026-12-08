import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { JobOfferStatus } from '@prisma/client';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import {
  activeMember,
  OFFER_APPROVAL_REQUESTED_EVENT,
} from '../../job-offer/offer-approval';
import { JobOfferService } from '../../job-offer/job-offer.service';
import { businessDashboardUrl } from '../../mail/audience';
import { LayoutService } from '../../mail/layout.service';
import { MailService } from '../../mail/mail.service';
import { mailLanguage } from '../../mail/templates/layout';
import {
  offerApprovalDecidedEmail,
  offerApprovalDecidedSubject,
  offerApprovalRequestedEmail,
  offerApprovalRequestedSubject,
} from '../../mail/templates/business-activity';
import { notifyProfile } from '../../profile-notification/profile-notification.events';
import { businessEmailRecipients } from '../team/business-recipients';

/** An offer as its approval and its manager stand. */
export type OfferApprovalView = {
  id: string;
  status: JobOfferStatus;
  /** Waiting for an Administrateur (`refusedAt` null) or sent back (set). */
  pending: boolean;
  approvedAt: string | null;
  refusedAt: string | null;
  refusalReason: string | null;
  createdBy: { id: string; name: string } | null;
  hiringManager: { id: string; name: string } | null;
};

/**
 * « Les offres des recruteurs doivent être validées » and the « responsable
 * du recrutement » (ATS plan, item 13). Who may call what is team-access.ts:
 * approving, sending back and the setting are the Administrateurs'.
 */
@Injectable()
export class OfferApprovalService {
  private readonly logger = new Logger(OfferApprovalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobOffers: JobOfferService,
    private readonly events: EventEmitter2,
    private readonly mail: MailService,
    private readonly layout: LayoutService,
  ) {}

  // ── The setting ───────────────────────────────────────────────────────

  async settings(profileId: string) {
    const b = await this.business(profileId);
    return { offersNeedApproval: b.offers_need_approval };
  }

  async setSettings(profileId: string, offersNeedApproval: boolean) {
    const b = await this.business(profileId);
    await this.prisma.business.update({
      where: { id: b.id },
      data: { offers_need_approval: offersNeedApproval },
    });
    return { offersNeedApproval };
  }

  // ── One offer ─────────────────────────────────────────────────────────

  async view(profileId: string, offerId: string): Promise<OfferApprovalView> {
    const o = await this.prisma.jobOffer.findFirst({
      where: { id: offerId, employer_id: profileId, deleted_at: null },
      select: {
        id: true,
        status: true,
        approved_at: true,
        refused_at: true,
        refusal_reason: true,
        created_by_member: { select: { id: true, name: true } },
        hiring_manager_member: {
          select: { id: true, name: true, status: true },
        },
      },
    });
    if (!o) throw new NotFoundException('Offre introuvable.');
    const manager =
      o.hiring_manager_member?.status === 'ACTIVE'
        ? o.hiring_manager_member
        : null;
    return {
      id: o.id,
      status: o.status,
      pending: o.status === JobOfferStatus.PENDING_APPROVAL,
      approvedAt: o.approved_at?.toISOString() ?? null,
      refusedAt: o.refused_at?.toISOString() ?? null,
      refusalReason: o.refusal_reason,
      createdBy: o.created_by_member,
      hiringManager: manager && { id: manager.id, name: manager.name },
    };
  }

  /** « Valider »: online now; its Recruteur is told. */
  async approve(profileId: string, offerId: string) {
    await this.jobOffers.approve(offerId, profileId);
    await this.decided(profileId, offerId, true, null);
    return this.view(profileId, offerId);
  }

  /** « Renvoyer au recruteur »: stays hidden, with the reason, until sent again. */
  async refuse(profileId: string, offerId: string, reason?: string) {
    const why = reason?.replace(/\s+/g, ' ').trim().slice(0, 500) || null;
    const { count } = await this.prisma.jobOffer.updateMany({
      where: {
        id: offerId,
        employer_id: profileId,
        deleted_at: null,
        status: JobOfferStatus.PENDING_APPROVAL,
        refused_at: null,
      },
      data: { refused_at: new Date(), refusal_reason: why },
    });
    if (count === 0) {
      throw new BadRequestException("Cette offre n'attend pas de validation.");
    }
    await this.decided(profileId, offerId, false, why);
    return this.view(profileId, offerId);
  }

  /** « Renvoyer pour validation »: after a refusal, once edited. */
  async submit(profileId: string, offerId: string) {
    const { count } = await this.prisma.jobOffer.updateMany({
      where: {
        id: offerId,
        employer_id: profileId,
        deleted_at: null,
        status: JobOfferStatus.PENDING_APPROVAL,
        refused_at: { not: null },
      },
      data: { refused_at: null, refusal_reason: null },
    });
    if (count === 0) {
      throw new BadRequestException("Cette offre n'a pas été renvoyée.");
    }
    this.events.emit(OFFER_APPROVAL_REQUESTED_EVENT, { offerId });
    return this.view(profileId, offerId);
  }

  /** « Responsable du recrutement »: an active member, or none. */
  async setManager(
    profileId: string,
    offerId: string,
    memberId: string | null,
  ) {
    const b = await this.business(profileId);
    if (memberId && !(await activeMember(this.prisma, b.id, memberId))) {
      throw new BadRequestException(
        'Le responsable du recrutement doit être un membre actif de votre équipe.',
      );
    }
    const { count } = await this.prisma.jobOffer.updateMany({
      where: { id: offerId, employer_id: profileId, deleted_at: null },
      data: { hiring_manager_member_id: memberId },
    });
    if (count === 0) throw new NotFoundException('Offre introuvable.');
    return this.view(profileId, offerId);
  }

  // ── Telling people ────────────────────────────────────────────────────

  /** A Recruteur's offer waits: the administrators, in-app and by e-mail. */
  @OnEvent(OFFER_APPROVAL_REQUESTED_EVENT, { async: true })
  async requested({ offerId }: { offerId: string }): Promise<void> {
    try {
      const o = await this.prisma.jobOffer.findUnique({
        where: { id: offerId },
        select: {
          id: true,
          title: true,
          employer_id: true,
          created_by_member: { select: { name: true } },
        },
      });
      const business = o
        ? await this.prisma.business.findUnique({
            where: { profile_id: o.employer_id },
            select: { id: true },
          })
        : null;
      if (!o || !business) return;
      const memberName = o.created_by_member?.name ?? null;
      notifyProfile(this.events, {
        recipientId: o.employer_id,
        actorId: o.employer_id,
        input: {
          type: 'OFFER_APPROVAL_REQUESTED',
          jobOfferId: o.id,
          jobTitle: o.title,
          memberName,
        },
      });
      const url = `${businessDashboardUrl()}/offres/${o.id}`;
      for (const r of await businessEmailRecipients(
        this.prisma,
        business.id,
        'admins',
      )) {
        const subject = offerApprovalRequestedSubject(o.title, r.language);
        await this.mail.sendMail({
          to: r.email,
          subject,
          html: await this.layout.wrap(
            offerApprovalRequestedEmail(
              r.name,
              memberName,
              o.title,
              url,
              r.language,
            ),
            { previewText: subject, product: 'business', language: r.language },
          ),
        });
      }
    } catch (err) {
      this.logger.warn(
        `Approval request for offer ${offerId} not sent: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Approved or sent back: in-app, and the Recruteur who wrote it by e-mail. */
  private async decided(
    profileId: string,
    offerId: string,
    approved: boolean,
    reason: string | null,
  ): Promise<void> {
    try {
      const o = await this.prisma.jobOffer.findUniqueOrThrow({
        where: { id: offerId },
        select: {
          title: true,
          created_by_member: {
            select: {
              email: true,
              name: true,
              status: true,
              emails_on: true,
              language: true,
            },
          },
        },
      });
      notifyProfile(this.events, {
        recipientId: profileId,
        actorId: profileId,
        input: {
          type: 'OFFER_APPROVAL_DECIDED',
          jobOfferId: offerId,
          jobTitle: o.title,
          approved,
          reason,
        },
      });
      const m = o.created_by_member;
      if (!m || m.status !== 'ACTIVE' || !m.emails_on) return;
      const language = mailLanguage(m.language);
      const subject = offerApprovalDecidedSubject(o.title, approved, language);
      await this.mail.sendMail({
        to: m.email,
        subject,
        html: await this.layout.wrap(
          offerApprovalDecidedEmail(
            m.name.split(' ')[0] ?? m.name,
            o.title,
            approved,
            reason,
            `${businessDashboardUrl()}/offres/${offerId}`,
            language,
          ),
          { previewText: subject, product: 'business', language },
        ),
      });
    } catch (err) {
      this.logger.warn(
        `Approval decision for offer ${offerId} not sent: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async business(profileId: string) {
    const b = await this.prisma.business.findUnique({
      where: { profile_id: profileId },
      select: { id: true, offers_need_approval: true },
    });
    if (!b) throw new NotFoundException('Organisation introuvable.');
    return b;
  }
}
