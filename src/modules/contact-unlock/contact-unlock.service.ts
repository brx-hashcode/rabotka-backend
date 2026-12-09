import {
  BUSINESS_IDENTITY_SELECT,
  publicEmployerFullName,
} from '../business/public-employer';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  forwardRef,
  Inject,
  Optional,
} from '@nestjs/common';
import {
  ApplicationCancelledBy,
  ApplicationStatus,
  AssignmentStatus,
  BillingStatus,
  ContactRecordOrigin,
  ContactUnlockAttempt,
  ContactUnlockStatus,
  InteractionActor,
  InteractionKind,
  InteractionObject,
  InteractionSource,
  InvoiceReason,
  JobOfferStatus,
  PaymentMethod,
  PaymentRequestStatus,
  PaymentStatus,
  PaymentType,
  Prisma,
  RejectionSource,
  WalletTransactionType,
} from '@prisma/client';
import { isTerminalJobOfferStatus } from '../job-offer/utils/job-offer-status.util';
import { seatsFull, statusForSeats } from '../job-offer/utils/offer-seats';
import { cancellationPatch } from '../application/application.constants';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { isEmployerCoveredAtJobLevel } from './employer-coverage';
import { ContactRecordService } from './contact-record.service';
import {
  isWorkerHardBlocked,
  hardBlockMessage,
} from '../penalty/penalty.utils';
import { SystemConfigService } from '../system-config/system-config.service';
import { WalletService } from '../wallet/wallet.service';
import { InvoiceService } from '../invoice/invoice.service';
import { MatchingService } from '../matching/matching.service';
import { BotNotificationService } from '../bot/services/bot-notification.service';
import { InteractionEventService } from '../recommendation-engine/interaction-event.service';
import { generatePaymentReference } from '../../common/utils/payment-reference';
import { randomUUID } from 'node:crypto';
import { BusinessSubscriptionService } from '../business/subscription/business-subscription.service';

export type ContactDetails = {
  name: string;
  phone: string;
  email: string | null;
};

export type ExpiredConversionEvent = {
  profileId: string;
  amount: number;
};

/** Returned by payUnlock — includes all attempts that transitioned to UNLOCKED */
export type PayUnlockResult = {
  attemptId: string;
  status: ContactUnlockStatus;
  /** Attempts that became UNLOCKED as a side-effect (multi-person job bulk update) */
  newlyUnlocked: string[];
};

/** The three ids an unlock signal needs — far less than a full attempt row. */
type UnlockParties = {
  employer_id: string;
  worker_id: string;
  job_offer_id: string;
};

/** An attempt still waiting on a payment: the only ones a close may claim. */
const PENDING_UNLOCK_STATUSES: ContactUnlockStatus[] = [
  ContactUnlockStatus.PENDING_BOTH,
  ContactUnlockStatus.PENDING_EMPLOYER,
  ContactUnlockStatus.PENDING_WORKER,
];

@Injectable()
export class ContactUnlockService {
  private readonly logger = new Logger(ContactUnlockService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemConfig: SystemConfigService,
    @Inject(forwardRef(() => WalletService))
    private readonly walletService: WalletService,
    private readonly invoiceService: InvoiceService,
    private readonly matchingService: MatchingService,
    @Inject(forwardRef(() => BotNotificationService))
    private readonly botNotification: BotNotificationService,
    private readonly interactionEvents: InteractionEventService,
    private readonly contactRecords: ContactRecordService,
    // Appended and optional: the specs build this service positionally.
    @Optional()
    private readonly subscriptions?: BusinessSubscriptionService,
  ) {}

  /**
   * Gives the employer back what its side of an attempt cost: a business's
   * plan quota unit when the unlock was covered by its subscription, else the
   * fee as wallet credit. Returns the francs refunded (0 for a quota unit).
   */
  private async refundEmployerSide(
    attempt: { id: string; employer_id: string; employer_amount: unknown },
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    if (await this.subscriptions?.releaseUnlock(attempt.id, tx)) return 0;
    const amount = Number(attempt.employer_amount);
    if (amount <= 0) return 0;
    await this.walletService.refundProfileWallet(
      attempt.employer_id,
      amount,
      WalletTransactionType.CONTACT_UNLOCK_CREDIT_CONVERSION,
      'contact_unlock_attempt',
      attempt.id,
      tx,
    );
    return amount;
  }

  private refundWorkerSide(
    attempt: { id: string; worker_id: string; worker_amount: unknown },
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    return this.walletService.refundProfileWallet(
      attempt.worker_id,
      Number(attempt.worker_amount),
      WalletTransactionType.CONTACT_UNLOCK_CREDIT_CONVERSION,
      'contact_unlock_attempt',
      attempt.id,
      tx,
    );
  }

  /**
   * Closes a pending attempt only if it is still exactly as it was read:
   * pending, with the same paid flags. Money moves after this, on the same
   * transaction, and only when it returns true. Without it, the expiry scan
   * and a worker's cancellation both refunded the same payment, and a close
   * racing a payment refunded a contact that was then unlocked (security
   * audit run 2).
   */
  private async claimClosing(
    tx: Prisma.TransactionClient,
    attempt: { id: string; employer_paid: boolean; worker_paid: boolean },
    status: ContactUnlockStatus,
    now: Date,
  ): Promise<boolean> {
    const { count } = await tx.contactUnlockAttempt.updateMany({
      where: {
        id: attempt.id,
        status: { in: PENDING_UNLOCK_STATUSES },
        employer_paid: attempt.employer_paid,
        worker_paid: attempt.worker_paid,
      },
      data: { status, converted_at: now },
    });
    return count === 1;
  }

  /**
   * Which attempts a `payUnlock` actually completed.
   *
   * `newlyUnlocked` covers the side-effect unlocks of a multi-person job, but
   * not the attempt that was paid for directly — that one only shows up in
   * `status`. Getting this wrong means either a missed contact or a duplicate
   * WhatsApp message, so it is derived in one place rather than at each caller.
   */
  unlockedAttemptIds(result: PayUnlockResult): string[] {
    const ids =
      result.status === ContactUnlockStatus.UNLOCKED
        ? [result.attemptId, ...result.newlyUnlocked]
        : result.newlyUnlocked;
    return [...new Set(ids)];
  }

