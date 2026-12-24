import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  Logger,
  type OnModuleInit,
  Optional,
} from '@nestjs/common';
import {
  Prisma,
  PartnerWalletEntryKind,
  PaymentRequestStatus,
  PaymentRequestType,
  type OAuthApp,
  type PartnerService,
} from '@prisma/client';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { DomainEventBus } from '../../common/events/domain/domain-event-bus.service';
import type { DomainEvent } from '../../common/events/domain/domain-event.catalog';
import { SystemConfigService } from '../system-config/system-config.service';
import {
  PARTNER_PRICE_MAX,
  PARTNER_SERVICE_SLUGS,
  PARTNER_SERVICES,
  readPartnerPriceOverrides,
} from '../system-config/partner-prices';

/** The columns pricing and charging read. Any `OAuthAppRow` fits. */
export type WalletApp = Pick<OAuthApp, 'id' | 'is_sandbox' | 'prices'>;

type Tx = Prisma.TransactionClient;

/** The wallet cannot pay for the call. Each caller turns it into its own wire error. */
export class InsufficientBalanceError extends Error {
  constructor(
    readonly service: PartnerService,
    readonly price: number,
  ) {
    super(`Insufficient balance for ${service} (${price} FCFA)`);
    this.name = 'InsufficientBalanceError';
  }
}

export type PartnerPriceView = Record<
  string,
  { global: number; override: number | null; effective: number }
>;

export type PartnerWalletEntryView = {
  id: string;
  kind: PartnerWalletEntryKind;
  service: string | null;
  amount: number;
  balanceAfter: number;
  note: string | null;
  referenceType: string | null;
  referenceId: string | null;
  createdBy: string | null;
  createdAt: Date;
};

export type PartnerWalletView = {
  appId: string;
  isSandbox: boolean;
  balance: number;
  currency: 'XAF';
  /** Charges minus refunds over the last 30 days, as a positive amount. */
  spent30d: number;
  prices: PartnerPriceView;
  entries: {
    data: PartnerWalletEntryView[];
    total: number;
    page: number;
    limit: number;
  };
};

const SPENT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * A partner app's prepaid wallet: prices, charges, refunds and admin credits.
 *
 * `OAuthApp.balance` is the guarded total and `PartnerWalletEntry` the ledger
 * behind it. A debit is ONE conditional update (`balance >= price`), so two
 * concurrent calls can never spend the same franc twice and the balance never
 * goes negative (a CHECK constraint backs that up). Every movement carries a
 * unique `idempotency_key`: the same sign-in, check or reveal is charged once,
 * and a refund happens once.
 *
 * Amounts are whole FCFA. Apps only display what this service returns.
 */
@Injectable()
export class PartnerWalletService implements OnModuleInit {
  private readonly logger = new Logger(PartnerWalletService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: SystemConfigService,
    // API process only: the worker does not load DomainEventsModule, and has
    // no payment to settle.
    @Optional() private readonly domainEvents?: DomainEventBus,
  ) {}

  onModuleInit(): void {
    this.domainEvents?.subscribe({
      consumer: 'partner-wallet',
      events: ['payment.approved'],
      handle: (event) => this.onPaymentApproved(event),
    });
  }

  // ---------------------------------------------------------------------------
  // Top-ups paid by mobile money
  // ---------------------------------------------------------------------------

  /** A paid partner top-up link: its amount goes to the app's wallet, once. */
  async onPaymentApproved(
    event: DomainEvent<'payment.approved'>,
  ): Promise<void> {
    const { paymentRequestId, requestType } = event.payload;
    if (requestType !== PaymentRequestType.PARTNER_WALLET_TOP_UP) return;
    await this.creditPaidTopUp(paymentRequestId);
  }

