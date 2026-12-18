import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  EmploymentType,
  ExternalApplicationOrigin,
  ExternalApplicationStatus,
  OfferLetterStatus,
  PaymentFlow,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { htmlToPdf } from '../../../common/utils/puppeteer';
import { LayoutService } from '../../mail/layout.service';
import { MailService } from '../../mail/mail.service';
import {
  applicationRetainedEmail,
  externalApplicationSubject,
  offerLanguage,
  offerLetterEmail,
} from '../../mail/templates/external-application';
import { notifyProfile } from '../../profile-notification/profile-notification.events';
import {
  contractLabel,
  effectiveStatus,
  letterLanguage,
  OFFER_LETTER_DEFAULT_DAYS,
  OFFER_LETTER_SELECT,
  offerLetterExpiry,
  offerLetterFooter,
  offerLetterHtml,
  offerLetterView,
  payLabel,
  type OfferLetterRow,
  type OfferLetterView,
} from './offer-letter';
import { RECRUITING, retainSeat } from './retain-seat';
import { applicationOfStatusToken, statusUrl } from './status-link';

/** Where a proposition can be sent, and stays answerable. */
const IN_THE_RUNNING: ExternalApplicationStatus[] = [
  ExternalApplicationStatus.PENDING,
  ExternalApplicationStatus.RETAINED,
];

export type OfferLetterInput = {
  position: string;
  contractType: EmploymentType;
  /** yyyy-mm-dd; absent: « à convenir ». */
  startDate?: string | null;
  /** In the offer's currency; absent: « à convenir ». */
  amount?: number | null;
  paymentFlow?: PaymentFlow | null;
  conditions?: string | null;
  hours?: string | null;
  probation?: string | null;
  paidLeave?: string | null;
  benefits?: string | null;
  /** Days to answer; OFFER_LETTER_DEFAULT_DAYS when absent. */
  expiresInDays?: number;
};

/** The business's card: the latest proposition, and what a new one starts from. */
export type BusinessOfferLetter = {
  current: OfferLetterView | null;
  draft: {
    position: string;
    contractType: EmploymentType;
    amount: number | null;
    currency: string;
    paymentFlow: PaymentFlow | null;
    expiresInDays: number;
  };
  /** Why « Envoyer une proposition » is unavailable; null: it is. */
  blocked: string | null;
};

export type OfferLetterAnswer = 'ACCEPTED' | 'DECLINED';

/** OFFER_LETTER_ANSWERED's outcomes, as the business is told them. */
export type OfferLetterOutcome = OfferLetterAnswer | 'EXPIRED' | 'NO_SEAT';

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
      employment_type: true,
      amount: true,
      currency: true,
      payment_flow: true,
      status: true,
      deleted_at: true,
      address: true,
      is_remote: true,
      employer_id: true,
    },
  },
} satisfies Prisma.ExternalApplicationSelect;

type Application = Prisma.ExternalApplicationGetPayload<{
  select: typeof APPLICATION_SELECT;
}>;

/**
 * « Proposition d'emploi » (ATS plan, item 7) to an outside candidate: the
 * business sends the post, start, pay and conditions; the candidate accepts
 * or declines from their status page. Not binding: the answer is a click,
 * kept with its date and IP. Accepting retains the candidate as « Retenir »
 * does, so the seat is taken on acceptance, not on sending. A decline or an
 * expiry leaves the application where it was: the business decides.
 */
@Injectable()
export class OfferLetterService {
  private readonly logger = new Logger(OfferLetterService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly layout: LayoutService,
    private readonly events: EventEmitter2,
  ) {}

  // ---------------------------------------------------------------------------
  // Business side
  // ---------------------------------------------------------------------------

  async forBusiness(
    profileId: string,
    applicationId: string,
  ): Promise<BusinessOfferLetter> {
    const a = await this.owned(profileId, applicationId);
    const latest = await this.latest(a.id);
    return {
      current: latest ? this.liveView(latest, a.status) : null,
      draft: {
        position: a.job_offer.title,
        contractType: a.job_offer.employment_type,
        amount: a.job_offer.amount == null ? null : Number(a.job_offer.amount),
        currency: a.job_offer.currency,
        paymentFlow: a.job_offer.payment_flow,
        expiresInDays: OFFER_LETTER_DEFAULT_DAYS,
      },
      blocked: this.whyNot(a, latest),
    };
  }

