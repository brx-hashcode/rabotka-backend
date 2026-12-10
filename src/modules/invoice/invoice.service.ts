import { publicEmployerContact } from '../business/public-employer';
import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  BadGatewayException,
  ServiceUnavailableException,
  Inject,
  Logger,
  Optional,
} from '@nestjs/common';
import { WhatsAppDocumentService } from '../whatsapp/documents/whatsapp-document.service';
import Redis from 'ioredis';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { DocumentService } from '../document/document.service';
import {
  DocumentCategory,
  InvoiceReason,
  PaymentMethod,
  ProfileType,
} from '@prisma/client';
import {
  REDIS_CONNECTION,
  REDIS_KEY_PREFIX,
} from '../../common/services/redis/redis.constants';
import { isCfa } from '../../common/services/fx/local-price';

const PROFILE_TYPE_LABELS: Record<ProfileType, string> = {
  [ProfileType.WORKER]: 'Travailleur',
  [ProfileType.EMPLOYER]: 'Employeur',
};

const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  [PaymentMethod.MOBILE_MONEY]: 'Mobile Money',
  [PaymentMethod.CARD]: 'Carte bancaire',
  [PaymentMethod.WALLET]: 'Crédit portefeuille',
  [PaymentMethod.OTHER]: 'Autre',
};

type Charged = {
  charged_currency?: string | null;
  charged_amount?: unknown;
} | null;

/** The charge in another currency than the XAF price, or nulls. */
function chargedOf(pr: Charged | undefined): {
  chargedCurrency: string | null;
  chargedAmount: string | null;
} {
  const currency = pr?.charged_currency ?? null;
  if (!currency || isCfa(currency) || pr?.charged_amount == null) {
    return { chargedCurrency: null, chargedAmount: null };
  }
  return {
    chargedCurrency: currency,
    chargedAmount: Number(pr.charged_amount).toString(),
  };
}

/**
 * The invoice template's fields for the amount actually paid: CHARGED_AMOUNT
 * and CURRENCY are the XAF price and FCFA in the CFA zone, the converted
 * charge elsewhere (8,5 / USD), so a template can say what left the payer's
 * account, beside AMOUNT, the price in XAF.
 */
function chargedFields(
  xaf: unknown,
  pr: Charged | undefined,
): { CHARGED_AMOUNT: string; CURRENCY: string; AMOUNT_WITH_CURRENCY: string } {
  const { chargedCurrency, chargedAmount } = chargedOf(pr);
  const fields = chargedCurrency
    ? {
        // Cents as two digits when there are some: « 4,50 », « 9 ».
        CHARGED_AMOUNT: Number(chargedAmount).toLocaleString('fr-FR', {
          minimumFractionDigits: Number.isInteger(Number(chargedAmount))
            ? 0
            : 2,
          maximumFractionDigits: 2,
        }),
        CURRENCY: chargedCurrency,
      }
    : {
        CHARGED_AMOUNT: Number(xaf).toLocaleString('fr-FR'),
        CURRENCY: 'FCFA',
      };
  // The same in one field, as contracts have it: « 2 500 FCFA », « 9 USD ».
  return {
    ...fields,
    AMOUNT_WITH_CURRENCY: `${fields.CHARGED_AMOUNT} ${fields.CURRENCY}`,
  };
}

/** « 5 000 FCFA », or « 8,5 USD (5 000 FCFA) » for a converted charge. */
function paidLabel(xaf: unknown, pr: Charged | undefined): string {
  const fcfa = `${Number(xaf).toLocaleString('fr-FR')} FCFA`;
  const { chargedCurrency, chargedAmount } = chargedOf(pr);
  return chargedCurrency
    ? `${Number(chargedAmount).toLocaleString('fr-FR')} ${chargedCurrency} (${fcfa})`
    : fcfa;
}

export type InvoiceItem = {
  id: string;
  profileId: string;
  paymentRequestId: string | null;
  /** The price, in XAF (the books). */
  amount: string;
  /**
   * What the network was actually charged, when not the XAF price itself:
   * a DRC payment is `amount` 5000 and `chargedAmount` "8.5" `USD`.
   */
  chargedCurrency: string | null;
  chargedAmount: string | null;
  reason: string;
  relatedEntityType: string | null;
  relatedEntityId: string | null;
  status: string;
  createdAt: string;
};

/**
 * Who the invoice is made out to. A business account pays as its
 * organisation: its name, its own phone and e-mail when given, and its
 * identifiers for templates that print them. Anyone else, as themselves.
 */
