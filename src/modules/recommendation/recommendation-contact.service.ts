import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  ContactRecordOrigin,
  InteractionActor,
  InteractionKind,
  InteractionObject,
  InteractionSource,
  InvoiceReason,
  PaymentMethod,
  PaymentRequestType,
  PaymentStatus,
  PaymentType,
  WalletTransactionType,
} from '@prisma/client';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { ContactRecordService } from '../contact-unlock/contact-record.service';
import { WalletService } from '../wallet/wallet.service';
import { SystemConfigService } from '../system-config/system-config.service';
import { InvoiceService } from '../invoice/invoice.service';
import { BotNotificationService } from '../bot/services/bot-notification.service';
import { PaymentRequestService } from '../payment-request/payment-request.service';
import { WhatsAppService } from '../whatsapp/whatsapp.service';
import { notifyProfile } from '../profile-notification/profile-notification.events';
import { personName } from '../profile-notification/notification-catalog';
import { WhatsAppFeedbackService } from '../whatsapp/feedback/whatsapp-feedback.service';
import { generatePaymentReference } from '../../common/utils/payment-reference';
import { InteractionEventService } from '../recommendation-engine/interaction-event.service';
import { assertAccountActive } from '../../common/exceptions/account-not-active.exception';
import { contactableWorker } from './contactable-worker';
import { samePerson } from '../person/person';
import {
  type CountryRequest,
  OTHER_COUNTRY_UNLOCK_MESSAGE,
  inCountryScope,
  resolveCountryScope,
  viewerCountry,
} from '../../common/queries/country-scope';

/**
 * EMPLOYER pays to unlock a RECOMMENDED worker's contact. Stateless / single-sided
 * (no ContactUnlockAttempt): the employer pays the recommendation fee and the
 * worker's contact is delivered over WhatsApp. Mirrors the bot's
 * recommended-profiles wallet + mobile-money paths.
 */