  /**
   * Credits a paid PARTNER_WALLET_TOP_UP request to its app. False when there
   * is nothing to do: not such a request, not paid, or already credited (the
   * event is delivered at least once).
   */
  async creditPaidTopUp(paymentRequestId: string): Promise<boolean> {
    const request = await this.prisma.paymentRequest.findUnique({
      where: { id: paymentRequestId },
      select: {
        id: true,
        status: true,
        amount: true,
        request_type: true,
        oauth_app_id: true,
      },
    });
    if (
      !request ||
      request.request_type !== PaymentRequestType.PARTNER_WALLET_TOP_UP ||
      request.status !== PaymentRequestStatus.APPROVED ||
      !request.oauth_app_id ||
      request.amount === null
    ) {
      this.logger.warn(
        `Payment request ${paymentRequestId} is not a paid partner top-up`,
      );
      return false;
    }
    const appId = request.oauth_app_id;
    const amount = request.amount;
    try {
      // One transaction: a replay fails on the unique key and rolls the
      // increment back with it.
      await this.prisma.$transaction(async (tx) => {
        await tx.oAuthApp.update({
          where: { id: appId },
          data: { balance: { increment: amount } },
        });
        const { balance } = await tx.oAuthApp.findUniqueOrThrow({
          where: { id: appId },
          select: { balance: true },
        });
        await tx.partnerWalletEntry.create({
          data: {
            app_id: appId,
            kind: PartnerWalletEntryKind.TOP_UP,
            amount,
            balance_after: balance,
            idempotency_key: `topup:${request.id}`,
            reference_type: 'payment_request',
            reference_id: request.id,
            note: 'Paiement mobile money',
          },
        });
      });
    } catch (err) {
      if (isUniqueViolation(err)) return false;
      throw err;
    }
    this.logger.log(
      `Partner wallet ${appId}: TOP_UP ${amount.toString()} paid by payment request ${request.id}`,
    );
    return true;
  }

  // ---------------------------------------------------------------------------
  // Prices
  // ---------------------------------------------------------------------------

  /** What this app pays per service: 0 for a sandbox app, else override, else global. */
  async prices(app: WalletApp): Promise<Record<PartnerService, number>> {
    const global = await this.config.getPartnerPrices();
    if (app.is_sandbox) {
      return Object.fromEntries(PARTNER_SERVICES.map((s) => [s, 0])) as Record<
        PartnerService,
        number
      >;
    }
    const overrides = readPartnerPriceOverrides(app.prices);
    return Object.fromEntries(
      PARTNER_SERVICES.map((s) => [s, overrides[s] ?? global[s]]),
    ) as Record<PartnerService, number>;
  }

  async priceFor(app: WalletApp, service: PartnerService): Promise<number> {
    return (await this.prices(app))[service];
  }

  /** Global, override and effective price per service, keyed by slug. */
  async priceView(app: WalletApp): Promise<PartnerPriceView> {
    const [global, effective] = await Promise.all([
      this.config.getPartnerPrices(),
      this.prices(app),
    ]);
    const overrides = readPartnerPriceOverrides(app.prices);
    return Object.fromEntries(
      PARTNER_SERVICES.map((s) => [
        PARTNER_SERVICE_SLUGS[s],
        {
          global: global[s],
          override: overrides[s] ?? null,
          effective: effective[s],
        },
      ]),
    );
  }

  /**
   * Whether the wallet can pay for one more call right now. A courtesy check
   * before work the person would otherwise do for nothing (typing an OTP for
   * a sign-in that cannot be paid); the charge itself is still conditional.
   */
  async canAfford(app: WalletApp, service: PartnerService): Promise<boolean> {
    const price = await this.priceFor(app, service);
    if (price <= 0) return true;
    const row = await this.prisma.oAuthApp.findUnique({
      where: { id: app.id },
      select: { balance: true },
    });
    return !!row && row.balance.gte(price);
  }

  // ---------------------------------------------------------------------------
  // Charges and refunds
  // ---------------------------------------------------------------------------

