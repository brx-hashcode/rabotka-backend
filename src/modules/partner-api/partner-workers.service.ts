import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PartnerService, Prisma, VerificationStatus } from '@prisma/client';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { pageAcross } from '../../common/queries/text-search';
import { verifiedFirst } from '../auth/work-access/work-access';
import { partnerError } from '../identity-check/partner-error';
import type { OAuthAppRow } from '../oauth/services/oauth-app.service';
import {
  notificationDedupeKey,
  notifyProfile,
} from '../profile-notification/profile-notification.events';
import {
  InsufficientBalanceError,
  PartnerWalletService,
} from '../partner-wallet/partner-wallet.service';
import {
  KEPT_CONTACT,
  contactableWorker,
} from '../recommendation/contactable-worker';
import { SystemConfigService } from '../system-config/system-config.service';
import {
  decodeWorkerHandle,
  encodeWorkerHandle,
  workerHandleKeys,
} from './worker-handle';

export const WORKERS_PAGE_SIZE_MAX = 50;
export const WORKERS_PAGE_SIZE_DEFAULT = 20;

export type PartnerWorkerCard = {
  id: string;
  first_name: string;
  /** « K. »: enough to tell two Awa apart, not enough to find one. */
  last_initial: string;
  city: string | null;
  country: string | null;
  verified: boolean;
  rating: { average: number; count: number } | null;
  /** This app already holds the contact: reading it again is free. */
  already_revealed: boolean;
};

export type PartnerWorkerContact = {
  id: string;
  first_name: string;
  last_name: string;
  phone: string;
  email: string | null;
  city: string | null;
  country: string | null;
  verified: boolean;
  /** False on the call that paid for it; true on every later read. */
  already_revealed: boolean;
  revealed_at: string;
};

/**
 * One worker in full, still without a contact: what Rabotka's public
 * portfolio page already shows anyone (photo, description, city, rating,
 * missions, portfolio), plus their trades and the verified badge.
 */
export type PartnerWorkerDetail = Omit<
  PartnerWorkerCard,
  'already_revealed'
> & {
  photo_url: string | null;
  description: string | null;
  trades: { slug: string; name: string }[];
  /** Missions finished on Rabotka. */
  completed_missions: number;
  /** Rabotka's 0–100 reliability score; null until it has one. */
  reliability_score: number | null;
  portfolio: {
    description: string | null;
    created_at: string;
    images: { url: string }[];
  }[];
  already_revealed: boolean;
};

export type WorkersQuery = {
  category: string;
  country: string;
  city?: string;
  page?: number;
  page_size?: number;
};

const CARD_SELECT = {
  id: true,
  first_name: true,
  last_name: true,
  city: true,
  country_code: true,
  verification_status: true,
  rating_avg: true,
  rating_count: true,
} satisfies Prisma.ProfileSelect;

type CardRow = Prisma.ProfileGetPayload<{ select: typeof CARD_SELECT }>;

/**
 * What a test app sees: two fictitious workers, whatever it asks for, whose
 * contacts are the sandbox numbers. Free, and never a real person.
 */
const SANDBOX_WORKERS = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    first_name: 'Awa',
    last_name: 'Sandbox',
    phone: '+242061111111',
    email: 'sandbox-verified@sandbox.rabotka.work',
    city: 'Brazzaville',
    country_code: 'CG',
    verification_status: VerificationStatus.VERIFIED,
    rating_avg: 4.8,
    rating_count: 12,
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    first_name: 'Jean',
    last_name: 'Sandbox',
    phone: '+242061111112',
    email: null,
    city: 'Pointe-Noire',
    country_code: 'CG',
    verification_status: VerificationStatus.PENDING,
    rating_avg: null,
    rating_count: 0,
  },
] as const;

/**
 * The partner API's worker directory.
 *
 * The list is free and anonymous: first name, initial, city, the verified
 * badge and the rating. A contact is paid once per (app, worker), recorded,
 * and the worker is told who has it. The same workers a business can reach on
 * Rabotka (`contactableWorker`), no others.
 */
