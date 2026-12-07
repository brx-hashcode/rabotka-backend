import { AdminCacheService } from '../../../common/services/cache/admin-cache.service';
import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException, BadRequestException } from '@nestjs/common';
import {
  REVENUE_PAYMENT_TYPES,
  WalletService,
  phoneSha256,
} from '../wallet.service';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { SystemConfigService } from '../../system-config/system-config.service';
import { InvoiceService } from '../../invoice/invoice.service';
import {
  WalletOwnerType,
  WalletTransactionType,
  PaymentStatus,
  PaymentType,
  PaymentMethod,
} from '@prisma/client';
import { generatePaymentReference } from '../../../common/utils/payment-reference';

jest.mock('../../../common/utils/payment-reference', () => ({
  generatePaymentReference: jest.fn(() => 'RBK-2025-20250304-abc12345'),
}));

const SYSTEM_WALLET_ID = 'wallet-system-1';
const PENALTY_ID = 'penalty-1';
const PROFILE_ID = 'profile-worker-1';

const mockSystemWallet = {
  id: SYSTEM_WALLET_ID,
  owner_type: WalletOwnerType.SYSTEM,
  user_id: null,
  profile_id: null,
  balance: 0,
  created_at: new Date(),
  updated_at: new Date(),
};

const mockPenalty = {
  id: PENALTY_ID,
  profile_id: PROFILE_ID,
  application_id: 'app-1',
  amount: 5000,
  reason: 'Late cancellation',
  applied_at: new Date(),
  paid_at: null,
};

