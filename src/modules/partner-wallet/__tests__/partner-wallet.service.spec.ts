import { BadRequestException } from '@nestjs/common';
import {
  Prisma,
  PartnerService,
  PartnerWalletEntryKind,
  PaymentRequestStatus,
  PaymentRequestType,
} from '@prisma/client';
import type { PrismaService } from '../../../common/services/prisma/prisma.service';
import type { SystemConfigService } from '../../system-config/system-config.service';
import {
  InsufficientBalanceError,
  PartnerWalletService,
} from '../partner-wallet.service';

type Entry = {
  id: string;
  app_id: string;
  kind: PartnerWalletEntryKind;
  service: PartnerService | null;
  amount: Prisma.Decimal;
  balance_after: Prisma.Decimal;
  idempotency_key: string;
  reference_type: string | null;
  reference_id: string | null;
  note: string | null;
  created_by: string | null;
  created_at: Date;
};

/**
 * An in-memory Postgres stand-in with the two properties the wallet relies
 * on: `updateMany` applies its `balance >= x` condition atomically, and a
 * transaction that throws leaves nothing behind (including the unique
 * violation on `idempotency_key`).
 */
function fakeDb(initialBalance: number) {
  const state = {
    balance: new Prisma.Decimal(initialBalance),
    entries: [] as Entry[],
  };
  let seq = 0;
  let lock: Promise<unknown> = Promise.resolve();

  const client = {
    oAuthApp: {
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: { id: string; balance?: { gte: number } };
          data: { balance: { decrement?: number; increment?: number } };
        }) => {
          if (where.id !== 'app-1') return { count: 0 };
          if (where.balance && state.balance.lt(where.balance.gte)) {
            return { count: 0 };
          }
          const { decrement, increment } = data.balance;
          if (decrement !== undefined)
            state.balance = state.balance.minus(decrement);
          if (increment !== undefined)
            state.balance = state.balance.plus(increment);
          return { count: 1 };
        },
      ),
      update: jest.fn(
        ({ data }: { data: { balance: { increment: Prisma.Decimal } } }) => {
          state.balance = state.balance.plus(data.balance.increment);
          return {};
        },
      ),
      findUnique: jest.fn(() => ({ balance: state.balance })),
      findUniqueOrThrow: jest.fn(() => ({ balance: state.balance })),
    },
    partnerWalletEntry: {
      findUnique: jest.fn(
        ({ where }: { where: { idempotency_key: string } }) =>
          state.entries.find(
            (e) => e.idempotency_key === where.idempotency_key,
          ) ?? null,
      ),
      create: jest.fn(({ data }: { data: Partial<Entry> }) => {
        if (
          state.entries.some((e) => e.idempotency_key === data.idempotency_key)
        ) {
          throw new Prisma.PrismaClientKnownRequestError('duplicate', {
            code: 'P2002',
            clientVersion: 'test',
          });
        }
        const entry = {
          id: `e${++seq}`,
          app_id: 'app-1',
          service: null,
          reference_type: null,
          reference_id: null,
          note: null,
          created_by: null,
          created_at: new Date(),
          ...data,
          amount: new Prisma.Decimal(data.amount as never),
          balance_after: new Prisma.Decimal(data.balance_after as never),
        } as Entry;
        state.entries.push(entry);
        return entry;
      }),
    },
    // A top-up link's payment request; each test says what it holds.
    paymentRequest: { findUnique: jest.fn() },
    // One at a time, as the row lock taken by the debit makes them in
    // Postgres; a rolled-back transaction restores what it found.
    $transaction: jest.fn((fn: (tx: unknown) => Promise<unknown>) => {
      const run = lock.then(async () => {
        const snapshot = {
          balance: state.balance,
          entries: [...state.entries],
        };
        try {
          return await fn(client);
        } catch (err) {
          state.balance = snapshot.balance;
          state.entries = snapshot.entries;
          throw err;
        }
      });
      lock = run.catch(() => undefined);
      return run;
    }),
  };
  return { client, state };
}

function setup(opts: {
  balance?: number;
  prices?: Partial<Record<PartnerService, number>>;
}) {
  const db = fakeDb(opts.balance ?? 0);
  const global: Record<PartnerService, number> = {
    LOGIN: 50,
    OTP: 25,
    KYC: 500,
    WORKER_CONTACT: 1000,
    ...opts.prices,
  };
  const config = {
    getPartnerPrices: jest.fn().mockResolvedValue(global),
  } as unknown as SystemConfigService;
  const service = new PartnerWalletService(db.client, config);
  return { service, ...db };
}

const realApp = { id: 'app-1', is_sandbox: false, prices: null };

