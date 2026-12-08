import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { JobOfferStatus, VerificationStatus } from '@prisma/client';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { businessSiteUrl } from '../../mail/audience';
import { LayoutService } from '../../mail/layout.service';
import { MailService } from '../../mail/mail.service';
import {
  alertConfirmEmail,
  alertConfirmSubject,
  alertDigestEmail,
  alertDigestSubject,
  type DigestOffer,
} from '../../mail/templates/careers-alert';
import type { MailLanguage } from '../../mail/templates/layout';
import { writtenIn } from '../output-language';
import {
  alertConfirmUrl,
  alertOfToken,
  alertOneClickUrl,
  alertStopUrl,
} from './alert-link';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** One confirmation e-mail an hour per address and business. */
const CONFIRM_RESEND_MS = HOUR_MS;
/** An unconfirmed sign-up goes after a week, and its link with it. */
const UNCONFIRMED_KEPT_MS = 7 * DAY_MS;
/** The métiers offered: those of the business's offers this past year. */
const CATEGORY_WINDOW_MS = 365 * DAY_MS;
/** Alerts read, and their cursors moved, at once. */
const BATCH = 200;

const OPEN: JobOfferStatus[] = [
  JobOfferStatus.ACTIVE,
  JobOfferStatus.PARTIALLY_FILLED,
];

const LIVE_BUSINESS = {
  deleted_at: null,
  verification_status: VerificationStatus.VERIFIED,
  public_slug: { not: null },
} as const;

/** The same answer whatever the address: whether it was already signed up stays private. */
const SENT = { sent: true } as const;

/**
 * « Recevoir les nouvelles offres » on a careers page: someone with no
 * Rabotka account leaves an e-mail (and maybe a métier), confirms it from
 * that e-mail, then gets one digest a day at most of what the business has
 * published since. Every e-mail can stop them; stopping deletes the row.
 */
@Injectable()
export class CareersAlertsService {
  private readonly logger = new Logger(CareersAlertsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly layout: LayoutService,
  ) {}

  /** What the sign-up form offers: the business's métiers, if it has several. */
  async options(slug: string) {
    const business = await this.business(slug);
    return { categories: await this.categories(business.profile_id) };
  }

  async subscribe(
    slug: string,
    input: { email: string; categoryId?: string | null },
    now = new Date(),
  ) {
    const business = await this.business(slug);
    const email = input.email.trim().toLowerCase();
    const categoryId = input.categoryId || null;
    let categoryName: string | null = null;
    if (categoryId) {
      const category = (await this.categories(business.profile_id)).find(
        (c) => c.id === categoryId,
      );
      if (!category) throw new BadRequestException('Ce métier n’existe pas.');
      categoryName = category.name;
    }

    const existing = await this.prisma.careersAlert.findUnique({
      where: { business_id_email: { business_id: business.id, email } },
      select: { id: true, confirmed_at: true, confirm_sent_at: true },
    });
    // Already confirmed: nothing to send, and a stranger can't change their
    // choice. Just asked: one e-mail an hour, however often the form is sent.
    if (existing?.confirmed_at) return SENT;
    if (
      existing?.confirm_sent_at &&
      now.getTime() - existing.confirm_sent_at.getTime() < CONFIRM_RESEND_MS
    ) {
      return SENT;
    }

    const alert = await this.prisma.careersAlert.upsert({
      where: { business_id_email: { business_id: business.id, email } },
      create: {
        business_id: business.id,
        email,
        category_id: categoryId,
        confirm_sent_at: now,
      },
      update: { category_id: categoryId, confirm_sent_at: now },
      select: { id: true },
    });
    const language = languageOf(business);
    await this.send(
      email,
      alertConfirmSubject(business.name, language),
      alertConfirmEmail({
        businessName: business.name,
        categoryName,
        confirmUrl: alertConfirmUrl(alert.id),
        language,
      }),
      language,
    );
    return SENT;
  }

  /** From the confirmation e-mail: offers published from now on are sent. */
  async confirm(token: string, now = new Date()) {
    const alert = await this.alert(alertOfToken('confirm', token));
    if (!alert.confirmed_at) {
      await this.prisma.careersAlert.update({
        where: { id: alert.id },
        data: { confirmed_at: now, last_sent_at: now },
      });
    }
    return {
      confirmed: true,
      businessName: alert.business.name,
      slug: alert.business.public_slug,
    };
  }

  /**
   * « Ne plus recevoir ces e-mails »: the row goes. A second click, or the
   * mail client's one-click after the page's, says the same.
   */
  async stop(token: string) {
    const id = alertOfToken('stop', token);
    if (!id) throw new NotFoundException('Ce lien n’est plus valable.');
    const alert = await this.prisma.careersAlert.findUnique({
      where: { id },
      select: { business: { select: { name: true } } },
    });
    await this.prisma.careersAlert.deleteMany({ where: { id } });
    return { stopped: true, businessName: alert?.business.name ?? null };
  }

  /**
   * The day's run: each confirmed alert gets the offers published since its
   * last e-mail, if there are any. The cursor moves before the e-mail is
   * queued, so a crash sends one too few rather than the same twice.
   */
  async sendDigests(now = new Date()): Promise<number> {
    await this.prisma.careersAlert.deleteMany({
      where: {
        confirmed_at: null,
        created_at: { lt: new Date(now.getTime() - UNCONFIRMED_KEPT_MS) },
      },
    });
    const groups = await this.prisma.careersAlert.groupBy({
      by: ['business_id'],
      where: { confirmed_at: { not: null } },
    });
    let sent = 0;
    for (const { business_id } of groups) {
      try {
        sent += await this.digestFor(business_id, now);
      } catch (err) {
        this.logger.error(
          `Job alerts for business ${business_id} failed: ${String(err)}`,
        );
      }
    }
    return sent;
  }