describe('WalletService', () => {
  let service: WalletService;
  let prisma: jest.Mocked<PrismaService>;

  beforeEach(async () => {
    const mockPrismaService = {
      wallet: {
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        upsert: jest
          .fn()
          .mockResolvedValue({ id: 'wallet-profile-1', balance: 200 }),
      },
      walletTransaction: {
        create: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
      },
      profile: { findUnique: jest.fn() },
      penalty: { findUnique: jest.fn(), update: jest.fn() },
      payment: {
        groupBy: jest.fn().mockResolvedValue([]),
        create: jest.fn(),
        aggregate: jest.fn(),
        count: jest.fn(),
        findMany: jest.fn(),
      },
      paymentRequest: { create: jest.fn().mockResolvedValue({ id: 'pr-1' }) },
      $transaction: jest.fn((cb) =>
        typeof cb === 'function' ? cb(mockPrismaService) : Promise.resolve(),
      ),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        {
          // Pass-through cache: the loader always runs, so these specs keep
          // exercising the real queries rather than a cached value.
          provide: AdminCacheService,
          useValue: {
            wrap: (_k: string, _t: number, loader: () => unknown) => loader(),
            listKey: (e: string) => e,
            dashboardKey: (e: string) => e,
            invalidate: jest.fn(),
          },
        },
        WalletService,
        { provide: PrismaService, useValue: mockPrismaService },
        {
          provide: SystemConfigService,
          useValue: {
            get: jest.fn().mockResolvedValue(''),
            getFees: jest.fn().mockResolvedValue({ billingBlockThreshold: 3 }),
          },
        },
        {
          provide: InvoiceService,
          useValue: {
            createInvoice: jest.fn().mockResolvedValue({ id: 'inv-1' }),
            create: jest.fn().mockResolvedValue({ id: 'inv-1' }),
          },
        },
      ],
    }).compile();

    service = module.get<WalletService>(WalletService);
    prisma = module.get(PrismaService);
  });

  describe('getOrCreateSystemWallet()', () => {
    it('returns existing system wallet when found', async () => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue(
        mockSystemWallet,
      );

      const result = await service.getOrCreateSystemWallet();

      expect(result.id).toBe(SYSTEM_WALLET_ID);
      expect(result.balance).toBe(0);
      expect(prisma.wallet.create).not.toHaveBeenCalled();
    });

    it('creates system wallet when none exists', async () => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue(null);
      (prisma.wallet.create as jest.Mock).mockResolvedValue(mockSystemWallet);

      const result = await service.getOrCreateSystemWallet();

      expect(result.id).toBe(SYSTEM_WALLET_ID);
      expect(prisma.wallet.create).toHaveBeenCalledWith({
        data: {
          owner_type: WalletOwnerType.SYSTEM,
        },
      });
    });
  });

  describe('confirmPenaltyPaymentManually() — admin only', () => {
    const dto: { transactionId?: string; paymentMethod: PaymentMethod } = {
      paymentMethod: PaymentMethod.MOBILE_MONEY,
    };

    let transactionTx: {
      payment: { create: jest.Mock };
      walletTransaction: { create: jest.Mock };
      wallet: { update: jest.Mock };
      penalty: { updateMany: jest.Mock };
    };

    beforeEach(() => {
      (prisma.penalty.findUnique as jest.Mock).mockResolvedValue(mockPenalty);
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue(
        mockSystemWallet,
      );
      transactionTx = {
        payment: { create: jest.fn().mockResolvedValue({}) },
        walletTransaction: { create: jest.fn().mockResolvedValue({}) },
        wallet: { update: jest.fn().mockResolvedValue({}) },
        penalty: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      };
      (prisma.$transaction as jest.Mock).mockImplementation(
        async (cb: (tx: unknown) => Promise<unknown>) => cb(transactionTx),
      );
    });

    it('throws NotFoundException when penalty does not exist', async () => {
      (prisma.penalty.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(
        service.confirmPenaltyPaymentManually(
          PENALTY_ID,
          PROFILE_ID,
          dto.paymentMethod,
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws NotFoundException when penalty belongs to another profile', async () => {
      (prisma.penalty.findUnique as jest.Mock).mockResolvedValue({
        ...mockPenalty,
        profile_id: 'other-profile-id',
      });

      await expect(
        service.confirmPenaltyPaymentManually(
          PENALTY_ID,
          PROFILE_ID,
          dto.paymentMethod,
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException when penalty already paid', async () => {
      (prisma.penalty.findUnique as jest.Mock).mockResolvedValue({
        ...mockPenalty,
        paid_at: new Date(),
      });

      await expect(
        service.confirmPenaltyPaymentManually(
          PENALTY_ID,
          PROFILE_ID,
          dto.paymentMethod,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('runs transaction: creates payment with RBK reference, wallet transaction, updates wallet and penalty', async () => {
      const result = await service.confirmPenaltyPaymentManually(
        PENALTY_ID,
        PROFILE_ID,
        dto.paymentMethod,
      );

      const expectedReference = (generatePaymentReference as jest.Mock)();
      expect(result.reference).toBe(expectedReference);
      expect(transactionTx.payment.create).toHaveBeenCalledWith({
        data: {
          type: PaymentType.PENALTY,
          profile_id: PROFILE_ID,
          amount: mockPenalty.amount,
          payment_method: dto.paymentMethod,
          transaction_id: expectedReference,
          status: PaymentStatus.COMPLETED,
          paid_at: expect.any(Date),
          description: `Penalty payment for penalty ${PENALTY_ID}`,
        },
      });
      expect(transactionTx.walletTransaction.create).toHaveBeenCalledWith({
        data: {
          wallet_id: SYSTEM_WALLET_ID,
          type: WalletTransactionType.CREDIT_PENALTY,
          amount: mockPenalty.amount,
          reference_type: 'penalty',
          reference_id: PENALTY_ID,
        },
      });
      expect(transactionTx.wallet.update).toHaveBeenCalledWith({
        where: { id: SYSTEM_WALLET_ID },
        data: { balance: { increment: mockPenalty.amount } },
      });
      // Conditional: only an unpaid penalty is marked paid.
      expect(transactionTx.penalty.updateMany).toHaveBeenCalledWith({
        where: { id: PENALTY_ID, paid_at: null, deleted_at: null },
        data: { paid_at: expect.any(Date) },
      });
    });

    // Two confirmations racing past the paid_at read must not both credit.
    it('rolls back when the penalty was settled in between', async () => {
      transactionTx.penalty.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.confirmPenaltyPaymentManually(
          PENALTY_ID,
          PROFILE_ID,
          dto.paymentMethod,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('getSystemRevenue()', () => {
    it('returns system wallet balance as totalRevenue', async () => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue({
        ...mockSystemWallet,
        balance: 10000,
      });
      (prisma.payment.aggregate as jest.Mock).mockResolvedValue({
        _sum: { amount: { toFixed: () => '10000' } },
        _count: 5,
      });
      (prisma.payment.count as jest.Mock).mockResolvedValue(0);
      (prisma.payment.findMany as jest.Mock).mockResolvedValue([
        { type: PaymentType.JOB_POSTING, amount: 5000 },
        { type: PaymentType.REGISTRATION, amount: 3000 },
        { type: PaymentType.PENALTY, amount: 2000 },
      ]);

      const result = await service.getSystemRevenue();

      expect(result.totalRevenue).toBeDefined();
      expect(result.balance).toBeDefined();
    });

    describe('date window', () => {
      const wheres = () =>
        [
          ...(prisma.payment.aggregate as jest.Mock).mock.calls,
          ...(prisma.payment.count as jest.Mock).mock.calls,
          ...(prisma.payment.groupBy as jest.Mock).mock.calls,
        ].map(([args]) => args.where);

      beforeEach(() => {
        (prisma.wallet.findFirst as jest.Mock).mockResolvedValue(
          mockSystemWallet,
        );
        (prisma.payment.aggregate as jest.Mock).mockReset().mockResolvedValue({
          _sum: { amount: 0 },
          _count: 0,
        });
        (prisma.payment.count as jest.Mock).mockReset().mockResolvedValue(0);
      });

      it('narrows every figure to payments created inside the window', async () => {
        await service.getSystemRevenue({
          created_from: '2026-01-01',
          created_to: '2026-12-31',
        });

        expect(wheres()).toHaveLength(4);
        for (const where of wheres()) {
          expect(where.created_at).toEqual({
            gte: new Date('2026-01-01'),
            // The whole end day counts, as in the payments list.
            lte: new Date('2026-12-31T23:59:59.999Z'),
          });
        }
      });

      it('stays all-time when no window is given', async () => {
        await service.getSystemRevenue();

        expect(wheres()).toHaveLength(4);
        for (const where of wheres()) {
          expect(where).not.toHaveProperty('created_at');
        }
      });
    });
  });

  describe('what counts as revenue', () => {
    it('sums only the types Rabotka actually earns', async () => {
      // Revenue used to be "every COMPLETED payment". Job completion recorded
      // the worker's whole wage as a Payment, so a 45 000 FCFA job read as
      // 45 000 FCFA of platform revenue. That row is gone, but naming the types
      // is what stops the next non-revenue row doing it again silently.
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue(
        mockSystemWallet,
      );
      (prisma.payment.aggregate as jest.Mock).mockResolvedValue({
        _sum: { amount: 0 },
        _count: 0,
      });
      (prisma.payment.count as jest.Mock).mockResolvedValue(0);

      await service.getSystemRevenue();

      const totalCall = (prisma.payment.aggregate as jest.Mock).mock
        .calls[0][0];
      expect(totalCall.where.type.in).toEqual(
        expect.arrayContaining([
          PaymentType.CONTACT_UNLOCK,
          PaymentType.PENALTY,
          PaymentType.JOB_POSTING,
          PaymentType.REGISTRATION,
        ]),
      );
    });

    it('breaks completed payments down without folding top-ups into revenue', async () => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue(
        mockSystemWallet,
      );
      (prisma.payment.aggregate as jest.Mock).mockResolvedValue({
        _sum: { amount: 10000 },
        _count: 15,
      });
      (prisma.payment.count as jest.Mock).mockResolvedValue(0);
      (prisma.payment.groupBy as jest.Mock).mockResolvedValue([
        {
          type: PaymentType.CONTACT_UNLOCK,
          payment_method: PaymentMethod.MOBILE_MONEY,
          _sum: { amount: 7000 },
          _count: { _all: 7 },
        },
        {
          type: PaymentType.CONTACT_UNLOCK,
          payment_method: PaymentMethod.WALLET,
          _sum: { amount: 3000 },
          _count: { _all: 3 },
        },
        {
          type: PaymentType.PENALTY,
          payment_method: PaymentMethod.OTHER,
          _sum: { amount: null },
          _count: { _all: 0 },
        },
        {
          type: PaymentType.WALLET_TOP_UP,
          payment_method: PaymentMethod.MOBILE_MONEY,
          _sum: { amount: 1500 },
          _count: { _all: 3 },
        },
      ]);

      const result = await service.getSystemRevenue();

      expect(result.totalRevenue).toBe(10000);
      expect(result.revenueByType).toEqual({
        penalty: 0,
        contactUnlock: 10000,
      });
      expect(result.contactUnlockByMethod).toEqual({
        mobileMoney: 7000,
        wallet: 3000,
        other: 0,
      });
      expect(result.walletTopUps).toEqual({ amount: 1500, count: 3 });
      // Matches pending/failed, which count every type.
      expect(result.completedPaymentsCount).toBe(13);
      expect(result.completedCount).toBe(15);
    });

    it('excludes wallet top-ups, which are deposits and not earnings', () => {
      // A top-up becomes revenue when it is spent on a fee, and that spend is
      // already counted as CONTACT_UNLOCK or PENALTY. Counting both books the
      // same franc twice.
      expect(REVENUE_PAYMENT_TYPES).not.toContain(PaymentType.WALLET_TOP_UP);
    });
  });

  describe('getOrCreateProfileWallet()', () => {
    it('upserts and returns profile wallet', async () => {
      const mockProfileWallet = { id: 'wallet-profile-1', balance: 200 };
      (prisma.wallet as any).upsert = jest
        .fn()
        .mockResolvedValue(mockProfileWallet);

      const result = await service.getOrCreateProfileWallet('profile-1');
      expect(result.id).toBe('wallet-profile-1');
      expect(result.balance).toBe(200);
    });
  });

  describe('getProfileWalletBalance()', () => {
    it('returns balance for profile', async () => {
      const mockProfileWallet = { id: 'wallet-profile-1', balance: 500 };
      (prisma.wallet as any).upsert = jest
        .fn()
        .mockResolvedValue(mockProfileWallet);
      const balance = await service.getProfileWalletBalance('profile-1');
      expect(balance).toBe(500);
    });
  });

  describe('getProfileWalletForAdmin()', () => {
    it('returns wallet with empty transactions list', async () => {
      (prisma.wallet as any).upsert = jest
        .fn()
        .mockResolvedValue({ id: 'w1', balance: 300 });
      (prisma.walletTransaction as any).findMany = jest
        .fn()
        .mockResolvedValue([]);

      const result = await service.getProfileWalletForAdmin('profile-1');
      expect(result.balance).toBe(300);
      expect(result.transactions).toEqual([]);
    });

    it('maps transaction fields', async () => {
      (prisma.wallet as any).upsert = jest
        .fn()
        .mockResolvedValue({ id: 'w1', balance: 300 });
      (prisma.walletTransaction as any).findMany = jest.fn().mockResolvedValue([
        {
          id: 'tx-1',
          wallet_id: 'w1',
          type: 'CREDIT_PENALTY',
          amount: 1000,
          reference_type: 'penalty',
          reference_id: 'p1',
          created_at: new Date('2026-01-01'),
        },
      ]);

      const result = await service.getProfileWalletForAdmin('profile-1');
      expect(result.transactions).toHaveLength(1);
      expect(result.transactions[0]).toMatchObject({
        id: 'tx-1',
        amount: 1000,
        referenceType: 'penalty',
      });
    });
  });

  describe('creditProfileWallet()', () => {
    it('throws BadRequestException when amount is zero', async () => {
      await expect(
        service.creditProfileWallet(
          'profile-1',
          0,
          WalletTransactionType.WELCOME_CREDIT,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when amount is negative', async () => {
      await expect(
        service.creditProfileWallet(
          'profile-1',
          -100,
          WalletTransactionType.WELCOME_CREDIT,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('credits wallet via transaction', async () => {
      (prisma.wallet as any).upsert = jest
        .fn()
        .mockResolvedValue({ id: 'w1', balance: 0 });
      const txMock = {
        walletTransaction: { create: jest.fn().mockResolvedValue({}) },
        wallet: { update: jest.fn().mockResolvedValue({}) },
      };
      (prisma.$transaction as jest.Mock).mockImplementationOnce((cb: any) =>
        cb(txMock),
      );

      await service.creditProfileWallet(
        'profile-1',
        200,
        WalletTransactionType.WELCOME_CREDIT,
      );
      expect(txMock.walletTransaction.create).toHaveBeenCalled();
      expect(txMock.wallet.update).toHaveBeenCalled();
    });
  });

  describe('debitProfileWallet()', () => {
    it('debits wallet when balance is sufficient', async () => {
      (prisma.wallet as any).upsert = jest
        .fn()
        .mockResolvedValue({ id: 'w1', balance: 500 });
      const txMock = {
        wallet: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        walletTransaction: { create: jest.fn().mockResolvedValue({}) },
      };
      (prisma.$transaction as jest.Mock).mockImplementationOnce((cb: any) =>
        cb(txMock),
      );

      await service.debitProfileWallet(
        'profile-1',
        100,
        WalletTransactionType.PENALTY_DEBIT,
      );
      expect(txMock.wallet.updateMany).toHaveBeenCalled();
    });

    it('throws BadRequestException when balance insufficient', async () => {
      (prisma.wallet as any).upsert = jest
        .fn()
        .mockResolvedValue({ id: 'w1', balance: 50 });
      const txMock = {
        wallet: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        walletTransaction: { create: jest.fn() },
      };
      (prisma.$transaction as jest.Mock).mockImplementationOnce((cb: any) =>
        cb(txMock),
      );

      await expect(
        service.debitProfileWallet(
          'profile-1',
          500,
          WalletTransactionType.PENALTY_DEBIT,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('grantWelcomeCredit()', () => {
    let txMock: any;
    const TABLE = {
      CG: { worker: 100, employer: 500 },
      CD: { worker: 300, employer: 900 },
      KE: { worker: 0, employer: 0 },
    };
    const profileIn = (country: string | null, extra: object = {}) => ({
      whatsapp_activation_bonus_granted: false,
      is_business: false,
      country_code: country,
      person: { phone: '+242061234567' },
      ...extra,
    });
    beforeEach(() => {
      (prisma.wallet as any).upsert = jest
        .fn()
        .mockResolvedValue({ id: 'w1', balance: 0 });
      txMock = {
        person: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        welcomeCreditClaim: {
          createMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        walletTransaction: { create: jest.fn().mockResolvedValue({}) },
        wallet: { update: jest.fn().mockResolvedValue({}) },
        profile: {
          update: jest.fn().mockResolvedValue({}),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
      };
      (prisma.$transaction as jest.Mock).mockImplementation((cb: any) => {
        if (typeof cb === 'function') return cb(txMock);
        return Promise.resolve();
      });
      (service as any).systemConfig.getWelcomeCredits = jest
        .fn()
        .mockResolvedValue(TABLE);
    });

    it.each([
      ['CG', 'WORKER', 100],
      ['CG', 'EMPLOYER', 500],
      ['CD', 'WORKER', 300],
      ['CD', 'EMPLOYER', 900],
    ])(
      'grants the amount set for %s to a %s, in XAF',
      async (country, type, expected) => {
        (prisma.profile.findUnique as jest.Mock).mockResolvedValue(
          profileIn(country),
        );
        const amount = await service.grantWelcomeCredit('p-1', type as any);
        expect(amount).toBe(expected);
        expect(txMock.walletTransaction.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            type: 'WELCOME_CREDIT',
            amount: expected,
          }),
        });
        expect(txMock.wallet.update).toHaveBeenCalledWith({
          where: { id: 'w1' },
          data: { balance: { increment: expected } },
        });
      },
    );

    it('gives nothing to a country that is not configured, and claims nothing', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(
        profileIn('NG'),
      );
      expect(await service.grantWelcomeCredit('p-1', 'WORKER' as any)).toBe(0);
      // Nothing claimed: once the admin configures NG, a later trigger pays.
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('gives nothing to a profile with no country', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(
        profileIn(null),
      );
      expect(await service.grantWelcomeCredit('p-1', 'WORKER' as any)).toBe(0);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('gives nothing where the amount is set to 0', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(
        profileIn('KE'),
      );
      expect(await service.grantWelcomeCredit('p-1', 'WORKER' as any)).toBe(0);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('claims the welcome credit once per person', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(
        profileIn('CG'),
      );
      await service.grantWelcomeCredit('profile-1', 'WORKER');
      expect(txMock.person.updateMany).toHaveBeenCalledWith({
        where: {
          profiles: { some: { id: 'profile-1' } },
          welcome_credit_granted_at: null,
        },
        data: { welcome_credit_granted_at: expect.any(Date) },
      });
    });

    it('records the number it was paid to, hashed', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(
        profileIn('CG'),
      );
      await service.grantWelcomeCredit('p-1', 'WORKER');
      expect(txMock.welcomeCreditClaim.createMany).toHaveBeenCalledWith({
        data: [{ phone_sha256: phoneSha256('+242061234567') }],
        skipDuplicates: true,
      });
      expect(phoneSha256('+242061234567')).toMatch(/^[0-9a-f]{64}$/);
    });

    it('gives nothing to a number already credited (signed up again after a purge)', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(
        profileIn('CG'),
      );
      txMock.welcomeCreditClaim.createMany.mockResolvedValue({ count: 0 });
      expect(await service.grantWelcomeCredit('p-2', 'WORKER')).toBe(0);
      expect(txMock.walletTransaction.create).not.toHaveBeenCalled();
      expect(txMock.wallet.update).not.toHaveBeenCalled();
    });

    it('gives nothing when the person already had the credit on another account', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(
        profileIn('CG'),
      );
      txMock.person.updateMany.mockResolvedValue({ count: 0 });
      const amount = await service.grantWelcomeCredit('employer-2', 'EMPLOYER');
      expect(amount).toBe(0);
      expect(txMock.walletTransaction.create).not.toHaveBeenCalled();
      expect(txMock.wallet.update).not.toHaveBeenCalled();
    });

    it('pays once when two calls race: the loser finds nothing to claim', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(
        profileIn('CG'),
      );
      txMock.profile.updateMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });
      const results = await Promise.all([
        service.grantWelcomeCredit('p-1', 'WORKER'),
        service.grantWelcomeCredit('p-1', 'WORKER'),
      ]);
      expect(results.sort()).toEqual([0, 100]);
      expect(txMock.walletTransaction.create).toHaveBeenCalledTimes(1);
    });

    it('returns 0 if bonus already granted', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(
        profileIn('CG', { whatsapp_activation_bonus_granted: true }),
      );
      const amount = await service.grantWelcomeCredit(
        'profile-1',
        'WORKER' as any,
      );
      expect(amount).toBe(0);
    });

    it('gives a business nothing: it gets a trial subscription instead', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(
        profileIn('CG', { is_business: true }),
      );
      const amount = await service.grantWelcomeCredit(
        'business-1',
        'EMPLOYER' as any,
      );
      expect(amount).toBe(0);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('throws NotFoundException if profile not found', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(null);
      await expect(
        service.grantWelcomeCredit('missing', 'WORKER' as any),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('payPenaltyFromWallet()', () => {
    it('throws NotFoundException when penalty not found', async () => {
      (prisma.penalty.findUnique as jest.Mock).mockResolvedValue(null);
      await expect(
        service.payPenaltyFromWallet('pen-1', 'p-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws NotFoundException when penalty belongs to another profile', async () => {
      (prisma.penalty.findUnique as jest.Mock).mockResolvedValue({
        id: 'pen-1',
        profile_id: 'other',
        amount: 500,
      });
      await expect(
        service.payPenaltyFromWallet('pen-1', 'p-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws when penalty already paid (count=0)', async () => {
      (prisma.penalty.findUnique as jest.Mock).mockResolvedValue({
        id: 'pen-1',
        profile_id: 'p-1',
        amount: 500,
      });
      (prisma.wallet as any).upsert = jest
        .fn()
        .mockResolvedValue({ id: 'w-profile', balance: 1000 });
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue({
        id: 'w-system',
        balance: 0,
      });
      const txMock = {
        penalty: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        wallet: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          update: jest.fn(),
        },
        walletTransaction: { create: jest.fn() },
        payment: { create: jest.fn() },
      };
      (prisma.$transaction as jest.Mock).mockImplementationOnce((cb: any) =>
        cb(txMock),
      );
      await expect(
        service.payPenaltyFromWallet('pen-1', 'p-1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws when wallet balance insufficient (count=0)', async () => {
      (prisma.penalty.findUnique as jest.Mock).mockResolvedValue({
        id: 'pen-1',
        profile_id: 'p-1',
        amount: 500,
      });
      (prisma.wallet as any).upsert = jest
        .fn()
        .mockResolvedValue({ id: 'w-profile', balance: 0 });
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue({
        id: 'w-system',
        balance: 0,
      });
      const txMock = {
        penalty: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        wallet: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          update: jest.fn(),
        },
        walletTransaction: { create: jest.fn() },
        payment: { create: jest.fn() },
      };
      (prisma.$transaction as jest.Mock).mockImplementationOnce((cb: any) =>
        cb(txMock),
      );
      await expect(
        service.payPenaltyFromWallet('pen-1', 'p-1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('succeeds and returns reference', async () => {
      (prisma.penalty.findUnique as jest.Mock).mockResolvedValue({
        id: 'pen-1',
        profile_id: 'p-1',
        amount: 500,
      });
      (prisma.wallet as any).upsert = jest
        .fn()
        .mockResolvedValue({ id: 'w-profile', balance: 1000 });
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue({
        id: 'w-system',
        balance: 0,
      });
      const txMock = {
        penalty: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        wallet: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          update: jest.fn().mockResolvedValue({}),
        },
        walletTransaction: { create: jest.fn().mockResolvedValue({}) },
        payment: { create: jest.fn().mockResolvedValue({}) },
        profile: { update: jest.fn().mockResolvedValue({}) },
      };
      (txMock.penalty as any).count = jest.fn().mockResolvedValue(0);
      (prisma.$transaction as jest.Mock).mockImplementationOnce((cb: any) =>
        cb(txMock),
      );
      (prisma.paymentRequest.create as jest.Mock).mockResolvedValue({
        id: 'pr-1',
      });
      const result = await service.payPenaltyFromWallet('pen-1', 'p-1');
      expect(result.reference).toBeDefined();
      // The money actually moves: the profile wallet is debited, guarded.
      expect(txMock.wallet.updateMany).toHaveBeenCalledWith({
        where: { id: 'w-profile', balance: { gte: 500 } },
        data: { balance: { decrement: 500 } },
      });
      // And the last penalty paid lifts the block.
      expect(txMock.profile.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: { billing_status: 'CLEAR' },
      });
    });
  });

  describe('recordRegistrationPayment()', () => {
    it('creates payment, wallet tx, and increments system wallet', async () => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue({
        id: 'w-sys',
        balance: 0,
      });
      (prisma.$transaction as jest.Mock).mockResolvedValue(undefined);
      await service.recordRegistrationPayment('profile-1', 2000);
      expect(prisma.$transaction).toHaveBeenCalled();
    });
  });

  describe('recordJobPostingPayment()', () => {
    it('creates payment for job posting', async () => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue({
        id: 'w-sys',
        balance: 0,
      });
      (prisma.$transaction as jest.Mock).mockResolvedValue(undefined);
      await service.recordJobPostingPayment('jo-1', 'emp-1', 5000);
      expect(prisma.$transaction).toHaveBeenCalled();
    });
  });

  describe('getMonthlyRevenueForCalendarYear()', () => {
    it('queries and maps monthly revenue', async () => {
      (prisma as any).$queryRaw = jest.fn().mockResolvedValue([
        { month: new Date('2026-01-01'), revenue: BigInt(10000) },
        { month: new Date('2026-02-01'), revenue: BigInt(5000) },
      ]);
      const result = await service.getMonthlyRevenueForCalendarYear(2026);
      expect(result).toHaveLength(2);
      expect(result[0].revenue).toBe(10000);
      expect(result[0].month).toBe('2026-01');
    });
  });

  describe('getMonthlyRevenueRollingMonths()', () => {
    it('queries and maps rolling months', async () => {
      (prisma as any).$queryRaw = jest
        .fn()
        .mockResolvedValue([
          { month: new Date('2026-01-01'), revenue: BigInt(3000) },
        ]);
      const result = await service.getMonthlyRevenueRollingMonths(6);
      expect(result).toHaveLength(1);
      expect(result[0].revenue).toBe(3000);
    });
  });

  describe('listTransactionsForAdmin()', () => {
    beforeEach(() => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue({
        id: 'w-sys',
        balance: 0,
      });
      (prisma.walletTransaction as any).findMany = jest.fn().mockResolvedValue([
        {
          id: 'tx-1',
          wallet_id: 'w-sys',
          type: 'CREDIT_PENALTY',
          amount: 500,
          reference_type: 'penalty',
          reference_id: 'pen-1',
          created_at: new Date('2026-01-01'),
        },
      ]);
      (prisma.walletTransaction as any).count = jest.fn().mockResolvedValue(1);
    });

    it('returns paginated transactions', async () => {
      const result = await service.listTransactionsForAdmin({
        page: 1,
        limit: 10,
      });
      expect(result.total).toBe(1);
      expect(result.data).toHaveLength(1);
    });

    it('applies query filter', async () => {
      (prisma.walletTransaction as any).findMany = jest
        .fn()
        .mockResolvedValue([]);
      (prisma.walletTransaction as any).count = jest.fn().mockResolvedValue(0);
      const result = await service.listTransactionsForAdmin({
        page: 1,
        limit: 10,
        q: 'penalty',
      });
      expect(result.data).toHaveLength(0);
    });

    it('applies type filter', async () => {
      const result = await service.listTransactionsForAdmin({
        page: 1,
        limit: 10,
        type: ['CREDIT_PENALTY'],
      });
      expect(prisma.walletTransaction.findMany).toHaveBeenCalled();
    });

    it('applies date range filter', async () => {
      const result = await service.listTransactionsForAdmin({
        page: 1,
        limit: 10,
        created_from: '2026-01-01',
        created_to: '2026-12-31',
      });
      expect(result.total).toBe(1);
    });
  });

  describe('listPaymentsForAdmin()', () => {
    beforeEach(() => {
      (prisma.payment.findMany as jest.Mock).mockResolvedValue([
        {
          id: 'pay-1',
          profile_id: 'p-1',
          type: 'PENALTY',
          amount: 5000,
          payment_method: 'MOBILE_MONEY',
          transaction_id: 'tx-1',
          status: 'COMPLETED',
          paid_at: new Date(),
          description: 'Test',
          created_at: new Date(),
          profile: {
            first_name: 'Alice',
            last_name: 'Dupont',
            email: 'alice@test.com',
          },
        },
      ]);
      (prisma.payment.count as jest.Mock).mockResolvedValue(1);
    });

    it('returns paginated payments', async () => {
      const result = await service.listPaymentsForAdmin({ page: 1, limit: 10 });
      expect(result.total).toBe(1);
      expect(result.data[0].type).toBe('PENALTY');
    });

    it('applies query filter', async () => {
      (prisma.payment.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.payment.count as jest.Mock).mockResolvedValue(0);
      (prisma as any).$queryRaw = jest.fn().mockResolvedValue([]);
      const result = await service.listPaymentsForAdmin({
        page: 1,
        limit: 10,
        q: 'alice',
      });
      expect(result.data).toHaveLength(0);
    });

    it('applies type and status filters', async () => {
      const result = await service.listPaymentsForAdmin({
        page: 1,
        limit: 10,
        type: ['PENALTY'],
        status: ['COMPLETED'],
      });
      expect(result.total).toBe(1);
    });

    // Asserts the WHERE clause rather than the row count: the mock returns the
    // same row regardless, so `expect(total).toBe(1)` passes whether or not the
    // filter was ever applied — which is what the cases above actually check.
    it('filters on payment_method, the column behind the Method filter', async () => {
      await service.listPaymentsForAdmin({
        page: 1,
        limit: 10,
        method: ['MOBILE_MONEY', 'WALLET'],
      });

      const where = (prisma.payment.findMany as jest.Mock).mock.calls[0][0]
        .where;
      expect(where.payment_method).toEqual({ in: ['MOBILE_MONEY', 'WALLET'] });
    });

    it('leaves payment_method unset when no method is given', async () => {
      await service.listPaymentsForAdmin({ page: 1, limit: 10 });

      const where = (prisma.payment.findMany as jest.Mock).mock.calls[0][0]
        .where;
      expect(where.payment_method).toBeUndefined();
    });

    it('applies date range filter', async () => {
      const result = await service.listPaymentsForAdmin({
        page: 1,
        limit: 10,
        created_from: '2026-01-01',
        created_to: '2026-12-31',
      });
      expect(result.total).toBe(1);
    });
  });

  describe('debitProfileAndCreditSystem()', () => {
    it('transfers from profile to system', async () => {
      (prisma.wallet as any).upsert = jest
        .fn()
        .mockResolvedValue({ id: 'w-profile', balance: 1000 });
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue({
        id: 'w-system',
        balance: 0,
      });
      const txMock = {
        wallet: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          update: jest.fn().mockResolvedValue({}),
        },
        walletTransaction: { create: jest.fn().mockResolvedValue({}) },
      };
      (prisma.$transaction as jest.Mock).mockImplementationOnce((cb: any) =>
        cb(txMock),
      );

      await service.debitProfileAndCreditSystem(
        'profile-1',
        100,
        WalletTransactionType.PENALTY_DEBIT,
        WalletTransactionType.CREDIT_PENALTY,
        'penalty',
        'pen-1',
      );
      expect(txMock.wallet.updateMany).toHaveBeenCalled();
    });

    it('throws BadRequestException when profile balance insufficient', async () => {
      (prisma.wallet as any).upsert = jest
        .fn()
        .mockResolvedValue({ id: 'w-profile', balance: 10 });
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue({
        id: 'w-system',
        balance: 0,
      });
      const txMock = {
        wallet: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        walletTransaction: { create: jest.fn() },
      };
      (prisma.$transaction as jest.Mock).mockImplementationOnce((cb: any) =>
        cb(txMock),
      );

      await expect(
        service.debitProfileAndCreditSystem(
          'profile-1',
          99999,
          WalletTransactionType.PENALTY_DEBIT,
          WalletTransactionType.CREDIT_PENALTY,
          'penalty',
          'pen-1',
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  const MM_WALLET_ID = 'wallet-mm-1';
  const mockMobileMoneyWallet = {
    id: MM_WALLET_ID,
    owner_type: WalletOwnerType.MOBILE_MONEY,
    user_id: null,
    profile_id: null,
    balance: 0,
    created_at: new Date(),
    updated_at: new Date(),
  };

  describe('getOrCreateMobileMoneyWallet()', () => {
    it('returns existing mobile money wallet when found', async () => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue(
        mockMobileMoneyWallet,
      );

      const result = await service.getOrCreateMobileMoneyWallet();

      expect(result.id).toBe(MM_WALLET_ID);
      expect(prisma.wallet.create).not.toHaveBeenCalled();
    });

    it('creates mobile money wallet when none exists', async () => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue(null);
      (prisma.wallet.create as jest.Mock).mockResolvedValue(
        mockMobileMoneyWallet,
      );

      const result = await service.getOrCreateMobileMoneyWallet();

      expect(result.id).toBe(MM_WALLET_ID);
      expect(prisma.wallet.create).toHaveBeenCalledWith({
        data: { owner_type: WalletOwnerType.MOBILE_MONEY },
      });
    });
  });

  describe('getMobileMoneyBalance()', () => {
    it('sums in the database, by network and by gateway', async () => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue({
        ...mockMobileMoneyWallet,
        balance: 75000,
      });
      (prisma.walletTransaction as any).groupBy = jest.fn().mockResolvedValue([
        {
          reference_type: 'payment_request:MONETBIL:CG_MTNMOBILEMONEY',
          _sum: { amount: 50000 },
          _count: { _all: 3 },
        },
        {
          reference_type: 'payment_request:PAWAPAY:MTN_MOMO_COG',
          _sum: { amount: 8 },
          _count: { _all: 4 },
        },
        {
          reference_type: 'payment_request:PAWAPAY:AIRTEL_COG',
          _sum: { amount: 25000 },
          _count: { _all: 2 },
        },
      ]);
      (prisma.walletTransaction as any).aggregate = jest
        .fn()
        .mockResolvedValue({
          _sum: { amount: 5000 },
          _count: { _all: 1 },
        });
      (prisma.walletTransaction as any).count = jest.fn().mockResolvedValue(10);

      const result = await service.getMobileMoneyBalance();

      expect(result.balance).toBe(75000);
      expect(result.transactionCount).toBe(10);
      expect(result.credits).toEqual({ amount: 75008, count: 9 });
      expect(result.withdrawals).toEqual({ amount: 5000, count: 1 });
      // Monetbil's and pawaPay's MTN codes are the same network.
      expect(result.networks).toEqual([
        { key: 'MTN', label: 'MTN Mobile Money', amount: 50008, count: 7 },
        { key: 'AIRTEL', label: 'Airtel Money', amount: 25000, count: 2 },
      ]);
      expect(result.gateways).toEqual([
        { key: 'MONETBIL', amount: 50000, count: 3 },
        { key: 'PAWAPAY', amount: 25008, count: 6 },
      ]);
      // Never loads the rows themselves.
      expect((prisma.walletTransaction as any).groupBy).toHaveBeenCalledWith(
        expect.objectContaining({ by: ['reference_type'] }),
      );
    });
  });

  describe('recordMobileMoneyWithdrawal()', () => {
    it('returns new balance and transaction id on success', async () => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue({
        ...mockMobileMoneyWallet,
        balance: 100000,
      });
      const txMock = {
        wallet: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findUnique: jest.fn().mockResolvedValue({ balance: 50000 }),
        },
        walletTransaction: {
          create: jest.fn().mockResolvedValue({ id: 'tx-mm-1' }),
        },
      };
      (prisma.$transaction as jest.Mock).mockImplementationOnce((cb: any) =>
        cb(txMock),
      );

      const result = await service.recordMobileMoneyWithdrawal(
        50000,
        'Bank transfer',
        'REF-123',
      );

      expect(result.walletId).toBe(MM_WALLET_ID);
      expect(result.newBalance).toBe(50000);
      expect(result.transactionId).toBe('tx-mm-1');
      expect(txMock.wallet.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: MM_WALLET_ID, balance: { gte: 50000 } },
        }),
      );
      expect(txMock.walletTransaction.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: WalletTransactionType.MOBILE_MONEY_WITHDRAWAL,
            amount: 50000,
            reference_type: 'withdrawal:REF-123:Bank transfer',
          }),
        }),
      );
    });

    it('throws BadRequestException when balance insufficient', async () => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue({
        ...mockMobileMoneyWallet,
        balance: 100,
      });
      const txMock = {
        wallet: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          findUnique: jest.fn(),
        },
        walletTransaction: { create: jest.fn() },
      };
      (prisma.$transaction as jest.Mock).mockImplementationOnce((cb: any) =>
        cb(txMock),
      );

      await expect(service.recordMobileMoneyWithdrawal(50000)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('listMobileMoneyTransactionsForAdmin()', () => {
    it('returns each inflow with its payer, purpose and references', async () => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue(
        mockMobileMoneyWallet,
      );
      (prisma.walletTransaction as any).findMany = jest.fn().mockResolvedValue([
        {
          id: 'tx-mm-1',
          wallet_id: MM_WALLET_ID,
          type: WalletTransactionType.MOBILE_MONEY_CREDIT,
          amount: 2,
          reference_type: 'payment_request:PAWAPAY:MTN_MOMO_COG',
          reference_id: 'pr-1',
          created_at: new Date('2026-10-15'),
        },
      ]);
      (prisma.walletTransaction as any).count = jest.fn().mockResolvedValue(1);
      (prisma as any).paymentRequest = {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'pr-1',
            description: 'Contact recommandé — Sophie Test',
            request_type: 'RECOMMENDATION_CONTACT',
            phone: '+242060000000',
            gateway_payment_ref: 'dep-1',
            gateway_tx_id: 'mtn-tx-9',
            invoice: { id: 'inv-1' },
            profile: {
              id: 'p-1',
              first_name: 'Jean',
              last_name: 'ITOUA',
              profile_type: 'EMPLOYER',
            },
          },
        ]),
      };

      const result = await service.listMobileMoneyTransactionsForAdmin({
        page: 1,
        limit: 20,
      });

      expect(result.total).toBe(1);
      expect(result.data[0]).toMatchObject({
        gateway: 'PAWAPAY',
        operator: 'MTN_MOMO_COG',
        network: 'MTN',
        amount: 2,
        description: 'Contact recommandé — Sophie Test',
        payerName: 'Jean ITOUA',
        payerProfileType: 'EMPLOYER',
        payerPhone: '+242060000000',
        requestType: 'RECOMMENDATION_CONTACT',
        paymentRequestId: 'pr-1',
        gatewayRef: 'dep-1',
        gatewayTxId: 'mtn-tx-9',
        invoiceId: 'inv-1',
      });
      expect(
        (prisma.walletTransaction.findMany as jest.Mock).mock.calls[0][0].where
          .wallet_id,
      ).toBe(MM_WALLET_ID);
    });

    it('combines the gateway and network filters instead of replacing one', async () => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue(
        mockMobileMoneyWallet,
      );
      (prisma.walletTransaction as any).findMany = jest
        .fn()
        .mockResolvedValue([]);
      (prisma.walletTransaction as any).count = jest.fn().mockResolvedValue(0);

      await service.listMobileMoneyTransactionsForAdmin({
        page: 1,
        limit: 20,
        gateway: 'PAWAPAY',
        network: 'AIRTEL',
      });

      const where = (prisma.walletTransaction.findMany as jest.Mock).mock
        .calls[0][0].where;
      expect(where.AND).toEqual([
        { reference_type: { contains: ':PAWAPAY:' } },
        { reference_type: { contains: 'AIRTEL', mode: 'insensitive' } },
      ]);
    });

    it('finds payments by payer name or phone', async () => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue(
        mockMobileMoneyWallet,
      );
      (prisma.walletTransaction as any).findMany = jest
        .fn()
        .mockResolvedValue([]);
      (prisma.walletTransaction as any).count = jest.fn().mockResolvedValue(0);
      (prisma as any).paymentRequest = {
        findMany: jest.fn().mockResolvedValue([{ id: 'pr-7' }]),
      };

      await service.listMobileMoneyTransactionsForAdmin({
        page: 1,
        limit: 20,
        q: 'itoua',
      });

      const where = (prisma.walletTransaction.findMany as jest.Mock).mock
        .calls[0][0].where;
      expect(where.AND).toEqual([{ reference_id: { in: ['pr-7'] } }]);
    });

    it('applies pagination skip/take math', async () => {
      (prisma.wallet.findFirst as jest.Mock).mockResolvedValue(
        mockMobileMoneyWallet,
      );
      (prisma.walletTransaction as any).findMany = jest
        .fn()
        .mockResolvedValue([]);
      (prisma.walletTransaction as any).count = jest.fn().mockResolvedValue(0);

      await service.listMobileMoneyTransactionsForAdmin({ page: 3, limit: 10 });

      const call = (prisma.walletTransaction.findMany as jest.Mock).mock
        .calls[0][0];
      expect(call.skip).toBe(20);
      expect(call.take).toBe(10);
    });
  });
});