  /**
   * Sends both parties their contact details for every attempt this payment
   * completed.
   *
   * An unlock is only worth anything once the contacts actually arrive, but
   * this service never sent them: the delivery lived solely in the payment
   * request flow, which handles mobile money. Paying the *final* share from
   * wallet credit goes straight to `payUnlock` from the two controllers and
   * skipped it entirely — so the attempt went UNLOCKED in the database, the web
   * app would happily show the contact, and the WhatsApp message both parties
   * were waiting for was never sent.
   *
   * Kept as an explicit call rather than folded into `payUnlock` so the payment
   * flow keeps its deliberate ordering (confirmation, then contacts, then
   * invoice) instead of having contacts jump the queue.
   */
  async dispatchUnlockedContacts(result: PayUnlockResult): Promise<void> {
    for (const id of this.unlockedAttemptIds(result)) {
      await this.botNotification
        .sendContactUnlockedNotification(id)
        .catch((err: unknown) =>
          this.logger.warn(
            `[contact-unlock] contact notification failed for ${id}:`,
            err,
          ),
        );
    }
  }

  private notifyRejectedApplicants(applicationIds: string[]): void {
    for (const appId of applicationIds) {
      this.botNotification
        .sendApplicationRejectedToWorker(appId)
        .catch((err: unknown) =>
          this.logger.warn(
            `[contact-unlock] reject notify failed for ${appId}:`,
            err,
          ),
        );
    }
  }

  private shouldReopenOffer(params: {
    scheduledAt: Date | null;
    currentStatus: JobOfferStatus;
    closedAt: Date | null;
    now: Date;
  }): boolean {
    if (params.closedAt) return false;
    // Null means no closing date, so the offer cannot be in the past — it stays
    // reopenable until something else closes it.
    if (params.scheduledAt !== null && params.scheduledAt <= params.now) {
      return false;
    }
    return (
      params.currentStatus !== JobOfferStatus.IN_PROGRESS &&
      !isTerminalJobOfferStatus(params.currentStatus)
    );
  }

  /** Null quantity: a business offer with no number of posts, never full. */
  private jobOfferStatusFromRemainingAccepted(
    remainingAccepted: number,
    quantity: number | null,
  ): JobOfferStatus {
    return statusForSeats(remainingAccepted, quantity);
  }

  /**
   * Validates attempt state and payer; returns early result when already unlocked.
   */
  private ensurePayUnlockAttemptOrEarlyExit(
    attempt: ContactUnlockAttempt | null,
    attemptId: string,
  ): PayUnlockResult | null {
    if (!attempt) {
      throw new NotFoundException('Tentative de déverrouillage introuvable');
    }
    if (attempt.status === ContactUnlockStatus.UNLOCKED) {
      return {
        attemptId,
        status: ContactUnlockStatus.UNLOCKED,
        newlyUnlocked: [],
      };
    }
    if (
      attempt.status === ContactUnlockStatus.EXPIRED ||
      attempt.status === ContactUnlockStatus.CONVERTED_TO_CREDIT
    ) {
      throw new BadRequestException(
        'Cette tentative de déverrouillage a expiré',
      );
    }
    return null;
  }

  private assertPayUnlockParticipant(
    attempt: ContactUnlockAttempt,
    profileId: string,
  ): { isEmployer: boolean; isWorker: boolean } {
    const isEmployer = attempt.employer_id === profileId;
    const isWorker = attempt.worker_id === profileId;
    if (!isEmployer && !isWorker) {
      throw new ForbiddenException(
        "Vous n'êtes pas autorisé à déverrouiller ce contact",
      );
    }
    return { isEmployer, isWorker };
  }