export function invoiceClient(profile: {
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string;
  is_business: boolean;
  business: {
    name: string;
    phone: string | null;
    email: string | null;
    tax_id: string | null;
    registration_number: string | null;
    /** Null for an organisation that works online only. */
    address: string | null;
    city: string | null;
    deleted_at: Date | null;
  } | null;
}): Record<string, string> {
  const b =
    profile.is_business && profile.business && !profile.business.deleted_at
      ? profile.business
      : null;
  const contact = publicEmployerContact({ ...profile, business: b });
  return {
    FIRST_NAME: b ? b.name : profile.first_name,
    LAST_NAME: b ? '' : profile.last_name,
    EMAIL: contact.email ?? '-',
    PHONE: contact.phone,
    BUSINESS_NAME: b?.name ?? '-',
    BUSINESS_NIU: b?.tax_id ?? '-',
    BUSINESS_RCCM: b?.registration_number ?? '-',
    BUSINESS_ADDRESS:
      (b && [b.address, b.city].filter(Boolean).join(', ')) || '-',
    /** The person who holds the account, for templates that name a contact. */
    ACCOUNT_HOLDER: `${profile.first_name} ${profile.last_name}`.trim(),
  };
}

@Injectable()
export class InvoiceService {
  private readonly logger = new Logger(InvoiceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly documentService: DocumentService,
    @Inject(REDIS_CONNECTION) private readonly redis: Redis,
    // Appended and @Optional(): specs build this service by position.
    @Optional() private readonly whatsAppDocuments?: WhatsAppDocumentService,
  ) {}

