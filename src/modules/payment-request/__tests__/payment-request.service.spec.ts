import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  PaymentRequestService,
  moneyLabel,
  pickNetworkCurrencies,
} from '../payment-request.service';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { WhatsAppService } from '../../whatsapp/whatsapp.service';
import { WhatsAppFeedbackService } from '../../whatsapp/feedback/whatsapp-feedback.service';
import { ReferralService } from '../../referral/referral.service';
import { ContactRecordService } from '../../contact-unlock/contact-record.service';
import { ExchangeRateService } from '../../../common/services/fx/exchange-rate.service';
import {
  DEFAULT_FX_RULES,
  fakeFx,
} from '../../../common/services/fx/__tests__/fake-fx';
import { LogService } from '../../log/log.service';
import { ConfigService } from '@nestjs/config';
import { MailService } from '../../mail/mail.service';
import { LayoutService } from '../../mail/layout.service';
import { PaymentService } from '../../payments/payment.service';
import { SystemConfigService } from '../../system-config/system-config.service';
import { PaymentRequestStatus, PaymentRequestType } from '@prisma/client';
import { WalletService } from '../../wallet/wallet.service';
import { PaymentStatusGateway } from '../../ws-notifications/payment-status.gateway';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { BotNotificationService } from '../../bot/services/bot-notification.service';
import { ContactUnlockService } from '../../contact-unlock/contact-unlock.service';
import { InvoiceService } from '../../invoice/invoice.service';
import { StorageService } from '../../../common/services/storage/storage.service';
import { QueueService } from '../../../common/services/queue/queue.service';
import { PaymentGatewayService } from '../../../common/services/payment/payment-gateway.service';
import { PAWAPAY_METADATA } from '../../../common/services/payment/providers/pawapay-payment.gateway';
import { MTN_MOMO_METADATA } from '../../../common/services/payment/providers/mtn-momo-payment.gateway';
import { inAppNotifications } from '../../profile-notification/__tests__/in-app-notifications';

const PROFILE_ID = 'profile-uuid-1';
const REQUEST_ID = 'req-uuid-1';
const ADMIN_ID = 'admin-uuid-1';
const TOKEN = 'abc123token';

const mockProfile = {
  id: PROFILE_ID,
  first_name: 'Alice',
  last_name: 'Dupont',
  email: 'alice@example.com',
  phone: '+24200000001',
  status: 'ACTIVE',
  profile_type: 'WORKER',
};

function makeRequest(
  status: PaymentRequestStatus,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: REQUEST_ID,
    profile_id: PROFILE_ID,
    token: TOKEN,
    status,
    payment_reference: null,
    proof_images: [],
    rejection_note: null,
    penalty_ids: [],
    created_at: new Date(),
    updated_at: new Date(),
    profile: mockProfile,
    ...overrides,
  };
}