describe('PartnerWalletService prices', () => {
  it('uses the global price when the app has no override', async () => {
    const { service } = setup({});
    expect(await service.priceFor(realApp, PartnerService.OTP)).toBe(25);
  });

  it('prefers the app override over the global price', async () => {
    const { service } = setup({});
    const app = { ...realApp, prices: { otp: 10, kyc: 0 } };
    expect(await service.priceFor(app, PartnerService.OTP)).toBe(10);
    // 0 is an override too: this app's identity checks are free.
    expect(await service.priceFor(app, PartnerService.KYC)).toBe(0);
    expect(await service.priceFor(app, PartnerService.LOGIN)).toBe(50);
  });

  it('ignores a malformed override rather than trusting it', async () => {
    const { service } = setup({});
    const app = { ...realApp, prices: { otp: -5, login: 'x', kyc: 1.5 } };
    expect(await service.prices(app)).toEqual({
      LOGIN: 50,
      OTP: 25,
      KYC: 500,
      WORKER_CONTACT: 1000,
    });
  });

  it('makes everything free for a sandbox app, overrides included', async () => {
    const { service } = setup({});
    const app = { id: 'app-1', is_sandbox: true, prices: { otp: 10 } };
    expect(await service.prices(app)).toEqual({
      LOGIN: 0,
      OTP: 0,
      KYC: 0,
      WORKER_CONTACT: 0,
    });
  });
});