  private async assertPayUnlockAccountAllowsPayment(
    profileId: string,
  ): Promise<void> {
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { billing_status: true },
    });
    if (profile?.billing_status === BillingStatus.BLOCKED) {
      throw new ForbiddenException(
        'Votre compte est bloqué. Réglez vos pénalités pour continuer.',
      );
    }

    const hardBlockDays = await this.systemConfig.getPenaltyHardBlockDays();
    const hardBlocked = await isWorkerHardBlocked(
      this.prisma,
      profileId,
      hardBlockDays,
    );
    if (hardBlocked) {
      throw new ForbiddenException(
        hardBlockMessage(hardBlockDays, 'débloquer ce contact'),
      );
    }
  }

  private assertPayUnlockPartyNotAlreadyPaid(
    attempt: ContactUnlockAttempt,
    isEmployer: boolean,
    isWorker: boolean,
  ): void {
    if (isEmployer && attempt.employer_paid) {
      throw new BadRequestException(
        'Vous avez déjà payé pour ce déverrouillage',
      );
    }
    if (isWorker && attempt.worker_paid) {
      throw new BadRequestException(
        'Vous avez déjà payé pour ce déverrouillage',
      );
    }
  }

  private async commitStandardPerAttemptPayUnlock(params: {
    attemptId: string;
    attempt: ContactUnlockAttempt;
    isEmployer: boolean;
    isWorker: boolean;
    now: Date;
  }): Promise<PayUnlockResult> {
    const { attemptId, attempt, isEmployer, isWorker, now } = params;
    const updatedData: Record<string, unknown> = isEmployer
      ? { employer_paid: true, employer_paid_at: now }
      : { worker_paid: true, worker_paid_at: now };

    const updatedEmployerPaid = isEmployer ? true : attempt.employer_paid;
    const updatedWorkerPaid = isWorker ? true : attempt.worker_paid;

    let newStatus: ContactUnlockStatus;
    if (updatedEmployerPaid && updatedWorkerPaid) {
      newStatus = ContactUnlockStatus.UNLOCKED;
      updatedData['unlocked_at'] = now;
    } else if (updatedEmployerPaid && !updatedWorkerPaid) {
      newStatus = ContactUnlockStatus.PENDING_WORKER;
    } else {
      newStatus = ContactUnlockStatus.PENDING_EMPLOYER;
    }
    updatedData['status'] = newStatus;

    // Atomic idempotency guard: only update if the party has not already paid.
    // This prevents a double-charge if two concurrent requests both pass the
    // in-memory assertPayUnlockPartyNotAlreadyPaid check.
    // It also holds the attempt to the status and other side it was read
    // with: a close (expiry, cancellation) racing this payment refunded the
    // other side while the contact was then unlocked (security audit run 2).
    const guardCondition = isEmployer
      ? { employer_paid: false, worker_paid: attempt.worker_paid }
      : { worker_paid: false, employer_paid: attempt.employer_paid };
    const guardResult = await this.prisma.contactUnlockAttempt.updateMany({
      where: { id: attemptId, status: attempt.status, ...guardCondition },
      data: updatedData,
    });
    if (guardResult.count === 0) {
      const current = await this.prisma.contactUnlockAttempt.findUnique({
        where: { id: attemptId },
        select: { employer_paid: true, worker_paid: true },
      });
      const alreadyPaid = isEmployer
        ? current?.employer_paid
        : current?.worker_paid;
      throw new BadRequestException(
        alreadyPaid
          ? 'Ce paiement a déjà été enregistré pour cette partie'
          : 'Cette mise en relation a été close entre-temps : ce paiement ne peut plus être enregistré.',
      );
    }
    const updated = await this.prisma.contactUnlockAttempt.findUniqueOrThrow({
      where: { id: attemptId },
    });
    if (newStatus === ContactUnlockStatus.UNLOCKED) {
      await this.markApplicationAcceptedAfterUnlock([updated.application_id]);
      this.recordUnlockSignal(updated);
      // Recorded at UNLOCKED rather than at the payment, for the same reason
      // `recordUnlockSignal` is: an earlier debit can still be rolled back and
      // refunded, and a ledger row for a refunded payment is worse than none.
      await this.recordUnlockedContact(updated);
    }

    return {
      attemptId: updated.id,
      status: updated.status,
      newlyUnlocked:
        newStatus === ContactUnlockStatus.UNLOCKED ? [attemptId] : [],
    };
  }

  /**
   * One ledger row for a mission unlock that has just completed.
   *
   * Only the employer's side is recorded: the ledger answers "what did an
   * employer pay to reach this worker", and the worker's own fee is a separate
   * transaction that does not create a contact.
   */
  private async recordUnlockedContact(attempt: {
    id: string;
    employer_id: string;
    worker_id: string;
    employer_amount: Prisma.Decimal;
    job_offer_id: string;
    application_id: string;
    unlocked_at: Date | null;
  }): Promise<void> {
    await this.contactRecords.record({
      employerId: attempt.employer_id,
      workerId: attempt.worker_id,
      origin: ContactRecordOrigin.MISSION,
      amount: Number(attempt.employer_amount),
      unlockedAt: attempt.unlocked_at ?? new Date(),
      jobOfferId: attempt.job_offer_id,
      applicationId: attempt.application_id,
      contactUnlockAttemptId: attempt.id,
    });
  }

  /**
   * Paying to reach someone is the strongest intent signal in the product, and
   * until now this flow — the application-based unlock used by both the web app
   * and the WhatsApp bot — recorded none of it. Only the recommendation flow
   * (`recommendation-contact.service.ts`) ever emitted CONTACT_PAID, so the
   * interest graph saw one of two purchase paths.
   *
   * Recorded here rather than at the wallet debit in `payUnlock`: that debit can
   * still be rolled back and refunded further down, and a paid event for a
   * refunded transaction is worse than a missing one.
   *
   * Both directions, as `application.service.ts` already does for COMPLETE — the
   * employer learns about this worker, the worker learns about this kind of job.
   */
  /** Batched variant, for the multi-person path where one payment unlocks N. */
  private recordUnlockSignals(attempts: UnlockParties[]): void {
    if (attempts.length === 0) return;
    const rows = attempts.flatMap((a) => [
      {
        actorId: a.employer_id,
        actorType: InteractionActor.EMPLOYER,
        kind: InteractionKind.CONTACT_PAID,
        objectType: InteractionObject.WORKER_PROFILE,
        objectId: a.worker_id,
        counterpartyId: a.job_offer_id,
        source: InteractionSource.SERVER,
        surface: 'contact_unlock',
      },
      {
        actorId: a.worker_id,
        actorType: InteractionActor.WORKER,
        kind: InteractionKind.CONTACT_PAID,
        objectType: InteractionObject.JOB_OFFER,
        objectId: a.job_offer_id,
        counterpartyId: a.employer_id,
        source: InteractionSource.SERVER,
        surface: 'contact_unlock',
      },
    ]);
    void this.interactionEvents.recordMany(rows);
  }

  private recordUnlockSignal(attempt: UnlockParties): void {
    void this.interactionEvents.record({
      actorId: attempt.employer_id,
      actorType: InteractionActor.EMPLOYER,
      kind: InteractionKind.CONTACT_PAID,
      objectType: InteractionObject.WORKER_PROFILE,
      objectId: attempt.worker_id,
      counterpartyId: attempt.job_offer_id,
      source: InteractionSource.SERVER,
      surface: 'contact_unlock',
    });
    void this.interactionEvents.record({
      actorId: attempt.worker_id,
      actorType: InteractionActor.WORKER,
      kind: InteractionKind.CONTACT_PAID,
      objectType: InteractionObject.JOB_OFFER,
      objectId: attempt.job_offer_id,
      counterpartyId: attempt.employer_id,
      source: InteractionSource.SERVER,
      surface: 'contact_unlock',
    });
  }

  /**
   * Creates a ContactUnlockAttempt when an employer accepts a candidate.
   * Idempotent: returns existing attempt if one already exists.
   *
   * For multi-person jobs (quantity > 1): if the employer has already paid at the
   * job level, the new attempt is created with employer_paid = true immediately.
   */
  async initiateUnlock(
    applicationId: string,
    employerId: string,
    tx?: Prisma.TransactionClient,
  ) {
    const db = tx ?? this.prisma;
    const existing = await db.contactUnlockAttempt.findUnique({
      where: { application_id: applicationId },
    });
    if (existing) return existing;

    const app = await db.application.findUnique({
      where: { id: applicationId },
      select: { worker_id: true, job_offer_id: true },
    });
    if (!app) throw new NotFoundException('Candidature introuvable');

    const jobOffer = await db.jobOffer.findUnique({
      where: { id: app.job_offer_id },
      select: {
        quantity: true,
        employer_unlock_paid: true,
        scheduled_at: true,
        deleted_at: true,
        country_code: true,
        employer: { select: { country_code: true } },
      },
    });
    // Archived by the team: no contact is unlocked on it (#858).
    if (!jobOffer || jobOffer.deleted_at) {
      throw new NotFoundException('Offre introuvable');
    }

    // The offer's country sets both sides' fees (the employer's without one).
    const fees = await this.systemConfig.getContactUnlockFees(
      jobOffer.country_code ?? jobOffer.employer.country_code,
    );
    // Hard deadline: 2h before job starts (so both parties can exchange contacts in time).
    // Soft window: expiryHours from SystemConfig (default 48h) from now.
    // Whichever is sooner is used; minimum 2h from now if job is imminent.
    const configWindow = new Date(
      Date.now() + fees.expiryHours * 60 * 60 * 1000,
    );
    const minExpiry = new Date(Date.now() + 2 * 60 * 60 * 1000);
    // With no closing date there is no job start to be two hours ahead of, so
    // only the soft config window applies.
    const twoHBeforeJob =
      jobOffer.scheduled_at === null
        ? null
        : new Date(jobOffer.scheduled_at.getTime() - 2 * 60 * 60 * 1000);
    const preferredExpiry =
      twoHBeforeJob !== null && twoHBeforeJob < configWindow
        ? twoHBeforeJob
        : configWindow;
    const expiresAt = preferredExpiry > minExpiry ? preferredExpiry : minExpiry;

    const now = new Date();
    const coveredAtJobLevel = isEmployerCoveredAtJobLevel(
      jobOffer.quantity,
      jobOffer.employer_unlock_paid,
    );
    // A running plan covers the employer side of its applicants, without
    // spending a contact; without one the fee applies, as for any employer.
    const coveredByPlan =
      !coveredAtJobLevel &&
      ((await this.subscriptions?.hasRunningPlan(employerId, tx)) ?? false);
    const employerAlreadyPaid = coveredAtJobLevel || coveredByPlan;

    return db.contactUnlockAttempt.create({
      data: {
        application_id: applicationId,
        job_offer_id: app.job_offer_id,
        worker_id: app.worker_id,
        employer_id: employerId,
        status: employerAlreadyPaid
          ? ContactUnlockStatus.PENDING_WORKER
          : ContactUnlockStatus.PENDING_BOTH,
        employer_paid: employerAlreadyPaid,
        employer_paid_at: employerAlreadyPaid ? now : null,
        employer_amount: coveredByPlan ? 0 : fees.employerFeeFcfa,
        worker_amount: fees.workerFeeFcfa,
        expires_at: expiresAt,
      },
    });
  }

  /**
   * When an unlock attempt expires without UNLOCKED, the application must not
   * stay WAITING_PAYMENT (slot + assignment are released like a failed unlock).
   */
  private async syncWaitingPaymentApplicationAfterUnlockExpiry(params: {
    applicationId: string;
    jobOfferId: string;
    quantity: number | null;
  }): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const app = await tx.application.findUnique({
        where: { id: params.applicationId },
        select: { status: true },
      });
      if (!app || app.status !== ApplicationStatus.WAITING_PAYMENT) return;

      const offer = await tx.jobOffer.findUnique({
        where: { id: params.jobOfferId },
        select: { status: true, scheduled_at: true, closed_at: true },
      });
      if (!offer) return;

      const now = new Date();
      await tx.application.update({
        where: { id: params.applicationId },
        // SYSTEM: a lapsed payment window is the platform's own timeout, so
        // the worker is not treated as having walked away.
        data: cancellationPatch({
          by: ApplicationCancelledBy.SYSTEM,
          at: now,
          reason:
            'Délai de paiement pour le déverrouillage expiré (aucune coordonnée échangée)',
        }),
      });
      await tx.assignment.updateMany({
        where: { application_id: params.applicationId },
        data: {
          status: AssignmentStatus.CANCELLED_BY_EMPLOYER,
          cancelled_at: now,
        },
      });

      const remainingAccepted = await tx.application.count({
        where: {
          job_offer_id: params.jobOfferId,
          id: { not: params.applicationId },
          status: {
            in: [ApplicationStatus.ACCEPTED, ApplicationStatus.WAITING_PAYMENT],
          },
        },
      });
      const quantity = params.quantity;
      const offerStatus = this.jobOfferStatusFromRemainingAccepted(
        remainingAccepted,
        quantity,
      );
      if (
        this.shouldReopenOffer({
          scheduledAt: offer.scheduled_at,
          currentStatus: offer.status,
          closedAt: offer.closed_at,
          now,
        })
      ) {
        await tx.jobOffer.update({
          where: { id: params.jobOfferId },
          data: { status: offerStatus },
        });
      }
    });
  }

  /**
   * Records a payment/credit deduction for one party of an unlock attempt.
   *
   * For multi-person jobs (quantity > 1) when the employer pays:
   *  - Sets job_offer.employer_unlock_paid = true
   *  - Marks employer_paid = true on ALL existing attempts for that job offer
   *  - Returns the list of attempt IDs that became UNLOCKED as a side-effect
   */
  async payUnlock(
    attemptId: string,
    profileId: string,
    useCredit: boolean,
  ): Promise<PayUnlockResult> {
    const attemptRow = await this.prisma.contactUnlockAttempt.findUnique({
      where: { id: attemptId },
    });
    const earlyExit = this.ensurePayUnlockAttemptOrEarlyExit(
      attemptRow,
      attemptId,
    );
    if (earlyExit) return earlyExit;

    const attempt = attemptRow!;
    const { isEmployer, isWorker } = this.assertPayUnlockParticipant(
      attempt,
      profileId,
    );
    await this.assertPayUnlockAccountAllowsPayment(profileId);
    this.assertPayUnlockPartyNotAlreadyPaid(attempt, isEmployer, isWorker);
    // Nothing is charged for an offer archived since the attempt (#858).
    const offer = await this.prisma.jobOffer.findUnique({
      where: { id: attempt.job_offer_id },
      select: { deleted_at: true },
    });
    if (!offer || offer.deleted_at) {
      throw new NotFoundException('Offre introuvable');
    }

    const amount = isEmployer
      ? Number(attempt.employer_amount)
      : Number(attempt.worker_amount);

    if (useCredit) {
      await this.walletService.debitProfileAndCreditSystem(
        profileId,
        amount,
        WalletTransactionType.CONTACT_UNLOCK_DEBIT,
        WalletTransactionType.CONTACT_UNLOCK_PAYMENT,
        'contact_unlock_attempt',
        attemptId,
      );
      await this.recordWalletUnlockPayment(attemptId, profileId, amount);
    }
    // Cash payment path: payment record creation is handled externally

    const now = new Date();

    // --- Multi-person job: employer pays once for the whole job ---
    if (isEmployer) {
      const jobOffer = await this.prisma.jobOffer.findUnique({
        where: { id: attempt.job_offer_id },
        select: { quantity: true, employer_unlock_paid: true },
      });

      if ((jobOffer?.quantity ?? 1) > 1) {
        try {
          return await this._handleMultiPersonEmployerPay(attempt, now);
        } catch (dbErr) {
          if (useCredit) {
            await this.walletService
              .refundProfileWallet(
                profileId,
                amount,
                WalletTransactionType.CONTACT_UNLOCK_CREDIT_CONVERSION,
                'contact_unlock_attempt',
                attemptId,
              )
              .catch((refundErr) =>
                this.logger.error(
                  `[payUnlock] refund failed for profile ${profileId} attempt ${attemptId}`,
                  refundErr,
                ),
              );
          }
          throw dbErr;
        }
      }
    }

    try {
      return await this.commitStandardPerAttemptPayUnlock({
        attemptId,
        attempt,
        isEmployer,
        isWorker,
        now,
      });
    } catch (dbErr) {
      if (useCredit) {
        await this.walletService
          .refundProfileWallet(
            profileId,
            amount,
            WalletTransactionType.CONTACT_UNLOCK_CREDIT_CONVERSION,
            'contact_unlock_attempt',
            attemptId,
          )
          .catch((refundErr) =>
            this.logger.error(
              `[payUnlock] refund failed for profile ${profileId} attempt ${attemptId}`,
              refundErr,
            ),
          );
      }
      throw dbErr;
    }
  }

  private async recordWalletUnlockPayment(
    attemptId: string,
    profileId: string,
    amount: number,
  ): Promise<void> {
    const paymentReference = generatePaymentReference();
    const token = randomUUID();

    const paymentRequest = await this.prisma.paymentRequest.create({
      data: {
        profile_id: profileId,
        token,
        status: PaymentRequestStatus.APPROVED,
        amount,
        description: 'Déverrouillage de contact (wallet interne)',
        payment_reference: paymentReference,
        contact_unlock_attempt_id: attemptId,
        // DO NOT add `request_type` here.
        //
        // It looks like an oversight and is load-bearing. This row is synthetic
        // — no external money arrived, the unlock was funded from wallet credit
        // the platform itself issued. ReferralService.settleForReferee selects
        // qualifying payments with `request_type IN (CONTACT_UNLOCK,
        // RECOMMENDATION_CONTACT)`, and a NULL never matches an IN, which is
        // what keeps credit-funded unlocks from paying out a parrainage.
        //
        // Setting it would let the referral programme pay real credit for a
        // payment that brought in none — funding itself from its own welcome
        // bonuses. Locked by a test in referral.service.spec.ts.
      },
    });

    await this.prisma.payment.create({
      data: {
        type: PaymentType.CONTACT_UNLOCK,
        profile_id: profileId,
        amount,
        payment_method: PaymentMethod.WALLET,
        transaction_id: paymentReference,
        status: PaymentStatus.COMPLETED,
        paid_at: new Date(),
        description: 'Déverrouillage de contact (wallet interne)',
      },
    });

    await this.invoiceService.create({
      profileId,
      paymentRequestId: paymentRequest.id,
      amount,
      reason: InvoiceReason.CONTACT_UNLOCK,
      relatedEntityType: 'contact_unlock_attempt',
      relatedEntityId: attemptId,
    });
  }

  private async markApplicationAcceptedAfterUnlock(
    applicationIds: string[],
  ): Promise<void> {
    if (applicationIds.length === 0) return;
    const apps = await this.prisma.application.findMany({
      where: { id: { in: applicationIds } },
      select: { worker_id: true, job_offer_id: true },
    });
    await this.prisma.application.updateMany({
      where: {
        id: { in: applicationIds },
        status: 'WAITING_PAYMENT',
      },
      data: { status: ApplicationStatus.ACCEPTED },
    });
    for (const app of apps) {
      this.matchingService
        .indexWorkerProfile(app.worker_id)
        .catch((err) =>
          console.warn(`Failed to re-index worker after unlock:`, err),
        );
    }

    // If accepting these workers just filled an offer, close out the applicants
    // still waiting on it (they can no longer be accepted) and notify them.
    const jobOfferIds = [...new Set(apps.map((a) => a.job_offer_id))];
    for (const jobOfferId of jobOfferIds) {
      const rejectedIds = await this.rejectLeftoversIfOfferFilled(jobOfferId);
      this.notifyRejectedApplicants(rejectedIds);
    }
  }

  /**
   * If `jobOfferId` now has enough ACCEPTED workers to meet its quantity, mark it
   * FILLED and REJECT the still-uncommitted applicants (PENDING / VIEWED /
   * WAITING_PAYMENT). Returns the rejected application ids (empty if not full).
   * Runs in its own transaction so the fill + reject are atomic.
   */
  private async rejectLeftoversIfOfferFilled(
    jobOfferId: string,
  ): Promise<string[]> {
    return this.prisma.$transaction(async (tx) => {
      // Lock the offer before counting. An employer paying for several unlocks
      // at once cascades N calls through here, and without this two of them can
      // both read "full" and both run the fill. `accept()` and
      // `closeOfferIfAllWorkersDone` both take this lock for the same reason.
      await tx.$executeRaw`SELECT id FROM "job_offers" WHERE id = ${jobOfferId}::uuid FOR UPDATE`;

      const offer = await tx.jobOffer.findUnique({
        where: { id: jobOfferId },
        select: { quantity: true, status: true },
      });
      if (!offer) return [];

      const acceptedCount = await tx.application.count({
        where: { job_offer_id: jobOfferId, status: ApplicationStatus.ACCEPTED },
      });
      // No number of posts: never full, nobody refused for it.
      if (!seatsFull(acceptedCount, offer.quantity)) return [];

      if (offer.status !== JobOfferStatus.FILLED) {
        await tx.jobOffer.update({
          where: { id: jobOfferId },
          data: { status: JobOfferStatus.FILLED },
        });
      }

      const leftovers = await tx.application.findMany({
        where: {
          job_offer_id: jobOfferId,
          status: {
            in: [
              ApplicationStatus.PENDING,
              ApplicationStatus.VIEWED,
              ApplicationStatus.WAITING_PAYMENT,
            ],
          },
        },
        select: { id: true },
      });
      if (leftovers.length === 0) return [];
      const ids = leftovers.map((a) => a.id);
      await tx.application.updateMany({
        where: { id: { in: ids } },
        data: {
          status: ApplicationStatus.REJECTED,
          rejected_at: new Date(),
          // Closed out because the offer is no longer open — nobody judged these
          // workers, so this must never read as a negative preference signal.
          rejection_source: RejectionSource.AUTO_FILL,
        },
      });
      return ids;
    });
  }

  /**
   * Handles the employer paying for a multi-person job (quantity > 1).
   * Sets employer_unlock_paid = true on the job offer and marks employer_paid = true
   * on ALL existing attempts for that job, cascading to UNLOCKED where worker already paid.
   */
  private async _handleMultiPersonEmployerPay(
    triggerAttempt: { id: string; job_offer_id: string; worker_paid: boolean },
    now: Date,
  ): Promise<PayUnlockResult> {
    // Mark job-level employer payment
    await this.prisma.jobOffer.update({
      where: { id: triggerAttempt.job_offer_id },
      data: { employer_unlock_paid: true, employer_unlock_paid_at: now },
    });

    // Get all pending attempts for this job where employer hasn't paid yet
    const pendingAttempts = await this.prisma.contactUnlockAttempt.findMany({
      where: {
        job_offer_id: triggerAttempt.job_offer_id,
        employer_paid: false,
        status: {
          in: [
            ContactUnlockStatus.PENDING_BOTH,
            ContactUnlockStatus.PENDING_EMPLOYER,
          ],
        },
      },
    });

    const newlyUnlocked: string[] = [];
    const unlockedApplicationIds: string[] = [];

    // One employer payment can unlock N attempts here, so the signal has to be
    // batched: recording once would lose N-1 unlocks. `recordMany` also skips
    // the per-kind Redis dedupe, which is what a batch wants.
    const unlockedAttempts: UnlockParties[] = [];

    for (const a of pendingAttempts) {
      const willUnlock = a.worker_paid;
      await this.prisma.contactUnlockAttempt.update({
        where: { id: a.id },
        data: {
          employer_paid: true,
          employer_paid_at: now,
          status: willUnlock
            ? ContactUnlockStatus.UNLOCKED
            : ContactUnlockStatus.PENDING_WORKER,
          ...(willUnlock ? { unlocked_at: now } : {}),
        },
      });
      if (willUnlock) {
        newlyUnlocked.push(a.id);
        unlockedApplicationIds.push(a.application_id);
        unlockedAttempts.push(a);
      }
    }

    // Also update PENDING_WORKER attempts for this job that didn't need employer pay
    // (they were already employer_paid=true from initiateUnlock, nothing to do)

    const triggerStatus = triggerAttempt.worker_paid
      ? ContactUnlockStatus.UNLOCKED
      : ContactUnlockStatus.PENDING_WORKER;

    if (
      triggerAttempt.worker_paid &&
      !newlyUnlocked.includes(triggerAttempt.id)
    ) {
      newlyUnlocked.push(triggerAttempt.id);
    }
    if (triggerAttempt.worker_paid) {
      const trigger = await this.prisma.contactUnlockAttempt.findUnique({
        where: { id: triggerAttempt.id },
        select: {
          application_id: true,
          employer_id: true,
          worker_id: true,
          job_offer_id: true,
        },
      });
      if (trigger?.application_id)
        unlockedApplicationIds.push(trigger.application_id);
      // The trigger attempt is a narrow select, so its party ids come from the
      // lookup that is already happening rather than a second round-trip.
      if (trigger) unlockedAttempts.push(trigger);
    }

    await this.markApplicationAcceptedAfterUnlock([
      ...new Set(unlockedApplicationIds),
    ]);
    this.recordUnlockSignals(unlockedAttempts);
    // One employer payment can unlock N attempts here, so the ledger needs N
    // rows — recording once would lose N-1 contacts. Re-read rather than reuse
    // `unlockedAttempts`: the trigger entry is a narrow select without the fee,
    // and a ledger row without its amount is not worth writing.
    //
    // Note the employer paid ONCE for the whole job. Each row carries the
    // per-attempt fee, so revenue has to be summed by `job_offer_id` rather
    // than by row — the model comment says so too, because getting this wrong
    // multiplies a single payment by the number of seats.
    await this.recordUnlockedContactsByIds(newlyUnlocked);

    return {
      attemptId: triggerAttempt.id,
      status: triggerStatus,
      newlyUnlocked,
    };
  }

  /** Ledger rows for a batch of attempts that just reached UNLOCKED. */
  private async recordUnlockedContactsByIds(
    attemptIds: string[],
  ): Promise<void> {
    if (attemptIds.length === 0) return;

    const rows = await this.prisma.contactUnlockAttempt.findMany({
      where: { id: { in: attemptIds } },
    });
    for (const row of rows) {
      await this.recordUnlockedContact(row);
    }
  }

  async rejectPendingAttemptByApplication(
    applicationId: string,
    profileId: string,
  ): Promise<{
    currentPartyMessage: string;
    otherPartyMessage: string;
    otherPhone: string;
  }> {
    const attempt = await this.prisma.contactUnlockAttempt.findUnique({
      where: { application_id: applicationId },
      include: {
        worker: {
          select: { id: true, phone: true, first_name: true, last_name: true },
        },
        employer: {
          select: {
            id: true,
            phone: true,
            first_name: true,
            last_name: true,
            ...BUSINESS_IDENTITY_SELECT,
          },
        },
        job_offer: {
          select: {
            id: true,
            title: true,
            quantity: true,
            employer_unlock_paid: true,
            status: true,
            scheduled_at: true,
          },
        },
      },
    });
    if (!attempt) {
      throw new NotFoundException('Tentative de déverrouillage introuvable');
    }
    const isEmployer = attempt.employer_id === profileId;
    const isWorker = attempt.worker_id === profileId;
    if (!isEmployer && !isWorker) {
      throw new ForbiddenException('Action non autorisée pour cette tentative');
    }
    if (
      attempt.status !== ContactUnlockStatus.PENDING_BOTH &&
      attempt.status !== ContactUnlockStatus.PENDING_EMPLOYER &&
      attempt.status !== ContactUnlockStatus.PENDING_WORKER
    ) {
      throw new BadRequestException(
        'Cette tentative ne peut plus être rejetée',
      );
    }

    const now = new Date();
    const rejectedByLabel = isEmployer ? 'employeur' : 'travailleur';
    const assignmentStatus = isEmployer
      ? AssignmentStatus.CANCELLED_BY_EMPLOYER
      : AssignmentStatus.CANCELLED_BY_WORKER;

    // On a multi-seat offer the employer's one payment covers the whole job, and
    // `employer_paid` is cascaded onto every candidate's attempt. Refunding per
    // attempt would pay back the fee once per candidate for a single payment.
    const employerPaidAtJobLevel = isEmployerCoveredAtJobLevel(
      attempt.job_offer.quantity,
      attempt.job_offer.employer_unlock_paid,
    );

    await this.prisma.$transaction(async (tx) => {
      const claimed = await this.claimClosing(
        tx,
        attempt,
        ContactUnlockStatus.CONVERTED_TO_CREDIT,
        now,
      );
      if (!claimed) {
        throw new BadRequestException(
          'Cette tentative ne peut plus être rejetée',
        );
      }
      if (attempt.employer_paid && !employerPaidAtJobLevel) {
        await this.refundEmployerSide(attempt, tx);
      }
      if (attempt.worker_paid) await this.refundWorkerSide(attempt, tx);

      await tx.application.update({
        where: { id: applicationId },
        data: {
          status: ApplicationStatus.REJECTED,
          cancelled_at: now,
          cancellation_reason: `Déverrouillage rejeté par ${rejectedByLabel}`,
          rejected_at: now,
          // The contact unlock lapsed; this is not a judgement of the worker's
          // suitability, so it stays out of negative preference signals.
          rejection_source: RejectionSource.AUTO_FILL,
        },
      });
      await tx.assignment.updateMany({
        where: { application_id: applicationId },
        data: { status: assignmentStatus, cancelled_at: now },
      });

      const remainingAccepted = await tx.application.count({
        where: {
          job_offer_id: attempt.job_offer_id,
          id: { not: applicationId },
          status: {
            in: [ApplicationStatus.ACCEPTED, 'WAITING_PAYMENT'],
          },
        },
      });
      const quantity = attempt.job_offer.quantity;
      const offerStatus = this.jobOfferStatusFromRemainingAccepted(
        remainingAccepted,
        quantity,
      );
      // Re-read the status inside the transaction. `attempt` was loaded before
      // it opened, and the offer can close in between — an ongoing engagement
      // now closes at the very moment its last slot is paid for, which is the
      // same event that leaves this rejection holding a stale PARTIALLY_FILLED.
      // Acting on that stale value would write ACTIVE over a closed offer and
      // put a fully-staffed post back on the feed with every worker at END.
      const freshOffer = await tx.jobOffer.findUnique({
        where: { id: attempt.job_offer_id },
        select: { status: true, scheduled_at: true, closed_at: true },
      });
      if (
        freshOffer &&
        this.shouldReopenOffer({
          scheduledAt: freshOffer.scheduled_at,
          currentStatus: freshOffer.status,
          closedAt: freshOffer.closed_at,
          now,
        })
      ) {
        await tx.jobOffer.update({
          where: { id: attempt.job_offer_id },
          data: { status: offerStatus },
        });
      }
    });

    const currentName = isEmployer
      ? publicEmployerFullName(attempt.employer)
      : `${attempt.worker.first_name} ${attempt.worker.last_name}`.trim();
    const otherPhone = isEmployer
      ? attempt.worker.phone
      : attempt.employer.phone;

    const refundLines: string[] = [];
    if (attempt.employer_paid || attempt.worker_paid) {
      refundLines.push(
        'Le remboursement du paiement déjà effectué a été reversé immédiatement vers le wallet interne.',
      );
    }

    return {
      currentPartyMessage: [
        '*Demande rejetée.*',
        '',
        `La mise en relation pour "${attempt.job_offer.title}" a été annulée.`,
        ...refundLines,
        '',
        '',
      ].join('\n'),
      otherPartyMessage: [
        '*Demande de paiement annulée*',
        '',
        `${currentName} a rejeté la mise en relation pour "${attempt.job_offer.title}".`,
        ...refundLines,
        '',
        '',
      ].join('\n'),
      otherPhone,
    };
  }

  /**
   * Called when the worker cancels a WAITING_PAYMENT application.
   * Refunds any payments already made and marks the unlock attempt as CONVERTED_TO_CREDIT.
   * Does NOT update the application status (caller already set it to CANCELLED).
   */
  async abortPendingUnlockByApplication(applicationId: string): Promise<void> {
    const attempt = await this.prisma.contactUnlockAttempt.findUnique({
      where: { application_id: applicationId },
      include: {
        job_offer: {
          select: { quantity: true, employer_unlock_paid: true },
        },
      },
    });
    if (!attempt) return;
    if (
      attempt.status !== ContactUnlockStatus.PENDING_BOTH &&
      attempt.status !== ContactUnlockStatus.PENDING_EMPLOYER &&
      attempt.status !== ContactUnlockStatus.PENDING_WORKER
    ) {
      return;
    }
    const now = new Date();
    // See rejectPendingAttemptByApplication: a job-level payment must not be
    // refunded once per candidate.
    const employerPaidAtJobLevel = isEmployerCoveredAtJobLevel(
      attempt.job_offer.quantity,
      attempt.job_offer.employer_unlock_paid,
    );
    await this.prisma.$transaction(async (tx) => {
      // Already closed by the expiry scan or a payment: nothing to give back.
      const claimed = await this.claimClosing(
        tx,
        attempt,
        ContactUnlockStatus.CONVERTED_TO_CREDIT,
        now,
      );
      if (!claimed) return;
      if (attempt.employer_paid && !employerPaidAtJobLevel) {
        await this.refundEmployerSide(attempt, tx);
      }
      if (attempt.worker_paid) await this.refundWorkerSide(attempt, tx);
    });
  }

  /**
   * Returns the contact details of the other party if the attempt is UNLOCKED.
   */
  async getContactsIfUnlocked(
    attemptId: string,
    requestingProfileId: string,
  ): Promise<ContactDetails | null> {
    const attempt = await this.prisma.contactUnlockAttempt.findUnique({
      where: { id: attemptId },
    });
    if (!attempt || attempt.status !== ContactUnlockStatus.UNLOCKED)
      return null;

    const isEmployer = attempt.employer_id === requestingProfileId;
    const isWorker = attempt.worker_id === requestingProfileId;
    if (!isEmployer && !isWorker) return null;

    const otherPartyId = isEmployer ? attempt.worker_id : attempt.employer_id;
    const other = await this.prisma.profile.findUnique({
      where: { id: otherPartyId },
      select: { first_name: true, last_name: true, phone: true, email: true },
    });
    if (!other) return null;

    return {
      name: `${other.first_name} ${other.last_name}`.trim(),
      phone: other.phone,
      email: other.email,
    };
  }

  /**
   * Finds the most recent pending unlock attempt for a given profile (worker or employer).
   */
  async findPendingAttemptForProfile(profileId: string) {
    return await this.prisma.contactUnlockAttempt.findFirst({
      where: {
        OR: [{ worker_id: profileId }, { employer_id: profileId }],
        status: {
          in: [
            ContactUnlockStatus.PENDING_BOTH,
            ContactUnlockStatus.PENDING_EMPLOYER,
            ContactUnlockStatus.PENDING_WORKER,
          ],
        },
      },
      orderBy: { created_at: 'desc' },
    });
  }

  /**
   * Gets an unlock attempt by application ID.
   */
  async getByApplicationId(applicationId: string) {
    return await this.prisma.contactUnlockAttempt.findUnique({
      where: { application_id: applicationId },
    });
  }

  /**
   * Processes expired unlock attempts.
   *
   * Multi-person jobs (quantity > 1): if the employer already paid at job level
   * (employer_unlock_paid = true), the employer is NOT refunded on expiry —
   * their single payment covers all candidates. Only the worker is refunded if they paid.
   *
   * Standard jobs (quantity = 1): original CONVERTED_TO_CREDIT logic applies.
   */
  async processExpiredAttempts(): Promise<ExpiredConversionEvent[]> {
    const expired = await this.prisma.contactUnlockAttempt.findMany({
      where: {
        status: {
          in: [
            ContactUnlockStatus.PENDING_BOTH,
            ContactUnlockStatus.PENDING_EMPLOYER,
            ContactUnlockStatus.PENDING_WORKER,
          ],
        },
        expires_at: { lt: new Date() },
      },
      include: {
        job_offer: { select: { quantity: true, employer_unlock_paid: true } },
      },
    });

    const conversions: ExpiredConversionEvent[] = [];

    for (const attempt of expired) {
      try {
        const now = new Date();

        const isMultiPerson = (attempt.job_offer.quantity ?? 1) > 1;
        const employerPaidAtJobLevel = isEmployerCoveredAtJobLevel(
          attempt.job_offer.quantity,
          attempt.job_offer.employer_unlock_paid,
        );

        // Standard job, both paid: refund both. Worker paid and the employer
        // did not (or paid at job level): the worker. Employer paid per
        // attempt and the worker did not: the employer. Neither: EXPIRED.
        const bothPaid =
          !isMultiPerson && attempt.employer_paid && attempt.worker_paid;
        const refundWorker =
          bothPaid ||
          (attempt.worker_paid &&
            (employerPaidAtJobLevel || !attempt.employer_paid));
        const refundEmployer =
          bothPaid ||
          (!employerPaidAtJobLevel &&
            attempt.employer_paid &&
            !attempt.worker_paid);
        const newStatus: ContactUnlockStatus =
          refundWorker || refundEmployer
            ? ContactUnlockStatus.CONVERTED_TO_CREDIT
            : ContactUnlockStatus.EXPIRED;

        const credited = await this.prisma.$transaction(async (tx) => {
          if (!(await this.claimClosing(tx, attempt, newStatus, now))) {
            return null;
          }
          const out: ExpiredConversionEvent[] = [];
          if (refundEmployer) {
            const amount = await this.refundEmployerSide(attempt, tx);
            // A quota unit given back is not a conversion to credit.
            if (amount > 0) {
              out.push({ profileId: attempt.employer_id, amount });
            }
          }
          if (refundWorker) {
            await this.refundWorkerSide(attempt, tx);
            out.push({
              profileId: attempt.worker_id,
              amount: Number(attempt.worker_amount),
            });
          }
          return out;
        });
        // Closed meanwhile (a cancellation, a payment): it is not ours.
        if (!credited) continue;
        conversions.push(...credited);

        await this.syncWaitingPaymentApplicationAfterUnlockExpiry({
          applicationId: attempt.application_id,
          jobOfferId: attempt.job_offer_id,
          quantity: attempt.job_offer.quantity,
        });

        this.logger.log(
          `Unlock attempt ${attempt.id} expired → status=${newStatus}`,
        );
      } catch (err) {
        this.logger.error(
          `Failed to process expired unlock attempt ${attempt.id}`,
          err,
        );
      }
    }

    return conversions;
  }

  /**
   * Forces expiry of all pending unlock attempts for a specific job offer.
   * Called when a job starts (scheduled_at reached) so WAITING_PAYMENT applications
   * are released immediately rather than waiting for the hourly scheduler.
   */
  async expirePendingAttemptsForJob(
    jobOfferId: string,
  ): Promise<ExpiredConversionEvent[]> {
    await this.prisma.contactUnlockAttempt.updateMany({
      where: {
        job_offer_id: jobOfferId,
        status: {
          in: [
            ContactUnlockStatus.PENDING_BOTH,
            ContactUnlockStatus.PENDING_EMPLOYER,
            ContactUnlockStatus.PENDING_WORKER,
          ],
        },
        expires_at: { gt: new Date() },
      },
      data: { expires_at: new Date() },
    });
    return this.processExpiredAttempts();
  }
}