@Injectable()
export class PartnerWorkersService {
  private keysCache: ReturnType<typeof workerHandleKeys> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemConfig: SystemConfigService,
    private readonly wallet: PartnerWalletService,
    private readonly config: ConfigService,
    @Optional() private readonly events?: EventEmitter2,
  ) {}

  async categories() {
    const rows = await this.prisma.jobCategory.findMany({
      select: { slug: true, name: true, name_en: true },
      orderBy: { name: 'asc' },
    });
    return { categories: rows };
  }

  async list(app: OAuthAppRow, query: WorkersQuery) {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(
      WORKERS_PAGE_SIZE_MAX,
      Math.max(1, query.page_size ?? WORKERS_PAGE_SIZE_DEFAULT),
    );
    const country = query.country.toUpperCase();

    if (app.is_sandbox) {
      const rows = SANDBOX_WORKERS.slice(
        (page - 1) * pageSize,
        page * pageSize,
      );
      return {
        workers: rows.map((row) => this.card(app, row, false)),
        page,
        page_size: pageSize,
        total: SANDBOX_WORKERS.length,
      };
    }

    const category = await this.prisma.jobCategory.findUnique({
      where: { slug: query.category },
      select: { id: true },
    });
    if (!category) {
      throw partnerError(
        400,
        'invalid_category',
        `Unknown category "${query.category}". GET /api/v1/partner/categories lists them.`,
      );
    }

    const city = query.city?.trim();
    const where: Prisma.ProfileWhereInput = {
      ...(await contactableWorker(this.systemConfig)),
      country_code: country,
      ...(city ? { city: { equals: city, mode: 'insensitive' } } : {}),
      // The main trade or any other one the worker listed.
      OR: [
        { category_id: category.id },
        { categories: { some: { category_id: category.id } } },
      ],
    };
    const orderBy: Prisma.ProfileOrderByWithRelationInput[] = [
      { rating_avg: { sort: 'desc', nulls: 'last' } },
      { rating_count: 'desc' },
      { id: 'asc' },
    ];

    const { rows, total } = await pageAcross(
      verifiedFirst(where),
      (page - 1) * pageSize,
      pageSize,
      {
        count: (tier) => this.prisma.profile.count({ where: tier }),
        rows: (tier, skip, take) =>
          this.prisma.profile.findMany({
            where: tier,
            select: CARD_SELECT,
            orderBy,
            skip,
            take,
          }),
      },
    );

    const revealed = new Set(
      (
        await this.prisma.partnerContactReveal.findMany({
          where: { app_id: app.id, profile_id: { in: rows.map((r) => r.id) } },
          select: { profile_id: true },
        })
      ).map((r) => r.profile_id),
    );

    return {
      workers: rows.map((row) => this.card(app, row, revealed.has(row.id))),
      page,
      page_size: pageSize,
      total,
    };
  }

  /**
   * The worker's profile and portfolio. Free, like the list, and the same
   * workers: those a business could reach, or one this app already holds.
   */
  async detail(app: OAuthAppRow, handle: string): Promise<PartnerWorkerDetail> {
    const profileId = decodeWorkerHandle(this.keys(), app.id, handle);
    if (!profileId) throw notFound();

    if (app.is_sandbox) {
      const worker = SANDBOX_WORKERS.find((w) => w.id === profileId);
      if (!worker) throw notFound();
      return {
        ...this.card(app, worker, false),
        photo_url: null,
        description: `${worker.first_name} est un travailleur fictif de l'environnement de test Rabotka.`,
        trades: [{ slug: 'sandbox', name: 'Métier de test' }],
        completed_missions: worker.rating_count,
        reliability_score: worker.rating_count ? 95 : null,
        portfolio: [
          {
            description: 'Une réalisation fictive, sans photo.',
            created_at: '2026-01-01T00:00:00.000Z',
            images: [],
          },
        ],
      };
    }

    const revealed = await this.prisma.partnerContactReveal.findUnique({
      where: { app_id_profile_id: { app_id: app.id, profile_id: profileId } },
      select: { id: true },
    });
    const worker = await this.prisma.profile.findFirst({
      where: {
        id: profileId,
        ...(revealed
          ? KEPT_CONTACT
          : await contactableWorker(this.systemConfig)),
      },
      select: {
        ...CARD_SELECT,
        avatar_url: true,
        description: true,
        reliability_score: true,
        category: { select: { slug: true, name: true } },
        categories: {
          select: { category: { select: { slug: true, name: true } } },
        },
        portfolio_items: {
          orderBy: { created_at: 'desc' },
          take: 30,
          select: {
            description: true,
            created_at: true,
            images: {
              orderBy: { position: 'asc' },
              select: { image_url: true },
            },
          },
        },
      },
    });
    if (!worker) throw notFound();

    const completed = await this.prisma.application.count({
      where: { worker_id: profileId, status: 'END' },
    });

    // The main trade first, then the others, each once.
    const trades = new Map<string, string>();
    if (worker.category) trades.set(worker.category.slug, worker.category.name);
    for (const { category } of worker.categories) {
      if (!trades.has(category.slug)) trades.set(category.slug, category.name);
    }

    return {
      ...this.card(app, worker, Boolean(revealed)),
      photo_url: worker.avatar_url,
      description: worker.description?.trim() || null,
      trades: [...trades].map(([slug, name]) => ({ slug, name })),
      completed_missions: completed,
      reliability_score: worker.reliability_score,
      // No item or image ids: global ids would let two partners match the
      // same worker, which the per-app worker id exists to prevent.
      portfolio: worker.portfolio_items.map((item) => ({
        description: item.description,
        created_at: item.created_at.toISOString(),
        images: item.images.map((img) => ({ url: img.image_url })),
      })),
    };
  }

  /**
   * The worker's contact. The first call for a worker is charged and tells
   * them; every later one returns the same contact for free.
   */
  async contact(
    app: OAuthAppRow,
    handle: string,
    retried = false,
  ): Promise<PartnerWorkerContact> {
    const profileId = decodeWorkerHandle(this.keys(), app.id, handle);
    if (!profileId) throw notFound();

    if (app.is_sandbox) {
      const worker = SANDBOX_WORKERS.find((w) => w.id === profileId);
      if (!worker) throw notFound();
      return this.contactView(app, worker, false, new Date());
    }

    const earlier = await this.prisma.partnerContactReveal.findUnique({
      where: { app_id_profile_id: { app_id: app.id, profile_id: profileId } },
      select: { created_at: true },
    });
    if (earlier) {
      // Paid once, kept, unless Rabotka has since removed the worker.
      const worker = await this.prisma.profile.findFirst({
        where: { id: profileId, ...KEPT_CONTACT },
        select: CONTACT_SELECT,
      });
      if (!worker) throw notFound();
      return this.contactView(app, worker, true, earlier.created_at);
    }

    const worker = await this.prisma.profile.findFirst({
      where: { id: profileId, ...(await contactableWorker(this.systemConfig)) },
      select: CONTACT_SELECT,
    });
    if (!worker) throw notFound();

    let revealedAt: Date;
    try {
      revealedAt = await this.prisma.$transaction(async (tx) => {
        await this.wallet.chargeIn(
          tx,
          app,
          PartnerService.WORKER_CONTACT,
          `contact:${app.id}:${profileId}`,
          { type: 'worker_contact', id: profileId },
        );
        const reveal = await tx.partnerContactReveal.create({
          data: { app_id: app.id, profile_id: profileId },
          select: { created_at: true },
        });
        return reveal.created_at;
      });
    } catch (err) {
      if (err instanceof InsufficientBalanceError) {
        throw partnerError(
          402,
          'insufficient_balance',
          `Insufficient balance: a worker's contact costs ${err.price} FCFA. Top the balance up (POST /api/v1/partner/top-ups), then try again.`,
        );
      }
      // Two calls at once for the same worker: the other one paid.
      if (
        !retried &&
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return this.contact(app, handle, true);
      }
      throw err;
    }

    notifyProfile(this.events, {
      recipientId: profileId,
      input: { type: 'PARTNER_CONTACT_SHARED', appName: app.name },
      dedupeKey: notificationDedupeKey('partner-contact', app.id, profileId),
      dedupeTtlSeconds: 30 * 24 * 3600,
    });

    return this.contactView(app, worker, false, revealedAt);
  }

  private card(
    app: OAuthAppRow,
    row: CardRow | (typeof SANDBOX_WORKERS)[number],
    alreadyRevealed: boolean,
  ): PartnerWorkerCard {
    return {
      id: encodeWorkerHandle(this.keys(), app.id, row.id),
      first_name: row.first_name,
      last_initial: row.last_name
        ? `${row.last_name.trim()[0].toUpperCase()}.`
        : '',
      city: row.city,
      country: row.country_code,
      verified: row.verification_status === VerificationStatus.VERIFIED,
      rating:
        row.rating_count > 0 && row.rating_avg !== null
          ? {
              average: Math.round(row.rating_avg * 10) / 10,
              count: row.rating_count,
            }
          : null,
      already_revealed: alreadyRevealed,
    };
  }

  private contactView(
    app: OAuthAppRow,
    worker: ContactRow | (typeof SANDBOX_WORKERS)[number],
    alreadyRevealed: boolean,
    revealedAt: Date,
  ): PartnerWorkerContact {
    return {
      id: encodeWorkerHandle(this.keys(), app.id, worker.id),
      first_name: worker.first_name,
      last_name: worker.last_name,
      phone: worker.phone,
      email: worker.email,
      city: worker.city,
      country: worker.country_code,
      verified: worker.verification_status === VerificationStatus.VERIFIED,
      already_revealed: alreadyRevealed,
      revealed_at: revealedAt.toISOString(),
    };
  }

  /** From the OIDC pairwise salt: no new secret to provision. */
  private keys() {
    if (!this.keysCache) {
      const secret = this.config.get<string>('OIDC_PAIRWISE_SALT');
      if (!secret) throw new Error('OIDC_PAIRWISE_SALT is not set');
      this.keysCache = workerHandleKeys(secret);
    }
    return this.keysCache;
  }
}

const CONTACT_SELECT = {
  id: true,
  first_name: true,
  last_name: true,
  phone: true,
  email: true,
  city: true,
  country_code: true,
  verification_status: true,
} satisfies Prisma.ProfileSelect;

type ContactRow = Prisma.ProfileGetPayload<{ select: typeof CONTACT_SELECT }>;

function notFound() {
  return partnerError(
    404,
    'not_found',
    'No such worker for this application, or the worker can no longer be contacted.',
  );
}