  /**
   * Charges one call inside the caller's transaction, so the call and its
   * charge commit or roll back together. Returns the amount charged (0 when
   * the service is free). Throws `InsufficientBalanceError` — which rolls the
   * caller's work back with it.
   *
   * The key must be new for this transaction (e.g. built from a row the same
   * transaction just created): a duplicate key aborts the transaction. Use
   * `charge` when the same call may be retried.
   */
  async chargeIn(
    tx: Tx,
    app: WalletApp,
    service: PartnerService,
    idempotencyKey: string,
    reference?: { type: string; id: string },
  ): Promise<number> {
    const price = await this.priceFor(app, service);
    if (price <= 0) return 0;

    const moved = await tx.oAuthApp.updateMany({
      where: { id: app.id, balance: { gte: price } },
      data: { balance: { decrement: price } },
    });
    if (moved.count === 0) throw new InsufficientBalanceError(service, price);

    // Our update holds the row lock until commit: this is our balance.
    const { balance } = await tx.oAuthApp.findUniqueOrThrow({
      where: { id: app.id },
      select: { balance: true },
    });
    await tx.partnerWalletEntry.create({
      data: {
        app_id: app.id,
        kind: PartnerWalletEntryKind.CHARGE,
        service,
        amount: -price,
        balance_after: balance,
        idempotency_key: idempotencyKey,
        reference_type: reference?.type ?? null,
        reference_id: reference?.id ?? null,
      },
    });
    return price;
  }

  /**
   * Charges one call in its own transaction. A key already charged is not
   * charged again (returns 0): retries of the same call are free.
   */
  async charge(
    app: WalletApp,
    service: PartnerService,
    idempotencyKey: string,
    reference?: { type: string; id: string },
  ): Promise<number> {
    const done = await this.prisma.partnerWalletEntry.findUnique({
      where: { idempotency_key: idempotencyKey },
      select: { id: true },
    });
    if (done) return 0;
    try {
      return await this.prisma.$transaction((tx) =>
        this.chargeIn(tx, app, service, idempotencyKey, reference),
      );
    } catch (err) {
      // Two concurrent retries: the loser's transaction rolled back whole.
      if (isUniqueViolation(err)) return 0;
      throw err;
    }
  }