  async send(
    profileId: string,
    applicationId: string,
    input: OfferLetterInput,
    /** The team member sending it, who signs; none: the account holder. */
    actor: { memberId?: string | null } = {},
  ): Promise<BusinessOfferLetter> {
    const a = await this.owned(profileId, applicationId);
    const blocked = this.whyNot(a, await this.latest(a.id));
    if (blocked) throw new BadRequestException(blocked);
    const business = await this.prisma.business.findUnique({
      where: { profile_id: profileId },
      select: { id: true, name: true },
    });
    if (!business) throw new ForbiddenException();
    const signer = await this.signerName(profileId, business.id, actor);

    const language = offerLanguage(a.job_offer);
    const position = input.position.trim();
    let created: OfferLetterRow;
    try {
      created = await this.prisma.offerLetter.create({
        data: {
          business_id: business.id,
          external_application_id: a.id,
          position,
          contract_type: input.contractType,
          start_date: input.startDate ? new Date(input.startDate) : null,
          amount: input.amount ?? null,
          currency: a.job_offer.currency,
          payment_flow:
            input.amount == null ? null : (input.paymentFlow ?? null),
          conditions: input.conditions?.trim() || null,
          hours: input.hours?.trim() || null,
          probation: input.probation?.trim() || null,
          paid_leave: input.paidLeave?.trim() || null,
          benefits: input.benefits?.trim() || null,
          signer_name: signer,
          language,
          expires_at: offerLetterExpiry(
            input.expiresInDays ?? OFFER_LETTER_DEFAULT_DAYS,
          ),
        },
        select: OFFER_LETTER_SELECT,
      });
    } catch (err) {
      // Two clicks at once: the partial unique index keeps one waiting.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new ConflictException(
          'Une proposition attend déjà la réponse du candidat.',
        );
      }
      throw err;
    }

    const url = statusUrl({ id: a.id, origin: a.origin });
    if (url && a.email) {
      const subject = externalApplicationSubject.offerLetter(
        business.name,
        language,
      );
      try {
        await this.mail.sendMail({
          to: a.email,
          subject,
          html: await this.layout.wrap(
            offerLetterEmail({
              firstName: a.first_name,
              businessName: business.name,
              position,
              pay: payLabel(
                created.amount,
                created.currency,
                created.payment_flow,
                language,
              ),
              contract: contractLabel(created.contract_type, language),
              url,
              expiresAt: created.expires_at,
              language,
            }),
            { previewText: subject, product: 'business', language },
          ),
        });
      } catch (err) {
        this.logger.warn(`Offer letter mail failed: ${String(err)}`);
      }
    }
    this.logger.log(`Offer letter sent for outside application ${a.id}`);
    return this.forBusiness(profileId, a.id);
  }

  /** The member's name, or the account holder's; null when neither is known. */
  private async signerName(
    profileId: string,
    businessId: string,
    actor: { memberId?: string | null },
  ): Promise<string | null> {
    if (actor.memberId) {
      const member = await this.prisma.businessMember.findFirst({
        where: { id: actor.memberId, business_id: businessId },
        select: { name: true },
      });
      if (member?.name.trim()) return member.name.trim().slice(0, 200);
    }
    const holder = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { first_name: true, last_name: true },
    });
    const name = [holder?.first_name, holder?.last_name]
      .map((x) => x?.trim())
      .filter(Boolean)
      .join(' ');
    return name ? name.slice(0, 200) : null;
  }

  /** « Annuler la proposition »: only while it waits for an answer. */
  async cancel(
    profileId: string,
    applicationId: string,
  ): Promise<BusinessOfferLetter> {
    const a = await this.owned(profileId, applicationId);
    const { count } = await this.prisma.offerLetter.updateMany({
      where: {
        external_application_id: a.id,
        status: OfferLetterStatus.SENT,
        expires_at: { gt: new Date() },
      },
      data: { status: OfferLetterStatus.CANCELLED },
    });
    if (count === 0) {
      throw new ConflictException(
        'Aucune proposition n’attend de réponse : le candidat a peut-être déjà répondu.',
      );
    }
    return this.forBusiness(profileId, a.id);
  }

  async pdfForBusiness(profileId: string, applicationId: string) {
    const a = await this.owned(profileId, applicationId);
    const latest = await this.latest(a.id);
    if (!latest) throw new NotFoundException('Aucune proposition envoyée.');
    return this.pdf(a, latest);
  }

  // ---------------------------------------------------------------------------
  // Candidate side (their status page link)
  // ---------------------------------------------------------------------------

  /** The status page's card: the latest proposition not taken back. */
  async forCandidate(
    applicationId: string,
    applicationStatus: ExternalApplicationStatus,
  ): Promise<OfferLetterView | null> {
    const latest = await this.prisma.offerLetter.findFirst({
      where: {
        external_application_id: applicationId,
        status: { not: OfferLetterStatus.CANCELLED },
      },
      orderBy: { created_at: 'desc' },
      select: OFFER_LETTER_SELECT,
    });
    if (!latest) return null;
    const view = this.liveView(latest, applicationStatus);
    if (view.status === OfferLetterStatus.CANCELLED) return null;
    // The business's eyes only.
    return { ...view, message: null };
  }

  /**
   * « J'accepte » / « Je refuse ». Accepting retains the candidate in the same
   * transaction; when every post has gone meanwhile, nothing is recorded, the
   * candidate is told and so is the business (one of them may free a post).
   */
  async answer(
    token: string,
    answer: OfferLetterAnswer,
    message: string | null | undefined,
    ip: string | null,
  ): Promise<void> {
    const a = await this.byToken(token);
    const letter = await this.prisma.offerLetter.findFirst({
      where: {
        external_application_id: a.id,
        status: OfferLetterStatus.SENT,
      },
      select: OFFER_LETTER_SELECT,
    });
    if (!letter || this.liveView(letter, a.status).status !== 'SENT') {
      throw new BadRequestException(
        'Cette proposition n’attend plus de réponse.',
      );
    }
    const now = new Date();
    const data = {
      status: answer,
      answered_at: now,
      answer_ip: ip?.slice(0, 45) ?? null,
      answer_message: message?.trim() || null,
    };
    // Set once the answer is recorded and the seat is being taken: a refusal
    // past this point is the offer's, not the letter's.
    let seating = false;
    try {
      await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.offerLetter.updateMany({
          where: { id: letter.id, status: OfferLetterStatus.SENT },
          data,
        });
        if (count === 0) {
          throw new BadRequestException(
            'Cette proposition n’attend plus de réponse.',
          );
        }
        if (
          answer === 'ACCEPTED' &&
          a.status === ExternalApplicationStatus.PENDING
        ) {
          seating = true;
          await retainSeat(tx, a.id, a.job_offer_id);
        }
      });
    } catch (err) {
      if (
        seating &&
        (err instanceof ConflictException || err instanceof BadRequestException)
      ) {
        this.tell(a, letter.id, 'NO_SEAT');
        throw new ConflictException(
          'Le poste n’est plus disponible pour le moment. Le recruteur est prévenu.',
        );
      }
      throw err;
    }
    this.tell(a, letter.id, answer);
    if (answer === 'ACCEPTED') void this.confirm(a);
    this.logger.log(`Offer letter ${letter.id}: ${answer}`);
  }

  async pdfForCandidate(token: string) {
    const a = await this.byToken(token);
    const latest = await this.forCandidate(a.id, a.status);
    if (!latest) throw new NotFoundException('Aucune proposition.');
    const row = await this.prisma.offerLetter.findUniqueOrThrow({
      where: { id: latest.id },
      select: OFFER_LETTER_SELECT,
    });
    return this.pdf(a, row);
  }

  /**
   * Propositions nobody answered in time: EXPIRED, and the business told.
   * One whose application ended first is closed quietly. Run every hour.
   */
  async closeExpired(now = new Date()): Promise<number> {
    const due = await this.prisma.offerLetter.findMany({
      where: { status: OfferLetterStatus.SENT, expires_at: { lte: now } },
      select: {
        id: true,
        external_application: { select: APPLICATION_SELECT },
      },
      take: 200,
    });
    let expired = 0;
    for (const l of due) {
      const live = IN_THE_RUNNING.includes(l.external_application.status);
      const { count } = await this.prisma.offerLetter.updateMany({
        where: { id: l.id, status: OfferLetterStatus.SENT },
        data: {
          status: live
            ? OfferLetterStatus.EXPIRED
            : OfferLetterStatus.CANCELLED,
        },
      });
      if (count > 0 && live) {
        expired++;
        this.tell(l.external_application, l.id, 'EXPIRED');
      }
    }
    return expired;
  }

  // ---------------------------------------------------------------------------

  /** Why no proposition can go now; null: it can. */
  private whyNot(a: Application, latest: OfferLetterRow | null): string | null {
    if (a.origin !== ExternalApplicationOrigin.CAREERS || !a.email) {
      return 'Une proposition d’emploi se fait aux candidats qui ont postulé depuis votre page carrières.';
    }
    if (!IN_THE_RUNNING.includes(a.status)) {
      return 'Cette candidature n’est plus en cours.';
    }
    if (a.job_offer.deleted_at) return 'Cette offre a été supprimée.';
    if (
      a.status === ExternalApplicationStatus.PENDING &&
      !RECRUITING.includes(a.job_offer.status)
    ) {
      return 'Cette offre ne recrute plus : tous ses postes sont pourvus ou elle est fermée.';
    }
    if (latest && effectiveStatus(latest) === OfferLetterStatus.SENT) {
      return 'Une proposition attend déjà la réponse du candidat.';
    }
    if (latest?.status === OfferLetterStatus.ACCEPTED) {
      return 'Le candidat a déjà accepté votre proposition.';
    }
    return null;
  }

  /** A waiting proposition whose application has ended reads as cancelled. */
  private liveView(
    l: OfferLetterRow,
    applicationStatus: ExternalApplicationStatus,
  ): OfferLetterView {
    const view = offerLetterView(l);
    if (
      view.status === OfferLetterStatus.SENT &&
      !IN_THE_RUNNING.includes(applicationStatus)
    ) {
      return { ...view, status: OfferLetterStatus.CANCELLED };
    }
    return view;
  }

  private async pdf(a: Application, letter: OfferLetterRow) {
    const business = await this.prisma.business.findUnique({
      where: { profile_id: a.job_offer.employer_id },
      select: { name: true, profile: { select: { avatar_url: true } } },
    });
    const html = offerLetterHtml({
      letter,
      businessName: business?.name ?? '',
      logoUrl: business?.profile.avatar_url ?? null,
      candidateName: `${a.first_name} ${a.last_name}`.trim(),
      location: a.job_offer.is_remote ? null : a.job_offer.address,
      statusUrl: statusUrl({ id: a.id, origin: a.origin }),
    });
    try {
      const buffer = await htmlToPdf(
        html,
        offerLetterFooter(letterLanguage(letter.language)),
        { pageNumbers: false },
      );
      return {
        buffer,
        filename: `proposition-${a.id.slice(0, 8)}.pdf`,
      };
    } catch (err) {
      this.logger.error(`Offer letter PDF failed: ${String(err)}`);
      throw err;
    }
  }

  /** The candidate's own record of their « J'accepte ». */
  private async confirm(a: Application): Promise<void> {
    const url = statusUrl({ id: a.id, origin: a.origin });
    if (!a.email) return;
    try {
      const business = await this.prisma.business.findUnique({
        where: { profile_id: a.job_offer.employer_id },
        select: { name: true },
      });
      const name = business?.name ?? 'Le recruteur';
      const language = offerLanguage(a.job_offer);
      const subject = externalApplicationSubject.update(name, language);
      await this.mail.sendMail({
        to: a.email,
        subject,
        html: await this.layout.wrap(
          applicationRetainedEmail(
            a.first_name,
            name,
            a.job_offer.title,
            language,
            url,
          ),
          { previewText: subject, product: 'business', language },
        ),
      });
    } catch (err) {
      this.logger.warn(`Offer letter confirmation failed: ${String(err)}`);
    }
  }

  private tell(a: Application, letterId: string, outcome: OfferLetterOutcome) {
    notifyProfile(this.events, {
      recipientId: a.job_offer.employer_id,
      actorId: a.job_offer.employer_id,
      input: {
        type: 'OFFER_LETTER_ANSWERED',
        letterId,
        applicationId: a.id,
        jobOfferId: a.job_offer_id,
        jobTitle: a.job_offer.title,
        workerName: `${a.first_name} ${a.last_name}`.trim(),
        result: outcome,
      },
    });
  }

  private async owned(profileId: string, applicationId: string) {
    const a = await this.prisma.externalApplication.findFirst({
      where: { id: applicationId, job_offer: { employer_id: profileId } },
      select: APPLICATION_SELECT,
    });
    if (!a) throw new NotFoundException('Candidature introuvable.');
    return a;
  }

  private async byToken(token: string) {
    const id = applicationOfStatusToken(token);
    const a = id
      ? await this.prisma.externalApplication.findUnique({
          where: { id },
          select: APPLICATION_SELECT,
        })
      : null;
    if (
      !a ||
      a.origin !== ExternalApplicationOrigin.CAREERS ||
      a.job_offer.deleted_at
    ) {
      throw new NotFoundException('Ce lien n’est plus valable.');
    }
    return a;
  }

  private latest(applicationId: string) {
    return this.prisma.offerLetter.findFirst({
      where: { external_application_id: applicationId },
      orderBy: { created_at: 'desc' },
      select: OFFER_LETTER_SELECT,
    });
  }
}