  private async digestFor(businessId: string, now: Date): Promise<number> {
    const business = await this.prisma.business.findFirst({
      where: { id: businessId, ...LIVE_BUSINESS },
      select: {
        profile_id: true,
        name: true,
        description: true,
        public_slug: true,
      },
    });
    if (!business?.public_slug) return 0;
    const slug = business.public_slug;
    const language = languageOf(business);

    let sent = 0;
    let after: string | undefined;
    for (;;) {
      const alerts = await this.prisma.careersAlert.findMany({
        where: { business_id: businessId, confirmed_at: { not: null } },
        orderBy: { id: 'asc' },
        take: BATCH,
        ...(after ? { skip: 1, cursor: { id: after } } : {}),
        select: {
          id: true,
          email: true,
          category_id: true,
          confirmed_at: true,
          last_sent_at: true,
        },
      });
      if (!alerts.length) break;
      after = alerts[alerts.length - 1].id;

      const since = new Date(
        Math.min(...alerts.map((a) => cursorOf(a).getTime())),
      );
      const offers = await this.prisma.jobOffer.findMany({
        where: {
          employer_id: business.profile_id,
          status: { in: OPEN },
          deleted_at: null,
          // Published then: written then, or approved then (item 13).
          AND: [
            {
              OR: [
                { approved_at: null, created_at: { gt: since, lte: now } },
                { approved_at: { gt: since, lte: now } },
              ],
            },
            { OR: [{ scheduled_at: null }, { scheduled_at: { gte: now } }] },
          ],
        },
        orderBy: { created_at: 'desc' },
        select: {
          reference: true,
          title: true,
          employment_type: true,
          is_remote: true,
          city: true,
          country_name: true,
          category_id: true,
          created_at: true,
          approved_at: true,
        },
      });
      if (!offers.length) continue;

      const due = alerts
        .map((a) => ({
          alert: a,
          offers: offers.filter(
            (o) =>
              (o.approved_at ?? o.created_at) > cursorOf(a) &&
              (!a.category_id || o.category_id === a.category_id),
          ),
        }))
        .filter((d) => d.offers.length > 0);
      if (!due.length) continue;

      await this.prisma.careersAlert.updateMany({
        where: { id: { in: due.map((d) => d.alert.id) } },
        data: { last_sent_at: now },
      });
      for (const d of due) {
        const list: DigestOffer[] = d.offers.map((o) => ({
          title: o.title,
          url: `${businessSiteUrl()}/carrieres/${encodeURIComponent(slug)}/${encodeURIComponent(o.reference)}?source=alerte`,
          employmentType: o.employment_type,
          isRemote: o.is_remote,
          city: o.city,
          countryName: o.country_name,
        }));
        await this.send(
          d.alert.email,
          alertDigestSubject(business.name, list, language),
          alertDigestEmail({
            businessName: business.name,
            offers: list,
            careersUrl: `${businessSiteUrl()}/carrieres/${encodeURIComponent(slug)}`,
            stopUrl: alertStopUrl(d.alert.id),
            language,
          }),
          language,
          {
            'List-Unsubscribe': `<${alertOneClickUrl(d.alert.id)}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        );
        sent += 1;
      }
    }
    return sent;
  }

  private async business(slug: string) {
    const select = {
      id: true,
      profile_id: true,
      name: true,
      description: true,
    } as const;
    const live = {
      deleted_at: null,
      verification_status: VerificationStatus.VERIFIED,
    };
    const business =
      (await this.prisma.business.findFirst({
        where: { public_slug: slug, ...live },
        select,
      })) ??
      (await this.prisma.business.findFirst({
        where: { previous_slugs: { has: slug }, ...live },
        select,
      }));
    if (!business) throw new NotFoundException('Page introuvable.');
    return business;
  }

  private async categories(employerId: string) {
    const rows = await this.prisma.jobOffer.findMany({
      where: {
        employer_id: employerId,
        deleted_at: null,
        category_id: { not: null },
        created_at: { gte: new Date(Date.now() - CATEGORY_WINDOW_MS) },
      },
      distinct: ['category_id'],
      select: { category: { select: { id: true, name: true } } },
    });
    return rows
      .flatMap((r) => (r.category ? [r.category] : []))
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }

  private async alert(id: string | null) {
    const alert = id
      ? await this.prisma.careersAlert.findUnique({
          where: { id },
          select: {
            id: true,
            confirmed_at: true,
            business: { select: { name: true, public_slug: true } },
          },
        })
      : null;
    if (!alert) throw new NotFoundException('Ce lien n’est plus valable.');
    return alert;
  }

  /** Never fails what's behind it: the sign-up is already saved. */
  private async send(
    to: string,
    subject: string,
    content: string,
    language: MailLanguage,
    headers?: Record<string, string>,
  ) {
    try {
      await this.mail.sendMail({
        to,
        subject,
        html: await this.layout.wrap(content, {
          previewText: subject,
          product: 'business',
          language,
        }),
        ...(headers ? { headers } : {}),
      });
    } catch (err) {
      this.logger.warn(`Job alert mail failed: ${String(err)}`);
    }
  }
}

/** Where an alert's next digest starts. */
function cursorOf(a: {
  last_sent_at: Date | null;
  confirmed_at: Date | null;
}): Date {
  return a.last_sent_at ?? a.confirmed_at ?? new Date(0);
}

/** The business's language, as its careers page presents it. */
function languageOf(b: { name: string; description: string | null }) {
  return writtenIn(b.description, b.name);
}