describe('PartnerWalletService.charge', () => {
  it('debits the price and writes the ledger entry', async () => {
    const { service, state } = setup({ balance: 100 });
    const charged = await service.charge(realApp, PartnerService.OTP, 'otp:1', {
      type: 'partner_otp',
      id: '1',
    });
    expect(charged).toBe(25);
    expect(state.balance.toNumber()).toBe(75);
    expect(state.entries).toHaveLength(1);
    expect(state.entries[0]).toMatchObject({
      kind: PartnerWalletEntryKind.CHARGE,
      service: PartnerService.OTP,
      idempotency_key: 'otp:1',
      reference_type: 'partner_otp',
      reference_id: '1',
    });
    expect(state.entries[0].amount.toNumber()).toBe(-25);
    expect(state.entries[0].balance_after.toNumber()).toBe(75);
  });

  it('refuses when the balance is short, and changes nothing', async () => {
    const { service, state } = setup({ balance: 20 });
    await expect(
      service.charge(realApp, PartnerService.OTP, 'otp:1'),
    ).rejects.toBeInstanceOf(InsufficientBalanceError);
    expect(state.balance.toNumber()).toBe(20);
    expect(state.entries).toHaveLength(0);
  });

  it('lets exactly one of two calls through when the balance pays for one', async () => {
    const { service, state } = setup({ balance: 30 });
    const results = await Promise.allSettled([
      service.charge(realApp, PartnerService.OTP, 'otp:a'),
      service.charge(realApp, PartnerService.OTP, 'otp:b'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(state.balance.toNumber()).toBe(5);
    expect(state.balance.isNegative()).toBe(false);
  });

  it('charges a replayed key once', async () => {
    const { service, state } = setup({ balance: 100 });
    expect(await service.charge(realApp, PartnerService.OTP, 'otp:1')).toBe(25);
    expect(await service.charge(realApp, PartnerService.OTP, 'otp:1')).toBe(0);
    expect(state.balance.toNumber()).toBe(75);
    expect(state.entries).toHaveLength(1);
  });

  it('writes nothing for a free service, even with an empty wallet', async () => {
    const { service, state } = setup({ balance: 0, prices: { LOGIN: 0 } });
    expect(await service.charge(realApp, PartnerService.LOGIN, 'login:1')).toBe(
      0,
    );
    expect(state.entries).toHaveLength(0);
  });

  it('never charges a sandbox app', async () => {
    const { service, state } = setup({ balance: 0 });
    const sandboxApp = { ...realApp, is_sandbox: true };
    expect(await service.charge(sandboxApp, PartnerService.KYC, 'kyc:1')).toBe(
      0,
    );
    expect(state.entries).toHaveLength(0);
  });
});

describe('PartnerWalletService.canAfford', () => {
  it('compares the balance with the price', async () => {
    const { service } = setup({ balance: 49 });
    expect(await service.canAfford(realApp, PartnerService.LOGIN)).toBe(false);
    expect(await service.canAfford(realApp, PartnerService.OTP)).toBe(true);
  });
});

describe('PartnerWalletService.refund', () => {
  it('gives a charge back once', async () => {
    const { service, state } = setup({ balance: 600 });
    await service.charge(realApp, PartnerService.KYC, 'kyc:c1', {
      type: 'identity_check',
      id: 'c1',
    });
    expect(state.balance.toNumber()).toBe(100);

    expect(await service.refund('kyc:c1', 'expired')).toBe(true);
    expect(await service.refund('kyc:c1', 'expired')).toBe(false);

    expect(state.balance.toNumber()).toBe(600);
    const refund = state.entries.find(
      (e) => e.kind === PartnerWalletEntryKind.REFUND,
    );
    expect(refund).toMatchObject({
      idempotency_key: 'refund:kyc:c1',
      service: PartnerService.KYC,
      reference_id: 'c1',
    });
    expect(refund?.amount.toNumber()).toBe(500);
  });

  it('has nothing to refund for a call that was free', async () => {
    const { service, state } = setup({ balance: 0 });
    expect(await service.refund('kyc:never-charged')).toBe(false);
    expect(state.entries).toHaveLength(0);
  });
});

describe('PartnerWalletService.credit', () => {
  it('tops the wallet up and records the admin', async () => {
    const { service, state } = setup({ balance: 0 });
    await service.credit(
      'app-1',
      { amount: 50_000, kind: PartnerWalletEntryKind.TOP_UP, note: 'virement' },
      'admin-1',
    );
    expect(state.balance.toNumber()).toBe(50_000);
    expect(state.entries[0]).toMatchObject({
      kind: PartnerWalletEntryKind.TOP_UP,
      created_by: 'admin-1',
      note: 'virement',
    });
  });

  it('takes money back with an adjustment, never below zero', async () => {
    const { service, state } = setup({ balance: 1_000 });
    await service.credit(
      'app-1',
      { amount: -400, kind: PartnerWalletEntryKind.ADJUSTMENT, note: 'erreur' },
      'admin-1',
    );
    expect(state.balance.toNumber()).toBe(600);
    await expect(
      service.credit(
        'app-1',
        {
          amount: -700,
          kind: PartnerWalletEntryKind.ADJUSTMENT,
          note: 'trop',
        },
        'admin-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(state.balance.toNumber()).toBe(600);
  });

  it('refuses a negative top-up, an adjustment without a note, and zero', async () => {
    const { service } = setup({ balance: 1_000 });
    for (const input of [
      { amount: -10, kind: PartnerWalletEntryKind.TOP_UP },
      { amount: 10, kind: PartnerWalletEntryKind.ADJUSTMENT },
      { amount: 0, kind: PartnerWalletEntryKind.TOP_UP },
      { amount: 10, kind: PartnerWalletEntryKind.CHARGE },
    ]) {
      await expect(
        service.credit('app-1', input, 'admin-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });
});

describe('PartnerWalletService paid top-ups', () => {
  const paid = {
    id: 'pr-1',
    status: PaymentRequestStatus.APPROVED,
    amount: new Prisma.Decimal(25_000),
    request_type: PaymentRequestType.PARTNER_WALLET_TOP_UP,
    oauth_app_id: 'app-1',
  };
  const approved = (
    requestType: PaymentRequestType | null = PaymentRequestType.PARTNER_WALLET_TOP_UP,
  ) => ({
    id: '1',
    type: 'payment.approved' as const,
    version: 1,
    aggregateType: 'payment_request',
    aggregateId: 'pr-1',
    payload: { paymentRequestId: 'pr-1', requestType, profileId: null },
    occurredAt: new Date().toISOString(),
  });

  it('credits a paid link to its app, with a ledger line', async () => {
    const { service, client, state } = setup({ balance: 500 });
    client.paymentRequest.findUnique.mockResolvedValue(paid);
    await service.onPaymentApproved(approved());
    expect(state.balance.toNumber()).toBe(25_500);
    expect(state.entries).toHaveLength(1);
    expect(state.entries[0]).toMatchObject({
      kind: PartnerWalletEntryKind.TOP_UP,
      idempotency_key: 'topup:pr-1',
      reference_type: 'payment_request',
      reference_id: 'pr-1',
      created_by: null,
    });
    expect(state.entries[0].balance_after.toNumber()).toBe(25_500);
  });

  it('credits once when the event is delivered again', async () => {
    const { service, client, state } = setup({ balance: 0 });
    client.paymentRequest.findUnique.mockResolvedValue(paid);
    expect(await service.creditPaidTopUp('pr-1')).toBe(true);
    expect(await service.creditPaidTopUp('pr-1')).toBe(false);
    expect(state.balance.toNumber()).toBe(25_000);
    expect(state.entries).toHaveLength(1);
  });

  it('ignores every other kind of payment without reading it', async () => {
    const { service, client, state } = setup({ balance: 0 });
    await service.onPaymentApproved(approved(PaymentRequestType.WALLET_TOP_UP));
    await service.onPaymentApproved(approved(null));
    expect(client.paymentRequest.findUnique).not.toHaveBeenCalled();
    expect(state.balance.toNumber()).toBe(0);
  });

  it('credits nothing for a link that is not paid', async () => {
    const { service, client, state } = setup({ balance: 0 });
    client.paymentRequest.findUnique.mockResolvedValue({
      ...paid,
      status: PaymentRequestStatus.PROCESSING,
    });
    expect(await service.creditPaidTopUp('pr-1')).toBe(false);
    expect(state.balance.toNumber()).toBe(0);
    expect(state.entries).toHaveLength(0);
  });
});
