import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ApplicationStatus, JobOfferStatus } from '@prisma/client';
import { IdempotencyService } from '../../common/services/idempotency/idempotency.service';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { LayoutService } from '../mail/layout.service';
import { MailService } from '../mail/mail.service';
import {
  notificationDedupeKey,
  notifyProfile,
} from '../profile-notification/profile-notification.events';
import { contactableWorker } from '../recommendation/contactable-worker';
import { SystemConfigService } from '../system-config/system-config.service';
import { writtenIn } from './output-language';
import { BusinessSubscriptionService } from './subscription/business-subscription.service';
import {
  talentInviteEmail,
  talentInviteSubject,
  type TalentInviteMail,
} from './talent-invite-email';

/** Hired, whatever happened after: a worker the business has worked with. */
const WORKED_WITH: ApplicationStatus[] = [
  ApplicationStatus.ACCEPTED,
  ApplicationStatus.STARTED,
  ApplicationStatus.END,
];

/** An application that still stands: no second invitation to the same offer. */
const LIVE: ApplicationStatus[] = [
  ApplicationStatus.PENDING,
  ApplicationStatus.VIEWED,
  ApplicationStatus.WAITING_PAYMENT,
  ...WORKED_WITH,
];

const OPEN_OFFER: JobOfferStatus[] = [
  JobOfferStatus.ACTIVE,
  JobOfferStatus.PARTIALLY_FILLED,
];

const MAX_TAGS = 8;
const MAX_TAG_LENGTH = 30;
/** One invitation per worker and offer is enough; a month covers any offer's life. */
const INVITE_DEDUPE_SECONDS = 30 * 24 * 3600;

const WORKER_SELECT = {
  first_name: true,
  last_name: true,
  avatar_url: true,
  city: true,
  reliability_score: true,
  rating_avg: true,
  rating_count: true,
  status: true,
  verification_status: true,
  deleted_at: true,
  description: true,
  category: { select: { name: true } },
  categories: { select: { category: { select: { name: true } } } },
} as const;

type WorkerRow = {
  first_name: string;
  last_name: string;
  avatar_url: string | null;
  city: string | null;
  reliability_score: number | null;
  rating_avg: number | null;
  rating_count: number;
  status: string;
  verification_status: string;
  deleted_at: Date | null;
  description: string;
  category: { name: string } | null;
  categories: { category: { name: string } | null }[];
};

/** Tags as people type them: trimmed, no doubles (case-blind), a few short ones. */
export function cleanTags(tags: string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags ?? []) {
    const tag = raw.trim().replace(/\s+/g, ' ').slice(0, MAX_TAG_LENGTH);
    const key = tag.toLocaleLowerCase('fr');
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length === MAX_TAGS) break;
  }
  return out;
}

/**
 * A business's talent pool: the workers it keeps (a private note, tags) and
 * those it already worked with, and the invitation to apply to one of its
 * open offers — the way to hire someone again. Nothing here reveals a contact.
 */
@Injectable()
export class BusinessTalentService {
  private readonly logger = new Logger(BusinessTalentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
    private readonly subscriptions: BusinessSubscriptionService,
    private readonly mail: MailService,
    private readonly layout: LayoutService,
    private readonly idempotency: IdempotencyService,
    // Appended and optional: the specs build this service positionally.
    @Optional() private readonly systemConfig?: SystemConfigService,
  ) {}

