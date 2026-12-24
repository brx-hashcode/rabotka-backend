import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import {
  Prisma,
  PaymentRequestStatus,
  PaymentRequestType,
} from '@prisma/client';
import type { PrismaService } from '../../../common/services/prisma/prisma.service';
import type { PaymentRequestService } from '../../payment-request/payment-request.service';
import {
  PartnerTopUpService,
  checkReturnUrl,
  topUpStatus,
} from '../partner-top-up.service';

const app = {
  id: 'app-1',
  name: 'Chantier SARL',
  is_sandbox: false,
  contact_email: 'dev@chantier.test',
};

const row = {
  id: 'pr-1',
  token: 'tok-1',
  status: PaymentRequestStatus.PENDING,
  amount: new Prisma.Decimal(25_000),
  created_at: new Date('2026-12-23T10:00:00Z'),
  updated_at: new Date('2026-12-23T10:00:00Z'),
};

function setup() {
  const prisma = {
    paymentRequest: {
      findUniqueOrThrow: jest.fn().mockResolvedValue(row),
      findFirst: jest.fn().mockResolvedValue(row),
    },
  };
  const payments = {
    createPaymentUrl: jest.fn().mockResolvedValue('tok-1'),
  };
  const config = {
    get: jest.fn().mockReturnValue('https://www.rabotka.work'),
  };
  const service = new PartnerTopUpService(
    prisma as unknown as PrismaService,
    payments as unknown as PaymentRequestService,
    config as unknown as ConfigService,
  );
  return { service, prisma, payments };
}

describe('PartnerTopUpService', () => {
  it('creates a partner top-up link with no profile, tied to the app', async () => {
    const { service, payments } = setup();
    const view = await service.create(app, 25_000);
    expect(payments.createPaymentUrl).toHaveBeenCalledWith(
      null,
      25_000,
      expect.stringContaining('Chantier SARL'),
      PaymentRequestType.PARTNER_WALLET_TOP_UP,
      expect.objectContaining({
        oauthAppId: 'app-1',
        payerEmail: 'dev@chantier.test',
      }),
    );
    expect(view).toEqual({
      id: 'pr-1',
      status: 'pending',
      amount: 25_000,
      currency: 'XAF',
      payment_url: 'https://www.rabotka.work/checkout/tok-1',
      created_at: '2026-12-23T10:00:00.000Z',
      paid_at: null,
    });
  });

  it('refuses a sandbox app: its calls are free', async () => {
    const { service, payments } = setup();
    await expect(
      service.create({ ...app, is_sandbox: true }, 25_000),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(payments.createPaymentUrl).not.toHaveBeenCalled();
  });

  it.each([9, 0, 1_000_001, 1500.5])('refuses %p FCFA', async (amount) => {
    const { service, payments } = setup();
    await expect(service.create(app, amount)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(payments.createPaymentUrl).not.toHaveBeenCalled();
  });

  it("reads only the app's own top-ups", async () => {
    const { service, prisma } = setup();
    prisma.paymentRequest.findFirst.mockResolvedValue(null);
    await expect(service.get(app, 'pr-2')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.paymentRequest.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'pr-2',
          oauth_app_id: 'app-1',
          request_type: PaymentRequestType.PARTNER_WALLET_TOP_UP,
        }),
      }),
    );
  });

  it('says when a top-up was paid', async () => {
    const { service, prisma } = setup();
    prisma.paymentRequest.findFirst.mockResolvedValue({
      ...row,
      status: PaymentRequestStatus.APPROVED,
      updated_at: new Date('2026-12-23T10:05:00Z'),
    });
    const view = await service.get(app, 'pr-1');
    expect(view.status).toBe('paid');
    expect(view.paid_at).toBe('2026-12-23T10:05:00.000Z');
  });

  it('maps every request status', () => {
    expect(topUpStatus(PaymentRequestStatus.PENDING)).toBe('pending');
    expect(topUpStatus(PaymentRequestStatus.PROCESSING)).toBe('pending');
    expect(topUpStatus(PaymentRequestStatus.SUBMITTED)).toBe('pending');
    expect(topUpStatus(PaymentRequestStatus.APPROVED)).toBe('paid');
    // Declined, nothing charged: the same link can still be paid.
    expect(topUpStatus(PaymentRequestStatus.REJECTED)).toBe('failed');
  });
});

describe('top-up return_url', () => {
  it('passes a valid return_url to the payment request', async () => {
    const { service, payments } = setup();
    await service.create(app, 5_000, 'https://chantier.test/wallet?x=1');
    expect(payments.createPaymentUrl.mock.calls[0][4]).toMatchObject({
      returnUrl: 'https://chantier.test/wallet?x=1',
    });
  });

  it.each([
    'https://chantier.test/back',
    'http://localhost:8787/wallet',
    'http://127.0.0.1:3000/',
  ])('accepts %s', (url) => {
    expect(checkReturnUrl(url)).toBe(new URL(url).toString());
  });

  it.each([
    'http://chantier.test/back',
    'javascript:alert(1)',
    'https://user:pass@chantier.test/',
    '/relative',
    'ftp://chantier.test/',
  ])('refuses %s', (url) => {
    expect(() => checkReturnUrl(url)).toThrow(BadRequestException);
  });
});