describe('PaymentRequestService', () => {
  let service: PaymentRequestService;
  let prisma: jest.Mocked<PrismaService>;
  let whatsApp: jest.Mocked<WhatsAppService>;
  let log: jest.Mocked<LogService>;
  let configService: jest.Mocked<ConfigService>;

  beforeEach(async () => {
    const mockPrismaService = {
      profile: { findUnique: jest.fn(), update: jest.fn() },
      penalty: { count: jest.fn() },
      paymentRequest: {
        create: jest.fn(),
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn(),
      },
      $transaction: jest
        .fn()
        .mockImplementation((ops: unknown[]) =>
          Promise.resolve(ops.map(() => ({}))),
        ),
    };

    const mockWhatsApp = {
      sendTextMessage: jest.fn().mockResolvedValue(true),
      sendMediaMessage: jest.fn().mockResolvedValue(true),
    };

    const mockLog = {
      create: jest.fn().mockResolvedValue({}),
    };

    const mockConfig = {
      get: jest.fn().mockReturnValue('http://localhost:3000'),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentRequestService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: WhatsAppService, useValue: mockWhatsApp },
        {
          // The recommendation reveal mints one of these per send; the token is
          // what ties a submitted feedback Flow back to the payer.
          provide: WhatsAppFeedbackService,
          useValue: { mintFlowToken: jest.fn(() => 'fb_profile-1_uuid') },
        },
        {
          provide: ReferralService,
          useValue: {
            settleForReferee: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: ContactRecordService,
          useValue: { record: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: ExchangeRateService, useValue: fakeFx() },
        { provide: LogService, useValue: mockLog },
        { provide: ConfigService, useValue: mockConfig },
        {
          provide: MailService,
          useValue: {
            sendMail: jest.fn().mockResolvedValue(undefined),
            sendActivationEmail: jest.fn(),
            sendKycRejectedEmail: jest.fn(),
            sendKycApprovedEmail: jest.fn(),
          },
        },
        {
          provide: PaymentService,
          useValue: {
            makePayment: jest.fn().mockResolvedValue({ paymentId: 'pay-1' }),
          },
        },
        {
          provide: SystemConfigService,
          useValue: {
            getRaw: jest.fn().mockResolvedValue('5000'),
            get: jest.fn().mockResolvedValue(''),
            getPaymentGatewayDriver: jest.fn().mockResolvedValue('PAWAPAY'),
            getFxRules: jest.fn().mockResolvedValue(DEFAULT_FX_RULES),
            unverifiedCanWork: jest.fn().mockResolvedValue(true),
          },
        },
        {
          provide: WalletService,
          useValue: {
            getOrCreateSystemWallet: jest
              .fn()
              .mockResolvedValue({ id: 'sys-wallet' }),
            getOrCreateMobileMoneyWallet: jest
              .fn()
              .mockResolvedValue({ id: 'mm-wallet' }),
            getProfileWalletBalance: jest.fn().mockResolvedValue(0),
          },
        },
        {
          provide: PaymentGatewayService,
          useValue: {
            initiatePayment: jest.fn(),
            checkPaymentStatus: jest.fn(),
            // The suite drives pawaPay-shaped operators, so the active gateway
            // has to be one that accepts them.
            getActiveMetadata: jest.fn().mockReturnValue(PAWAPAY_METADATA),
            // What the account's live configuration would say, with each
            // network's calling code.
            depositOperators: jest.fn().mockResolvedValue(
              PAWAPAY_METADATA.operators.map((o) => ({
                ...o,
                dialCode: o.country === 'CMR' ? '237' : '242',
              })),
            ),
            getActiveMetadataOrNull: jest
              .fn()
              .mockReturnValue(PAWAPAY_METADATA),
            listAvailable: jest
              .fn()
              .mockReturnValue([PAWAPAY_METADATA, MTN_MOMO_METADATA]),
            handleWebhookPayload: jest.fn().mockResolvedValue({
              gatewayRef: null,
              status: 'PENDING',
              transactionId: null,
            }),
          },
        },
        {
          provide: PaymentStatusGateway,
          useValue: { emitPaymentStatus: jest.fn() },
        },
        {
          provide: LayoutService,
          useValue: {
            wrap: jest
              .fn()
              .mockImplementation((html: string) => Promise.resolve(html)),
          },
        },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        {
          provide: BotNotificationService,
          useValue: {
            sendContactUnlockedNotification: jest
              .fn()
              .mockResolvedValue(undefined),
          },
        },
        {
          provide: ContactUnlockService,
          useValue: { payUnlock: jest.fn(), getContactsIfUnlocked: jest.fn() },
        },
        {
          provide: InvoiceService,
          useValue: {
            create: jest.fn().mockResolvedValue({ id: 'inv-1' }),
            downloadAsAdmin: jest.fn().mockResolvedValue({
              buffer: Buffer.from('pdf'),
              filename: 'invoice.pdf',
            }),
          },
        },
        {
          provide: StorageService,
          useValue: {
            upload: jest.fn().mockResolvedValue({
              url: 'https://cdn.example.com/invoice.pdf',
            }),
          },
        },
        {
          provide: QueueService,
          useValue: { addJob: jest.fn().mockResolvedValue('job-1') },
        },
      ],
    }).compile();

    service = module.get<PaymentRequestService>(PaymentRequestService);
    prisma = module.get(PrismaService);
    whatsApp = module.get(WhatsAppService);
    log = module.get(LogService);
    configService = module.get(ConfigService);
  });

  describe('createPaymentUrl()', () => {
    it('creates payment request and returns URL', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);
      (prisma.paymentRequest.create as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING),
      );

      const url = await service.createPaymentUrl(
        PROFILE_ID,
        5000,
        'Test payment',
        PaymentRequestType.PENALTY_BATCH,
      );

      expect(prisma.paymentRequest.create).toHaveBeenCalled();
      expect(url).toContain('/pay/');
    });
  });

  describe('getByToken()', () => {
    it('returns request info for PENDING request', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING),
      );

      const result = await service.getByToken(TOKEN);

      expect(result.id).toBe(REQUEST_ID);
      expect(result.profileName).toBe('Alice Dupont');
    });

    it.each([
      ['CG', 'COG'],
      ['CM', 'CMR'],
      ['FR', null],
      [null, null],
    ])(
      "gives the payer's country %s as %s, for the operators to offer",
      async (alpha2, alpha3) => {
        (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
          makeRequest(PaymentRequestStatus.PENDING, {
            profile: { ...mockProfile, country_code: alpha2 },
          }),
        );
        expect((await service.getByToken(TOKEN)).payerCountry).toBe(alpha3);
      },
    );

    it('throws NotFoundException when token not found', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(service.getByToken('invalid')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws BadRequestException when request is already APPROVED', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.APPROVED),
      );

      await expect(service.getByToken(TOKEN)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('still serves a REJECTED request: the payer declined, and may try again', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.REJECTED),
      );

      expect((await service.getByToken(TOKEN)).status).toBe(
        PaymentRequestStatus.REJECTED,
      );
    });

    it('says why the last attempt was refused', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.REJECTED, {
          rejection_note: 'INSUFFICIENT_BALANCE',
        }),
      );

      const result = await service.getByToken(TOKEN);
      expect(result.failureCode).toBe('INSUFFICIENT_BALANCE');
      expect(result.failureReason).toMatch(/Solde mobile money insuffisant/);
    });

    it('gives no reason for a request not refused', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING, {
          rejection_note: 'INSUFFICIENT_BALANCE',
        }),
      );

      expect((await service.getByToken(TOKEN)).failureReason).toBeNull();
    });
  });

  describe('submitPayment()', () => {
    it('updates status to SUBMITTED', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING),
      );
      (prisma.paymentRequest.update as jest.Mock).mockResolvedValue({});

      const result = await service.submitPayment(TOKEN, {
        paymentReference: 'REF-123',
        proofImages: ['https://img.com/proof.jpg'],
      });

      expect(prisma.paymentRequest.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: PaymentRequestStatus.SUBMITTED,
          }),
        }),
      );
      expect(result.message).toBeDefined();
    });

    it('throws NotFoundException when token not found', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(service.submitPayment('bad-token', {})).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws BadRequestException when not PENDING', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.SUBMITTED),
      );

      await expect(service.submitPayment(TOKEN, {})).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('initiatePayment()', () => {
    it('throws NotFoundException when token not found', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(
        service.initiatePayment(TOKEN, '237600000001', 'MTN_MOMO_COG'),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException when request is not PENDING', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PROCESSING),
      );

      await expect(
        service.initiatePayment(TOKEN, '237600000001', 'MTN_MOMO_COG'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('a contact-unlock payment for a closed attempt', () => {
    const attempt = (over: Record<string, unknown> = {}) => ({
      status: 'PENDING_EMPLOYER',
      expires_at: new Date(Date.now() + 3_600_000),
      employer_id: PROFILE_ID,
      employer_paid: false,
      worker_paid: false,
      job_offer: { deleted_at: null },
      ...over,
    });

    it.each([
      ['closed', { status: 'CONVERTED_TO_CREDIT' }],
      ['expired', { expires_at: new Date(Date.now() - 1000) }],
      ['already paid by this side', { employer_paid: true }],
      ['for an archived offer', { job_offer: { deleted_at: new Date() } }],
    ])('is never charged when %s', async (_label, over) => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING, {
          amount: 500,
          contact_unlock_attempt_id: 'att-1',
        }),
      );
      (prisma as any).contactUnlockAttempt = {
        findUnique: jest.fn().mockResolvedValue(attempt(over)),
      };
      await expect(
        service.initiatePayment(TOKEN, '+242061234567', 'MTN_MOMO_COG'),
      ).rejects.toThrow('n’attend plus de paiement');
      expect(prisma.paymentRequest.updateMany).not.toHaveBeenCalled();
    });

    it('gives a captured payment back once when the unlock refuses it', async () => {
      const wallet = (service as any).walletService;
      wallet.refundProfileWallet = jest.fn().mockResolvedValue(undefined);
      (service as any).contactUnlockService.payUnlock = jest
        .fn()
        .mockRejectedValue(
          new BadRequestException('Cette tentative de déverrouillage a expiré'),
        );
      const findFirst = jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'wt-1' });
      (prisma as any).walletTransaction = { findFirst };
      const request = makeRequest(PaymentRequestStatus.APPROVED, {
        amount: 500,
        contact_unlock_attempt_id: 'att-1',
      });

      await (service as any).handleContactUnlockPostPayment(request);
      await (service as any).handleContactUnlockPostPayment(request);

      expect(wallet.refundProfileWallet).toHaveBeenCalledTimes(1);
      expect(wallet.refundProfileWallet).toHaveBeenCalledWith(
        PROFILE_ID,
        500,
        'CONTACT_UNLOCK_CREDIT_CONVERSION',
        'payment_request',
        REQUEST_ID,
      );
      expect(log.create).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'CONTACT_UNLOCK_PAYMENT_REFUNDED' }),
      );
    });

    it('keeps a payment on a transient failure, for the retry', async () => {
      const wallet = (service as any).walletService;
      wallet.refundProfileWallet = jest.fn();
      (service as any).contactUnlockService.payUnlock = jest
        .fn()
        .mockRejectedValue(new Error('connection reset'));
      await (service as any).handleContactUnlockPostPayment(
        makeRequest(PaymentRequestStatus.APPROVED, {
          amount: 500,
          contact_unlock_attempt_id: 'att-1',
        }),
      );
      expect(wallet.refundProfileWallet).not.toHaveBeenCalled();
    });
  });

  describe('handlePaymentCallback()', () => {
    it('returns early when payment ref not found', async () => {
      (prisma.paymentRequest.findFirst as jest.Mock).mockResolvedValue(null);

      await expect(
        service.handlePaymentCallback({
          payment_ref: 'unknown',
          status: '1',
          amount: '5000',
          phone: '237600000001',
        }),
      ).resolves.not.toThrow();
    });
  });

  describe('getList()', () => {
    it('returns paginated list', async () => {
      (prisma.paymentRequest.findMany as jest.Mock).mockResolvedValue([
        makeRequest(PaymentRequestStatus.PENDING),
      ]);
      (prisma.paymentRequest.count as jest.Mock).mockResolvedValue(1);

      const result = await service.getList({ page: 1, limit: 10 });

      expect(result.data).toHaveLength(1);
      expect(result.total).toBe(1);
    });

    it('filters by status', async () => {
      (prisma.paymentRequest.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.paymentRequest.count as jest.Mock).mockResolvedValue(0);
      const result = await service.getList({
        page: 1,
        limit: 10,
        status: PaymentRequestStatus.APPROVED,
      });
      expect(result.data).toHaveLength(0);
    });

    it('filters by q', async () => {
      (prisma.paymentRequest.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.paymentRequest.count as jest.Mock).mockResolvedValue(0);
      const result = await service.getList({ page: 1, limit: 10 });
      expect(result.total).toBe(0);
    });
  });

  /**
   * The DTO accepts any code the registry knows; only the service can tell
   * whether it fits the gateway this deployment actually runs on.
   */
  describe('initiatePayment() - operator must match the active gateway', () => {
    const pendingRequest = () =>
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING, { amount: 5000 }),
      );

    it('rejects an operator the active gateway does not accept', async () => {
      pendingRequest();
      await expect(
        // A real code — but Airtel's, on a build running MTN MoMo.
        service.initiatePayment(TOKEN, '+242001', 'AIRTEL_COG_TYPO'),
      ).rejects.toThrow(/Opérateur invalide pour pawaPay/);
      // Rejected before the request is claimed, so the payer can retry.
      expect(prisma.paymentRequest.updateMany).not.toHaveBeenCalled();
    });

    it("rejects a network of another country than the number's", async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING, {
          amount: 5000,
          profile: { ...mockProfile, country_code: 'CM' },
        }),
      );
      await expect(
        // A Congolese number on a Cameroonian network.
        service.initiatePayment(TOKEN, '+242061234567', 'MTN_MOMO_CMR'),
      ).rejects.toThrow(
        'Cet opérateur ne correspond pas au pays de ce numéro.',
      );
      expect(prisma.paymentRequest.updateMany).not.toHaveBeenCalled();
    });

    it("accepts another country's network when the number is from there", async () => {
      // Lives in Congo, pays with a Cameroonian number: the checkout lets them
      // switch country, and the number is what the network charges.
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING, {
          amount: 5000,
          profile: { ...mockProfile, country_code: 'CG' },
        }),
      );
      await service
        .initiatePayment(TOKEN, '+237677123456', 'MTN_MOMO_CMR')
        .catch(() => undefined);
      expect(prisma.paymentRequest.updateMany).toHaveBeenCalled();
    });

    it("accepts a local number: the gateway puts it in the network's country form", async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING, {
          amount: 5000,
          profile: { ...mockProfile, country_code: 'CG' },
        }),
      );
      await service
        .initiatePayment(TOKEN, '677123456', 'MTN_MOMO_CMR')
        .catch(() => undefined);
      expect(prisma.paymentRequest.updateMany).toHaveBeenCalled();
    });

    it("accepts a network of the payer's own country", async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING, {
          amount: 5000,
          profile: { ...mockProfile, country_code: 'CM' },
        }),
      );
      await service
        .initiatePayment(TOKEN, '+237677123456', 'MTN_MOMO_CMR')
        .catch(() => undefined);
      // Got past the operator check: the request was claimed.
      expect(prisma.paymentRequest.updateMany).toHaveBeenCalled();
    });

    it('charges a network in its own franc: XOF for Bénin', async () => {
      const paymentGateway = (service as any).paymentGateway;
      (paymentGateway.depositOperators as jest.Mock).mockResolvedValueOnce([
        {
          code: 'MTN_MOMO_BEN',
          label: 'MTN',
          country: 'BEN',
          dialCode: '229',
          currency: 'XOF',
        },
      ]);
      pendingRequest();
      (paymentGateway.initiatePayment as jest.Mock).mockResolvedValueOnce({
        gatewayRef: 'dep-ben',
      });

      await service
        .initiatePayment(TOKEN, '+22997123456', 'MTN_MOMO_BEN')
        .catch(() => undefined);

      expect(paymentGateway.initiatePayment).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 5000, currency: 'XOF' }),
      );
    });

    it('rejects a missing operator when the gateway routes by network', async () => {
      pendingRequest();
      await expect(
        service.initiatePayment(TOKEN, '+242001', ''),
      ).rejects.toThrow(/Opérateur invalide pour pawaPay/);
    });

    it('accepts any operator when the gateway serves a single network', async () => {
      pendingRequest();
      const paymentGateway = (service as any).paymentGateway;
      paymentGateway.getActiveMetadata = jest
        .fn()
        .mockReturnValue(MTN_MOMO_METADATA);
      paymentGateway.initiatePayment = jest
        .fn()
        .mockResolvedValue({ gatewayRef: 'gw-1' });
      (prisma.paymentRequest.update as jest.Mock).mockResolvedValue({});
      (service as any).queueService.addJob = jest.fn().mockResolvedValue(null);

      // MTN MoMo ignores the field, so an empty operator must not block it.
      const result = await service.initiatePayment(TOKEN, '+242001', '');
      expect(result.success).toBe(true);
    });
  });

  describe('payments outside the CFA zone', () => {
    const DRC = [
      {
        code: 'ORANGE_COD',
        label: 'Orange',
        country: 'COD',
        dialCode: '243',
        currency: 'CDF',
        decimals: 0,
        minAmount: 10,
        maxAmount: 1000000,
      },
      {
        code: 'ORANGE_COD',
        label: 'Orange',
        country: 'COD',
        dialCode: '243',
        currency: 'USD',
        decimals: 2,
        minAmount: 0.01,
        maxAmount: 2500,
      },
    ];
    const pending = () =>
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING, { amount: 5000 }),
      );

    beforeEach(() => {
      (service as any).fx = fakeFx({ USD: 0.001701, CDF: 3.974701 });
      (
        (service as any).paymentGateway.depositOperators as jest.Mock
      ).mockResolvedValue(DRC);
    });

    afterEach(() => {
      (service as any).fx = fakeFx();
      (
        (service as any).paymentGateway.depositOperators as jest.Mock
      ).mockResolvedValue(
        PAWAPAY_METADATA.operators.map((o) => ({
          ...o,
          dialCode: o.country === 'CMR' ? '237' : '242',
        })),
      );
    });

    it('charges a DRC network in dollars, converted and rounded, and records it', async () => {
      pending();
      const gw = (service as any).paymentGateway;
      gw.initiatePayment.mockResolvedValueOnce({ gatewayRef: 'dep-cd' });

      await service
        .initiatePayment(TOKEN, '+243810000000', 'ORANGE_COD')
        .catch(() => undefined);

      // 5 000 XAF × 0.001701 = 8.505 → $9 (cents above .50, rounded up)
      expect(gw.initiatePayment).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 9, currency: 'USD' }),
      );
      expect(prisma.paymentRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            charged_currency: 'USD',
            charged_amount: 9,
            fx_per_xaf: 0.001701,
          }),
        }),
      );
    });

    it("refuses a charge under the network's minimum, before claiming the request", async () => {
      pending();
      (
        (service as any).paymentGateway.depositOperators as jest.Mock
      ).mockResolvedValue([{ ...DRC[1], minAmount: 10 }]);

      await expect(
        service.initiatePayment(TOKEN, '+243810000000', 'ORANGE_COD'),
      ).rejects.toThrow('moins de 10 USD');
      expect(prisma.paymentRequest.updateMany).not.toHaveBeenCalled();
    });

    it('does not offer a network whose currency has no fresh rate', async () => {
      (service as any).fx = fakeFx();
      const result = await service.listGateways();
      expect(result.gateways[0].operators).toEqual([]);
    });

    it('shows the page the price in each currency on offer', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING, { amount: 5000 }),
      );
      const page = await service.getByToken(TOKEN);
      expect(page.prices).toEqual([{ currency: 'USD', amount: 9 }]);
    });

    it("gives a country's payers its preferred currency, and XAF elsewhere", async () => {
      await expect(service.currencyFor('CD')).resolves.toMatchObject({
        currency: 'USD',
        perXaf: 0.001701,
        decimals: 2,
        significantDigits: 2,
      });
      await expect(service.currencyFor('FR')).resolves.toMatchObject({
        currency: 'XAF',
        perXaf: 1,
      });
    });

    it('converts prices for display exactly as checkout charges them', async () => {
      const res = await service.localPricesFor('CD', [100, 500, 5000]);
      expect(res.currency).toBe('USD');
      // 0.17 → $0.50, 0.85 → $1, 8.505 → $9: the same as the charge above.
      expect(res.prices).toEqual([
        { xaf: 100, amount: 0.5 },
        { xaf: 500, amount: 1 },
        { xaf: 5000, amount: 9 },
      ]);
    });

    it('keeps FCFA prices as set where nothing converts', async () => {
      const res = await service.localPricesFor('FR', [1250]);
      expect(res).toMatchObject({
        currency: 'XAF',
        prices: [{ xaf: 1250, amount: 1250 }],
      });
    });

    describe('wallet top-up in the payer currency', () => {
      const inCountry = (country_code: string) =>
        (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
          country_code,
        });

      it('offers a DRC payer round dollar amounts, bounds in dollars', async () => {
        inCountry('CD');
        await expect(
          service.topUpOptionsForProfile(PROFILE_ID),
        ).resolves.toEqual({
          currency: 'USD',
          decimals: 2,
          min: 0.86,
          max: 850.5,
          presets: [2, 5, 10, 20],
        });
      });

      it('offers francs as set in the CFA zone', async () => {
        inCountry('CG');
        await expect(
          service.topUpOptionsForProfile(PROFILE_ID),
        ).resolves.toMatchObject({
          currency: 'XAF',
          min: 500,
          max: 500_000,
          presets: [1000, 2500, 5000, 10_000],
        });
      });

      it('credits the XAF value of the dollars and fixes the charge', async () => {
        inCountry('CD');
        const token = await service.createWalletTopUp(PROFILE_ID, 5, 'USD');

        expect(typeof token).toBe('string');
        expect(token).not.toContain('/');
        // 5 / 0.001701 = 2939.4 → 2939 XAF, rounded down.
        expect(prisma.paymentRequest.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            amount: 2939,
            request_type: PaymentRequestType.WALLET_TOP_UP,
            quoted_currency: 'USD',
            quoted_amount: 5,
            description: expect.stringMatching(
              /^Recharge du portefeuille — 5\s\$$/,
            ),
          }),
        });
      });

      it('still takes francs from an older app, with no fixed charge', async () => {
        inCountry('CD');
        await service.createWalletTopUp(PROFILE_ID, 5000);
        const { data } = (prisma.paymentRequest.create as jest.Mock).mock
          .calls[0][0];
        expect(data).toMatchObject({ amount: 5000 });
        expect(data.quoted_currency).toBeUndefined();
      });

      it.each([
        [0.5, 'Le minimum est de 0,86'],
        [900, 'Le maximum est de 850,50'],
        [5.123, 'Au plus 2 chiffres après la virgule.'],
      ])('refuses %p $', async (amount, message) => {
        inCountry('CD');
        await expect(
          service.createWalletTopUp(PROFILE_ID, amount, 'USD'),
        ).rejects.toThrow(message);
        expect(prisma.paymentRequest.create).not.toHaveBeenCalled();
      });

      it('refuses a currency that is not the payer one', async () => {
        inCountry('CG');
        await expect(
          service.createWalletTopUp(PROFILE_ID, 5, 'USD'),
        ).rejects.toThrow('La devise de la recharge a changé');
      });

      it('refuses francs out of range', async () => {
        inCountry('CG');
        await expect(
          service.createWalletTopUp(PROFILE_ID, 100),
        ).rejects.toThrow('Le minimum est de 500 FCFA.');
      });

      const quoted = () =>
        (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
          makeRequest(PaymentRequestStatus.PENDING, {
            amount: 5000,
            quoted_currency: 'USD',
            quoted_amount: 5,
          }),
        );

      it('charges the fixed dollars, not the XAF converted again', async () => {
        quoted();
        const gw = (service as any).paymentGateway;
        gw.initiatePayment.mockResolvedValueOnce({ gatewayRef: 'dep-cd' });

        await service
          .initiatePayment(TOKEN, '+243810000000', 'ORANGE_COD')
          .catch(() => undefined);

        // 5 000 XAF would convert to $9; the payer chose $5.
        expect(gw.initiatePayment).toHaveBeenCalledWith(
          expect.objectContaining({ amount: 5, currency: 'USD' }),
        );
        expect(prisma.paymentRequest.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              charged_currency: 'USD',
              charged_amount: 5,
              fx_per_xaf: 0.001701,
            }),
          }),
        );
      });

      it('shows the pay page the fixed amount', async () => {
        quoted();
        const page = await service.getByToken(TOKEN);
        expect(page.prices).toEqual([{ currency: 'USD', amount: 5 }]);
      });
    });
  });

  describe('pickNetworkCurrencies', () => {
    const op = (code: string, currency: string) => ({
      code,
      label: code,
      currency,
    });

    it('offers each network once, in the preferred currency, else a CFA franc', () => {
      const picked = pickNetworkCurrencies(
        [
          op('ORANGE_COD', 'CDF'),
          op('ORANGE_COD', 'USD'),
          op('MTN_MOMO_COG', 'XAF'),
          op('MPESA_KEN', 'KES'),
        ],
        ['USD'],
        () => true,
      );
      expect(picked.map((o) => `${o.code} ${o.currency}`)).toEqual([
        'ORANGE_COD USD',
        'MTN_MOMO_COG XAF',
        'MPESA_KEN KES',
      ]);
    });

    it('falls back to a currency it can price', () => {
      const picked = pickNetworkCurrencies(
        [op('ORANGE_COD', 'CDF'), op('ORANGE_COD', 'USD')],
        ['USD'],
        (c) => c !== 'USD',
      );
      expect(picked.map((o) => o.currency)).toEqual(['CDF']);
    });
  });

  it('says amounts to a payer', () => {
    expect(moneyLabel(1000, 'XAF')).toBe('1\u202f000 FCFA');
    expect(moneyLabel(1.7, 'USD')).toBe('1,7 USD');
  });

  describe('listGateways()', () => {
    it('reports the active gateway alongside every registered one', async () => {
      const result = await service.listGateways();
      expect(result.active).toBe('PAWAPAY');
      expect(result.gateways.map((g) => g.key)).toEqual([
        'PAWAPAY',
        'MTN_MOMO',
      ]);
    });

    it("gives the live gateway the account's live networks, not its declared list", async () => {
      const paymentGateway = (service as any).paymentGateway;
      (paymentGateway.depositOperators as jest.Mock).mockResolvedValueOnce([
        {
          code: 'AIRTEL_GAB',
          label: 'Airtel',
          country: 'GAB',
          dialCode: '241',
        },
      ]);
      const result = await service.listGateways();
      expect(result.gateways[0].operators.map((o) => o.code)).toEqual([
        'AIRTEL_GAB',
      ]);
      expect(paymentGateway.depositOperators).toHaveBeenCalled();
    });
  });

  describe('initiatePayment() - more branches', () => {
    it('throws BadRequestException when amount is null', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING, { amount: null }),
      );
      await expect(
        service.initiatePayment(TOKEN, '+242001', 'MTN_MOMO_COG'),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws when updateMany count=0 (already processing)', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING, { amount: 5000 }),
      );
      (prisma.paymentRequest.updateMany as jest.Mock).mockResolvedValue({
        count: 0,
      });
      await expect(
        service.initiatePayment(TOKEN, '+242001', 'MTN_MOMO_COG'),
      ).rejects.toThrow(BadRequestException);
    });

    it('claims a declined (REJECTED) request again, under a fresh reference', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.REJECTED, { amount: 5000 }),
      );
      (prisma.paymentRequest.updateMany as jest.Mock).mockResolvedValue({
        count: 1,
      });
      (prisma.paymentRequest.update as jest.Mock).mockResolvedValue({});
      const paymentGateway = (service as any).paymentGateway;
      paymentGateway.initiatePayment = jest
        .fn()
        .mockResolvedValue({ gatewayRef: 'gw-ref-2' });
      (service as any).queueService.addJob = jest
        .fn()
        .mockResolvedValue(undefined);

      const result = await service.initiatePayment(
        TOKEN,
        '+242001',
        'MTN_MOMO_COG',
      );

      expect(result.success).toBe(true);
      expect(prisma.paymentRequest.updateMany).toHaveBeenCalledWith({
        where: {
          id: expect.any(String),
          status: {
            in: [PaymentRequestStatus.PENDING, PaymentRequestStatus.REJECTED],
          },
        },
        data: expect.objectContaining({
          status: PaymentRequestStatus.PROCESSING,
          gateway_payment_ref: null,
          gateway_tx_id: null,
        }),
      });
    });

    it('reverts to PENDING when gateway fails', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING, { amount: 5000 }),
      );
      (prisma.paymentRequest.updateMany as jest.Mock).mockResolvedValue({
        count: 1,
      });
      const paymentGateway = (service as any).paymentGateway;
      paymentGateway.initiatePayment = jest
        .fn()
        .mockRejectedValueOnce(new Error('Gateway error'));
      await expect(
        service.initiatePayment(TOKEN, '+242001', 'MTN_MOMO_COG'),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.paymentRequest.updateMany).toHaveBeenCalledTimes(2); // original + revert
    });

    it('succeeds and returns success=true', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING, { amount: 5000 }),
      );
      (prisma.paymentRequest.updateMany as jest.Mock).mockResolvedValue({
        count: 1,
      });
      (prisma.paymentRequest.update as jest.Mock).mockResolvedValue({});
      const paymentGateway = (service as any).paymentGateway;
      paymentGateway.initiatePayment = jest
        .fn()
        .mockResolvedValue({ gatewayRef: 'gw-ref-1' });
      const queueService = (service as any).queueService;
      queueService.addJob = jest.fn().mockResolvedValue(undefined);
      const result = await service.initiatePayment(
        TOKEN,
        '+242001',
        'MTN_MOMO_COG',
      );
      expect(result.success).toBe(true);
    });

    it('succeeds without gatewayRef (no queue job)', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING, { amount: 5000 }),
      );
      (prisma.paymentRequest.updateMany as jest.Mock).mockResolvedValue({
        count: 1,
      });
      (prisma.paymentRequest.update as jest.Mock).mockResolvedValue({});
      const paymentGateway = (service as any).paymentGateway;
      paymentGateway.initiatePayment = jest
        .fn()
        .mockResolvedValue({ gatewayRef: null });
      const result = await service.initiatePayment(
        TOKEN,
        '+242001',
        'MTN_MOMO_COG',
      );
      expect(result.success).toBe(true);
    });
  });

  describe('handlePaymentCallback() - more branches', () => {
    it('returns received=true when gatewayRef missing', async () => {
      const paymentGateway = (service as any).paymentGateway;
      paymentGateway.handleWebhookPayload = jest.fn().mockResolvedValue({
        gatewayRef: null,
        status: 'PENDING',
        transactionId: null,
      });
      const result = await service.handlePaymentCallback({ status: '0' });
      expect(result.received).toBe(true);
    });

    it('returns received=true when request not found', async () => {
      const paymentGateway = (service as any).paymentGateway;
      paymentGateway.handleWebhookPayload = jest.fn().mockResolvedValue({
        gatewayRef: 'gw-ref',
        status: 'COMPLETED',
        transactionId: 'tx-1',
      });
      (prisma.paymentRequest.findFirst as jest.Mock).mockResolvedValue(null);
      const result = await service.handlePaymentCallback({ status: '1' });
      expect(result.received).toBe(true);
    });

    it('returns received=true for PENDING status', async () => {
      const paymentGateway = (service as any).paymentGateway;
      paymentGateway.handleWebhookPayload = jest.fn().mockResolvedValue({
        gatewayRef: 'gw-ref',
        status: 'PENDING',
        transactionId: null,
      });
      (prisma.paymentRequest.findFirst as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PROCESSING),
      );
      const result = await service.handlePaymentCallback({ status: '0' });
      expect(result.received).toBe(true);
    });
  });

  describe('processApprovedPaymentById()', () => {
    it('returns early when request not found', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(null);
      await service.processApprovedPaymentById(REQUEST_ID); // no throw
    });

    it('returns early when request is APPROVED', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.APPROVED),
      );
      await service.processApprovedPaymentById(REQUEST_ID); // no throw
    });

    it('returns early when request is REJECTED', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.REJECTED),
      );
      await service.processApprovedPaymentById(REQUEST_ID); // no throw
    });

    it('processes PENDING request through full payment pipeline', async () => {
      const fullRequest = {
        ...makeRequest(PaymentRequestStatus.PENDING),
        amount: 5000,
        request_type: PaymentRequestType.PENALTY_BATCH,
        contact_unlock_attempt_id: null,
        recommendation_worker_id: null,
        description: 'Penalty payment',
        gateway_payment_ref: null,
        profile: {
          ...mockProfile,
          phone: '+24200000001',
          email: 'alice@example.com',
          first_name: 'Alice',
          last_name: 'Dupont',
        },
      };

      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        fullRequest,
      );

      // Setup tx mock for persistApprovedPayment
      const txMock = {
        paymentRequest: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        payment: { create: jest.fn().mockResolvedValue({}) },
        walletTransaction: { create: jest.fn().mockResolvedValue({}) },
        wallet: { update: jest.fn().mockResolvedValue({}) },
        domainEvent: { create: jest.fn().mockResolvedValue({}) },
        penalty: {
          updateMany: jest.fn().mockResolvedValue({}),
          count: jest.fn().mockResolvedValue(0),
        },
        profile: { update: jest.fn().mockResolvedValue({}) },
      };

      (prisma.$transaction as jest.Mock).mockImplementation(async (cb) => {
        if (typeof cb === 'function') return cb(txMock);
        return Promise.resolve([]);
      });

      // Mock systemConfig.getFees
      const systemConfig = (service as any).systemConfig;
      if (systemConfig) {
        systemConfig.getFees = jest
          .fn()
          .mockResolvedValue({ billingBlockThreshold: 2 });
      }

      // Mock botNotification.sendMessage
      const botNotification = (service as any).botNotification;
      if (botNotification) {
        botNotification.sendMessage = jest.fn().mockResolvedValue(undefined);
      }

      // Mock contactUnlock
      const contactUnlock = (service as any).contactUnlock;
      if (contactUnlock) {
        contactUnlock.payUnlock = jest.fn().mockResolvedValue(undefined);
        contactUnlock.getContactsIfUnlocked = jest.fn().mockResolvedValue(null);
      }

      await service.processApprovedPaymentById(REQUEST_ID);
      // Should complete without throwing

      const emit = (service as any).eventEmitter.emit as jest.Mock;
      const [payload] = inAppNotifications(emit, 'PAYMENT_SUCCEEDED');
      expect(payload).toMatchObject({
        recipientId: fullRequest.profile_id,
        input: { amount: 5000, kind: 'PENALTY' },
      });
    });

    it('handles already-processed payment (count=0 from tx)', async () => {
      const fullRequest = {
        ...makeRequest(PaymentRequestStatus.PENDING),
        amount: 5000,
        request_type: PaymentRequestType.PENALTY_BATCH,
        contact_unlock_attempt_id: null,
        recommendation_worker_id: null,
        description: 'Penalty payment',
        gateway_payment_ref: null,
        profile: { ...mockProfile, phone: null, email: null },
      };
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        fullRequest,
      );
      const txMock = {
        paymentRequest: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        }, // already processed
        payment: { create: jest.fn() },
        walletTransaction: { create: jest.fn() },
        wallet: { update: jest.fn() },
        domainEvent: { create: jest.fn().mockResolvedValue({}) },
      };
      (prisma.$transaction as jest.Mock).mockImplementation(async (cb) => {
        if (typeof cb === 'function') return cb(txMock);
        return Promise.resolve([]);
      });
      await service.processApprovedPaymentById(REQUEST_ID);

      // Another thread won the claim and notifies; this one must not.
      const emit = (service as any).eventEmitter.emit as jest.Mock;
      expect(inAppNotifications(emit, 'PAYMENT_SUCCEEDED')).toHaveLength(0);
    });
  });

  /**
   * « S'entraîner à l'entretien » bought from an invitation link: a payment
   * with no account behind it. The money is booked like any other; nothing
   * that reaches a profile runs.
   */
  describe('a payment made without an account', () => {
    const guestRequest = (overrides: Record<string, unknown> = {}) => ({
      ...makeRequest(PaymentRequestStatus.PENDING),
      profile_id: null,
      profile: null,
      amount: 1000,
      request_type: PaymentRequestType.INTERVIEW_PRACTICE,
      contact_unlock_attempt_id: null,
      recommendation_worker_id: null,
      description: 'Entraînement à l’entretien — Comptable',
      gateway_payment_ref: 'gw-ref-guest',
      interview_id: 'interview-1',
      payer_email: 'candidate@example.com',
      phone: '+242060000000',
      operator: 'MTN_MOMO_COG',
      gateway: 'PAWAPAY',
      ...overrides,
    });

    it('books the payment and publishes it, without anyone to notify', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        guestRequest(),
      );
      const txMock = {
        paymentRequest: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        payment: { create: jest.fn().mockResolvedValue({}) },
        walletTransaction: { create: jest.fn().mockResolvedValue({}) },
        wallet: { update: jest.fn().mockResolvedValue({}) },
        domainEvent: { create: jest.fn().mockResolvedValue({}) },
      };
      (prisma.$transaction as jest.Mock).mockImplementation((cb) =>
        typeof cb === 'function' ? cb(txMock) : [],
      );

      await service.processApprovedPaymentById(REQUEST_ID);

      expect(txMock.payment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          type: 'INTERVIEW_PRACTICE',
          profile_id: null,
          amount: 1000,
        }),
      });
      expect(txMock.domainEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          type: 'payment.approved',
          payload: {
            paymentRequestId: REQUEST_ID,
            requestType: 'INTERVIEW_PRACTICE',
            profileId: null,
          },
        }),
      });
      const emit = (service as any).eventEmitter.emit as jest.Mock;
      expect(inAppNotifications(emit, 'PAYMENT_SUCCEEDED')).toHaveLength(0);
      // The admins still hear of it, about the payment rather than a profile.
      expect(emit).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          entityType: 'payment_request',
          entityId: REQUEST_ID,
        }),
      );
      // No invoice: InterviewPracticeService sends the receipt.
      expect((service as any).invoiceService.create).not.toHaveBeenCalled();
      expect((service as any).mailService.sendMail).not.toHaveBeenCalled();
    });

    it('tells nobody in-app when it fails: the pay screen shows it', async () => {
      (prisma.paymentRequest.findFirst as jest.Mock).mockResolvedValue(
        guestRequest(),
      );
      (prisma.paymentRequest as any).updateMany = jest
        .fn()
        .mockResolvedValue({ count: 1 });
      (prisma as any).payment = { create: jest.fn().mockResolvedValue({}) };
      (service as any).paymentGateway.handleWebhookPayload = jest
        .fn()
        .mockResolvedValue({
          gatewayRef: 'gw-ref-guest',
          status: 'FAILED',
          transactionId: null,
        });

      await service.handlePaymentCallback({ status: 'FAILED' });

      const emit = (service as any).eventEmitter.emit as jest.Mock;
      expect(inAppNotifications(emit, 'PAYMENT_FAILED')).toHaveLength(0);
      expect((prisma as any).payment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          type: 'INTERVIEW_PRACTICE',
          profile_id: null,
        }),
      });
    });

    it('takes the pay page country from the interview', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        guestRequest(),
      );
      (prisma as any).interview = {
        findUnique: jest.fn().mockResolvedValue({
          offer: { country_code: 'CD' },
          business: { profile: { country_code: 'CG' } },
        }),
      };
      configService.get.mockReturnValue('PAWAPAY');

      const page = await service.getByToken(TOKEN);

      expect(page.payerCountryCode).toBe('CD');
      expect(page.profileName).toBe('Paiement sans compte');
    });

    it('creates one only for a practice session', async () => {
      (prisma.paymentRequest.create as jest.Mock).mockResolvedValue({});
      await expect(
        service.createPaymentUrl(
          null,
          1000,
          'x',
          PaymentRequestType.WALLET_TOP_UP,
        ),
      ).rejects.toThrow();

      await service.createPaymentUrl(
        null,
        1000,
        'Entraînement',
        PaymentRequestType.INTERVIEW_PRACTICE,
        {
          interviewId: 'interview-1',
          payerEmail: 'candidate@example.com',
          urlFor: (t) => t,
        },
      );
      expect(prisma.paymentRequest.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          profile_id: null,
          interview_id: 'interview-1',
          payer_email: 'candidate@example.com',
          request_type: 'INTERVIEW_PRACTICE',
        }),
      });
    });
  });

  /**
   * Pentest A2-F04 (#860): a penalty link priced for one penalty, paid later,
   * cleared every penalty the profile had by then — including those issued
   * after the link was created.
   */
  describe('penalty settlement scope', () => {
    const settle = async (overrides: Record<string, unknown>) => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue({
        ...makeRequest(PaymentRequestStatus.PROCESSING),
        amount: 500,
        request_type: PaymentRequestType.PENALTY_RESOLUTION,
        contact_unlock_attempt_id: null,
        recommendation_worker_id: null,
        description: 'Règlement de pénalités',
        gateway_payment_ref: null,
        profile: { ...mockProfile, phone: null, email: null },
        ...overrides,
      });
      const txMock = {
        paymentRequest: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        payment: { create: jest.fn().mockResolvedValue({}) },
        walletTransaction: { create: jest.fn().mockResolvedValue({}) },
        wallet: { update: jest.fn().mockResolvedValue({}) },
        domainEvent: { create: jest.fn().mockResolvedValue({}) },
        penalty: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          count: jest.fn().mockResolvedValue(1),
        },
        profile: { update: jest.fn().mockResolvedValue({}) },
      };
      (prisma.$transaction as jest.Mock).mockImplementation((cb) =>
        typeof cb === 'function' ? cb(txMock) : Promise.resolve([]),
      );
      (service as any).systemConfig.getFees = jest
        .fn()
        .mockResolvedValue({ billingBlockThreshold: 3 });

      await service.processApprovedPaymentById(REQUEST_ID);
      return txMock.penalty.updateMany;
    };

    it('marks paid only the penalties the request was priced for', async () => {
      const updateMany = await settle({ penalty_ids: ['pen-old'] });

      expect(updateMany).toHaveBeenCalledWith({
        where: {
          profile_id: PROFILE_ID,
          paid_at: null,
          deleted_at: null,
          id: { in: ['pen-old'] },
        },
        data: { paid_at: expect.any(Date) },
      });
    });

    it('bounds an older request to penalties that existed when it was created', async () => {
      const createdAt = new Date('2026-10-01T10:00:00Z');
      const updateMany = await settle({
        penalty_ids: [],
        created_at: createdAt,
      });

      expect(updateMany).toHaveBeenCalledWith({
        where: {
          profile_id: PROFILE_ID,
          paid_at: null,
          deleted_at: null,
          created_at: { lte: createdAt },
        },
        data: { paid_at: expect.any(Date) },
      });
    });
  });

  describe('initiatePayment() - penalties changed since the link', () => {
    it('refuses to charge for penalties no longer owed', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        makeRequest(PaymentRequestStatus.PENDING, {
          amount: 1000,
          request_type: PaymentRequestType.PENALTY_RESOLUTION,
          penalty_ids: ['pen-a', 'pen-b'],
        }),
      );
      // pen-b was paid from the wallet (or archived) in the meantime.
      (prisma.penalty.count as jest.Mock).mockResolvedValue(1);

      await expect(
        service.initiatePayment(TOKEN, '+242001', 'MTN_MOMO_COG'),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.paymentRequest.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('handlePaymentCallback() - in-app failure notification', () => {
    const failedRequest = () => ({
      ...makeRequest(PaymentRequestStatus.PENDING),
      amount: 2500,
      request_type: PaymentRequestType.WALLET_TOP_UP,
      contact_unlock_attempt_id: null,
      gateway_payment_ref: 'gw-ref-9',
      token: TOKEN,
      phone: null,
      operator: 'MTN',
      gateway: 'PAWAPAY',
      profile: { ...mockProfile, phone: null },
    });

    beforeEach(() => {
      (prisma.paymentRequest as any).updateMany = jest.fn();
      (prisma as any).payment = { create: jest.fn().mockResolvedValue({}) };
      (service as any).paymentGateway.handleWebhookPayload = jest
        .fn()
        .mockResolvedValue({
          gatewayRef: 'gw-ref-9',
          status: 'FAILED',
          transactionId: null,
        });
    });

    it('notifies the payer once, keyed on the request', async () => {
      const req = failedRequest();
      (prisma.paymentRequest.findFirst as jest.Mock).mockResolvedValue(req);
      (prisma.paymentRequest as any).updateMany.mockResolvedValue({ count: 1 });

      await service.handlePaymentCallback({ status: 'FAILED' });

      const emit = (service as any).eventEmitter.emit as jest.Mock;
      const [payload] = inAppNotifications(emit, 'PAYMENT_FAILED');
      expect(payload).toMatchObject({
        recipientId: req.profile_id,
        input: { amount: 2500, kind: 'WALLET_TOP_UP' },
      });
      expect(payload.dedupeKey).toContain(req.id);
    });

    it('sends no WhatsApp text: the failure lives in-app only', async () => {
      (prisma.paymentRequest.findFirst as jest.Mock).mockResolvedValue(
        failedRequest(),
      );
      (prisma.paymentRequest as any).updateMany.mockResolvedValue({ count: 1 });

      await service.handlePaymentCallback({ status: 'FAILED' });

      expect(whatsApp.sendTextMessage).not.toHaveBeenCalled();
    });

    it('stays quiet when another webhook already settled it', async () => {
      (prisma.paymentRequest.findFirst as jest.Mock).mockResolvedValue(
        failedRequest(),
      );
      (prisma.paymentRequest as any).updateMany.mockResolvedValue({ count: 0 });

      await service.handlePaymentCallback({ status: 'FAILED' });

      const emit = (service as any).eventEmitter.emit as jest.Mock;
      expect(inAppNotifications(emit, 'PAYMENT_FAILED')).toHaveLength(0);
    });
  });

  describe('processApprovedPaymentById() - contact unlock path', () => {
    function setupContactUnlockRequest() {
      const req = {
        ...makeRequest(PaymentRequestStatus.PENDING),
        amount: 5000,
        request_type: PaymentRequestType.CONTACT_UNLOCK,
        contact_unlock_attempt_id: 'unlock-1',
        recommendation_worker_id: null,
        description: 'Contact unlock',
        gateway_payment_ref: null,
        profile: {
          ...mockProfile,
          phone: '+242',
          email: 'alice@test.com',
          first_name: 'Alice',
          last_name: 'Dupont',
        },
      };
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(req);
      const txMock = {
        paymentRequest: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        payment: { create: jest.fn().mockResolvedValue({}) },
        walletTransaction: { create: jest.fn().mockResolvedValue({}) },
        wallet: { update: jest.fn().mockResolvedValue({}) },
        domainEvent: { create: jest.fn().mockResolvedValue({}) },
      };
      (prisma.$transaction as jest.Mock).mockImplementation(async (cb) => {
        if (typeof cb === 'function') return cb(txMock);
        return Promise.resolve([]);
      });
      const contactUnlock = (service as any).contactUnlock;
      if (contactUnlock) {
        contactUnlock.payUnlock = jest
          .fn()
          .mockResolvedValue({ nowUnlocked: true });
        contactUnlock.getContactsIfUnlocked = jest
          .fn()
          .mockResolvedValue({ workerPhone: '+242111' });
      }
      const botNotification = (service as any).botNotification;
      if (botNotification) {
        botNotification.sendContactUnlockedNotification = jest
          .fn()
          .mockResolvedValue(undefined);
      }
      return req;
    }

    it('processes CONTACT_UNLOCK request', async () => {
      setupContactUnlockRequest();
      await service.processApprovedPaymentById(REQUEST_ID);
    });

    it('processes RECOMMENDATION_CONTACT request with worker', async () => {
      const req = {
        ...makeRequest(PaymentRequestStatus.PENDING),
        amount: 5000,
        request_type: PaymentRequestType.RECOMMENDATION_CONTACT,
        contact_unlock_attempt_id: null,
        recommendation_worker_id: 'worker-1',
        description: null,
        gateway_payment_ref: null,
        profile: {
          ...mockProfile,
          phone: '+242',
          email: 'alice@test.com',
          first_name: 'Alice',
          last_name: 'Dupont',
        },
      };
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(req);
      (prisma.profile as any).findUnique = jest
        .fn()
        .mockResolvedValue({ first_name: 'Bob', last_name: 'Smith' });
      const txMock = {
        paymentRequest: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        payment: { create: jest.fn().mockResolvedValue({}) },
        walletTransaction: { create: jest.fn().mockResolvedValue({}) },
        wallet: { update: jest.fn().mockResolvedValue({}) },
        domainEvent: { create: jest.fn().mockResolvedValue({}) },
      };
      (prisma.$transaction as jest.Mock).mockImplementation(async (cb) => {
        if (typeof cb === 'function') return cb(txMock);
        return Promise.resolve([]);
      });
      const contactUnlock = (service as any).contactUnlock;
      if (contactUnlock) {
        contactUnlock.payUnlock = jest.fn().mockResolvedValue(undefined);
        contactUnlock.getContactsIfUnlocked = jest.fn().mockResolvedValue(null);
      }
      await service.processApprovedPaymentById(REQUEST_ID);
    });

    /**
     * Pentest A2-F18 (#874): a recommendation link paid after the worker was
     * suspended, refused or archived still delivered their phone and email.
     */
    describe('contact delivery re-checks eligibility', () => {
      const settleRecommendation = async (
        worker: unknown,
        employerActive: number,
      ) => {
        (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue({
          ...makeRequest(PaymentRequestStatus.PENDING),
          amount: 5000,
          request_type: PaymentRequestType.RECOMMENDATION_CONTACT,
          contact_unlock_attempt_id: null,
          recommendation_worker_id: 'worker-1',
          description: null,
          gateway_payment_ref: null,
          profile: { ...mockProfile, phone: '+242', email: null },
        });
        (prisma.profile as any).findFirst = jest.fn().mockResolvedValue(worker);
        (prisma.profile as any).count = jest
          .fn()
          .mockResolvedValue(employerActive);
        (prisma.$transaction as jest.Mock).mockImplementation((cb) =>
          typeof cb === 'function'
            ? cb({
                paymentRequest: {
                  updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                },
                payment: { create: jest.fn().mockResolvedValue({}) },
                walletTransaction: { create: jest.fn().mockResolvedValue({}) },
                wallet: { update: jest.fn().mockResolvedValue({}) },
                domainEvent: { create: jest.fn().mockResolvedValue({}) },
              })
            : Promise.resolve([]),
        );
        const bot = (service as any).botNotification;
        bot.sendContactUnlockedRecommendation = jest
          .fn()
          .mockResolvedValue(undefined);
        bot.sendMessage = jest.fn().mockResolvedValue(undefined);
        await service.processApprovedPaymentById(REQUEST_ID);
        return bot;
      };

      it('delivers the contact of a still-eligible worker', async () => {
        const bot = await settleRecommendation(
          { first_name: 'Bob', last_name: 'S', phone: '+2420', email: null },
          1,
        );
        expect(bot.sendContactUnlockedRecommendation).toHaveBeenCalled();
        expect((prisma.profile as any).findFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              id: 'worker-1',
              profile_type: 'WORKER',
              status: 'ACTIVE',
              // No verification_status: unverified workers may work.
              deleted_at: null,
            },
          }),
        );
      });

      it.each([
        ['the worker is no longer eligible', null, 1],
        [
          'the employer is suspended or archived',
          { first_name: 'Bob', last_name: 'S', phone: '+2420', email: null },
          0,
        ],
      ])('withholds the contact when %s', async (_why, worker, employer) => {
        const bot = await settleRecommendation(worker, employer);

        expect(bot.sendContactUnlockedRecommendation).not.toHaveBeenCalled();
        expect(log.create).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'RECOMMENDATION_CONTACT_WITHHELD',
            entityId: REQUEST_ID,
          }),
        );
        // Told, not left wondering where the contact went.
        expect(bot.sendMessage).toHaveBeenCalledWith(
          '+242',
          expect.stringContaining('remboursement'),
        );
      });
    });
  });

  describe('getByProfileId()', () => {
    it('returns requests for profile', async () => {
      (prisma.paymentRequest.findMany as jest.Mock).mockResolvedValue([
        makeRequest(PaymentRequestStatus.PENDING),
      ]);
      const result = await service.getByProfileId(PROFILE_ID);
      expect(result).toHaveLength(1);
    });
  });

  describe('persistFailedPayment() via webhook', () => {
    it('handles CONTACT_UNLOCK type in persistFailedPayment (GATEWAY_FAILED status)', async () => {
      const req = {
        ...makeRequest(PaymentRequestStatus.PENDING),
        amount: 5000,
        request_type: PaymentRequestType.CONTACT_UNLOCK,
        contact_unlock_attempt_id: 'unlock-1',
        gateway_payment_ref: 'gw-ref-1',
        token: TOKEN,
        phone: '+242000001',
        operator: 'MTN',
        gateway: 'PAWAPAY',
        profile: { ...mockProfile },
      };
      (prisma.paymentRequest.findFirst as jest.Mock).mockResolvedValue(req);
      (prisma.paymentRequest.update as jest.Mock).mockResolvedValue({
        ...req,
        status: 'REJECTED',
      });
      (prisma.payment as any) = { create: jest.fn().mockResolvedValue({}) };
      const gatewayService = (service as any).paymentGateway;
      if (gatewayService) {
        gatewayService.handleWebhookPayload = jest.fn().mockResolvedValue({
          gatewayRef: 'gw-ref-1',
          status: 'FAILED',
          transactionId: null,
        });
      }
      const result = await service.handlePaymentCallback({
        gatewayRef: 'gw-ref-1',
        status: 'FAILED',
      });
      expect(result).toEqual({ received: true });
    });

    it('handles prisma.payment.create throwing in persistFailedPayment (GATEWAY_CANCELLED)', async () => {
      const req = {
        ...makeRequest(PaymentRequestStatus.PENDING),
        amount: 5000,
        request_type: PaymentRequestType.PENALTY_BATCH,
        contact_unlock_attempt_id: null,
        gateway_payment_ref: 'gw-ref-2',
        token: TOKEN,
        phone: '+242000001',
        operator: 'MTN',
        gateway: 'PAWAPAY',
        profile: { ...mockProfile },
      };
      (prisma.paymentRequest.findFirst as jest.Mock).mockResolvedValue(req);
      (prisma.paymentRequest.update as jest.Mock).mockResolvedValue({
        ...req,
        status: 'REJECTED',
      });
      (prisma.payment as any) = {
        create: jest.fn().mockRejectedValueOnce(new Error('DB error')),
      };
      const gatewayService = (service as any).paymentGateway;
      if (gatewayService) {
        gatewayService.handleWebhookPayload = jest.fn().mockResolvedValue({
          gatewayRef: 'gw-ref-2',
          status: 'CANCELLED',
          transactionId: null,
        });
      }
      const result = await service.handlePaymentCallback({
        gatewayRef: 'gw-ref-2',
        status: 'CANCELLED',
      });
      expect(result).toEqual({ received: true });
    });
  });

  describe('the payment receipt', () => {
    /** The receipt goes out after the contact, not awaited: let it land. */
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    /** ONE e-mail for the payment: the confirmation, with the invoice PDF. */
    const expectOneReceipt = () => {
      const sendMail = (service as any).mailService.sendMail as jest.Mock;
      const toPayer = sendMail.mock.calls.filter(
        ([m]) => m.to === 'alice@test.com',
      );
      expect(toPayer).toHaveLength(1);
      expect(toPayer[0][0]).toMatchObject({
        subject: expect.stringContaining('Paiement confirmé'),
        attachments: [
          expect.objectContaining({ contentType: 'application/pdf' }),
        ],
      });
    };

    function setupProcessApproval(
      requestOverrides: Record<string, unknown> = {},
    ) {
      const req = {
        ...makeRequest(PaymentRequestStatus.PENDING),
        amount: 5000,
        request_type: PaymentRequestType.PENALTY_BATCH,
        contact_unlock_attempt_id: null,
        recommendation_worker_id: null,
        description: 'Test payment',
        gateway_payment_ref: null,
        profile: {
          ...mockProfile,
          phone: '+242000001',
          email: 'alice@test.com',
        },
        ...requestOverrides,
      };
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(req);
      const txMock = {
        paymentRequest: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        payment: { create: jest.fn().mockResolvedValue({}) },
        walletTransaction: { create: jest.fn().mockResolvedValue({}) },
        wallet: { update: jest.fn().mockResolvedValue({}) },
        domainEvent: { create: jest.fn().mockResolvedValue({}) },
      };
      (prisma.$transaction as jest.Mock).mockImplementation(async (cb) => {
        if (typeof cb === 'function') return cb(txMock);
        return Promise.resolve([]);
      });
      return req;
    }

    it('sends no WhatsApp confirmation for RECOMMENDATION_CONTACT, only the email', async () => {
      setupProcessApproval({
        request_type: PaymentRequestType.RECOMMENDATION_CONTACT,
        recommendation_worker_id: 'w-1',
        profile: {
          ...mockProfile,
          phone: '+242000001',
          email: 'alice@test.com',
          first_name: 'Alice',
          last_name: 'Dupont',
        },
      });
      (prisma.profile as any).findUnique = jest
        .fn()
        .mockResolvedValue({ first_name: 'Bob', last_name: 'Worker' });
      const contactUnlock = (service as any).contactUnlock;
      if (contactUnlock) {
        contactUnlock.payUnlock = jest.fn().mockResolvedValue(undefined);
        contactUnlock.getContactsIfUnlocked = jest.fn().mockResolvedValue(null);
      }
      await service.processApprovedPaymentById(REQUEST_ID);
      // Confirmed on screen already: WhatsApp must not repeat it.
      expect(
        (whatsApp.sendTextMessage as jest.Mock).mock.calls.some(([, text]) =>
          String(text).includes('Paiement confirmé'),
        ),
      ).toBe(false);
      await settle();
      expectOneReceipt();
    });

    it('sends no WhatsApp confirmation for CONTACT_UNLOCK nowUnlocked=false, only the email', async () => {
      setupProcessApproval({
        request_type: PaymentRequestType.CONTACT_UNLOCK,
        contact_unlock_attempt_id: 'att-1',
        profile: {
          ...mockProfile,
          phone: '+242000001',
          email: 'alice@test.com',
          first_name: 'Alice',
          last_name: 'Dupont',
        },
      });
      const contactUnlock = (service as any).contactUnlock;
      if (contactUnlock) {
        contactUnlock.payUnlock = jest.fn().mockResolvedValue({
          status: 'PENDING',
          newlyUnlocked: [],
          attemptId: 'att-1',
        });
        contactUnlock.getContactsIfUnlocked = jest.fn().mockResolvedValue(null);
      }
      await service.processApprovedPaymentById(REQUEST_ID);
      // Confirmed on screen already: WhatsApp must not repeat it.
      expect(
        (whatsApp.sendTextMessage as jest.Mock).mock.calls.some(([, text]) =>
          String(text).includes('Paiement confirmé'),
        ),
      ).toBe(false);
      await settle();
      expectOneReceipt();
    });

    it('sends no WhatsApp confirmation for CONTACT_UNLOCK nowUnlocked=true, only the email', async () => {
      setupProcessApproval({
        request_type: PaymentRequestType.CONTACT_UNLOCK,
        contact_unlock_attempt_id: 'att-1',
        profile: {
          ...mockProfile,
          phone: '+242000001',
          email: 'alice@test.com',
          first_name: 'Alice',
          last_name: 'Dupont',
        },
      });
      const contactUnlock = (service as any).contactUnlock;
      if (contactUnlock) {
        contactUnlock.payUnlock = jest.fn().mockResolvedValue({
          status: 'UNLOCKED',
          newlyUnlocked: ['att-1'],
          attemptId: 'att-1',
        });
        contactUnlock.getContactsIfUnlocked = jest
          .fn()
          .mockResolvedValue({ workerPhone: '+242111' });
      }
      const botNotification = (service as any).botNotification;
      if (botNotification) {
        botNotification.sendContactUnlockedNotification = jest
          .fn()
          .mockResolvedValue(undefined);
      }
      await service.processApprovedPaymentById(REQUEST_ID);
      // Confirmed on screen already: WhatsApp must not repeat it.
      expect(
        (whatsApp.sendTextMessage as jest.Mock).mock.calls.some(([, text]) =>
          String(text).includes('Paiement confirmé'),
        ),
      ).toBe(false);
      await settle();
      expectOneReceipt();
    });

    it('handles null email (skips email notification)', async () => {
      setupProcessApproval({
        profile: { ...mockProfile, phone: '+242000001', email: null },
      });
      await service.processApprovedPaymentById(REQUEST_ID);
      await settle();
      expect((service as any).mailService.sendMail).not.toHaveBeenCalled();
      // The invoice is a financial record: written with or without an e-mail.
      expect((service as any).invoiceService.create).toHaveBeenCalled();
    });

    it('still sends the receipt when the PDF fails, without the attachment', async () => {
      setupProcessApproval();
      (
        (service as any).invoiceService.downloadAsAdmin as jest.Mock
      ).mockRejectedValueOnce(new Error('pdf down'));
      await service.processApprovedPaymentById(REQUEST_ID);
      await settle();
      const sendMail = (service as any).mailService.sendMail as jest.Mock;
      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(sendMail.mock.calls[0][0].attachments).toBeUndefined();
      expect(sendMail.mock.calls[0][0].html).toContain(
        'Votre facture sera disponible',
      );
    });

    it('sends nothing the second time the same payment is confirmed', async () => {
      setupProcessApproval();
      await service.processApprovedPaymentById(REQUEST_ID);
      await settle();
      // The webhook and the poller both confirm it: the claim is lost.
      setupProcessApproval();
      (prisma.$transaction as jest.Mock).mockImplementation((cb) =>
        typeof cb === 'function'
          ? cb({
              paymentRequest: {
                updateMany: jest.fn().mockResolvedValue({ count: 0 }),
              },
            })
          : Promise.resolve([]),
      );
      await service.processApprovedPaymentById(REQUEST_ID).catch(() => {});
      await settle();
      expectOneReceipt();
    });
  });

  describe('settled amount check', () => {
    const processing = () =>
      makeRequest(PaymentRequestStatus.PROCESSING, {
        amount: 5000,
        gateway_payment_ref: 'dep-1',
      });

    const callbackSays = (settled: { amount?: number; currency?: string }) => {
      (
        service as any
      ).paymentGateway.handleWebhookPayload.mockResolvedValueOnce({
        gatewayRef: 'dep-1',
        status: 'COMPLETED',
        transactionId: 'tx-1',
        ...settled,
      });
      (prisma.paymentRequest.findFirst as jest.Mock).mockResolvedValue(
        processing(),
      );
    };

    const mismatchLogged = () =>
      ((service as any).logService.create as jest.Mock).mock.calls.some(
        ([entry]) => entry.action === 'PAYMENT_AMOUNT_MISMATCH',
      );

    beforeEach(() => {
      (prisma.$transaction as jest.Mock).mockClear();
      ((service as any).logService.create as jest.Mock).mockClear();
    });

    it('does not approve a deposit settled for less than asked', async () => {
      callbackSays({ amount: 100, currency: 'XAF' });

      await service.handlePaymentCallback({ depositId: 'dep-1' });

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(mismatchLogged()).toBe(true);
    });

    it('does not approve a deposit settled in another currency', async () => {
      callbackSays({ amount: 5000, currency: 'EUR' });

      await service.handlePaymentCallback({ depositId: 'dep-1' });

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(mismatchLogged()).toBe(true);
    });

    it('applies the same check on the polling path', async () => {
      (prisma.paymentRequest.findUnique as jest.Mock).mockResolvedValue(
        processing(),
      );

      await service.processApprovedPaymentById(REQUEST_ID, 'tx-1', {
        amount: 4999.4,
        currency: 'XAF',
      });

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(mismatchLogged()).toBe(true);
    });

    it('lets a matching settlement through to approval', async () => {
      callbackSays({ amount: 5000.0, currency: 'XAF' });
      (prisma.$transaction as jest.Mock).mockResolvedValue(undefined);

      await service
        .handlePaymentCallback({ depositId: 'dep-1' })
        .catch(() => undefined);

      expect(mismatchLogged()).toBe(false);
    });

    it('checks a converted charge in the currency it was charged in', async () => {
      const usd = () =>
        makeRequest(PaymentRequestStatus.PROCESSING, {
          amount: 5000,
          gateway_payment_ref: 'dep-1',
          charged_currency: 'USD',
          charged_amount: 8.5,
        });
      const gw = (service as any).paymentGateway;
      (prisma.$transaction as jest.Mock).mockResolvedValue(undefined);

      gw.handleWebhookPayload.mockResolvedValueOnce({
        gatewayRef: 'dep-1',
        status: 'COMPLETED',
        transactionId: 'tx-1',
        amount: 8.5,
        currency: 'USD',
      });
      (prisma.paymentRequest.findFirst as jest.Mock).mockResolvedValue(usd());
      await service
        .handlePaymentCallback({ depositId: 'dep-1' })
        .catch(() => undefined);
      expect(mismatchLogged()).toBe(false);

      // The XAF price coming back for a USD charge is not what was charged.
      gw.handleWebhookPayload.mockResolvedValueOnce({
        gatewayRef: 'dep-1',
        status: 'COMPLETED',
        transactionId: 'tx-1',
        amount: 5000,
        currency: 'XAF',
      });
      (prisma.paymentRequest.findFirst as jest.Mock).mockResolvedValue(usd());
      await service.handlePaymentCallback({ depositId: 'dep-1' });
      expect(mismatchLogged()).toBe(true);
    });

    it('approves the same amount settled in XOF — the CFA francs are at par', async () => {
      // A Beninese network is charged 5 000 XOF for a 5 000 XAF request.
      callbackSays({ amount: 5000, currency: 'XOF' });
      (prisma.$transaction as jest.Mock).mockResolvedValue(undefined);

      await service
        .handlePaymentCallback({ depositId: 'dep-1' })
        .catch(() => undefined);

      expect(mismatchLogged()).toBe(false);
    });

    it('does not check gateways that report no amount', async () => {
      callbackSays({});

      await service
        .handlePaymentCallback({ depositId: 'dep-1' })
        .catch(() => undefined);

      expect(mismatchLogged()).toBe(false);
    });
  });
});