  /**
   * Gives a charge back, once. False when there is nothing to refund: the call
   * was free, or it was already refunded.
   */
  async refund(chargeKey: string, note?: string): Promise<boolean> {
    const charge = await this.prisma.partnerWalletEntry.findUnique({
      where: { idempotency_key: chargeKey },
    });
    if (!charge || charge.kind !== PartnerWalletEntryKind.CHARGE) return false;
    const amount = charge.amount.negated();
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.oAuthApp.update({
          where: { id: charge.app_id },
          data: { balance: { increment: amount } },
        });
        const { balance } = await tx.oAuthApp.findUniqueOrThrow({
          where: { id: charge.app_id },
          select: { balance: true },
        });
        await tx.partnerWalletEntry.create({
          data: {
            app_id: charge.app_id,
            kind: PartnerWalletEntryKind.REFUND,
            service: charge.service,
            amount,
            balance_after: balance,
            idempotency_key: `refund:${chargeKey}`,
            reference_type: charge.reference_type,
            reference_id: charge.reference_id,
            note: note ?? null,
          },
        });
      });
      return true;
    } catch (err) {
      if (isUniqueViolation(err)) return false;
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // Admin
  // ---------------------------------------------------------------------------

  /**
   * An admin's manual movement: a TOP_UP (money the partner paid off-platform,
   * positive) or an ADJUSTMENT (a signed correction, with a note). A negative
   * adjustment may not take the balance below zero.
   */
  async credit(
    appId: string,
    input: { amount: number; kind: PartnerWalletEntryKind; note?: string },
    adminId: string,
  ): Promise<void> {
    const { amount, kind } = input;
    const note = input.note?.trim() || null;
    if (
      kind !== PartnerWalletEntryKind.TOP_UP &&
      kind !== PartnerWalletEntryKind.ADJUSTMENT
    ) {
      throw new BadRequestException('Type de mouvement invalide');
    }
    if (!Number.isInteger(amount) || amount === 0) {
      throw new BadRequestException('Indiquez un montant entier non nul');
    }
    if (Math.abs(amount) > PARTNER_PRICE_MAX * 100) {
      throw new BadRequestException('Montant trop élevé');
    }
    if (kind === PartnerWalletEntryKind.TOP_UP && amount < 0) {
      throw new BadRequestException(
        'Un crédit est positif : utilisez un ajustement pour retirer',
      );
    }
    if (kind === PartnerWalletEntryKind.ADJUSTMENT && !note) {
      throw new BadRequestException('Un ajustement doit avoir une note');
    }

    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.oAuthApp.updateMany({
        where:
          amount < 0 ? { id: appId, balance: { gte: -amount } } : { id: appId },
        data: { balance: { increment: amount } },
      });
      if (moved.count === 0) {
        throw new BadRequestException(
          amount < 0
            ? 'Le solde ne peut pas devenir négatif'
            : 'Application introuvable',
        );
      }
      const { balance } = await tx.oAuthApp.findUniqueOrThrow({
        where: { id: appId },
        select: { balance: true },
      });
      await tx.partnerWalletEntry.create({
        data: {
          app_id: appId,
          kind,
          amount,
          balance_after: balance,
          idempotency_key: `admin:${randomUUID()}`,
          note,
          created_by: adminId,
        },
      });
    });
    this.logger.log(`Partner wallet ${appId}: ${kind} ${amount} by ${adminId}`);
  }

  /** Charges minus refunds since `since`, as a positive amount. */
  async spentSince(appId: string, since: Date): Promise<number> {
    const sum = await this.prisma.partnerWalletEntry.aggregate({
      where: {
        app_id: appId,
        created_at: { gte: since },
        kind: {
          in: [PartnerWalletEntryKind.CHARGE, PartnerWalletEntryKind.REFUND],
        },
      },
      _sum: { amount: true },
    });
    return -Number(sum._sum.amount ?? 0);
  }

  /** Everything the admin's wallet panel shows. */
  async view(app: WalletApp, page = 1, limit = 20): Promise<PartnerWalletView> {
    const take = Math.min(Math.max(limit, 1), 100);
    const skip = (Math.max(page, 1) - 1) * take;
    const [row, prices, spent30d, total, entries] = await Promise.all([
      this.prisma.oAuthApp.findUniqueOrThrow({
        where: { id: app.id },
        select: { balance: true },
      }),
      this.priceView(app),
      this.spentSince(app.id, new Date(Date.now() - SPENT_WINDOW_MS)),
      this.prisma.partnerWalletEntry.count({ where: { app_id: app.id } }),
      this.prisma.partnerWalletEntry.findMany({
        where: { app_id: app.id },
        orderBy: { created_at: 'desc' },
        skip,
        take,
        include: { creator: { select: { first_name: true, last_name: true } } },
      }),
    ]);
    return {
      appId: app.id,
      isSandbox: app.is_sandbox,
      balance: Number(row.balance),
      currency: 'XAF',
      spent30d,
      prices,
      entries: {
        data: entries.map((e) => ({
          id: e.id,
          kind: e.kind,
          service: e.service ? PARTNER_SERVICE_SLUGS[e.service] : null,
          amount: Number(e.amount),
          balanceAfter: Number(e.balance_after),
          note: e.note,
          referenceType: e.reference_type,
          referenceId: e.reference_id,
          createdBy: e.creator
            ? `${e.creator.first_name} ${e.creator.last_name}`
            : null,
          createdAt: e.created_at,
        })),
        total,
        page: Math.max(page, 1),
        limit: take,
      },
    };
  }

  /** What a partner reads about its own wallet: balance and its prices. */
  async partnerView(app: WalletApp): Promise<{
    balance: number;
    currency: 'XAF';
    prices: Record<string, number>;
  }> {
    const [row, prices] = await Promise.all([
      this.prisma.oAuthApp.findUniqueOrThrow({
        where: { id: app.id },
        select: { balance: true },
      }),
      this.prices(app),
    ]);
    return {
      balance: Number(row.balance),
      currency: 'XAF',
      prices: Object.fromEntries(
        PARTNER_SERVICES.map((s) => [PARTNER_SERVICE_SLUGS[s], prices[s]]),
      ),
    };
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
  );
}