  async list(profileId: string) {
    const [kept, hires] = await Promise.all([
      // Rabotka workers here; kept candidatures and CVs are `candidates()`.
      this.prisma.businessTalent.findMany({
        where: { employer_id: profileId, worker_id: { not: null } },
        orderBy: { created_at: 'desc' },
        select: {
          worker_id: true,
          note: true,
          tags: true,
          created_at: true,
          worker: { select: WORKER_SELECT },
        },
      }),
      this.prisma.application.findMany({
        where: {
          status: { in: WORKED_WITH },
          deleted_at: null,
          job_offer: { employer_id: profileId },
        },
        orderBy: { accepted_at: 'desc' },
        select: {
          worker_id: true,
          accepted_at: true,
          created_at: true,
          job_offer: { select: { title: true, scheduled_at: true } },
          worker: { select: WORKER_SELECT },
        },
      }),
    ]);

    const history = new Map<
      string,
      { missions: number; lastAt: Date; lastTitle: string; worker: WorkerRow }
    >();
    for (const h of hires) {
      const at = h.job_offer.scheduled_at ?? h.accepted_at ?? h.created_at;
      const seen = history.get(h.worker_id);
      if (!seen) {
        history.set(h.worker_id, {
          missions: 1,
          lastAt: at,
          lastTitle: h.job_offer.title,
          worker: h.worker,
        });
      } else {
        seen.missions++;
        if (at > seen.lastAt) {
          seen.lastAt = at;
          seen.lastTitle = h.job_offer.title;
        }
      }
    }

    // Unverified workers may be reached too while the admin switch is on.
    const anyVerification = this.systemConfig
      ? await this.systemConfig.unverifiedCanWork()
      : false;
    const row = (
      workerId: string,
      w: WorkerRow,
      keep: { note: string | null; tags: string[]; savedAt: Date } | null,
    ) => {
      const h = history.get(workerId);
      return {
        workerId,
        firstName: w.first_name,
        lastName: w.last_name,
        avatarUrl: w.avatar_url,
        city: w.city,
        categoryName:
          w.categories[0]?.category?.name ?? w.category?.name ?? null,
        description: w.description || null,
        reliabilityScore: w.reliability_score,
        ratingAvg: w.rating_avg,
        ratingCount: w.rating_count,
        /** Still on Rabotka, active (and verified unless the switch lets anyone
         *  work): may be invited or reached. */
        available:
          w.status === 'ACTIVE' &&
          (anyVerification || w.verification_status === 'VERIFIED') &&
          w.deleted_at === null,
        saved: !!keep,
        note: keep?.note ?? null,
        tags: keep?.tags ?? [],
        savedAt: keep?.savedAt.toISOString() ?? null,
        missionsWithUs: h?.missions ?? 0,
        lastMissionAt: h?.lastAt.toISOString() ?? null,
        lastMissionTitle: h?.lastTitle ?? null,
      };
    };

    const workers = kept.filter(
      (k): k is typeof k & { worker_id: string; worker: WorkerRow } =>
        !!k.worker_id && !!k.worker,
    );
    const out = workers.map((k) =>
      row(k.worker_id, k.worker, {
        note: k.note,
        tags: k.tags,
        savedAt: k.created_at,
      }),
    );
    const keptIds = new Set(workers.map((k) => k.worker_id));
    const alumni = [...history.entries()]
      .filter(([id]) => !keptIds.has(id))
      .sort(([, a], [, b]) => b.lastAt.getTime() - a.lastAt.getTime())
      .map(([id, h]) => row(id, h.worker, null));
    return [...out, ...alumni];
  }

  /** Keeps a worker (or updates the note and tags of one kept). */
  async save(
    profileId: string,
    workerId: string,
    input: { note?: string | null; tags?: string[] },
  ) {
    // The workers search shows and invitations reach: active and verified.
    const worker = await this.prisma.profile.findFirst({
      where: {
        id: workerId,
        ...(await contactableWorker(this.systemConfig)),
      },
      select: { id: true },
    });
    if (!worker) {
      throw new NotFoundException("Ce profil n'est plus actif ou vérifié.");
    }

    const data = {
      ...(input.note !== undefined
        ? { note: input.note?.trim().slice(0, 1000) || null }
        : {}),
      ...(input.tags !== undefined ? { tags: cleanTags(input.tags) } : {}),
    };
    await this.prisma.businessTalent.upsert({
      where: {
        employer_id_worker_id: { employer_id: profileId, worker_id: workerId },
      },
      create: { employer_id: profileId, worker_id: workerId, ...data },
      update: data,
    });
    return { saved: true };
  }

