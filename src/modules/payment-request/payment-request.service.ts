import { publishDomainEvent } from '../../common/events/domain/publish-domain-event';
import {
  CFA_CURRENCIES,
  toAlpha3,
} from '../../common/services/payment/payment-countries';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  HttpException,
  Logger,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ConfigService } from '@nestjs/config';
import {
  BusinessCreditKind,
  AccountStatus,
  BillingStatus,
  BusinessBillingPeriod,
  ContactRecordOrigin,
  ContactUnlockStatus,
  InvoiceReason,
  PaymentMethod,
  PaymentRequestStatus,
  PaymentRequestType,
  PaymentStatus,
  PaymentType,
  Prisma,
  WalletTransactionType,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  notifyProfile,
  paymentAmount,
  paymentFailedNotification,
} from '../profile-notification/profile-notification.events';
import {
  paymentKindOf,
  personName,
} from '../profile-notification/notification-catalog';
import { resolvePaymentType } from './payment-type';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { ContactRecordService } from '../contact-unlock/contact-record.service';
import { deletedAtFilter } from '../../common/utils/soft-delete.util';
import { SystemConfigService } from '../system-config/system-config.service';
import {
  MOBILE_NETWORKS,
  networkOf,
  WalletService,
} from '../wallet/wallet.service';
import { WhatsAppService } from '../whatsapp/whatsapp.service';
import { WhatsAppFeedbackService } from '../whatsapp/feedback/whatsapp-feedback.service';
import { ReferralService } from '../referral/referral.service';
import { MailService } from '../mail/mail.service';
import { LayoutService } from '../mail/layout.service';
import { paymentReceiptEmail, paymentReceiptSubject } from '../mail/templates';
import { audienceOf, productOf } from '../mail/audience';
import { PaymentGatewayService } from '../../common/services/payment/payment-gateway.service';
import type {
  PaymentGatewayMetadata,
  PaymentOperatorMetadata,
} from '../../common/services/payment/types/payment-gateway.types';
import { PaymentStatusGateway } from '../ws-notifications/payment-status.gateway';
import { AdminNotificationEvent } from '../../common/events/admin-notification.events';
import { BotNotificationService } from '../bot/services/bot-notification.service';
import { formatPenaltyPaidSuccess } from '../bot/messages/penalty.messages';
import { ContactUnlockService } from '../contact-unlock/contact-unlock.service';
import { InvoiceService } from '../invoice/invoice.service';
import { generatePaymentReference } from '../../common/utils/payment-reference';
import { LogService } from '../log/log.service';
import { QueueService } from '../../common/services/queue/queue.service';
import { POLL_PAYMENT_STATUS_QUEUE } from '../../common/services/queue/queue.module';
import type { PollPaymentStatusJobData } from './poll-payment-status.processor';
import { ListPaymentRequestsDto } from './dto/list-payment-requests.dto';
import { SubmitPaymentDto } from './dto/submit-payment.dto';
import { contactableWorker } from '../recommendation/contactable-worker';
import { paymentFailureMessage } from '../../common/services/payment/payment-failure';
import { ExchangeRateService } from '../../common/services/fx/exchange-rate.service';
import { isCfa, toLocalAmount } from '../../common/services/fx/local-price';
import { formatOfferMoney } from '../../common/services/fx/offer-currency';
import {
  cfaTopUpOptions,
  chargeRate,
  localTopUpOptions,
  topUpAmountError,
  xafForLocal,
  type TopUpOptions,
} from './top-up';

const PAYMENT_REQUEST_SELECT = {
  id: true,
  created_at: true,
  updated_at: true,
  profile_id: true,
  token: true,
  status: true,
  payment_reference: true,
  proof_images: true,
  rejection_note: true,
  amount: true,
  description: true,
  phone: true,
  operator: true,
  gateway: true,
  gateway_payment_ref: true,
  request_type: true,
  recommendation_worker_id: true,
  contact_unlock_attempt_id: true,
  penalty_ids: true,
  charged_currency: true,
  charged_amount: true,
  quoted_currency: true,
  quoted_amount: true,
  interview_id: true,
  payer_email: true,
  oauth_app_id: true,
  return_url: true,
  // A partner top-up has no profile: the pay page and the admin list name
  // the app instead.
  oauth_app: { select: { name: true, logo_url: true } },
  profile: {
    select: {
      id: true,
      first_name: true,
      last_name: true,
      email: true,
      phone: true,
      status: true,
      profile_type: true,
      is_business: true,
      country_code: true,
    },
  },
} as const;

type PaymentRequestWithProfile = Prisma.PaymentRequestGetPayload<{
  select: typeof PAYMENT_REQUEST_SELECT;
}>;

/**
 * A request made by a Rabotka account: every one but an INTERVIEW_PRACTICE
 * session bought from an interview invitation link, which has no payer
 * profile. Everything that reaches a profile (notices, wallet, penalties,
 * unlocks, the invoice) takes this type, so it cannot run for one without.
 */
type OwnedPaymentRequest = PaymentRequestWithProfile & {
  profile_id: string;
  profile: NonNullable<PaymentRequestWithProfile['profile']>;
};

function ownedByProfile(
  request: PaymentRequestWithProfile,
): request is OwnedPaymentRequest {
  return request.profile_id !== null && request.profile !== null;
}

type PaymentProcessingContext = {
  amount: number;
  transactionRef: string;
  isContactUnlock: boolean;
  isRecommendationContact: boolean;
  recommendationWorkerId: string | null;
  paymentType: PaymentType;
  paymentDescription: string;
};

// Moved to `payment-type.ts` so the poll processor writes the same mapping this
// service does. It could not import it from here — the processor keeps a
// hand-written interface to break exactly that cycle — so it open-coded the
// rule instead, missed WALLET_TOP_UP, and filed failed wallet recharges as
// penalties.

/** The amount a request fixed in the payer's own currency, if any. */
function quotedOf(request: {
  quoted_currency?: string | null;
  quoted_amount?: unknown;
}): { currency: string; amount: number } | null {
  return request.quoted_currency && request.quoted_amount != null
    ? {
        currency: request.quoted_currency,
        amount: Number(request.quoted_amount),
      }
    : null;
}

/** The pay page's prices, with a fixed amount in place of its conversion. */
function withQuoted(
  prices: { currency: string; amount: number }[],
  request: { quoted_currency?: string | null; quoted_amount?: unknown },
): { currency: string; amount: number }[] {
  const quoted = quotedOf(request);
  return quoted
    ? prices.map((p) =>
        p.currency === quoted.currency ? { ...p, amount: quoted.amount } : p,
      )
    : prices;
}

/** « 1 000 FCFA », « 1,7 USD »: an amount said to a payer. */
export function moneyLabel(amount: number, currency: string): string {
  const figure = amount.toLocaleString('fr-FR', { maximumFractionDigits: 2 });
  return `${figure} ${isCfa(currency) ? 'FCFA' : currency}`;
}

/**
 * One network as the payment page offers it: in ONE currency, the one the
 * payer is charged in. A network that takes several (the DRC's, CDF and USD)
 * is offered in the admin's preferred one (`payment.preferred_currencies`),
 * else in a CFA franc, else in the first it lists.
 */
export function pickNetworkCurrencies(
  operators: PaymentOperatorMetadata[],
  preferred: string[],
  priced: (currency: string) => boolean,
): PaymentOperatorMetadata[] {
  const byCode = new Map<string, PaymentOperatorMetadata[]>();
  for (const o of operators) {
    if (o.currency && !priced(o.currency)) continue;
    byCode.set(o.code, [...(byCode.get(o.code) ?? []), o]);
  }
  const rank = (o: PaymentOperatorMetadata) => {
    const c = o.currency ?? 'XAF';
    const i = preferred.indexOf(c);
    if (i >= 0) return i;
    return isCfa(c) ? preferred.length : preferred.length + 1;
  };
  return [...byCode.values()].map(
    (options) => [...options].sort((a, b) => rank(a) - rank(b))[0],
  );
}

@Injectable()
export class PaymentRequestService {
  private readonly logger = new Logger(PaymentRequestService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly systemConfig: SystemConfigService,
    private readonly walletService: WalletService,
    private readonly whatsAppService: WhatsAppService,
    private readonly mailService: MailService,
    private readonly layoutService: LayoutService,
    private readonly paymentGateway: PaymentGatewayService,
    private readonly paymentStatusGateway: PaymentStatusGateway,
    private readonly eventEmitter: EventEmitter2,
    private readonly botNotification: BotNotificationService,
    private readonly contactUnlockService: ContactUnlockService,
    private readonly invoiceService: InvoiceService,
    private readonly queueService: QueueService,
    private readonly logService: LogService,
    // Appended, not slotted in beside `whatsAppService` where it reads better:
    // the specs construct this service positionally, and inserting a parameter
    // mid-list silently shifts fourteen mocks by one.
    private readonly feedback: WhatsAppFeedbackService,
    private readonly referralService: ReferralService,
    // Appended for the same reason as `feedback` above: positional mocks.
    private readonly contactRecords: ContactRecordService,
    private readonly fx: ExchangeRateService,
  ) {}