@Injectable()
export class RecommendationContactService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly systemConfig: SystemConfigService,
    private readonly invoice: InvoiceService,
    private readonly botNotification: BotNotificationService,
    private readonly paymentRequest: PaymentRequestService,
    private readonly interactionEvents: InteractionEventService,
    private readonly contactRecords: ContactRecordService,
    @Inject(forwardRef(() => WhatsAppService))
    private readonly whatsApp: WhatsAppService,
    @Inject(forwardRef(() => WhatsAppFeedbackService))
    private readonly feedback: WhatsAppFeedbackService,
    // Appended and optional: the specs construct this service positionally.
    @Optional() private readonly events?: EventEmitter2,
  ) {}

  async payWithWallet(
    employerId: string,
    workerId: string,
    countries: CountryRequest = {},
  ): Promise<{ ok: true }> {
    const { countryCode } = await this.assertEmployerActive(employerId);
    const worker = await this.getActiveWorker(workerId, employerId, countries);
    // The employer pays it: their country's fee (contact-fees.ts).
    const fee =
      await this.systemConfig.getRecommendationContactFee(countryCode);
    const workerName = `${worker.first_name} ${worker.last_name}`.trim();

    const profileWallet =
      await this.wallet.getOrCreateProfileWallet(employerId);
    if (Number(profileWallet.balance) < fee) {
      throw new BadRequestException(
        'Solde insuffisant dans votre portefeuille',
      );
    }
    const systemWallet = await this.wallet.getOrCreateSystemWallet();
    const txRef = generatePaymentReference();

    let paymentId: string | undefined;
    await this.prisma.$transaction(async (tx) => {
      await tx.walletTransaction.create({
        data: {
          wallet_id: profileWallet.id,
          type: WalletTransactionType.CONTACT_UNLOCK_DEBIT,
          amount: fee,
          reference_type: 'recommendation_contact',
          reference_id: workerId,
        },
      });
      await tx.wallet.update({
        where: { id: profileWallet.id },
        data: { balance: { decrement: fee } },
      });
      await tx.walletTransaction.create({
        data: {
          wallet_id: systemWallet.id,
          type: WalletTransactionType.CONTACT_UNLOCK_PAYMENT,
          amount: fee,
          reference_type: 'recommendation_contact',
          reference_id: workerId,
        },
      });
      await tx.wallet.update({
        where: { id: systemWallet.id },
        data: { balance: { increment: fee } },
      });
      const payment = await tx.payment.create({
        data: {
          type: PaymentType.CONTACT_UNLOCK,
          profile_id: employerId,
          amount: fee,
          payment_method: PaymentMethod.WALLET,
          transaction_id: txRef,
          status: PaymentStatus.COMPLETED,
          paid_at: new Date(),
          description: `Contact recommandé — ${workerName} [worker:${workerId}]`,
        },
      });
      paymentId = payment.id;
    });

    if (paymentId) {
      void this.invoice
        .create({
          profileId: employerId,
          paymentId,
          amount: fee,
          reason: InvoiceReason.CONTACT_UNLOCK,
          relatedEntityType: 'worker',
          relatedEntityId: workerId,
        })
        .catch(() => undefined);
    }

    notifyProfile(this.events, {
      recipientId: employerId,
      actorId: workerId,
      input: {
        type: 'CONTACT_UNLOCKED',
        recipientRole: 'EMPLOYER',
        applicationId: null,
        counterpartName: personName(
          worker.first_name,
          worker.last_name,
          'le travailleur',
        ),
        jobTitle: null,
      },
    });

    // Deliver the worker's contact to the employer over WhatsApp.
    const employer = await this.prisma.profile.findUnique({
      where: { id: employerId },
      select: { phone: true },
    });
    if (employer?.phone) {
      void this.botNotification
        .sendContactUnlockedRecommendation({
          phone: employer.phone,
          employerId,
          worker: {
            name: workerName,
            phone: worker.phone ?? null,
            email: worker.email ?? null,
          },
        })
        .catch(() => undefined);
    }

    // Paying real money to reach a worker is the strongest preference signal an
    // employer can give. This path is otherwise stateless — no
    // ContactUnlockAttempt row — so without this the intent lives only in a
    // wallet transaction's reference_id.
    void this.interactionEvents.record({
      actorId: employerId,
      actorType: InteractionActor.EMPLOYER,
      kind: InteractionKind.CONTACT_PAID,
      objectType: InteractionObject.WORKER_PROFILE,
      objectId: workerId,
      source: InteractionSource.SERVER,
      surface: 'recommendation_contact',
      metadata: { fee },
    });

    // The ledger row this path never had. Until now a direct unlock left only a
    // wallet transaction whose `reference_id` is a bare worker uuid, so admin
    // could not see that this employer had paid to reach this worker at all.
    //
    // Awaited, unlike the signal above: this is the record of a payment, not a
    // ranking hint, and it is cheap. It still cannot fail the unlock — the
    // service swallows its own errors.
    await this.contactRecords.record({
      employerId,
      workerId,
      origin: ContactRecordOrigin.DIRECT,
      amount: fee,
      unlockedAt: new Date(),
      paymentId,
    });

    return { ok: true };
  }

  async createMobilePaymentUrl(
    employerId: string,
    workerId: string,
    countries: CountryRequest = {},
  ): Promise<{ token: string }> {
    const { countryCode } = await this.assertEmployerActive(employerId);
    const worker = await this.getActiveWorker(workerId, employerId, countries);
    // The employer pays it: their country's fee (contact-fees.ts).
    const fee =
      await this.systemConfig.getRecommendationContactFee(countryCode);
    const workerName = `${worker.first_name} ${worker.last_name}`.trim();

    const url = await this.paymentRequest.createPaymentUrl(
      employerId,
      fee,
      `Contact recommandé — ${workerName}`,
      PaymentRequestType.RECOMMENDATION_CONTACT,
      { recommendationWorkerId: workerId },
    );
    const token = url.split('/pay/')[1] ?? '';
    return { token };
  }

  /**
   * The PAYING side must be in good standing too.
   *
   * `getActiveWorker` below has always checked the worker being unlocked; the
   * employer doing the unlocking was never checked at all, so a suspended
   * employer could keep spending wallet credit for as long as their session
   * lasted. `ActiveProfileGuard` now covers the HTTP route, and this repeats it
   * here for the same reason `job-offer.service` and `application.service`
   * repeat their KYC check: the guard and the service must not be able to
   * disagree, and a mobile-money payment can settle long after the request that
   * started it.
   */
  private async assertEmployerActive(
    employerId: string,
  ): Promise<{ countryCode: string | null }> {
    const employer = await this.prisma.profile.findUnique({
      where: { id: employerId },
      select: {
        status: true,
        suspension_reason: true,
        deleted_at: true,
        country_code: true,
      },
    });
    // An archived employer is gone, whatever its status says.
    if (!employer || employer.deleted_at) {
      throw new NotFoundException('Employeur introuvable');
    }
    assertAccountActive(employer.status, employer.suspension_reason);
    return { countryCode: employer.country_code ?? null };
  }

  /**
   * The worker being unlocked: live, verified, not the employer's own other
   * account — and in the employer's country, unless the employer explicitly
   * searched the worker's country (`countries` / `allCountries`, the same
   * filter the search took).
   */
  private async getActiveWorker(
    workerId: string,
    employerId: string,
    countries: CountryRequest,
  ) {
    const worker = await this.prisma.profile.findFirst({
      where: {
        id: workerId,
        ...(await contactableWorker(this.systemConfig)),
        // Never their own worker account (one number, both accounts).
        NOT: samePerson(employerId),
      },
      select: {
        first_name: true,
        last_name: true,
        phone: true,
        email: true,
        country_code: true,
      },
    });
    if (!worker) {
      throw new NotFoundException("Ce profil n'est plus actif ou vérifié.");
    }
    const scope = resolveCountryScope(
      await viewerCountry(this.prisma, employerId),
      countries,
    );
    if (!inCountryScope(scope, worker.country_code)) {
      throw new ForbiddenException(OTHER_COUNTRY_UNLOCK_MESSAGE);
    }
    return worker;
  }
}