  async remove(profileId: string, workerId: string) {
    await this.prisma.businessTalent.deleteMany({
      where: { employer_id: profileId, worker_id: workerId },
    });
    return { saved: false };
  }

  /**
   * Asks a worker to apply to one of the business's open offers — in their
   * notifications, where applying is one tap. Once per worker and offer.
   */
  async invite(profileId: string, workerId: string, offerId: string) {
    await this.subscriptions.assertCanInvite(profileId);
    const [offer, worker, business] = await Promise.all([
      this.prisma.jobOffer.findFirst({
        where: { id: offerId, employer_id: profileId, deleted_at: null },
        select: {
          id: true,
          title: true,
          description: true,
          status: true,
          reference: true,
          employment_type: true,
          city: true,
          country_name: true,
          is_remote: true,
          scheduled_at: true,
        },
      }),
      this.prisma.profile.findFirst({
        where: {
          id: workerId,
          ...(await contactableWorker(this.systemConfig)),
        },
        select: { id: true, first_name: true, email: true },
      }),
      this.prisma.business.findUnique({
        where: { profile_id: profileId },
        select: { name: true, public_slug: true },
      }),
    ]);
    if (!offer) throw new NotFoundException('Offre introuvable');
    if (!OPEN_OFFER.includes(offer.status)) {
      throw new BadRequestException(
        'Cette offre ne recrute plus : choisissez une offre en cours.',
      );
    }
    if (!worker) {
      throw new NotFoundException("Ce profil n'est plus actif ou vérifié.");
    }
    const applied = await this.prisma.application.count({
      where: {
        job_offer_id: offerId,
        worker_id: workerId,
        status: { in: LIVE },
        deleted_at: null,
      },
    });
    if (applied > 0) {
      throw new ConflictException('Ce candidat a déjà postulé à cette offre.');
    }

    const businessName = business?.name ?? 'Un employeur';
    notifyProfile(this.events, {
      recipientId: workerId,
      actorId: profileId,
      dedupeKey: notificationDedupeKey('invite', offerId, workerId),
      dedupeTtlSeconds: INVITE_DEDUPE_SECONDS,
      input: {
        type: 'JOB_INVITATION',
        jobOfferId: offer.id,
        jobTitle: offer.title,
        businessName,
      },
    });
    await this.emailInvite(worker.id, offer.id, worker.email, {
      firstName: worker.first_name,
      businessName,
      businessSlug: business?.public_slug ?? null,
      jobTitle: offer.title,
      reference: offer.reference,
      employmentType: offer.employment_type,
      city: offer.city,
      countryName: offer.country_name,
      isRemote: offer.is_remote,
      scheduledAt: offer.scheduled_at,
      language: writtenIn(
        offer.description ? `${offer.title}\n${offer.description}` : null,
        offer.title,
      ),
    });
    return { invited: true };
  }

  /**
   * The invitation by e-mail too, when the worker has an address (most have
   * only WhatsApp: then this is nothing). Once per worker and offer, like the
   * notification — its own key, so a lost notification never eats the e-mail.
   * A failure is logged, never the business's problem: the invitation stands.
   */
  private async emailInvite(
    workerId: string,
    offerId: string,
    email: string | null,
    mail: TalentInviteMail,
  ): Promise<void> {
    const to = email?.trim();
    if (!to) return;
    const key = notificationDedupeKey('invite-mail', offerId, workerId);
    let claimed = false;
    try {
      claimed = await this.idempotency.claim(key, INVITE_DEDUPE_SECONDS);
      if (!claimed) return;
      const subject = talentInviteSubject(mail);
      await this.mail.sendMail({
        to,
        subject,
        html: await this.layout.wrap(talentInviteEmail(mail), {
          previewText: subject,
          language: mail.language,
        }),
      });
    } catch (err) {
      if (claimed) await this.idempotency.release(key).catch(() => undefined);
      this.logger.warn(
        `Invite mail for offer ${offerId} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