  /**
   * The networks a payer can be charged on now, each in one currency, and
   * only in a currency with a fresh rate (the CFA francs always have one).
   */
  async payableOperators(): Promise<PaymentOperatorMetadata[]> {
    const [operators, rules, rates] = await Promise.all([
      this.paymentGateway.depositOperators(),
      this.systemConfig.getFxRules(),
      this.fx.freshRates(),
    ]);
    return pickNetworkCurrencies(
      operators,
      rules.preferredCurrencies,
      (c) => isCfa(c) || rates.has(c),
    );
  }

  /**
   * The currency a country's payers see prices in: the one its networks are
   * charged in (the preferred one when they take several), with the rate and
   * rounding to convert an XAF price as checkout will. XAF, rate 1, when the
   * country has no network we can price.
   */
  async currencyFor(countryAlpha2: string): Promise<{
    country: string;
    currency: string;
    perXaf: number;
    decimals: number;
    significantDigits: number;
    marginPercent: number;
    asOf: string | null;
  }> {
    const { country, network, currency, rate, rules } =
      await this.payingNetwork(countryAlpha2);
    const base = {
      country,
      significantDigits: rules.significantDigits,
      marginPercent: rules.marginPercent,
    };
    if (!rate || isCfa(currency)) {
      return {
        ...base,
        currency: rate ? currency : 'XAF',
        perXaf: 1,
        decimals: 0,
        asOf: null,
      };
    }
    return {
      ...base,
      currency,
      perXaf: rate.perXaf,
      decimals: network?.decimals ?? 0,
      asOf: rate.asOf.toISOString(),
    };
  }

  /** What `xaf` costs in each currency on offer, as the payment page shows it. */
  /**
   * The network a country's payers are charged on (the preferred currency's
   * when it has several), with its currency's rate and the rounding rules.
   */
  private async payingNetwork(countryAlpha2: string) {
    const country = (countryAlpha2 ?? '').trim().toUpperCase().slice(0, 2);
    const alpha3 = toAlpha3(country);
    const [operators, rules] = await Promise.all([
      alpha3 ? this.payableOperators() : Promise.resolve([]),
      this.systemConfig.getFxRules(),
    ]);
    const own = operators.filter((o) => o.country === alpha3);
    const rank = (c: string) => {
      const i = rules.preferredCurrencies.indexOf(c);
      return i >= 0 ? i : rules.preferredCurrencies.length;
    };
    const network = [...own].sort(
      (a, b) => rank(a.currency ?? 'XAF') - rank(b.currency ?? 'XAF'),
    )[0];
    const currency = network?.currency ?? 'XAF';
    const rate = await this.fx.rate(currency);
    return { country, network, currency, rate, rules };
  }

  /**
   * XAF prices as a country's payers see them, converted and rounded by the
   * very function checkout charges with. The apps show these and compute
   * nothing themselves: what is shown is what the phone asks for.
   */
  async localPricesFor(
    countryAlpha2: string,
    xafs: number[],
  ): Promise<{
    country: string;
    currency: string;
    asOf: string | null;
    prices: { xaf: number; amount: number }[];
  }> {
    const { country, network, currency, rate, rules } =
      await this.payingNetwork(countryAlpha2);
    if (!rate || isCfa(currency)) {
      return {
        country,
        currency: rate ? currency : 'XAF',
        asOf: null,
        prices: xafs.map((xaf) => ({ xaf, amount: Math.round(xaf) })),
      };
    }
    return {
      country,
      currency,
      asOf: rate.asOf.toISOString(),
      prices: xafs.map((xaf) => ({
        xaf,
        amount: toLocalAmount(xaf, currency, rate.perXaf, {
          decimals: network?.decimals ?? 0,
          significantDigits: rules.significantDigits,
          marginPercent: rules.marginPercent,
        }),
      })),
    };
  }