  /**
   * Sends the invoice PDF to the owner's own WhatsApp, on request (the
   * "Envoyer le reçu" button after a payment). Never sent unasked: the payer
   * has just seen the confirmation in the app.
   *
   * Only to the number on the profile — never to a number from the request —
   * so the route cannot be used to deliver someone's invoice elsewhere.
   */
  async sendToWhatsApp(
    invoiceId: string,
    requestingProfileId: string,
  ): Promise<{ sent: true }> {
    // Ownership is checked here (403 for someone else's invoice), and the PDF
    // comes from the same cache the download uses.
    const { buffer, filename } = await this.download(
      invoiceId,
      requestingProfileId,
    );

    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: {
        amount: true,
        reason: true,
        profile: { select: { phone: true } },
        payment_request: {
          select: {
            description: true,
            charged_currency: true,
            charged_amount: true,
          },
        },
      },
    });
    const phone = invoice?.profile.phone;
    if (!invoice || !phone) {
      throw new BadRequestException('Aucun numéro WhatsApp sur votre profil.');
    }

    const purpose =
      invoice.payment_request?.description ??
      {
        CONTACT_UNLOCK: 'Déverrouillage de contact',
        PENALTY: 'Régularisation',
        WALLET_TOP_UP: 'Recharge de portefeuille',
        OTHER: 'Paiement Rabotka',
      }[invoice.reason];

    let sent: boolean;
    try {
      sent =
        (await this.whatsAppDocuments?.sendPreferringWindow({
          phone,
          profileId: requestingProfileId,
          template: 'paymentReceiptDocument',
          params: {
            // The approved template says « {{1}} FCFA »: the XAF price.
            amount: Number(invoice.amount).toLocaleString('fr-FR'),
            purpose,
          },
          pdf: buffer,
          filename,
          // One object per invoice: a resend overwrites it.
          storageKey: `invoices/${invoiceId}.pdf`,
          // Used when the 24h window is open (plain document, no template).
          caption: `Votre reçu pour le paiement de ${paidLabel(invoice.amount, invoice.payment_request)} — ${purpose}.`,
        })) ?? false;
    } catch (err) {
      this.logger.warn(
        `Invoice ${invoiceId} WhatsApp send failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new BadGatewayException(
        "L'envoi du reçu sur WhatsApp a échoué. Réessayez dans un instant.",
      );
    }

    if (!sent) {
      // Window closed and the receipt template unavailable (document delivery
      // switched off, or a provider that cannot attach documents).
      throw new ServiceUnavailableException(
        "L'envoi du reçu sur WhatsApp n'est pas encore disponible.",
      );
    }
    return { sent: true };
  }

  private invoiceRef(id: string, createdAt: Date): string {
    const year = createdAt.getFullYear();
    const short = id.replaceAll('-', '').slice(0, 8).toUpperCase();
    return `RBT-${year}-${short}`;
  }

  async create(params: {
    profileId: string;
    paymentRequestId?: string;
    paymentId?: string;
    amount: number;
    reason: InvoiceReason;
    relatedEntityType?: string;
    relatedEntityId?: string;
  }): Promise<InvoiceItem> {
    if (params.amount <= 0) {
      throw new BadRequestException('Invoice amount must be positive');
    }
    if (params.paymentRequestId) {
      const existing = await this.prisma.invoice.findUnique({
        where: { payment_request_id: params.paymentRequestId },
      });
      if (existing) return this.mapInvoice(existing);
    } else if (params.paymentId) {
      const existing = await this.prisma.invoice.findUnique({
        where: { payment_id: params.paymentId },
      });
      if (existing) return this.mapInvoice(existing);
    }

    const invoice = await this.prisma.invoice.create({
      data: {
        profile_id: params.profileId,
        payment_request_id: params.paymentRequestId ?? null,
        payment_id: params.paymentId ?? null,
        amount: params.amount,
        reason: params.reason,
        related_entity_type: params.relatedEntityType ?? null,
        related_entity_id: params.relatedEntityId ?? null,
      },
    });
    return this.mapInvoice(invoice);
  }

  async listForProfile(profileId: string): Promise<InvoiceItem[]> {
    const invoices = await this.prisma.invoice.findMany({
      where: { profile_id: profileId },
      orderBy: { created_at: 'desc' },
      include: {
        payment_request: {
          select: { charged_currency: true, charged_amount: true },
        },
      },
    });
    return invoices.map(this.mapInvoice);
  }

  async download(
    invoiceId: string,
    requestingProfileId: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        profile: { include: { business: true } },
        payment_request: true,
        payment: true,
      },
    });

    if (!invoice) throw new NotFoundException('Invoice not found');
    if (invoice.profile_id !== requestingProfileId) {
      throw new ForbiddenException('Not authorized to access this invoice');
    }

    const template = await this.prisma.document.findFirst({
      where: { category: DocumentCategory.INVOICE },
      orderBy: { created_at: 'desc' },
    });
    if (!template) throw new NotFoundException('No INVOICE template found');

    const filename = `facture_${invoice.profile.last_name}_${invoice.id.slice(0, 8)}.pdf`;

    const cacheKey = `${REDIS_KEY_PREFIX}pdf:invoice:v2:${invoiceId}:${template.id}`;
    const cached = await this.redis.get(cacheKey);
    if (cached) return { buffer: Buffer.from(cached, 'base64'), filename };

    const reasonLabel: Record<InvoiceReason, string> = {
      CONTACT_UNLOCK: 'Déverrouillage de contact',
      PENALTY: 'Régularisation',
      WALLET_TOP_UP: 'Recharge de wallet',
      BUSINESS_SUBSCRIPTION: 'Abonnement Rabotka Business',
      BUSINESS_CREDIT_PACK: 'Pack Rabotka Business',
      INTERVIEW_PRACTICE: 'Entraînement à l’entretien',
      OTHER: 'Autre',
    };

    const paymentMethod = invoice.payment
      ? (PAYMENT_METHOD_LABELS[invoice.payment.payment_method] ??
        invoice.payment.payment_method)
      : await this.resolvePaymentMethod(
          invoice.payment_request?.payment_reference,
        );

    const data: Record<string, string> = {
      INVOICE_ID: this.invoiceRef(invoice.id, invoice.created_at),
      INVOICE_DATE: new Date(invoice.created_at).toLocaleDateString('fr-FR'),
      // A business is billed as the organisation, not its owner.
      ...invoiceClient(invoice.profile),
      PROFILE_TYPE: invoice.profile.profile_type,
      AMOUNT: invoice.amount.toString(),
      ...chargedFields(invoice.amount, invoice.payment_request),
      REASON: reasonLabel[invoice.reason] ?? invoice.reason,
      PAYMENT_REF:
        invoice.payment?.transaction_id ??
        invoice.payment_request?.payment_reference ??
        '',
      PAYMENT_METHOD: paymentMethod,
      RELATED_ENTITY: await this.resolveRelatedEntity(
        invoice.related_entity_type,
        invoice.related_entity_id,
        invoice.profile_id,
      ),
      GENERATED_DATE: new Date(invoice.created_at).toLocaleDateString('fr-FR'),
    };

    const buffer = await this.documentService.fillDocumentTemplateAsPdf(
      template.id,
      data,
    );

    await Promise.all([
      this.redis.set(cacheKey, buffer.toString('base64')),
      this.prisma.invoice.update({
        where: { id: invoiceId },
        data: { status: 'DOWNLOADED' },
      }),
    ]);

    return { buffer, filename };
  }

  async downloadAsAdmin(
    invoiceId: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        profile: { include: { business: true } },
        payment_request: true,
        payment: true,
      },
    });

    if (!invoice) throw new NotFoundException('Invoice not found');

    const template = await this.prisma.document.findFirst({
      where: { category: DocumentCategory.INVOICE },
      orderBy: { created_at: 'desc' },
    });
    if (!template) throw new NotFoundException('No INVOICE template found');

    const filename = `facture_${invoice.profile.last_name}_${invoice.id.slice(0, 8)}.pdf`;

    const cacheKey = `${REDIS_KEY_PREFIX}pdf:invoice:v2:${invoiceId}:${template.id}`;
    const cached = await this.redis.get(cacheKey);
    if (cached) return { buffer: Buffer.from(cached, 'base64'), filename };

    const reasonLabel: Record<InvoiceReason, string> = {
      CONTACT_UNLOCK: 'Déverrouillage de contact',
      PENALTY: 'Régularisation',
      WALLET_TOP_UP: 'Recharge de wallet',
      BUSINESS_SUBSCRIPTION: 'Abonnement Rabotka Business',
      BUSINESS_CREDIT_PACK: 'Pack Rabotka Business',
      INTERVIEW_PRACTICE: 'Entraînement à l’entretien',
      OTHER: 'Autre',
    };

    const paymentMethod = invoice.payment
      ? (PAYMENT_METHOD_LABELS[invoice.payment.payment_method] ??
        invoice.payment.payment_method)
      : await this.resolvePaymentMethod(
          invoice.payment_request?.payment_reference,
        );

    const data: Record<string, string> = {
      INVOICE_ID: this.invoiceRef(invoice.id, invoice.created_at),
      INVOICE_DATE: new Date(invoice.created_at).toLocaleDateString('fr-FR'),
      // A business is billed as the organisation, not its owner.
      ...invoiceClient(invoice.profile),
      PROFILE_TYPE: this.getProfileTypeLabel(invoice.profile.profile_type),
      AMOUNT: invoice.amount.toString(),
      ...chargedFields(invoice.amount, invoice.payment_request),
      REASON: reasonLabel[invoice.reason] ?? invoice.reason,
      PAYMENT_REF:
        invoice.payment?.transaction_id ??
        invoice.payment_request?.payment_reference ??
        '',
      PAYMENT_METHOD: paymentMethod,
      RELATED_ENTITY: await this.resolveRelatedEntity(
        invoice.related_entity_type,
        invoice.related_entity_id,
        invoice.profile_id,
      ),
      GENERATED_DATE: new Date(invoice.created_at).toLocaleDateString('fr-FR'),
    };

    const buffer = await this.documentService.fillDocumentTemplateAsPdf(
      template.id,
      data,
    );

    await this.redis.set(cacheKey, buffer.toString('base64'));
    return { buffer, filename };
  }

  private mapInvoice(this: void, inv: any): InvoiceItem {
    return {
      id: inv.id,
      profileId: inv.profile_id,
      paymentRequestId: inv.payment_request_id,
      amount: inv.amount.toString(),
      ...chargedOf(inv.payment_request),
      reason: inv.reason,
      relatedEntityType: inv.related_entity_type ?? null,
      relatedEntityId: inv.related_entity_id ?? null,
      status: inv.status,
      createdAt: inv.created_at.toISOString(),
    };
  }

  private getProfileTypeLabel(profileType: ProfileType): string {
    return PROFILE_TYPE_LABELS[profileType] ?? (profileType as string);
  }

  private async resolveRelatedEntity(
    relatedEntityType: string | null,
    relatedEntityId: string | null,
    invoiceProfileId: string,
  ): Promise<string> {
    if (!relatedEntityId || !relatedEntityType) return '-';

    if (relatedEntityType === 'worker') {
      const worker = await this.prisma.profile.findUnique({
        where: { id: relatedEntityId },
        select: { first_name: true, last_name: true },
      });
      if (!worker) return '-';
      return `${worker.first_name} ${worker.last_name}`;
    }

    if (relatedEntityType === 'contact_unlock_attempt') {
      const attempt = await this.prisma.contactUnlockAttempt.findUnique({
        where: { id: relatedEntityId },
        include: {
          worker: { select: { first_name: true, last_name: true, id: true } },
          employer: { select: { first_name: true, last_name: true, id: true } },
        },
      });
      if (!attempt) return '-';
      const other =
        attempt.worker_id === invoiceProfileId
          ? attempt.employer
          : attempt.worker;
      return `${other.first_name} ${other.last_name}`;
    }

    return '-';
  }

  private async resolvePaymentMethod(
    paymentReference: string | null | undefined,
  ): Promise<string> {
    if (!paymentReference) return '';
    const payment = await this.prisma.payment.findUnique({
      where: { transaction_id: paymentReference },
      select: { payment_method: true },
    });
    if (!payment) return '';
    return (
      PAYMENT_METHOD_LABELS[payment.payment_method] ?? payment.payment_method
    );
  }
}
