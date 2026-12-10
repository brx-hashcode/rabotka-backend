import {
  AdminCacheService,
  ADMIN_LIST_TTL_SECONDS,
} from '../../common/services/cache/admin-cache.service';
import { welcomeCreditFor } from '../system-config/welcome-credits';
import { createHash } from 'node:crypto';
import {
  Injectable,
  BadRequestException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import {
  Prisma,
  WalletOwnerType,
  WalletTransactionType,
  PaymentStatus,
  PaymentType,
  PaymentMethod,
  ProfileType,
} from '@prisma/client';
import { generatePaymentReference } from '../../common/utils/payment-reference';
import { SystemConfigService } from '../system-config/system-config.service';
import { InvoiceService } from '../invoice/invoice.service';
import {
  BillingStatus,
  InvoiceReason,
  PaymentRequestStatus,
} from '@prisma/client';
import { deletedAtFilter } from '../../common/utils/soft-delete.util';
import { randomUUID } from 'crypto';

/**
 * The payment types that are actually Rabotka's revenue.
 *
 * Revenue used to be "every COMPLETED payment", which is only correct while no
 * Payment row exists for money the platform never earned — and one did: job
 * completion recorded the worker's whole wage, so a 45 000 FCFA job read as
 * 45 000 FCFA of platform revenue. Naming the types is what stops a future row
 * doing the same thing silently.
 *
 * WALLET_TOP_UP is deliberately absent. A top-up is a customer deposit, not
 * something earned; it becomes revenue only when it is spent on a fee, which is
 * already counted here as CONTACT_UNLOCK or PENALTY. Counting both would book
 * the same franc twice.
 */
export const REVENUE_PAYMENT_TYPES = [
  PaymentType.CONTACT_UNLOCK,
  PaymentType.PENALTY,
  PaymentType.JOB_POSTING,
  PaymentType.REGISTRATION,
  // « S'entraîner à l'entretien » sessions: earned when bought, by mobile
  // money or from a wallet (whose top-up was not counted).
  PaymentType.INTERVIEW_PRACTICE,
] as const;

export type AdminWalletTransactionItem = {
  id: string;
  walletId: string;
  type: string;
  amount: number;
  referenceType: string | null;
  referenceId: string | null;
  createdAt: string;
};

export type AdminMobileMoneyTransactionItem = AdminWalletTransactionItem & {
  gateway: string | null;
  operator: string | null;
  /** The network, whatever the gateway called it — see `MOBILE_NETWORKS`. */
  network: MobileNetworkKey | null;
  description: string | null;
  /** Who paid, for an inflow from a payment request. */
  payerName: string | null;
  payerProfileId: string | null;
  /** WORKER / EMPLOYER. */
  payerProfileType: string | null;
  /** The number the money came from. */
  payerPhone: string | null;
  /** What it paid for (`PaymentRequestType`). */
  requestType: string | null;
  /** The payment request it settled. */
  paymentRequestId: string | null;
  /** The gateway's reference (pawaPay depositId) and the operator's transaction id. */
  gatewayRef: string | null;
  gatewayTxId: string | null;
  /** The invoice issued for it, when there is one. */
  invoiceId: string | null;
  status: string;
};

/** An amount and how many movements made it. */
export type AmountCount = { amount: number; count: number };

export type AdminMobileMoneyBalanceResult = {
  /** Rabotka's own ledger: what came in through mobile money, minus withdrawals. */
  balance: number;
  transactionCount: number;
  credits: AmountCount;
  withdrawals: AmountCount;
  /** Inflows per network, the same network named once across gateways. */
  networks: Array<{ key: MobileNetworkKey; label: string } & AmountCount>;
  /** Inflows per gateway (PAWAPAY, MTN_MOMO, and retired ones like MONETBIL). */
  gateways: Array<{ key: string } & AmountCount>;
  /** @deprecated Raw operator codes; use `networks`. */
  byOperator: Record<string, number>;
  /** @deprecated Use `gateways`. */
  byGateway: Record<string, number>;
};

/**
 * The mobile-money networks, recognised in the operator codes every gateway
 * has used: Monetbil's `CG_MTNMOBILEMONEY`, pawaPay's `MTN_MOMO_COG`, MTN
 * MoMo's own gateway — all the same MTN wallet for the payer.
 */
export const MOBILE_NETWORKS = [
  { key: 'MTN', label: 'MTN Mobile Money', match: 'MTN' },
  { key: 'AIRTEL', label: 'Airtel Money', match: 'AIRTEL' },
  { key: 'ORANGE', label: 'Orange Money', match: 'ORANGE' },
] as const;

export type MobileNetworkKey =
  (typeof MOBILE_NETWORKS)[number]['key'] | 'OTHER';

/** The network an operator code (or, failing that, a gateway) stands for. */
export function networkOf(
  operator: string | null | undefined,
  gateway?: string | null,
): MobileNetworkKey {
  for (const code of [operator, gateway]) {
    const upper = (code ?? '').toUpperCase();
    const found = MOBILE_NETWORKS.find((n) => upper.includes(n.match));
    if (found) return found.key;
  }
  return 'OTHER';
}

/** `payment_request:GATEWAY:OPERATOR` / `withdrawal:REFERENCE:DESCRIPTION`. */
function parseMobileMoneyRef(ref: string | null): {
  kind: 'payment_request' | 'withdrawal' | 'other';
  gateway: string | null;
  operator: string | null;
  description: string | null;
} {
  const parts = (ref ?? '').split(':');
  if (parts[0] === 'payment_request') {
    return {
      kind: 'payment_request',
      gateway: parts[1] || 'UNKNOWN',
      operator: parts[2] || 'UNKNOWN',
      description: null,
    };
  }
  if (parts[0] === 'withdrawal') {
    return {
      kind: 'withdrawal',
      gateway: parts[1] || null,
      operator: null,
      description: parts.slice(2).join(':') || null,
    };
  }
  return { kind: 'other', gateway: null, operator: null, description: null };
}

export type AdminProfileWallet = {
  balance: number;
  transactions: AdminWalletTransactionItem[];
};

export type AdminPaymentItem = {
  id: string;
  /** Null for a payment made without an account (a practice session). */
  profileId: string | null;
  type: string;
  amount: number;
  paymentMethod: string;
  transactionId: string;
  status: string;
  paidAt: string | null;
  description: string | null;
  profileName: string | null;
  profileEmail: string | null;
  createdAt: string;
};

@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemConfig: SystemConfigService,
    private readonly invoiceService: InvoiceService,
    private readonly cache: AdminCacheService,
  ) {}

  async getOrCreateSystemWallet(): Promise<{
    id: string;
    balance: number;
  }> {
    // Always return the oldest system wallet (canonical singleton).
    // The DB has no unique constraint on owner_type=SYSTEM with null user/profile,
    // so we never INSERT — we just find the first-created one deterministically.
    let wallet = await this.prisma.wallet.findFirst({
      where: {
        owner_type: WalletOwnerType.SYSTEM,
        user_id: null,
        profile_id: null,
      },
      orderBy: { created_at: 'asc' },
    });
    if (!wallet) {
      wallet = await this.prisma.wallet.create({
        data: { owner_type: WalletOwnerType.SYSTEM },
      });
    }
    return { id: wallet.id, balance: Number(wallet.balance) };
  }

  async getOrCreateProfileWallet(
    profileId: string,
  ): Promise<{ id: string; balance: number }> {
    const wallet = await this.prisma.wallet.upsert({
      where: {
        idx_wallet_owner_profile: {
          owner_type: WalletOwnerType.PROFILE,
          profile_id: profileId,
        },
      },
      update: {},
      create: {
        owner_type: WalletOwnerType.PROFILE,
        profile_id: profileId,
        balance: 0,
      },
    });
    return { id: wallet.id, balance: Number(wallet.balance) };
  }

  async getProfileWalletBalance(profileId: string): Promise<number> {
    const w = await this.getOrCreateProfileWallet(profileId);
    return w.balance;
  }

  async getProfileWalletForAdmin(
    profileId: string,
  ): Promise<AdminProfileWallet> {
    const wallet = await this.getOrCreateProfileWallet(profileId);
    const txs = await this.prisma.walletTransaction.findMany({
      where: { wallet_id: wallet.id },
      orderBy: { created_at: 'desc' },
      take: 100,
    });
    return {
      balance: wallet.balance,
      transactions: txs.map((t) => ({
        id: t.id,
        walletId: t.wallet_id,
        type: t.type,
        amount: Number(t.amount),
        referenceType: t.reference_type ?? null,
        referenceId: t.reference_id ?? null,
        createdAt: t.created_at.toISOString(),
      })),
    };
  }

  /**
   * `tx`: the caller's transaction, so a credit commits (or rolls back) with
   * the state change that justifies it, e.g. an unlock attempt claimed as
   * closed. Without it, the credit is its own transaction.
   */
  async creditProfileWallet(
    profileId: string,
    amount: number,
    type: WalletTransactionType,
    referenceType?: string,
    referenceId?: string,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    if (amount <= 0) {
      throw new BadRequestException('Credit amount must be positive');
    }
    const wallet = await this.getOrCreateProfileWallet(profileId);
    const write = async (db: Prisma.TransactionClient) => {
      await db.walletTransaction.create({
        data: {
          wallet_id: wallet.id,
          type,
          amount,
          reference_type: referenceType ?? null,
          reference_id: referenceId ?? null,
        },
      });
      await db.wallet.update({
        where: { id: wallet.id },
        data: { balance: { increment: amount } },
      });
    };
    if (tx) await write(tx);
    else await this.prisma.$transaction(write);
  }

  // Alias for automated refunds (payment failed, unlock aborted, etc.)
  // Use creditProfileWallet only for admin-initiated manual credits.
  async refundProfileWallet(
    profileId: string,
    amount: number,
    type: WalletTransactionType,
    referenceType?: string,
    referenceId?: string,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    return this.creditProfileWallet(
      profileId,
      amount,
      type,
      referenceType,
      referenceId,
      tx,
    );
  }

  async debitProfileWallet(
    profileId: string,
    amount: number,
    type: WalletTransactionType,
    referenceType?: string,
    referenceId?: string,
  ): Promise<void> {
    const wallet = await this.getOrCreateProfileWallet(profileId);
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.wallet.updateMany({
        where: { id: wallet.id, balance: { gte: amount } },
        data: { balance: { decrement: amount } },
      });
      if (updated.count === 0) {
        throw new BadRequestException(
          'Solde insuffisant dans votre portefeuille',
        );
      }
      await tx.walletTransaction.create({
        data: {
          wallet_id: wallet.id,
          type,
          amount,
          reference_type: referenceType ?? null,
          reference_id: referenceId ?? null,
        },
      });
    });
  }

  async debitProfileAndCreditSystem(
    profileId: string,
    amount: number,
    debitType: WalletTransactionType,
    creditType: WalletTransactionType,
    referenceType: string,
    referenceId: string,
  ): Promise<void> {
    const profileWallet = await this.getOrCreateProfileWallet(profileId);
    const systemWallet = await this.getOrCreateSystemWallet();

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.wallet.updateMany({
        where: { id: profileWallet.id, balance: { gte: amount } },
        data: { balance: { decrement: amount } },
      });
      if (updated.count === 0) {
        throw new BadRequestException(
          'Solde insuffisant dans votre portefeuille',
        );
      }
      await tx.walletTransaction.create({
        data: {
          wallet_id: profileWallet.id,
          type: debitType,
          amount,
          reference_type: referenceType,
          reference_id: referenceId,
        },
      });
      await tx.wallet.update({
        where: { id: systemWallet.id },
        data: { balance: { increment: amount } },
      });
      await tx.walletTransaction.create({
        data: {
          wallet_id: systemWallet.id,
          type: creditType,
          amount,
          reference_type: referenceType,
          reference_id: referenceId,
        },
      });
    });
  }

  getWelcomeCreditsConfig() {
    return this.systemConfig.getWelcomeCredits();
  }

  /**
   * The welcome credit, in XAF: the amount set for the profile's country
   * (`fees.welcome_credits_by_country`), once per person and once per phone
   * number ever. A country that is not configured gets nothing, and nothing is
   * claimed, so a later trigger (verification, activation) pays it once the
   * admin has configured the country.
   */
  async grantWelcomeCredit(
    profileId: string,
    profileType: ProfileType,
  ): Promise<number> {
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: {
        whatsapp_activation_bonus_granted: true,
        is_business: true,
        country_code: true,
        person: { select: { phone: true } },
      },
    });
    if (!profile) throw new NotFoundException('Profil introuvable');
    if (profile.whatsapp_activation_bonus_granted) return 0;
    // A business starts with a trial subscription on approval, not a wallet
    // credit — and never before its documents are reviewed. Checked here so
    // every caller (sign-up, approval, activation, bot) is covered at once.
    if (profile.is_business) return 0;

    const amount = welcomeCreditFor(
      await this.systemConfig.getWelcomeCredits(),
      profile.country_code,
      profileType === ProfileType.WORKER ? 'worker' : 'employer',
    );
    if (amount === null) {
      this.logger.warn(
        `No welcome credit for profile=${profileId}: country ${profile.country_code ?? '(none)'} is not configured in fees.welcome_credits_by_country`,
      );
      return 0;
    }
    if (amount <= 0) return 0;

    const wallet = await this.getOrCreateProfileWallet(profileId);

    const credited = await this.prisma.$transaction(async (tx) => {
      // Atomic claim: only proceed if flag is still false at commit time.
      // If two callers race past the early-return above, only one will
      // match this updateMany (the other gets count=0 and bails out).
      const claim = await tx.profile.updateMany({
        where: { id: profileId, whatsapp_activation_bonus_granted: false },
        data: { whatsapp_activation_bonus_granted: true },
      });
      if (claim.count === 0) return false;
      // And once per person (people): a worker who adds an employer account,
      // or the reverse, is welcomed once. The second account's flag is set
      // all the same, so it is never tried again.
      const personClaim = await tx.person.updateMany({
        where: {
          profiles: { some: { id: profileId } },
          welcome_credit_granted_at: null,
        },
        data: { welcome_credit_granted_at: new Date() },
      });
      if (personClaim.count === 0) return false;
      // And once per number, ever: the person row goes with a purge, this
      // record does not, so a number signed up again is not paid again.
      const numberClaim = await tx.welcomeCreditClaim.createMany({
        data: [{ phone_sha256: phoneSha256(profile.person.phone) }],
        skipDuplicates: true,
      });
      if (numberClaim.count === 0) return false;

      await tx.walletTransaction.create({
        data: {
          wallet_id: wallet.id,
          type: WalletTransactionType.WELCOME_CREDIT,
          amount,
          reference_type: 'profile',
          reference_id: profileId,
        },
      });
      await tx.wallet.update({
        where: { id: wallet.id },
        data: { balance: { increment: amount } },
      });
      return true;
    });

    return credited ? amount : 0;
  }

  async payPenaltyFromWallet(
    penaltyId: string,
    profileId: string,
  ): Promise<{ reference: string }> {
    const penalty = await this.prisma.penalty.findUnique({
      where: { id: penaltyId },
    });
    if (penalty?.profile_id !== profileId) {
      throw new NotFoundException('Pénalité introuvable');
    }

    const [profileWallet, systemWallet, fees] = await Promise.all([
      this.getOrCreateProfileWallet(profileId),
      this.getOrCreateSystemWallet(),
      this.systemConfig.getFees(),
    ]);
    const reference = generatePaymentReference();

    await this.prisma.$transaction(async (tx) => {
      // Atomic idempotency guard + balance check: only proceeds if penalty unpaid and balance sufficient
      const [penaltyUpdate, walletUpdate] = await Promise.all([
        tx.penalty.updateMany({
          where: { id: penaltyId, paid_at: null, deleted_at: null },
          data: { paid_at: new Date() },
        }),
        tx.wallet.updateMany({
          where: { id: profileWallet.id, balance: { gte: penalty.amount } },
          data: { balance: { decrement: penalty.amount } },
        }),
      ]);
      if (penaltyUpdate.count === 0) {
        throw new BadRequestException('Cette pénalité a déjà été réglée');
      }
      if (walletUpdate.count === 0) {
        throw new BadRequestException(
          'Solde insuffisant pour régler cette pénalité',
        );
      }
      await tx.walletTransaction.create({
        data: {
          wallet_id: profileWallet.id,
          type: WalletTransactionType.PENALTY_DEBIT,
          amount: penalty.amount,
          reference_type: 'penalty',
          reference_id: penaltyId,
        },
      });
      await tx.wallet.update({
        where: { id: systemWallet.id },
        data: { balance: { increment: penalty.amount } },
      });
      await tx.walletTransaction.create({
        data: {
          wallet_id: systemWallet.id,
          type: WalletTransactionType.CREDIT_PENALTY,
          amount: penalty.amount,
          reference_type: 'penalty',
          reference_id: penaltyId,
        },
      });
      await tx.payment.create({
        data: {
          type: PaymentType.PENALTY,
          profile_id: profileId,
          amount: penalty.amount,
          payment_method: PaymentMethod.WALLET,
          transaction_id: reference,
          status: PaymentStatus.COMPLETED,
          paid_at: new Date(),
          description: `Penalty ${penaltyId} paid via wallet`,
        },
      });
      // Settling the last penalty must lift the block, as paying them all does.
      await this.recomputeBillingStatus(
        tx,
        profileId,
        fees.billingBlockThreshold,
      );
    });

    // Create payment request and invoice outside transaction (non-critical)
    const paymentRequest = await this.prisma.paymentRequest.create({
      data: {
        profile_id: profileId,
        token: randomUUID(),
        status: PaymentRequestStatus.APPROVED,
        amount: penalty.amount,
        description: `Pénalité réglée via wallet`,
        payment_reference: reference,
      },
    });
    await this.invoiceService.create({
      profileId,
      paymentRequestId: paymentRequest.id,
      amount: Number(penalty.amount),
      reason: InvoiceReason.PENALTY,
      relatedEntityType: 'penalty',
      relatedEntityId: penaltyId,
    });

    return { reference };
  }

  /**
   * Mark a penalty paid WITHOUT moving any money — ADMIN ONLY (manual
   * confirmation of a payment made outside the platform).
   *
   * Pentest A2-F05 (#861): this was reachable by the penalty's own profile
   * through PATCH /profile/penalties/:id/pay, so anyone could clear their
   * penalties for free. A profile now pays through `payPenaltyFromWallet`.
   */
  async confirmPenaltyPaymentManually(
    penaltyId: string,
    profileId: string,
    paymentMethod: PaymentMethod,
  ): Promise<{ reference: string }> {
    const penalty = await this.prisma.penalty.findUnique({
      where: { id: penaltyId },
    });
    if (penalty?.profile_id !== profileId) {
      throw new NotFoundException('Pénalité introuvable');
    }
    if (penalty.paid_at) {
      throw new BadRequestException('Cette pénalité a déjà été réglée');
    }

    const systemWallet = await this.getOrCreateSystemWallet();
    const reference = generatePaymentReference();

    await this.prisma.$transaction(async (tx) => {
      await tx.payment.create({
        data: {
          type: PaymentType.PENALTY,
          profile_id: profileId,
          amount: penalty.amount,
          payment_method: paymentMethod,
          transaction_id: reference,
          status: PaymentStatus.COMPLETED,
          paid_at: new Date(),
          description: `Penalty payment for penalty ${penaltyId}`,
        },
      });
      await tx.walletTransaction.create({
        data: {
          wallet_id: systemWallet.id,
          type: WalletTransactionType.CREDIT_PENALTY,
          amount: penalty.amount,
          reference_type: 'penalty',
          reference_id: penaltyId,
        },
      });
      await tx.wallet.update({
        where: { id: systemWallet.id },
        data: { balance: { increment: penalty.amount } },
      });
      // Conditional, inside the transaction: two confirmations racing past
      // the paid_at check above must not both credit the system wallet.
      const settled = await tx.penalty.updateMany({
        where: { id: penaltyId, paid_at: null, deleted_at: null },
        data: { paid_at: new Date() },
      });
      if (settled.count === 0) {
        throw new BadRequestException('Cette pénalité a déjà été réglée');
      }
    });

    const paymentRequest = await this.prisma.paymentRequest.create({
      data: {
        profile_id: profileId,
        token: randomUUID(),
        status: PaymentRequestStatus.APPROVED,
        amount: penalty.amount,
        description: `Pénalité réglée`,
        payment_reference: reference,
      },
    });
    await this.invoiceService.create({
      profileId,
      paymentRequestId: paymentRequest.id,
      amount: Number(penalty.amount),
      reason: InvoiceReason.PENALTY,
      relatedEntityType: 'penalty',
      relatedEntityId: penaltyId,
    });

    return { reference };
  }

  /**
   * Settles ALL of the profile's unpaid penalties by debiting their own wallet
   * and crediting the system wallet, then marks the penalties paid, records the
   * payment + invoice, and recomputes billing status. Mirrors the WhatsApp
   * pay-penalties wallet sub-flow. Throws if there is nothing to pay or the
   * balance is short (checked atomically inside the debit).
   */
  /** CLEAR, BLOCKED or PENDING_PAYMENT, from what is still unpaid. */
  private async recomputeBillingStatus(
    tx: Prisma.TransactionClient,
    profileId: string,
    blockThreshold: number,
  ): Promise<void> {
    const stillUnpaid = await tx.penalty.count({
      where: { profile_id: profileId, paid_at: null, deleted_at: null },
    });
    let billingStatus: BillingStatus;
    if (stillUnpaid === 0) {
      billingStatus = BillingStatus.CLEAR;
    } else if (stillUnpaid >= blockThreshold) {
      billingStatus = BillingStatus.BLOCKED;
    } else {
      billingStatus = BillingStatus.PENDING_PAYMENT;
    }
    await tx.profile.update({
      where: { id: profileId },
      data: { billing_status: billingStatus },
    });
  }

  async payAllPenaltiesWithWallet(
    profileId: string,
  ): Promise<{ paidCount: number; totalAmount: number; reference: string }> {
    const unpaid = await this.prisma.penalty.findMany({
      where: { profile_id: profileId, paid_at: null, deleted_at: null },
      select: { id: true, amount: true },
    });
    if (unpaid.length === 0) {
      throw new BadRequestException('Aucune pénalité impayée');
    }
    const totalAmount = unpaid.reduce((sum, p) => sum + Number(p.amount), 0);
    const reference = generatePaymentReference();
    const now = new Date();

    // Atomic debit + system credit; throws BadRequestException on a short balance
    // before any penalty is marked paid.
    await this.debitProfileAndCreditSystem(
      profileId,
      totalAmount,
      WalletTransactionType.PENALTY_DEBIT,
      WalletTransactionType.CREDIT_PENALTY,
      'penalty_batch',
      profileId,
    );

    const fees = await this.systemConfig.getFees();
    await this.prisma.$transaction(async (tx) => {
      await tx.penalty.updateMany({
        where: { id: { in: unpaid.map((p) => p.id) } },
        data: { paid_at: now },
      });
      await tx.payment.create({
        data: {
          type: PaymentType.PENALTY,
          profile_id: profileId,
          amount: totalAmount,
          payment_method: PaymentMethod.WALLET,
          transaction_id: reference,
          status: PaymentStatus.COMPLETED,
          paid_at: now,
          description: `Paiement de ${unpaid.length} pénalité(s) via portefeuille`,
        },
      });
      await this.recomputeBillingStatus(
        tx,
        profileId,
        fees.billingBlockThreshold,
      );
    });

    const paymentRequest = await this.prisma.paymentRequest.create({
      data: {
        profile_id: profileId,
        token: randomUUID(),
        status: PaymentRequestStatus.APPROVED,
        amount: totalAmount,
        description: 'Pénalités réglées (portefeuille)',
        payment_reference: reference,
      },
    });
    await this.invoiceService.create({
      profileId,
      paymentRequestId: paymentRequest.id,
      amount: totalAmount,
      reason: InvoiceReason.PENALTY,
      relatedEntityType: 'penalty_batch',
      relatedEntityId: unpaid[0].id,
    });

    return { paidCount: unpaid.length, totalAmount, reference };
  }

  async recordRegistrationPayment(
    profileId: string,
    amount: number,
  ): Promise<void> {
    const wallet = await this.getOrCreateSystemWallet();
    const transactionId = generatePaymentReference();
    await this.prisma.$transaction([
      this.prisma.payment.create({
        data: {
          type: PaymentType.REGISTRATION,
          profile_id: profileId,
          amount,
          payment_method: PaymentMethod.OTHER,
          transaction_id: transactionId,
          status: PaymentStatus.COMPLETED,
          paid_at: new Date(),
          description: `Account registration payment for profile ${profileId}`,
        },
      }),
      this.prisma.walletTransaction.create({
        data: {
          wallet_id: wallet.id,
          type: WalletTransactionType.CREDIT_REGISTRATION,
          amount,
          reference_type: 'profile',
          reference_id: profileId,
        },
      }),
      this.prisma.wallet.update({
        where: { id: wallet.id },
        data: { balance: { increment: amount } },
      }),
    ]);
  }

  async recordJobPostingPayment(
    jobOfferId: string,
    employerId: string,
    amount: number,
  ): Promise<void> {
    const wallet = await this.getOrCreateSystemWallet();
    const transactionId = generatePaymentReference();
    await this.prisma.$transaction([
      this.prisma.payment.create({
        data: {
          type: PaymentType.JOB_POSTING,
          profile_id: employerId,
          amount,
          payment_method: PaymentMethod.OTHER,
          transaction_id: transactionId,
          status: PaymentStatus.COMPLETED,
          paid_at: new Date(),
          description: `Job posting fee for job offer ${jobOfferId}`,
        },
      }),
      this.prisma.walletTransaction.create({
        data: {
          wallet_id: wallet.id,
          type: WalletTransactionType.CREDIT_JOB_POSTING,
          amount,
          reference_type: 'job_offer',
          reference_id: jobOfferId,
        },
      }),
      this.prisma.wallet.update({
        where: { id: wallet.id },
        data: { balance: { increment: amount } },
      }),
    ]);
  }

  /**
   * Revenue figures for the Finance cards, optionally narrowed to payments
   * created inside a window. `balance` is the system wallet's live balance and
   * ignores the window.
   *
   * `walletTopUps` sits beside the revenue rather than in it (see
   * REVENUE_PAYMENT_TYPES): it is there so the cards say what they leave out,
   * not so anything adds it in. `contactUnlockByMethod` splits the unlock
   * revenue the same way — WALLET is the top-up (or credit) being spent.
   */
  async getSystemRevenue(
    params: { created_from?: string; created_to?: string } = {},
  ): Promise<{
    totalRevenue: number;
    balance: number;
    /** Completed revenue payments — the ones `totalRevenue` sums. */
    completedCount: number;
    /** Completed payments of every type, top-ups included, like the two below. */
    completedPaymentsCount: number;
    pendingCount: number;
    failedCount: number;
    revenueByType: { penalty: number; contactUnlock: number };
    contactUnlockByMethod: {
      mobileMoney: number;
      wallet: number;
      other: number;
    };
    walletTopUps: { amount: number; count: number };
    businessSubscriptions: { amount: number; count: number };
    interviewPractice: { amount: number; count: number };
  }> {
    const systemWallet = await this.getOrCreateSystemWallet();

    const window: Prisma.PaymentWhereInput =
      params.created_from || params.created_to
        ? {
            created_at: {
              ...(params.created_from
                ? { gte: new Date(params.created_from) }
                : {}),
              ...(params.created_to
                ? { lte: new Date(params.created_to + 'T23:59:59.999Z') }
                : {}),
            },
          }
        : {};

    const [completedAgg, pendingCount, failedCount, completedGroups] =
      await Promise.all([
        this.prisma.payment.aggregate({
          where: {
            status: PaymentStatus.COMPLETED,
            type: { in: [...REVENUE_PAYMENT_TYPES] },
            ...window,
          },
          _sum: { amount: true },
          _count: true,
        }),
        this.prisma.payment.count({
          where: { status: PaymentStatus.PENDING, ...window },
        }),
        this.prisma.payment.count({
          where: { status: PaymentStatus.FAILED, ...window },
        }),
        this.prisma.payment.groupBy({
          by: ['type', 'payment_method'],
          where: { status: PaymentStatus.COMPLETED, ...window },
          _sum: { amount: true },
          _count: { _all: true },
        }),
      ]);

    let completedPaymentsCount = 0;
    let penalty = 0;
    const contactUnlockByMethod = { mobileMoney: 0, wallet: 0, other: 0 };
    const walletTopUps = { amount: 0, count: 0 };
    const businessSubscriptions = { amount: 0, count: 0 };
    const interviewPractice = { amount: 0, count: 0 };
    for (const group of completedGroups) {
      const amount = Number(group._sum.amount ?? 0);
      completedPaymentsCount += group._count._all;
      if (group.type === PaymentType.PENALTY) {
        penalty += amount;
      } else if (group.type === PaymentType.WALLET_TOP_UP) {
        walletTopUps.amount += amount;
        walletTopUps.count += group._count._all;
      } else if (group.type === PaymentType.BUSINESS_SUBSCRIPTION) {
        businessSubscriptions.amount += amount;
        businessSubscriptions.count += group._count._all;
      } else if (group.type === PaymentType.INTERVIEW_PRACTICE) {
        interviewPractice.amount += amount;
        interviewPractice.count += group._count._all;
      } else if (group.type === PaymentType.CONTACT_UNLOCK) {
        if (group.payment_method === PaymentMethod.MOBILE_MONEY) {
          contactUnlockByMethod.mobileMoney += amount;
        } else if (group.payment_method === PaymentMethod.WALLET) {
          contactUnlockByMethod.wallet += amount;
        } else {
          contactUnlockByMethod.other += amount;
        }
      }
    }

    return {
      totalRevenue: Number(completedAgg._sum.amount ?? 0),
      balance: Number(systemWallet.balance),
      completedCount: completedAgg._count,
      completedPaymentsCount,
      pendingCount,
      failedCount,
      revenueByType: {
        penalty,
        contactUnlock:
          contactUnlockByMethod.mobileMoney +
          contactUnlockByMethod.wallet +
          contactUnlockByMethod.other,
      },
      contactUnlockByMethod,
      walletTopUps,
      businessSubscriptions,
      interviewPractice,
    };
  }

  /**
   * Revenue aggregated by calendar month for January–December of `year`
   * (missing months still returned with revenue 0).
   */
  async getMonthlyRevenueForCalendarYear(
    year: number,
  ): Promise<{ month: string; revenue: number }[]> {
    const y = Math.min(2100, Math.max(2000, Math.floor(year)));
    const revenueTypes = [...REVENUE_PAYMENT_TYPES] as string[];

    const rows = await this.prisma.$queryRaw<
      { month: Date; revenue: bigint }[]
    >`
      SELECT
        d.month::date AS month,
        COALESCE(SUM(p.amount), 0)::bigint AS revenue
      FROM generate_series(
        DATE_TRUNC('month', make_date(${y}, 1, 1)),
        DATE_TRUNC('month', make_date(${y}, 12, 1)),
        '1 month'::interval
      ) AS d(month)
      LEFT JOIN "payments" p
        ON DATE_TRUNC('month', p.paid_at) = d.month
        AND p.status = 'COMPLETED'
        -- Same definition as REVENUE_PAYMENT_TYPES above: money the platform
        -- earned, not money that merely passed through or never existed.
        AND p.type::text = ANY(${revenueTypes})
      GROUP BY d.month
      ORDER BY d.month ASC
    `;

    return rows.map((row) => ({
      month: new Date(row.month).toISOString().slice(0, 7),
      revenue: Number(row.revenue),
    }));
  }

  /**
   * Last `months` calendar months ending at the current month (e.g. months=6 in
   * April → Nov … Apr), for rolling dashboards like the revenue radar.
   */
  async getMonthlyRevenueRollingMonths(
    months: number,
  ): Promise<{ month: string; revenue: number }[]> {
    const clampedMonths = Math.min(Math.max(1, months), 24);
    const span = clampedMonths - 1;
    const revenueTypes = [...REVENUE_PAYMENT_TYPES] as string[];

    const rows = await this.prisma.$queryRaw<
      { month: Date; revenue: bigint }[]
    >`
      SELECT
        d.month::date AS month,
        COALESCE(SUM(p.amount), 0)::bigint AS revenue
      FROM generate_series(
        DATE_TRUNC('month', NOW() - (${span} * INTERVAL '1 month')),
        DATE_TRUNC('month', NOW()),
        INTERVAL '1 month'
      ) AS d(month)
      LEFT JOIN "payments" p
        ON DATE_TRUNC('month', p.paid_at) = d.month
        AND p.status = 'COMPLETED'
        -- Same definition as REVENUE_PAYMENT_TYPES above: money the platform
        -- earned, not money that merely passed through or never existed.
        AND p.type::text = ANY(${revenueTypes})
      GROUP BY d.month
      ORDER BY d.month ASC
    `;

    return rows.map((row) => ({
      month: new Date(row.month).toISOString().slice(0, 7),
      revenue: Number(row.revenue),
    }));
  }

  async listTransactionsForAdmin(params: {
    page: number;
    limit: number;
    q?: string;
    type?: string[];
    created_from?: string;
    created_to?: string;
    deleted?: boolean;
  }): Promise<{
    data: AdminWalletTransactionItem[];
    total: number;
    page: number;
    limit: number;
  }> {
    return this.cache.wrap(
      this.cache.listKey('wallet-transactions', params),
      ADMIN_LIST_TTL_SECONDS,
      () => this.loadListTransactionsForAdmin(params),
    );
  }

  private async loadListTransactionsForAdmin(params: {
    page: number;
    limit: number;
    q?: string;
    type?: string[];
    created_from?: string;
    created_to?: string;
    deleted?: boolean;
  }): Promise<{
    data: AdminWalletTransactionItem[];
    total: number;
    page: number;
    limit: number;
  }> {
    const { page, limit } = params;
    const systemWallet = await this.getOrCreateSystemWallet();

    // Scope: system-wallet transactions (platform revenue/movements) PLUS user
    // wallet top-ups — the top-up money is booked on the user's own wallet, but
    // admins expect to see it in this table. Profile debits stay internal.
    // Archived (soft-deleted) rows are excluded. Built with AND so the optional
    // search/type/date filters compose without clobbering the scope OR.
    const and: Prisma.WalletTransactionWhereInput[] = [
      {
        OR: [
          { wallet_id: systemWallet.id },
          { type: WalletTransactionType.TOP_UP_CREDIT },
        ],
      },
    ];

    if (params.q) {
      and.push({
        OR: [
          { reference_type: { contains: params.q, mode: 'insensitive' } },
          {
            wallet: {
              profile: {
                OR: [
                  { first_name: { contains: params.q, mode: 'insensitive' } },
                  { last_name: { contains: params.q, mode: 'insensitive' } },
                  { email: { contains: params.q, mode: 'insensitive' } },
                  { phone: { contains: params.q, mode: 'insensitive' } },
                ],
              },
            },
          },
        ],
      });
    }
    if (params.type?.length) {
      and.push({ type: { in: params.type as WalletTransactionType[] } });
    }
    if (params.created_from || params.created_to) {
      and.push({
        created_at: {
          ...(params.created_from
            ? { gte: new Date(params.created_from) }
            : {}),
          ...(params.created_to
            ? { lte: new Date(params.created_to + 'T23:59:59.999Z') }
            : {}),
        },
      });
    }

    const where: Prisma.WalletTransactionWhereInput = {
      deleted_at: deletedAtFilter(params.deleted),
      AND: and,
    };

    const [rows, total] = await Promise.all([
      this.prisma.walletTransaction.findMany({
        where,
        select: {
          id: true,
          wallet_id: true,
          type: true,
          amount: true,
          reference_type: true,
          reference_id: true,
          created_at: true,
        },
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.walletTransaction.count({ where }),
    ]);

    return {
      data: rows.map((r) => ({
        id: r.id,
        walletId: r.wallet_id,
        type: r.type,
        amount: Number(r.amount),
        referenceType: r.reference_type ?? null,
        referenceId: r.reference_id ?? null,
        createdAt: r.created_at.toISOString(),
      })),
      total,
      page,
      limit,
    };
  }

  /** Archive many wallet transactions at once (admin bulk delete). Returns the count archived. */
  async bulkSoftDeleteTransactions(ids: string[]): Promise<{ count: number }> {
    if (ids.length === 0) return { count: 0 };
    const { count } = await this.prisma.walletTransaction.updateMany({
      where: { id: { in: ids }, deleted_at: null },
      data: { deleted_at: new Date() },
    });
    await this.cache.invalidate('wallet-transactions');
    return { count };
  }

  async getOrCreateMobileMoneyWallet(): Promise<{
    id: string;
    balance: number;
  }> {
    let wallet = await this.prisma.wallet.findFirst({
      where: {
        owner_type: WalletOwnerType.MOBILE_MONEY,
        user_id: null,
        profile_id: null,
      },
      orderBy: { created_at: 'asc' },
    });
    if (!wallet) {
      wallet = await this.prisma.wallet.create({
        data: { owner_type: WalletOwnerType.MOBILE_MONEY },
      });
    }
    return { id: wallet.id, balance: Number(wallet.balance) };
  }

  /**
   * The mobile-money ledger, summed in the database: one row per distinct
   * reference (a handful), never one per transaction.
   */
  async getMobileMoneyBalance(): Promise<AdminMobileMoneyBalanceResult> {
    const wallet = await this.getOrCreateMobileMoneyWallet();

    const [creditGroups, withdrawals, transactionCount] = await Promise.all([
      this.prisma.walletTransaction.groupBy({
        by: ['reference_type'],
        where: {
          wallet_id: wallet.id,
          type: WalletTransactionType.MOBILE_MONEY_CREDIT,
        },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      this.prisma.walletTransaction.aggregate({
        where: {
          wallet_id: wallet.id,
          type: WalletTransactionType.MOBILE_MONEY_WITHDRAWAL,
        },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      this.prisma.walletTransaction.count({ where: { wallet_id: wallet.id } }),
    ]);

    const credits: AmountCount = { amount: 0, count: 0 };
    const networks = new Map<MobileNetworkKey, AmountCount>();
    const gateways = new Map<string, AmountCount>();
    const byOperator: Record<string, number> = {};
    const add = <K>(
      map: Map<K, AmountCount>,
      key: K,
      amount: number,
      count: number,
    ) => {
      const cur = map.get(key) ?? { amount: 0, count: 0 };
      map.set(key, { amount: cur.amount + amount, count: cur.count + count });
    };

    for (const group of creditGroups) {
      const amount = Number(group._sum.amount ?? 0);
      const count = group._count._all;
      const ref = parseMobileMoneyRef(group.reference_type);
      credits.amount += amount;
      credits.count += count;
      add(networks, networkOf(ref.operator, ref.gateway), amount, count);
      add(gateways, ref.gateway ?? 'UNKNOWN', amount, count);
      const op = ref.operator ?? 'UNKNOWN';
      byOperator[op] = (byOperator[op] ?? 0) + amount;
    }

    const networkList = [
      ...MOBILE_NETWORKS,
      { key: 'OTHER' as const, label: 'Autre' },
    ]
      .filter((n) => networks.has(n.key))
      .map((n) => ({ key: n.key, label: n.label, ...networks.get(n.key)! }));
    const gatewayList = [...gateways.entries()]
      .map(([key, v]) => ({ key, ...v }))
      .sort((a, b) => b.amount - a.amount);

    return {
      balance: Number(wallet.balance),
      transactionCount,
      credits,
      withdrawals: {
        amount: Number(withdrawals._sum.amount ?? 0),
        count: withdrawals._count._all,
      },
      networks: networkList,
      gateways: gatewayList,
      byOperator,
      byGateway: Object.fromEntries(gatewayList.map((g) => [g.key, g.amount])),
    };
  }

  async listMobileMoneyTransactionsForAdmin(params: {
    page: number;
    limit: number;
    operator?: string;
    gateway?: string;
    network?: MobileNetworkKey;
    /** Payer name or phone. */
    q?: string;
    type?: string;
    created_from?: string;
    created_to?: string;
  }): Promise<{
    data: AdminMobileMoneyTransactionItem[];
    total: number;
    page: number;
    limit: number;
  }> {
    const { page, limit } = params;
    const wallet = await this.getOrCreateMobileMoneyWallet();
    const where: Record<string, unknown> = { wallet_id: wallet.id };

    if (params.type) {
      where.type = params.type as WalletTransactionType;
    }
    // Every reference filter applies; they used to replace each other.
    const refFilters: Prisma.WalletTransactionWhereInput[] = [];
    if (params.operator) {
      refFilters.push({ reference_type: { contains: params.operator } });
    }
    if (params.gateway) {
      refFilters.push({ reference_type: { contains: `:${params.gateway}:` } });
    }
    if (params.network && params.network !== 'OTHER') {
      const match = MOBILE_NETWORKS.find(
        (n) => n.key === params.network,
      )!.match;
      refFilters.push({
        reference_type: { contains: match, mode: Prisma.QueryMode.insensitive },
      });
    }
    const q = params.q?.trim();
    if (q) {
      // Payers whose name or phone matches, then the requests they paid.
      const words = q.split(/\s+/).slice(0, 4);
      const requests = await this.prisma.paymentRequest.findMany({
        where: {
          profile: {
            AND: words.map((w) => ({
              OR: [
                {
                  first_name: {
                    contains: w,
                    mode: Prisma.QueryMode.insensitive,
                  },
                },
                {
                  last_name: {
                    contains: w,
                    mode: Prisma.QueryMode.insensitive,
                  },
                },
                { phone: { contains: w } },
              ],
            })),
          },
        },
        select: { id: true },
        take: 500,
      });
      refFilters.push({ reference_id: { in: requests.map((r) => r.id) } });
    }
    if (refFilters.length > 0) where.AND = refFilters;
    if (params.created_from || params.created_to) {
      where.created_at = {
        ...(params.created_from ? { gte: new Date(params.created_from) } : {}),
        ...(params.created_to
          ? { lte: new Date(params.created_to + 'T23:59:59.999Z') }
          : {}),
      };
    }

    const [rows, total] = await Promise.all([
      this.prisma.walletTransaction.findMany({
        where,
        select: {
          id: true,
          wallet_id: true,
          type: true,
          amount: true,
          reference_type: true,
          reference_id: true,
          created_at: true,
        },
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.walletTransaction.count({ where }),
    ]);

    // What each inflow paid for, and who paid it — one query for the page.
    const requestIds = rows
      .filter(
        (r) =>
          r.reference_id && r.reference_type?.startsWith('payment_request:'),
      )
      .map((r) => r.reference_id!);
    const requests = requestIds.length
      ? await this.prisma.paymentRequest.findMany({
          where: { id: { in: requestIds } },
          select: {
            id: true,
            description: true,
            request_type: true,
            phone: true,
            gateway_payment_ref: true,
            gateway_tx_id: true,
            invoice: { select: { id: true } },
            profile: {
              select: {
                id: true,
                first_name: true,
                last_name: true,
                profile_type: true,
              },
            },
          },
        })
      : [];
    const requestById = new Map(requests.map((r) => [r.id, r]));

    // Withdrawals sent as gateway payouts: their recipient and references.
    const payoutIds = rows
      .filter(
        (r) =>
          r.reference_id &&
          r.type === WalletTransactionType.MOBILE_MONEY_WITHDRAWAL,
      )
      .map((r) => r.reference_id!);
    const payouts = payoutIds.length
      ? await this.prisma.mobileMoneyPayout.findMany({
          where: { id: { in: payoutIds } },
          select: {
            id: true,
            phone: true,
            operator: true,
            gateway_ref: true,
            gateway_tx_id: true,
          },
        })
      : [];
    const payoutById = new Map(payouts.map((p) => [p.id, p]));

    return {
      data: rows.map((r) => {
        const ref = parseMobileMoneyRef(r.reference_type);
        const request = r.reference_id
          ? requestById.get(r.reference_id)
          : undefined;
        const payout = r.reference_id
          ? payoutById.get(r.reference_id)
          : undefined;
        const payerName = request?.profile
          ? `${request.profile.first_name} ${request.profile.last_name}`.trim()
          : null;
        return {
          id: r.id,
          walletId: r.wallet_id,
          type: r.type,
          amount: Number(r.amount),
          referenceType: r.reference_type ?? null,
          referenceId: r.reference_id ?? null,
          createdAt: r.created_at.toISOString(),
          gateway: ref.gateway,
          operator: ref.operator ?? payout?.operator ?? null,
          network:
            ref.kind === 'payment_request'
              ? networkOf(ref.operator, ref.gateway)
              : payout
                ? networkOf(payout.operator)
                : null,
          description: ref.description ?? request?.description ?? null,
          payerName,
          payerProfileId: request?.profile?.id ?? null,
          payerProfileType: request?.profile?.profile_type ?? null,
          // For a payout: the number the money was sent to.
          payerPhone: request?.phone ?? payout?.phone ?? null,
          requestType: request?.request_type ?? null,
          paymentRequestId: request?.id ?? null,
          gatewayRef:
            request?.gateway_payment_ref ?? payout?.gateway_ref ?? null,
          gatewayTxId: request?.gateway_tx_id ?? payout?.gateway_tx_id ?? null,
          invoiceId: request?.invoice?.id ?? null,
          status: 'COMPLETED',
        };
      }),
      total,
      page,
      limit,
    };
  }

  async recordMobileMoneyWithdrawal(
    amount: number,
    description?: string,
    reference?: string,
  ): Promise<{ walletId: string; newBalance: number; transactionId: string }> {
    const wallet = await this.getOrCreateMobileMoneyWallet();

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.wallet.updateMany({
        where: { id: wallet.id, balance: { gte: amount } },
        data: { balance: { decrement: amount } },
      });
      if (updated.count === 0) {
        throw new BadRequestException(
          'Solde insuffisant dans le portefeuille Mobile Money',
        );
      }
      // encode gateway (reference) and description into reference_type
      const refType = ['withdrawal', reference ?? '', description ?? ''].join(
        ':',
      );
      const txRecord = await tx.walletTransaction.create({
        data: {
          wallet_id: wallet.id,
          type: WalletTransactionType.MOBILE_MONEY_WITHDRAWAL,
          amount,
          reference_type: refType,
          reference_id: null,
        },
      });
      const refreshed = await tx.wallet.findUnique({
        where: { id: wallet.id },
        select: { balance: true },
      });
      return {
        walletId: wallet.id,
        newBalance: Number(refreshed!.balance),
        transactionId: txRecord.id,
      };
    });
  }

  async listPaymentsForAdmin(params: {
    page: number;
    limit: number;
    q?: string;
    type?: string[];
    status?: string[];
    method?: string[];
    created_from?: string;
    created_to?: string;
  }): Promise<{
    data: AdminPaymentItem[];
    total: number;
    page: number;
    limit: number;
  }> {
    const { page, limit } = params;
    const where: Record<string, unknown> = {};

    if (params.q) {
      const orClauses: unknown[] = [
        { transaction_id: { contains: params.q, mode: 'insensitive' } },
        { description: { contains: params.q, mode: 'insensitive' } },
        {
          profile: {
            OR: [
              { first_name: { contains: params.q, mode: 'insensitive' } },
              { last_name: { contains: params.q, mode: 'insensitive' } },
              { email: { contains: params.q, mode: 'insensitive' } },
            ],
          },
        },
      ];

      // Support searching by invoice reference (RBT-YYYY-XXXXXXXX)
      const invoiceRefMatch = params.q
        .trim()
        .toUpperCase()
        .match(/^RBT-\d{4}-([0-9A-F]{8})$/);
      if (invoiceRefMatch) {
        const shortHex = invoiceRefMatch[1].toLowerCase();
        const matchingInvoices = await this.prisma.$queryRaw<
          { id: string; payment_request_id: string }[]
        >`SELECT id, payment_request_id FROM invoices WHERE id::text LIKE ${shortHex + '%'}`;
        const filtered = matchingInvoices.filter(
          (inv) =>
            inv.id.replaceAll('-', '').slice(0, 8).toLowerCase() === shortHex,
        );
        if (filtered.length > 0) {
          const paymentRequestIds = filtered.map(
            (inv) => inv.payment_request_id,
          );
          const paymentRequests = await this.prisma.paymentRequest.findMany({
            where: { id: { in: paymentRequestIds } },
            select: { profile_id: true, amount: true },
          });
          for (const pr of paymentRequests) {
            orClauses.push({
              AND: [
                { profile_id: pr.profile_id },
                { amount: pr.amount },
                { status: 'COMPLETED' },
              ],
            });
          }
        }
      }

      where.OR = orClauses;
    }
    if (params.type?.length) {
      where.type = { in: params.type as PaymentType[] };
    }
    if (params.status?.length) {
      where.status = { in: params.status as PaymentStatus[] };
    }
    if (params.method?.length) {
      // The column is `payment_method`; the filter is called `method` because
      // that is the column's label in the table this filters.
      where.payment_method = { in: params.method as PaymentMethod[] };
    }
    if (params.created_from || params.created_to) {
      where.created_at = {
        ...(params.created_from ? { gte: new Date(params.created_from) } : {}),
        ...(params.created_to
          ? { lte: new Date(params.created_to + 'T23:59:59.999Z') }
          : {}),
      };
    }

    const [rows, total] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        select: {
          id: true,
          profile_id: true,
          type: true,
          amount: true,
          payment_method: true,
          transaction_id: true,
          status: true,
          paid_at: true,
          description: true,
          created_at: true,
          profile: {
            select: { first_name: true, last_name: true, email: true },
          },
        },
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.payment.count({ where }),
    ]);

    return {
      data: rows.map((r) => ({
        id: r.id,
        profileId: r.profile_id,
        type: r.type,
        amount: Number(r.amount),
        paymentMethod: r.payment_method,
        transactionId: r.transaction_id,
        status: r.status,
        paidAt: r.paid_at ? r.paid_at.toISOString() : null,
        description: r.description ?? null,
        profileName: r.profile
          ? `${r.profile.first_name} ${r.profile.last_name}`.trim()
          : null,
        profileEmail: r.profile?.email ?? null,
        createdAt: r.created_at.toISOString(),
      })),
      total,
      page,
      limit,
    };
  }
}

/** The key a number's welcome credit is recorded under (see the migration). */
export function phoneSha256(phone: string): string {
  return createHash('sha256').update(phone, 'utf8').digest('hex');
}