  /**
   * XAF amounts as a profile sees them: in its country's currency, converted
   * and rounded as checkout would (`localPricesFor`). A profile with no
   * country sees francs CFA, as the amounts are kept.
   */
  async localPricesForProfile(
    profileId: string,
    xafs: number[],
  ): Promise<{
    currency: string;
    asOf: string | null;
    prices: { xaf: number; amount: number }[];
  }> {
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { country_code: true },
    });
    const { currency, asOf, prices } = await this.localPricesFor(
      profile?.country_code ?? '',
      xafs,
    );
    return { currency, asOf, prices };
  }

  /**
   * Says XAF amounts the way a profile reads them: « 100 FCFA » in the CFA
   * zone, « 0,2 $ » in the DRC. For messages (WhatsApp, e-mail) that quote
   * the wallet; an amount not passed in `xafs` is said in FCFA.
   */
  async moneyFormatterForProfile(
    profileId: string,
    xafs: number[],
  ): Promise<(xaf: number) => string> {
    const { currency, prices } = await this.localPricesForProfile(
      profileId,
      xafs,
    );
    const byXaf = new Map(prices.map((p) => [p.xaf, p.amount]));
    return (xaf) => {
      const amount = byXaf.get(xaf);
      return amount === undefined
        ? formatOfferMoney(xaf, 'XAF')
        : formatOfferMoney(amount, currency);
    };
  }

  /**
   * How a profile tops its wallet up: in its own currency, with round
   * amounts (« 2 $, 5 $, 10 $ »). Francs, as set, in the CFA zone or while
   * its currency has no fresh rate.
   */
  async topUpOptionsForProfile(profileId: string): Promise<TopUpOptions> {
    return (await this.topUpPricing(profileId)).options;
  }

  private async topUpPricing(
    profileId: string,
  ): Promise<{ options: TopUpOptions; rate: number | null }> {
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { country_code: true },
    });
    const { network, currency, rate, rules } = await this.payingNetwork(
      profile?.country_code ?? '',
    );
    if (!rate || isCfa(currency)) {
      return { options: cfaTopUpOptions(rate ? currency : 'XAF'), rate: null };
    }
    const unitsPerXaf = chargeRate(rate.perXaf, rules.marginPercent);
    return {
      options: localTopUpOptions(currency, unitsPerXaf, network?.decimals ?? 0),
      rate: unitsPerXaf,
    };
  }

  /**
   * Starts a wallet top-up of `amount` in `currency` (francs when not given,
   * as older apps send it) and returns the /pay token. In the profile's own
   * currency outside the CFA zone, `amount` is exactly what the phone is
   * charged, and the wallet receives its XAF value (rounded down) at the rate
   * its prices are converted at.
   */
  async createWalletTopUp(
    profileId: string,
    amount: number,
    currency?: string,
  ): Promise<string> {
    const asked = (currency ?? 'XAF').trim().toUpperCase();
    const token = (t: string) => t;
    if (isCfa(asked)) {
      const error = topUpAmountError(amount, cfaTopUpOptions(asked), (n) =>
        moneyLabel(n, asked),
      );
      if (error) throw new BadRequestException(error);
      return this.createPaymentUrl(
        profileId,
        amount,
        `Recharge du portefeuille — ${moneyLabel(amount, asked)}`,
        PaymentRequestType.WALLET_TOP_UP,
        { urlFor: token },
      );
    }
    const { options, rate } = await this.topUpPricing(profileId);
    if (rate === null || asked !== options.currency) {
      throw new BadRequestException(
        'La devise de la recharge a changé : rechargez la page.',
      );
    }
    const error = topUpAmountError(amount, options, (n) =>
      formatOfferMoney(n, asked),
    );
    if (error) throw new BadRequestException(error);
    return this.createPaymentUrl(
      profileId,
      xafForLocal(amount, rate),
      `Recharge du portefeuille — ${formatOfferMoney(amount, asked)}`,
      PaymentRequestType.WALLET_TOP_UP,
      { urlFor: token, quoted: { currency: asked, amount } },
    );
  }

  private async localPrices(
    xaf: number,
  ): Promise<{ currency: string; amount: number }[]> {
    const decimalsByCurrency = new Map<string, number>();
    for (const o of await this.payableOperators()) {
      decimalsByCurrency.set(o.currency ?? 'XAF', o.decimals ?? 0);
    }
    const quotes = await Promise.all(
      [...decimalsByCurrency].map(([currency, decimals]) =>
        this.fx.quote(xaf, currency, decimals),
      ),
    );
    return quotes
      .filter((q): q is NonNullable<typeof q> => q !== null)
      .map((q) => ({ currency: q.currency, amount: q.amount }));
  }

  /**
   * What the chosen network is charged for an XAF price: the price itself in
   * the CFA zone, converted at the day's rate elsewhere — within the
   * network's own limits.
   */
  private async chargeFor(
    xaf: number,
    network: PaymentOperatorMetadata | null,
    // An amount the payer chose in their own currency (a top-up in dollars):
    // charged as is on a network in that currency, never re-converted.
    quoted: { currency: string; amount: number } | null = null,
  ): Promise<{
    currency: string;
    amount: number;
    perXaf: number;
    asOf: Date;
  }> {
    const currency = network?.currency ?? 'XAF';
    const quote =
      quoted && quoted.currency === currency
        ? await this.quotedCharge(xaf, quoted)
        : await this.fx.quote(xaf, currency, network?.decimals ?? 0);
    if (!quote || quote.amount <= 0) {
      throw new BadRequestException(
        'Ce réseau n’est pas disponible pour le moment : choisissez-en un autre.',
      );
    }
    if (network?.minAmount !== undefined && quote.amount < network.minAmount) {
      throw new BadRequestException(
        `Ce réseau n’accepte pas un paiement de moins de ${moneyLabel(network.minAmount, currency)}.`,
      );
    }
    if (network?.maxAmount !== undefined && quote.amount > network.maxAmount) {
      throw new BadRequestException(
        `Ce réseau n’accepte pas un paiement de plus de ${moneyLabel(network.maxAmount, currency)}.`,
      );
    }
    return quote;
  }

  /** A charge fixed when the request was made, with the day's rate on record. */
  private async quotedCharge(
    xaf: number,
    quoted: { currency: string; amount: number },
  ): Promise<{ currency: string; amount: number; perXaf: number; asOf: Date }> {
    const rate = await this.fx.rate(quoted.currency);
    return {
      currency: quoted.currency,
      amount: quoted.amount,
      perXaf: rate?.perXaf ?? quoted.amount / xaf,
      asOf: rate?.asOf ?? new Date(),
    };
  }

  /**
   * Creates a payment request token for the given profile and returns
   * the public payment URL. Now requires amount + description.
   *
   * `profileId` is null only for INTERVIEW_PRACTICE bought from an invitation
   * link, without an account: `interviewId` then says what it buys.
   */
  async createPaymentUrl(
    profileId: string | null,
    amount: number,
    description: string,
    requestType: PaymentRequestType,
    options: {
      contactUnlockAttemptId?: string;
      recommendationWorkerId?: string;
      /** For a penalty request: the penalties its amount was priced for. */
      penaltyIds?: string[];
      /**
       * Where the pay page lives, when not the client app's `/pay/:token` —
       * a business pays from its own dashboard.
       */
      urlFor?: (token: string) => string;
      /** BUSINESS_SUBSCRIPTION: what this payment buys. */
      businessPlan?: { planId: string; period: BusinessBillingPeriod };
      /** BUSINESS_CREDIT_PACK: the credits this payment buys. */
      creditPack?: { kind: BusinessCreditKind; quantity: number };
      /** An amount chosen in the payer's own currency, charged as is. */
      quoted?: { currency: string; amount: number };
      /** INTERVIEW_PRACTICE: the invitation the session is bought for. */
      interviewId?: string;
      /** Where the receipt goes when there is no profile. */
      payerEmail?: string | null;
      /** PARTNER_WALLET_TOP_UP: the app whose wallet the payment credits. */
      oauthAppId?: string;
      /** PARTNER_WALLET_TOP_UP: where the pay page sends the payer back. */
      returnUrl?: string | null;
    } = {},
  ): Promise<string> {
    if (
      !profileId &&
      requestType !== PaymentRequestType.INTERVIEW_PRACTICE &&
      requestType !== PaymentRequestType.PARTNER_WALLET_TOP_UP
    ) {
      throw new Error(`A ${requestType} payment request needs a payer profile`);
    }
    if (
      (requestType === PaymentRequestType.PARTNER_WALLET_TOP_UP) !==
      Boolean(options.oauthAppId)
    ) {
      throw new Error('A partner top-up, and only one, names its app');
    }
    const token = randomUUID();
    await this.prisma.paymentRequest.create({
      data: {
        profile_id: profileId,
        token,
        amount,
        description,
        request_type: requestType,
        ...(options.contactUnlockAttemptId && {
          contact_unlock_attempt_id: options.contactUnlockAttemptId,
        }),
        ...(options.recommendationWorkerId && {
          recommendation_worker_id: options.recommendationWorkerId,
        }),
        ...(options.penaltyIds?.length && { penalty_ids: options.penaltyIds }),
        ...(options.businessPlan && {
          business_plan_id: options.businessPlan.planId,
          business_billing_period: options.businessPlan.period,
        }),
        ...(options.creditPack && {
          business_credit_kind: options.creditPack.kind,
          business_credit_quantity: options.creditPack.quantity,
        }),
        ...(options.quoted && {
          quoted_currency: options.quoted.currency,
          quoted_amount: options.quoted.amount,
        }),
        ...(options.interviewId && { interview_id: options.interviewId }),
        ...(options.payerEmail && { payer_email: options.payerEmail }),
        ...(options.oauthAppId && { oauth_app_id: options.oauthAppId }),
        ...(options.returnUrl && { return_url: options.returnUrl }),
      },
    });
    if (options.urlFor) return options.urlFor(token);
    const frontendUrl = this.config.get<string>('FRONTEND_URL', '');
    return `${frontendUrl}/pay/${token}`;
  }

  async getByProfileId(profileId: string) {
    const requests = await this.prisma.paymentRequest.findMany({
      where: { profile_id: profileId },
      orderBy: { created_at: 'desc' },
      select: PAYMENT_REQUEST_SELECT,
    });
    return requests.map((r) => this.formatRequest(r));
  }

  async getByToken(token: string) {
    const request = await this.prisma.paymentRequest.findUnique({
      where: { token },
      select: PAYMENT_REQUEST_SELECT,
    });

    if (!request) {
      throw new NotFoundException('Demande de paiement introuvable');
    }

    // Only a paid request is spent. A REJECTED one is an attempt the
    // operator declined (nothing was charged): still served, so the page
    // can say so and the payer can try again with the same link.
    if (request.status === PaymentRequestStatus.APPROVED) {
      throw new BadRequestException('Cette demande a déjà été traitée');
    }
    const rejected = request.status === PaymentRequestStatus.REJECTED;

    const activeGateway = this.config.get<string>('PAYMENT_GATEWAY_DRIVER');
    if (!activeGateway)
      throw new Error(
        'PAYMENT_GATEWAY_DRIVER env var is required but not set.',
      );

    const amount = request.amount === null ? null : Number(request.amount);
    // Without a profile (a practice session bought from an invitation link),
    // the country is the interview's: its offer's, else the business's.
    const countryCode =
      request.profile?.country_code ??
      (await this.interviewCountry(request.interview_id));
    return {
      id: request.id,
      status: request.status,
      gateway: activeGateway,
      profileName: request.oauth_app?.name ?? this.fullName(request.profile),
      // The price as set, in XAF; `prices` says what each currency on offer
      // charges for it, so the page shows the chosen network's own amount.
      amount,
      prices:
        amount === null
          ? []
          : withQuoted(await this.localPrices(amount), request),
      description: request.description ?? null,
      // The payer's country (ISO3), so the page offers that country's
      // networks only. Null when the profile has no country we can map.
      payerCountry: toAlpha3(countryCode),
      // The profile's own ISO alpha-2 code, so the page can find the
      // payer's country among the gateway's live ones by calling code.
      payerCountryCode: countryCode ?? null,
      // Why the last attempt was refused, in the operator's code and said to
      // the payer (null when the operator gave no reason worth telling).
      failureCode: rejected ? request.rejection_note : null,
      failureReason: rejected
        ? paymentFailureMessage(request.rejection_note)
        : null,
      // A partner app topping its wallet up: the payer has no Rabotka account,
      // so the page offers no receipt, no profile and no home — only the way
      // back to the partner's own site.
      partnerTopUp:
        request.request_type === PaymentRequestType.PARTNER_WALLET_TOP_UP
          ? {
              appName: request.oauth_app?.name ?? null,
              appLogoUrl: request.oauth_app?.logo_url ?? null,
              returnUrl: request.return_url ?? null,
            }
          : null,
    };
  }

  /**
   * The gateways this build knows about, and which one is live.
   *
   * Consumers render from this instead of keeping their own name tables, so a
   * new provider shows up in the payment page and the admin without either of
   * them being redeployed with a new constant.
   */
  async listGateways(): Promise<{
    /** Null when payments are disabled (no usable gateway configured). */
    active: string | null;
    gateways: PaymentGatewayMetadata[];
  }> {
    const active = this.paymentGateway.getActiveMetadataOrNull();
    // The live gateway's networks are what its account can charge today, in
    // a currency we can price, read from the provider — not a list in code.
    const liveOperators = active ? await this.payableOperators() : [];
    return {
      active: active?.key ?? null,
      gateways: this.paymentGateway
        .listAvailable()
        .map((g) =>
          g.key === active?.key ? { ...g, operators: liveOperators } : g,
        ),
    };
  }

  /**
   * The DTO can only confirm the operator is a code *some* gateway knows;
   * whether it fits the one this deployment runs on is a runtime question.
   * Sending pawaPay's `AIRTEL_COG` to MTN MoMo would otherwise be accepted
   * here and rejected by the gateway, after the request had already been
   * claimed PROCESSING.
   */
  /** The network to charge, checked against the number — null for a gateway that does not route by network. */
  private async assertOperatorMatchesGateway(
    operator: string | undefined,
    phone: string,
  ): Promise<PaymentOperatorMetadata | null> {
    const gateway = this.paymentGateway.getActiveMetadata();

    if (!gateway.requiresOperator) return null;

    const operators = await this.payableOperators();
    const network = operators.find((o) => o.code === operator);
    if (!operator || !network) {
      throw new BadRequestException(
        `Opérateur invalide pour ${gateway.label}. Valeurs acceptées : ${operators
          .map((o) => o.code)
          .join(', ')}`,
      );
    }

    // The number decides which country's networks can charge it — someone
    // living in Congo may pay with a Cameroonian number. Its international
    // prefix must be the network's country's; a local number without one is
    // put in that country's form by the gateway, so it cannot disagree.
    const trimmed = phone.trim();
    const international = trimmed.startsWith('+') || trimmed.startsWith('00');
    if (international && network.dialCode) {
      let digits = trimmed.replace(/\D/g, '');
      if (trimmed.startsWith('00')) digits = digits.slice(2);
      if (!digits.startsWith(network.dialCode)) {
        throw new BadRequestException(
          'Cet opérateur ne correspond pas au pays de ce numéro.',
        );
      }
    }
    return network;
  }

  /**
   * Initiates a mobile-money push for the given token on the active gateway.
   * Updates the PaymentRequest to PROCESSING status.
   */
  async initiatePayment(
    token: string,
    phone: string,
    operator: string,
  ): Promise<{ success: boolean }> {
    const request = await this.prisma.paymentRequest.findUnique({
      where: { token },
      include: {
        profile: {
          select: {
            id: true,
            first_name: true,
            last_name: true,
            email: true,
            profile_type: true,
            country_code: true,
          },
        },
      },
    });

    if (!request) {
      throw new NotFoundException('Demande de paiement introuvable');
    }

    if (!request.amount) {
      throw new BadRequestException('Montant non défini pour cette demande');
    }

    await this.assertPenaltiesStillOwed(request);
    await this.assertUnlockStillPayable(request);

    const network = await this.assertOperatorMatchesGateway(operator, phone);
    const charge = await this.chargeFor(
      Number(request.amount),
      network,
      quotedOf(request),
    );

    // Atomically claim PENDING → PROCESSING before calling the gateway.
    // Concurrent double-taps both attempt this; only one succeeds (count === 1).
    // REJECTED too: only the gateway sets it, when the payer declined or could
    // not pay (nothing charged), and a new attempt gets a new gateway
    // reference, so the old attempt's late webhook or poll cannot touch it.
    const locked = await this.prisma.paymentRequest.updateMany({
      where: {
        id: request.id,
        status: {
          in: [PaymentRequestStatus.PENDING, PaymentRequestStatus.REJECTED],
        },
      },
      data: {
        status: PaymentRequestStatus.PROCESSING,
        phone,
        operator,
        gateway_payment_ref: null,
        gateway_tx_id: null,
        rejection_note: null,
        charged_currency: charge.currency,
        charged_amount: charge.amount,
        fx_per_xaf: charge.perXaf,
        fx_as_of: charge.asOf,
      },
    });

    if (locked.count === 0) {
      // PROCESSING (a request still open on the phone) or APPROVED.
      throw new BadRequestException(
        request.status === PaymentRequestStatus.APPROVED
          ? 'Cette demande a déjà été payée'
          : 'Une demande est déjà en cours sur votre téléphone : validez-la, ou réessayez dans 2 minutes.',
      );
    }

    const profileName = request.profile
      ? `${request.profile.first_name} ${request.profile.last_name}`.trim()
      : 'Utilisateur';

    let gatewayRef: string;
    try {
      const result = await this.paymentGateway.initiatePayment({
        // In the network's own currency: the XAF price as is in the CFA
        // zone (XOF in Bénin, XAF in Congo), converted elsewhere.
        amount: charge.amount,
        currency: charge.currency,
        externalId: request.id,
        phone,
        operator,
        description: request.description ?? undefined,
        requestType: request.request_type,
        // Who pays, for the gateway's records (pawaPay keeps it as metadata,
        // flagging what identifies the person).
        payer: request.profile
          ? {
              profileId: request.profile.id,
              name: profileName,
              email: request.profile.email,
              profileType: request.profile.profile_type,
            }
          : undefined,
      });
      gatewayRef = result.gatewayRef;
    } catch (err) {
      // Revert to PENDING so the user can retry
      await this.prisma.paymentRequest.updateMany({
        where: { id: request.id, status: PaymentRequestStatus.PROCESSING },
        data: {
          status: PaymentRequestStatus.PENDING,
          phone: null,
          operator: null,
        },
      });
      const errorMessage =
        err instanceof Error
          ? err.message
          : "Échec de l'initiation du paiement";
      this.logger.warn(
        `Gateway init failed for request ${request.id} — profile: ${profileName} | phone: ${phone} | amount: ${Number(request.amount)} FCFA | error: ${errorMessage}`,
      );
      this.logService
        .create({
          action: 'PAYMENT_GATEWAY_INIT_FAILED',
          entityType: 'payment_request',
          entityId: request.id,
          profileId: request.profile_id ?? undefined,
          metadata: {
            reason: 'GATEWAY_INIT_ERROR',
            errorMessage,
            amount: Number(request.amount),
            phone,
            operator,
            profileName,
            requestType: request.request_type ?? null,
          },
        })
        .catch((logErr: unknown) =>
          this.logger.warn(
            `Could not write PAYMENT_GATEWAY_INIT_FAILED log for request ${request.id}`,
            logErr instanceof Error ? logErr.message : String(logErr),
          ),
        );
      throw new BadRequestException(errorMessage);
    }

    const activeGateway = this.config.get<string>('PAYMENT_GATEWAY_DRIVER');
    if (!activeGateway)
      throw new Error(
        'PAYMENT_GATEWAY_DRIVER env var is required but not set.',
      );

    await this.prisma.paymentRequest.update({
      where: { id: request.id },
      data: {
        gateway: activeGateway,
        gateway_payment_ref: gatewayRef || null,
      },
    });

    if (gatewayRef) {
      await this.queueService.addJob<PollPaymentStatusJobData>(
        POLL_PAYMENT_STATUS_QUEUE,
        {
          requestId: request.id,
          token: request.token,
          gatewayRef,
          attempt: 1,
          maxAttempts: 24,
          intervalMs: 5000,
          profileId: request.profile_id,
          interviewId: request.interview_id,
          amount: Number(request.amount),
          phone,
          operator,
          requestType: request.request_type ?? undefined,
          gateway: activeGateway,
        },
        { delay: 5000 },
      );
    }

    return { success: true };
  }

  /**
   * Handles a payment gateway webhook callback.
   * Delegates payload parsing and status verification to the active gateway.
   * On success: credits system wallet, sends notifications, pushes WebSocket update.
   * On failure: marks rejected, pushes WebSocket update.
   */
  async handlePaymentCallback(
    payload: Record<string, string>,
  ): Promise<{ received: boolean }> {
    const {
      gatewayRef,
      status,
      transactionId,
      failureReason,
      amount,
      currency,
    } = await this.paymentGateway.handleWebhookPayload(payload);

    if (typeof gatewayRef !== 'string' || !gatewayRef) {
      this.logger.warn('Payment callback missing gatewayRef');
      return { received: true };
    }

    const request = await this.prisma.paymentRequest.findFirst({
      where: { gateway_payment_ref: gatewayRef },
      select: { ...PAYMENT_REQUEST_SELECT, gateway_payment_ref: true },
    });

    if (!request) {
      this.logger.warn(`Payment callback: gatewayRef not found: ${gatewayRef}`);
      return { received: true };
    }

    if (
      request.status === PaymentRequestStatus.APPROVED ||
      request.status === PaymentRequestStatus.REJECTED
    ) {
      return { received: true };
    }

    // status and transactionId already re-verified by the gateway's handleWebhookPayload
    if (status === 'COMPLETED') {
      if (await this.settlementMismatch(request, { amount, currency })) {
        return { received: true };
      }
      await this.processSuccessfulPayment(request, transactionId);
      this.paymentStatusGateway.emitPaymentStatus(request.token, 'APPROVED');
    } else if (status === 'FAILED' || status === 'CANCELLED') {
      // Atomic claim — only the first concurrent webhook proceeds with side effects
      const claimed = await this.prisma.paymentRequest.updateMany({
        where: {
          id: request.id,
          status: {
            notIn: [
              PaymentRequestStatus.APPROVED,
              PaymentRequestStatus.REJECTED,
            ],
          },
        },
        data: {
          status: PaymentRequestStatus.REJECTED,
          // The operator's code, so the payer is told why (pay/:token).
          rejection_note: failureReason ?? null,
          ...(transactionId && { gateway_tx_id: transactionId }),
        },
      });
      if (claimed.count === 0) {
        return { received: true };
      }
      await this.persistFailedPayment(request, {
        reason: status === 'FAILED' ? 'GATEWAY_FAILED' : 'GATEWAY_CANCELLED',
        gatewayStatus: status,
        failureCode: failureReason,
        transactionId,
        gatewayRef,
      });
      this.paymentStatusGateway.emitPaymentStatus(request.token, 'REJECTED');
      // In-app only: a WhatsApp text here duplicated the poller's. Nobody to
      // tell without a profile: the invitation's pay screen shows it.
      if (ownedByProfile(request))
        notifyProfile(this.eventEmitter, paymentFailedNotification(request));
    } else {
      this.logger.warn(
        `Payment callback for ${gatewayRef} re-verified as PENDING — no action taken`,
      );
    }

    return { received: true };
  }

  async processApprovedPaymentById(
    requestId: string,
    transactionId?: string,
    settled?: { amount?: number; currency?: string },
  ): Promise<void> {
    const request = await this.prisma.paymentRequest.findUnique({
      where: { id: requestId },
      select: { ...PAYMENT_REQUEST_SELECT, gateway_payment_ref: true },
    });
    if (
      !request ||
      request.status === PaymentRequestStatus.APPROVED ||
      request.status === PaymentRequestStatus.REJECTED
    ) {
      return;
    }
    if (settled && (await this.settlementMismatch(request, settled))) return;
    await this.processSuccessfulPayment(request, transactionId);
  }

  /**
   * Whether the gateway settled something other than what was asked. A
   * gateway that does not report the amount (MTN MoMo) is not checked.
   *
   * A mismatch is not approved and not rejected: the money did move, so the
   * request stays PROCESSING for someone to look at, and the audit log says
   * why.
   */
  private async settlementMismatch(
    request: {
      id: string;
      amount: unknown;
      charged_currency?: string | null;
      charged_amount?: unknown;
      gateway_payment_ref?: string | null;
    },
    settled: { amount?: number; currency?: string },
  ): Promise<boolean> {
    // What the network was asked for: its own currency and amount once an
    // attempt recorded them; the XAF price for a request from before that.
    const charged = request.charged_currency ?? 'XAF';
    const expected = Number(request.charged_amount ?? request.amount);
    const cents = (n: number) => Math.round(n * 100);
    const amountOff =
      settled.amount !== undefined && cents(settled.amount) !== cents(expected);
    // Either CFA franc is the same money, so a CFA charge may settle in
    // either; any other currency must come back as charged.
    const currencyOff =
      settled.currency !== undefined &&
      (isCfa(charged)
        ? !isCfa(settled.currency)
        : settled.currency !== charged);
    if (!amountOff && !currencyOff) return false;

    this.logger.warn(
      `Payment ${request.id} settled ${settled.amount ?? '?'} ${settled.currency ?? '?'} instead of ${expected} ${charged} — not approved`,
    );
    await this.logService
      .create({
        action: 'PAYMENT_AMOUNT_MISMATCH',
        entityType: 'payment_request',
        entityId: request.id,
        metadata: {
          expected: { amount: expected, currency: charged },
          settled,
          gatewayRef: request.gateway_payment_ref ?? null,
        },
      })
      .catch(() => undefined);
    return true;
  }

  private async processSuccessfulPayment(
    request: PaymentRequestWithProfile,
    transactionId?: string,
  ): Promise<void> {
    const context = await this.buildPaymentProcessingContext(request);
    const claimed = await this.persistApprovedPayment(
      request,
      context,
      transactionId,
    );

    if (!claimed) {
      this.logger.warn(
        `Payment ${request.id} already processed by another thread — skipping side-effects`,
      );
      return;
    }

    this.logger.log(
      `Payment approved: ${request.id} — ${context.amount} FCFA credited to system wallet`,
    );

    this.emitAdminPaymentNotification(request, context);
    // No account (a practice session bought from an invitation link): the
    // session and its receipt are InterviewPracticeService's, from the
    // `payment.approved` event; nothing below has anyone to reach.
    if (!ownedByProfile(request)) return;

    // After the atomic claim, so the webhook and the poller cannot both add one.
    notifyProfile(this.eventEmitter, {
      recipientId: request.profile_id,
      input: {
        type: 'PAYMENT_SUCCEEDED',
        ...paymentAmount({ ...request, amount: context.amount }),
        kind: paymentKindOf(request.request_type),
        interviewId: request.interview_id,
      },
    });

    await this.handlePenaltyPostPayment(request);
    await this.handleWalletTopUpPostPayment(request, context);
    // A business plan period or credit pack: activated by
    // BusinessSubscriptionService from the `payment.approved` domain event
    // written in persistApprovedPayment's transaction.

    // Compute unlock result first (needed for the confirmation message text).
    const unlockResult = await this.handleContactUnlockPostPayment(request);

    // 1. Contact details (regular unlock) — this is what the user is waiting
    // for after paying, so send it before the receipt, not after.
    for (const id of unlockResult.unlockedAttemptIds) {
      await this.botNotification
        .sendContactUnlockedNotification(id)
        .catch((err) =>
          this.logger.warn(
            `Contact unlock notification failed for ${id}:`,
            err,
          ),
        );
    }

    // 2. Contact details (recommendation unlock)
    await this.handleRecommendationContactPostPayment(request, context);

    // 3. The receipt: ONE e-mail, the confirmation with the invoice PDF
    // attached — fire-and-forget. A payment used to send two, « Paiement
    // confirmé » then « Votre facture », a minute apart and saying the same
    // thing. PDF generation is slow and the invoice isn't needed to complete
    // the unlock, so we don't await it: the user gets their contact first.
    // Once per payment: this whole method runs only for the caller that won
    // persistApprovedPayment's claim.
    void this.createAndSendInvoice(request, context).catch((err) =>
      this.logger.error(
        `Invoice creation/sending failed for payment ${request.id}:`,
        err,
      ),
    );

    // 5. Parrainage payout — deliberately last, and deliberately not awaited.
    //
    // It credits two wallets, neither of which belongs to the person watching
    // this payment complete, and it is the only step here that costs nothing to
    // run late: settleForReferee re-derives its own facts from the database, so
    // the KYC approval path and the parrainage screen both replay it. Nothing
    // about a referral lookup belongs between a payer and the contact they just
    // bought.
    //
    // This method is also the boundary that keeps wallet-credit-paid unlocks
    // out of the program: those settle in ContactUnlockService.payUnlock and
    // RecommendationContactService and never reach here. Do NOT add a second
    // call site there — paying a parrainage on credit the platform issued is
    // how the program funds itself out of its own bonuses.
    //
    // Gated on `context`, not on `request.request_type`:
    // buildPaymentProcessingContext treats a request carrying a
    // contact_unlock_attempt_id as an unlock whatever its type says, and a
    // second copy of that rule here would drift from the one above it.
    if (context.isContactUnlock || context.isRecommendationContact) {
      void this.referralService
        .settleForReferee(request.profile_id)
        .catch((err) =>
          this.logger.error(
            `Referral settlement failed for payment ${request.id}:`,
            err,
          ),
        );
    }
  }

  private async buildPaymentProcessingContext(
    request: PaymentRequestWithProfile,
  ): Promise<PaymentProcessingContext> {
    const amount = Number(request.amount ?? 0);
    const transactionRef = generatePaymentReference();

    const requestType = request.request_type;
    const isContactUnlock =
      requestType === PaymentRequestType.CONTACT_UNLOCK ||
      request.contact_unlock_attempt_id != null;
    const isRecommendationContact =
      requestType === PaymentRequestType.RECOMMENDATION_CONTACT;
    const recommendationWorkerId = request.recommendation_worker_id ?? null;

    let paymentDescription = request.description ?? 'Paiement';
    if (isRecommendationContact && recommendationWorkerId) {
      const recWorker = await this.prisma.profile.findUnique({
        where: { id: recommendationWorkerId },
        select: { first_name: true, last_name: true },
      });
      if (recWorker) {
        paymentDescription =
          `Contact recommandé — ${recWorker.first_name} ${recWorker.last_name}`.trim();
      }
    }

    return {
      amount,
      transactionRef,
      isContactUnlock,
      isRecommendationContact,
      recommendationWorkerId,
      paymentType: resolvePaymentType(
        requestType,
        isContactUnlock,
        isRecommendationContact,
      ),
      paymentDescription,
    };
  }

  /**
   * Atomically claims the payment request by transitioning it from a
   * non-terminal status to APPROVED inside a single DB transaction.
   * Returns true if this call won the race (and wallet/payment records were
   * created), false if another thread already processed it.
   */
  private async persistApprovedPayment(
    request: PaymentRequestWithProfile,
    context: PaymentProcessingContext,
    transactionId?: string,
  ): Promise<boolean> {
    const [systemWallet, mobileMoneyWallet] = await Promise.all([
      this.walletService.getOrCreateSystemWallet(),
      this.walletService.getOrCreateMobileMoneyWallet(),
    ]);

    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.paymentRequest.updateMany({
        where: {
          id: request.id,
          status: {
            notIn: [
              PaymentRequestStatus.APPROVED,
              PaymentRequestStatus.REJECTED,
            ],
          },
        },
        data: {
          status: PaymentRequestStatus.APPROVED,
          payment_reference: context.transactionRef,
          ...(transactionId && { gateway_tx_id: transactionId }),
        },
      });

      if (claimed.count === 0) {
        return false;
      }

      await tx.payment.create({
        data: {
          type: context.paymentType,
          profile_id: request.profile_id,
          amount: context.amount,
          payment_method: PaymentMethod.MOBILE_MONEY,
          transaction_id: context.transactionRef,
          status: PaymentStatus.COMPLETED,
          paid_at: new Date(),
          description: context.paymentDescription,
        },
      });

      await tx.walletTransaction.create({
        data: {
          wallet_id: systemWallet.id,
          type:
            context.isContactUnlock || context.isRecommendationContact
              ? WalletTransactionType.CONTACT_UNLOCK_PAYMENT
              : WalletTransactionType.CREDIT_PENALTY,
          amount: context.amount,
          reference_type: 'payment_request',
          reference_id: request.id,
        },
      });

      await tx.wallet.update({
        where: { id: systemWallet.id },
        data: { balance: { increment: context.amount } },
      });

      // Credit MOBILE_MONEY wallet — encode gateway:operator in reference_type
      const mmReferenceType = [
        'payment_request',
        request.gateway ?? 'UNKNOWN_GATEWAY',
        request.operator ?? 'UNKNOWN_OPERATOR',
      ].join(':');

      await tx.walletTransaction.create({
        data: {
          wallet_id: mobileMoneyWallet.id,
          type: WalletTransactionType.MOBILE_MONEY_CREDIT,
          amount: context.amount,
          reference_type: mmReferenceType,
          reference_id: request.id,
        },
      });

      await tx.wallet.update({
        where: { id: mobileMoneyWallet.id },
        data: { balance: { increment: context.amount } },
      });

      // In this transaction, so it exists exactly when the claim committed:
      // the business plan / credit pack is then activated by its consumer
      // (BusinessSubscriptionService) even if this process dies right after.
      await publishDomainEvent(tx, 'payment.approved', request.id, {
        paymentRequestId: request.id,
        requestType: request.request_type,
        profileId: request.profile_id,
      });

      return true;
    });
  }

  private async persistFailedPayment(
    request: PaymentRequestWithProfile,
    options: {
      reason:
        | 'GATEWAY_FAILED'
        | 'GATEWAY_CANCELLED'
        | 'POLL_TIMEOUT'
        | 'GATEWAY_INIT_ERROR';
      gatewayStatus?: string;
      /** The gateway's own code for the refusal (INSUFFICIENT_BALANCE…). */
      failureCode?: string;
      transactionId?: string;
      gatewayRef?: string;
      errorMessage?: string;
      pollAttempt?: number;
    },
  ): Promise<void> {
    const transactionRef = generatePaymentReference();
    const profileName = this.fullName(request.profile);

    try {
      const isContactType =
        request.request_type === PaymentRequestType.CONTACT_UNLOCK ||
        request.request_type === PaymentRequestType.RECOMMENDATION_CONTACT ||
        request.contact_unlock_attempt_id != null;
      await this.prisma.payment.create({
        data: {
          type: resolvePaymentType(request.request_type, isContactType, false),
          profile_id: request.profile_id,
          amount: Number(request.amount ?? 0),
          payment_method: PaymentMethod.MOBILE_MONEY,
          transaction_id: transactionRef,
          status: PaymentStatus.FAILED,
          description: [
            request.description ?? 'Paiement échoué',
            options.failureCode,
          ]
            .filter(Boolean)
            .join(' — '),
        },
      });
    } catch (err) {
      this.logger.warn(
        `Could not create FAILED payment record for request ${request.id}`,
        err instanceof Error ? err.message : String(err),
      );
    }

    this.logService
      .create({
        action: 'PAYMENT_FAILED',
        entityType: 'payment_request',
        entityId: request.id,
        profileId: request.profile_id ?? undefined,
        metadata: {
          reason: options.reason,
          gatewayStatus: options.gatewayStatus ?? null,
          failureCode: options.failureCode ?? null,
          transactionId: options.transactionId ?? null,
          gatewayRef: options.gatewayRef ?? request.gateway_payment_ref ?? null,
          gateway: request.gateway ?? null,
          requestType: request.request_type ?? null,
          amount: Number(request.amount ?? 0),
          phone: request.phone ?? null,
          operator: request.operator ?? null,
          profileName,
          pollAttempt: options.pollAttempt ?? null,
          errorMessage: options.errorMessage ?? null,
        },
      })
      .catch((err: unknown) =>
        this.logger.warn(
          `Could not write PAYMENT_FAILED log for request ${request.id}`,
          err instanceof Error ? err.message : String(err),
        ),
      );

    this.logger.warn(
      `Payment FAILED — request ${request.id} | reason: ${options.reason} | profile: ${profileName} | amount: ${Number(request.amount ?? 0)} FCFA | phone: ${request.phone ?? 'n/a'} | gatewayRef: ${options.gatewayRef ?? request.gateway_payment_ref ?? 'n/a'}`,
    );
  }

  private emitAdminPaymentNotification(
    request: PaymentRequestWithProfile,
    context: PaymentProcessingContext,
  ): void {
    const profileName = this.fullName(request.profile);
    this.eventEmitter.emit(AdminNotificationEvent.PAYMENT_PENALTY, {
      event: AdminNotificationEvent.PAYMENT_PENALTY,
      title: 'Payment received',
      message: `${profileName} paid ${context.amount.toLocaleString('fr-FR')} FCFA — ${context.paymentDescription}`,
      ...(request.profile_id
        ? { entityType: 'profile', entityId: request.profile_id }
        : { entityType: 'payment_request', entityId: request.id }),
      timestamp: new Date().toISOString(),
    });
  }

  private async createAndSendInvoice(
    request: OwnedPaymentRequest,
    context: PaymentProcessingContext,
  ): Promise<void> {
    // 1. Create invoice record. Recommendation-contact payments don't go
    // through ContactUnlockAttempt (they're a direct unlock), so we surface
    // the *worker* as the other party instead — otherwise the receipt would
    // print "ENTITÉ : -" for the entire recommendation flow.
    const relatedEntity = request.contact_unlock_attempt_id
      ? {
          type: 'contact_unlock_attempt' as const,
          id: request.contact_unlock_attempt_id,
        }
      : request.recommendation_worker_id
        ? { type: 'worker' as const, id: request.recommendation_worker_id }
        : null;

    // A failure here is logged and costs the PDF, never the receipt: the payer
    // still needs to hear their payment went through.
    const invoice = await this.invoiceService
      .create({
        profileId: request.profile_id,
        paymentRequestId: request.id,
        amount: context.amount,
        reason:
          context.isContactUnlock || context.isRecommendationContact
            ? InvoiceReason.CONTACT_UNLOCK
            : request.request_type === PaymentRequestType.WALLET_TOP_UP
              ? InvoiceReason.WALLET_TOP_UP
              : request.request_type ===
                  PaymentRequestType.BUSINESS_SUBSCRIPTION
                ? InvoiceReason.BUSINESS_SUBSCRIPTION
                : request.request_type ===
                    PaymentRequestType.BUSINESS_CREDIT_PACK
                  ? InvoiceReason.BUSINESS_CREDIT_PACK
                  : request.request_type ===
                      PaymentRequestType.INTERVIEW_PRACTICE
                    ? InvoiceReason.INTERVIEW_PRACTICE
                    : InvoiceReason.PENALTY,
        relatedEntityType: relatedEntity?.type,
        relatedEntityId: relatedEntity?.id,
      })
      .catch((err: unknown) => {
        this.logger.error(
          `Invoice creation failed for payment ${request.id}:`,
          err instanceof Error ? err.message : String(err),
        );
        return null;
      });

    // 2. The receipt e-mail, with the PDF. The invoice record above is a
    // financial record and is always written; rendering its PDF is pure work
    // for the e-mail, and most profiles have no e-mail address. It stays
    // available on demand in the app's invoice list either way.
    //
    // E-mail only, never WhatsApp: that path uploaded the PDF to storage and
    // then called sendMediaMessage — two slow round-trips — before the contact
    // the user had just paid for.
    const email = request.profile.email;
    if (!email) return;

    // A PDF that fails costs the attachment, not the receipt.
    const pdf = invoice
      ? await this.invoiceService
          .downloadAsAdmin(invoice.id)
          .catch((err: unknown) => {
            this.logger.warn(
              `Invoice PDF failed for payment ${request.id}; receipt sent without it`,
              err instanceof Error ? err.message : String(err),
            );
            return null;
          })
      : null;

    const audience = audienceOf(request.profile);
    const network = networkOf(request.operator, request.gateway);
    await this.mailService
      .sendMail({
        to: email,
        subject: paymentReceiptSubject(context.paymentDescription),
        html: await this.layoutService.wrap(
          paymentReceiptEmail(
            request.profile.first_name,
            {
              description: context.paymentDescription,
              ...paymentAmount({ ...request, amount: context.amount }),
              paidAt: new Date(),
              method:
                MOBILE_NETWORKS.find((n) => n.key === network)?.label ??
                'Mobile money',
              reference: context.transactionRef,
              invoiceAttached: pdf !== null,
            },
            audience,
          ),
          {
            previewText: paymentReceiptSubject(context.paymentDescription),
            product: productOf(audience),
          },
        ),
        attachments: pdf
          ? [
              {
                filename: pdf.filename,
                content: pdf.buffer,
                contentType: 'application/pdf',
              },
            ]
          : undefined,
      })
      .catch((err) =>
        this.logger.warn(`Payment receipt e-mail failed for ${email}:`, err),
      );
  }

  private async handleContactUnlockPostPayment(
    request: OwnedPaymentRequest,
  ): Promise<{ nowUnlocked: boolean; unlockedAttemptIds: string[] }> {
    if (!request.contact_unlock_attempt_id)
      return { nowUnlocked: false, unlockedAttemptIds: [] };

    try {
      const result = await this.contactUnlockService.payUnlock(
        request.contact_unlock_attempt_id,
        request.profile_id,
        false,
      );
      // Same derivation the wallet-payment path uses. It was duplicated here,
      // and "which attempts did this actually unlock" is exactly the question
      // that, answered differently in two places, sends someone two contact
      // messages or none.
      const unlockedAttemptIds =
        this.contactUnlockService.unlockedAttemptIds(result);

      if (unlockedAttemptIds.length === 0) {
        return { nowUnlocked: false, unlockedAttemptIds: [] };
      }

      return { nowUnlocked: true, unlockedAttemptIds };
    } catch (err) {
      this.logger.error(
        `Contact unlock processing failed for attempt ${String(request.contact_unlock_attempt_id)}:`,
        err,
      );
      // A refusal (closed, expired, already paid) is final: the captured
      // amount must not stay with Rabotka.
      if (err instanceof HttpException && err.getStatus() < 500) {
        await this.refundRefusedUnlockPayment(request, err).catch(
          (refundErr: unknown) =>
            this.logger.error(
              `Refund of refused unlock payment ${request.id} failed`,
              refundErr,
            ),
        );
      }
      return { nowUnlocked: false, unlockedAttemptIds: [] };
    }
  }

  /**
   * The money moved but the contact may not be released. The payment and its
   * ContactRecord stay as they are, for reconciliation; this flags it for the
   * team to refund and tells the employer, instead of going quiet.
   */
  private async withholdRecommendationContact(
    request: OwnedPaymentRequest,
    context: PaymentProcessingContext,
  ): Promise<void> {
    this.logger.warn(
      `Recommendation contact withheld: request ${request.id}, worker ${context.recommendationWorkerId} or employer ${request.profile_id} no longer eligible`,
    );
    await this.logService
      .create({
        action: 'RECOMMENDATION_CONTACT_WITHHELD',
        entityType: 'payment_request',
        entityId: request.id,
        profileId: request.profile_id,
        metadata: {
          reason: 'NOT_ELIGIBLE_AT_DELIVERY',
          workerId: context.recommendationWorkerId ?? null,
          amount: context.amount,
          needsRefund: true,
        },
      })
      .catch((err: unknown) =>
        this.logger.warn(
          `Could not log withheld contact for request ${request.id}`,
          err instanceof Error ? err.message : String(err),
        ),
      );
    if (request.profile.phone) {
      await this.botNotification
        .sendMessage(
          request.profile.phone,
          'Ce profil n’est plus disponible : son contact ne peut pas vous être transmis. Votre paiement est bien enregistré, l’équipe Rabotka revient vers vous pour le remboursement.',
        )
        .catch(() => undefined);
    }
  }

  private async handleRecommendationContactPostPayment(
    request: OwnedPaymentRequest,
    context: PaymentProcessingContext,
  ): Promise<void> {
    if (!context.recommendationWorkerId) return;

    // Recorded BEFORE the phone guard below. The employer has paid either way,
    // and whether we can reach them on WhatsApp says nothing about whether the
    // money moved — gating the ledger on a deliverable phone number would drop
    // exactly the payments hardest to reconcile later.
    await this.contactRecords.record({
      employerId: request.profile_id,
      workerId: context.recommendationWorkerId,
      origin: ContactRecordOrigin.DIRECT,
      amount: context.amount,
      unlockedAt: new Date(),
      paymentRequestId: request.id,
    });

    try {
      // Eligibility again, at delivery: a link can be paid long after it was
      // created, and the worker (or the employer) may have been suspended,
      // refused or archived since (pentest A2-F18, #874).
      const [worker, employerOk] = await Promise.all([
        this.prisma.profile.findFirst({
          where: {
            id: context.recommendationWorkerId,
            ...(await contactableWorker(this.systemConfig)),
          },
          select: {
            first_name: true,
            last_name: true,
            phone: true,
            email: true,
          },
        }),
        this.prisma.profile.count({
          where: {
            id: request.profile_id,
            status: AccountStatus.ACTIVE,
            deleted_at: null,
          },
        }),
      ]);
      if (!worker || employerOk === 0) {
        await this.withholdRecommendationContact(request, context);
        return;
      }

      const workerName =
        `${worker.first_name ?? ''} ${worker.last_name ?? ''}`.trim() ||
        'le travailleur';

      // Before the phone check: the bell does not need a WhatsApp number.
      notifyProfile(this.eventEmitter, {
        recipientId: request.profile_id,
        actorId: context.recommendationWorkerId,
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
      if (!request.profile.phone) return;

      await this.botNotification
        .sendContactUnlockedRecommendation({
          phone: request.profile.phone,
          employerId: request.profile_id,
          worker: {
            name: workerName,
            phone: worker.phone ?? null,
            email: worker.email ?? null,
          },
        })
        .catch((err) =>
          this.logger.warn(
            `Recommendation contact send failed for worker ${context.recommendationWorkerId}:`,
            err,
          ),
        );
    } catch (err) {
      this.logger.warn(
        `Failed to send recommendation contact for worker ${context.recommendationWorkerId}:`,
        err,
      );
    }
  }

  async submitPayment(token: string, dto: SubmitPaymentDto) {
    const request = await this.prisma.paymentRequest.findUnique({
      where: { token },
    });

    if (!request) {
      throw new NotFoundException('Demande de paiement introuvable');
    }

    if (request.status !== PaymentRequestStatus.PENDING) {
      throw new BadRequestException("Cette demande n'est pas en attente");
    }

    await this.prisma.paymentRequest.update({
      where: { id: request.id },
      data: {
        status: PaymentRequestStatus.SUBMITTED,
        ...(dto.paymentReference && {
          payment_reference: dto.paymentReference,
        }),
        ...(dto.proofImages?.length && { proof_images: dto.proofImages }),
      },
    });

    return { message: 'Votre paiement est en cours de vérification.' };
  }

  async getList(dto: ListPaymentRequestsDto) {
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 10;
    const skip = (page - 1) * limit;
    // Active rows by default; the admin "Deleted" filter flips to archived rows.
    const where: Prisma.PaymentRequestWhereInput = {
      deleted_at: deletedAtFilter(dto.deleted),
      ...(dto.status ? { status: dto.status } : {}),
    };

    const [requests, total] = await Promise.all([
      this.prisma.paymentRequest.findMany({
        where,
        skip,
        take: limit,
        orderBy: { created_at: 'desc' },
        select: PAYMENT_REQUEST_SELECT,
      }),
      this.prisma.paymentRequest.count({ where }),
    ]);

    return {
      data: requests.map((r) => this.formatRequest(r)),
      total,
      page,
      limit,
    };
  }

  /** Archive many payment requests at once (admin bulk delete). Returns the count archived. */
  async bulkSoftDelete(ids: string[]): Promise<{ count: number }> {
    if (ids.length === 0) return { count: 0 };
    const { count } = await this.prisma.paymentRequest.updateMany({
      where: { id: { in: ids }, deleted_at: null },
      data: { deleted_at: new Date() },
    });
    return { count };
  }

  /** The payer's name; a payment made without an account has none. */
  private fullName(
    profile: Pick<
      NonNullable<PaymentRequestWithProfile['profile']>,
      'first_name' | 'last_name'
    > | null,
  ) {
    return profile
      ? `${profile.first_name} ${profile.last_name}`
      : 'Paiement sans compte';
  }

  /**
   * The country of a payment made without an account: its interview's offer's,
   * else the business's. Null when neither says.
   */
  private async interviewCountry(
    interviewId: string | null,
  ): Promise<string | null> {
    if (!interviewId) return null;
    const interview = await this.prisma.interview.findUnique({
      where: { id: interviewId },
      select: {
        offer: { select: { country_code: true } },
        business: { select: { profile: { select: { country_code: true } } } },
      },
    });
    return (
      interview?.offer?.country_code ??
      interview?.business.profile.country_code ??
      null
    );
  }

  private formatRequest(r: PaymentRequestWithProfile) {
    return {
      id: r.id,
      profileId: r.profile_id,
      profileName: r.oauth_app?.name ?? this.fullName(r.profile),
      profileEmail: r.profile?.email ?? r.payer_email ?? null,
      profilePhone: r.profile?.phone ?? r.phone ?? null,
      profileStatus: r.profile?.status ?? null,
      profileType: r.profile?.profile_type ?? null,
      status: r.status,
      requestType: r.request_type ?? null,
      gateway: r.gateway ?? null,
      gatewayPaymentRef: r.gateway_payment_ref ?? null,
      amount: r.amount === null ? null : Number(r.amount),
      // What the network was charged, in its own currency (USD in the DRC);
      // null before any attempt.
      chargedCurrency: r.charged_currency ?? null,
      chargedAmount:
        r.charged_amount === null ? null : Number(r.charged_amount),
      description: r.description,
      paymentReference: r.payment_reference,
      proofImages: r.proof_images,
      rejectionNote: r.rejection_note,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private async handleWalletTopUpPostPayment(
    request: OwnedPaymentRequest,
    context: PaymentProcessingContext,
  ): Promise<void> {
    if (request.request_type !== PaymentRequestType.WALLET_TOP_UP) return;

    try {
      await this.walletService.creditProfileWallet(
        request.profile_id,
        context.amount,
        WalletTransactionType.TOP_UP_CREDIT,
        'payment_request',
        request.id,
      );

      // Generate a downloadable invoice for the top-up (idempotent per
      // payment_request, so a retried post-payment won't duplicate it).
      await this.invoiceService
        .create({
          profileId: request.profile_id,
          paymentRequestId: request.id,
          amount: context.amount,
          reason: InvoiceReason.WALLET_TOP_UP,
          relatedEntityType: 'payment_request',
          relatedEntityId: request.id,
        })
        .catch((err) =>
          this.logger.warn(
            `Wallet top-up invoice creation failed for payment request ${request.id}:`,
            err,
          ),
        );

      // The top-up is confirmed in-app (PAYMENT_SUCCEEDED, above).
      this.logger.log(
        `Wallet top-up: ${context.amount} FCFA credited to profile ${request.profile_id} via payment request ${request.id}`,
      );
    } catch (err) {
      this.logger.warn(
        `Wallet top-up post-payment processing failed for profile ${request.profile_id}:`,
        err,
      );
    }
  }

  /**
   * The penalties a penalty request pays for — never « every unpaid penalty of
   * the profile at settlement time ».
   *
   * Pentest A2-F04 (#860): settlement used to clear every unpaid penalty of
   * the profile, so a link priced for one small penalty, paid later, also
   * cleared every penalty issued in between. A request now carries the ids it
   * was priced for. Requests created before that column have none: they are
   * bounded to penalties that already existed when the request was created.
   */
  private pricedPenalties(
    request: Pick<OwnedPaymentRequest, 'profile_id' | 'penalty_ids'> & {
      created_at: Date;
    },
  ): Prisma.PenaltyWhereInput {
    const base: Prisma.PenaltyWhereInput = {
      profile_id: request.profile_id,
      paid_at: null,
      deleted_at: null,
    };
    return request.penalty_ids.length
      ? { ...base, id: { in: request.penalty_ids } }
      : { ...base, created_at: { lte: request.created_at } };
  }

  /**
   * Refuses to start a penalty payment whose priced set is no longer what is
   * owed — one of its penalties paid another way or archived since. Charging
   * the stored amount then would take money for nothing.
   */
  /**
   * A contact-unlock payment is charged only while its attempt waits on this
   * payer: pending, not expired, their side unpaid, the offer live. A closed
   * attempt's payment was captured and kept (security audit run 2).
   */
  private async assertUnlockStillPayable(request: {
    contact_unlock_attempt_id: string | null;
    profile_id: string | null;
  }): Promise<void> {
    if (!request.contact_unlock_attempt_id) return;
    const attempt = await this.prisma.contactUnlockAttempt.findUnique({
      where: { id: request.contact_unlock_attempt_id },
      select: {
        status: true,
        expires_at: true,
        employer_id: true,
        employer_paid: true,
        worker_paid: true,
        job_offer: { select: { deleted_at: true } },
      },
    });
    const pending: ContactUnlockStatus[] = [
      ContactUnlockStatus.PENDING_BOTH,
      ContactUnlockStatus.PENDING_EMPLOYER,
      ContactUnlockStatus.PENDING_WORKER,
    ];
    const paid =
      attempt?.employer_id === request.profile_id
        ? attempt.employer_paid
        : attempt?.worker_paid;
    if (
      !attempt ||
      !pending.includes(attempt.status) ||
      (attempt.expires_at !== null && attempt.expires_at < new Date()) ||
      paid ||
      attempt.job_offer.deleted_at
    ) {
      throw new BadRequestException(
        'Cette mise en relation n’attend plus de paiement : rien n’a été prélevé.',
      );
    }
  }

  /**
   * The payment was captured but the unlock refused it for good (the attempt
   * closed while the payment was in flight): the amount goes back to the
   * payer's Rabotka wallet, once per payment request, and the refund is
   * logged. A transient error is only logged, for the outbox to retry.
   */
  private async refundRefusedUnlockPayment(
    request: OwnedPaymentRequest,
    err: unknown,
  ): Promise<void> {
    const amount = Number(request.amount ?? 0);
    if (amount <= 0) return;
    const already = await this.prisma.walletTransaction.findFirst({
      where: { reference_type: 'payment_request', reference_id: request.id },
      select: { id: true },
    });
    if (already) return;
    await this.walletService.refundProfileWallet(
      request.profile_id,
      amount,
      WalletTransactionType.CONTACT_UNLOCK_CREDIT_CONVERSION,
      'payment_request',
      request.id,
    );
    await this.logService
      .create({
        action: 'CONTACT_UNLOCK_PAYMENT_REFUNDED',
        entityType: 'payment_request',
        entityId: request.id,
        profileId: request.profile_id,
        metadata: {
          attemptId: request.contact_unlock_attempt_id,
          amount,
          reason: err instanceof Error ? err.message : String(err),
        },
      })
      .catch((logErr: unknown) =>
        this.logger.warn(
          `Could not log the unlock refund for request ${request.id}`,
          logErr,
        ),
      );
  }

  private async assertPenaltiesStillOwed(request: {
    request_type: PaymentRequestType | null;
    penalty_ids: string[];
    profile_id: string | null;
  }): Promise<void> {
    if (
      request.request_type !== PaymentRequestType.PENALTY_BATCH &&
      request.request_type !== PaymentRequestType.PENALTY_RESOLUTION
    )
      return;
    if (request.penalty_ids.length === 0 || !request.profile_id) return;

    const stillOwed = await this.prisma.penalty.count({
      where: {
        id: { in: request.penalty_ids },
        profile_id: request.profile_id,
        paid_at: null,
        deleted_at: null,
      },
    });
    if (stillOwed !== request.penalty_ids.length) {
      throw new BadRequestException(
        'Vos pénalités ont changé depuis la création de ce paiement. Relancez le règlement depuis l’application.',
      );
    }
  }

  private async handlePenaltyPostPayment(
    request: OwnedPaymentRequest,
  ): Promise<void> {
    if (
      request.request_type !== PaymentRequestType.PENALTY_BATCH &&
      request.request_type !== PaymentRequestType.PENALTY_RESOLUTION
    )
      return;

    const workerId = request.profile_id;

    try {
      const fees = await this.systemConfig.getFees();
      const now = new Date();

      const newStatus = await this.prisma.$transaction(async (tx) => {
        await tx.penalty.updateMany({
          where: this.pricedPenalties(request),
          data: { paid_at: now },
        });

        const unpaidCount = await tx.penalty.count({
          where: { profile_id: workerId, paid_at: null, deleted_at: null },
        });

        let status: BillingStatus;
        if (unpaidCount === 0) {
          status = BillingStatus.CLEAR;
        } else if (unpaidCount >= fees.billingBlockThreshold) {
          status = BillingStatus.BLOCKED;
        } else {
          status = BillingStatus.PENDING_PAYMENT;
        }

        await tx.profile.update({
          where: { id: workerId },
          data: { billing_status: status },
        });

        return status;
      });

      if (request.profile.phone) {
        await this.botNotification
          .sendMessage(
            request.profile.phone,
            formatPenaltyPaidSuccess(request.profile.first_name ?? ''),
          )
          .catch((err) =>
            this.logger.warn(
              `Penalty paid success notification failed for profile ${workerId}:`,
              err,
            ),
          );
      }

      this.logger.log(
        `Penalties marked paid for worker ${workerId} via payment request ${request.id}. New billing status: ${newStatus}`,
      );
    } catch (err) {
      this.logger.warn(
        `Penalty post-payment processing failed for profile ${workerId}:`,
        err,
      );
    }
  }
}
