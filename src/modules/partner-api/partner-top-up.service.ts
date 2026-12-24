import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PaymentRequestStatus,
  PaymentRequestType,
  type PaymentRequest,
} from '@prisma/client';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { PaymentRequestService } from '../payment-request/payment-request.service';
import type { OAuthAppRow } from '../oauth/services/oauth-app.service';

type PartnerAppRow = Pick<
  OAuthAppRow,
  'id' | 'name' | 'is_sandbox' | 'contact_email'
>;

/** The bounds of one top-up, in FCFA: what one mobile-money payment carries. */
export const PARTNER_TOP_UP_MIN = 10;
export const PARTNER_TOP_UP_MAX = 1_000_000;

export type PartnerTopUpStatus = 'pending' | 'paid' | 'failed';

export type PartnerTopUpView = {
  id: string;
  status: PartnerTopUpStatus;
  amount: number;
  currency: 'XAF';
  /** The secure pay page: anyone holding it can pay, nobody can do more. */
  payment_url: string;
  created_at: string;
  /** When the payment settled; null until then. */
  paid_at: string | null;
};

type TopUpRow = Pick<
  PaymentRequest,
  'id' | 'token' | 'status' | 'amount' | 'created_at' | 'updated_at'
>;

const TOP_UP_SELECT = {
  id: true,
  token: true,
  status: true,
  amount: true,
  created_at: true,
  updated_at: true,
} as const;

/**
 * A partner app tops its prepaid wallet up itself: it asks for an amount and
 * gets a mobile-money payment link, the same `/pay/:token` page Rabotka users
 * pay on. Paying it credits the wallet (PartnerWalletService, on the
 * `payment.approved` event); the app never handles a phone number or an
 * operator.
 */
@Injectable()
export class PartnerTopUpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentRequestService,
    private readonly config: ConfigService,
  ) {}

  async create(
    app: PartnerAppRow,
    amount: number,
    returnUrl?: string | null,
  ): Promise<PartnerTopUpView> {
    if (app.is_sandbox) {
      // Its calls are free; taking real money for it would be a mistake.
      throw new BadRequestException(
        'Test applications are never charged and cannot be topped up.',
      );
    }
    if (
      !Number.isInteger(amount) ||
      amount < PARTNER_TOP_UP_MIN ||
      amount > PARTNER_TOP_UP_MAX
    ) {
      throw new BadRequestException(
        `amount must be a whole number of FCFA between ${PARTNER_TOP_UP_MIN} and ${PARTNER_TOP_UP_MAX}`,
      );
    }
    const back = returnUrl ? checkReturnUrl(returnUrl) : null;
    const token = await this.payments.createPaymentUrl(
      null,
      amount,
      `Recharge du solde Rabotka — ${app.name}`,
      PaymentRequestType.PARTNER_WALLET_TOP_UP,
      {
        oauthAppId: app.id,
        payerEmail: app.contact_email,
        returnUrl: back,
        urlFor: (t) => t,
      },
    );
    const row = await this.prisma.paymentRequest.findUniqueOrThrow({
      where: { token },
      select: TOP_UP_SELECT,
    });
    return this.view(row);
  }

  async get(app: PartnerAppRow, id: string): Promise<PartnerTopUpView> {
    const row = await this.prisma.paymentRequest.findFirst({
      where: {
        id,
        oauth_app_id: app.id,
        request_type: PaymentRequestType.PARTNER_WALLET_TOP_UP,
        deleted_at: null,
      },
      select: TOP_UP_SELECT,
    });
    if (!row)
      throw new NotFoundException('No such top-up for this application.');
    return this.view(row);
  }

  private view(row: TopUpRow): PartnerTopUpView {
    const status = topUpStatus(row.status);
    const frontendUrl = this.config.get<string>('FRONTEND_URL', '');
    return {
      id: row.id,
      status,
      amount: Number(row.amount ?? 0),
      currency: 'XAF',
      // The partners' desktop checkout, not the in-app phone pay page.
      payment_url: `${frontendUrl}/checkout/${row.token}`,
      created_at: row.created_at.toISOString(),
      paid_at: status === 'paid' ? row.updated_at.toISOString() : null,
    };
  }
}

/**
 * The partner's page the payer returns to: https, or http on localhost while
 * developing; no credentials in it. Only the partner's backend, holding its
 * client secret, can set one, so it is the partner's own choice.
 */
export function checkReturnUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BadRequestException('return_url must be an absolute URL');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    raw.length > 2000 ||
    url.username ||
    url.password ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && local))
  ) {
    throw new BadRequestException(
      'return_url must be https (http only on localhost), without credentials',
    );
  }
  return url.toString();
}

/**
 * REJECTED is the last attempt declined (nothing charged): the same link can
 * be paid again, so it may still turn `paid`.
 */
export function topUpStatus(status: PaymentRequestStatus): PartnerTopUpStatus {
  switch (status) {
    case PaymentRequestStatus.APPROVED:
      return 'paid';
    case PaymentRequestStatus.REJECTED:
      return 'failed';
    default:
      return 'pending';
  }
}
