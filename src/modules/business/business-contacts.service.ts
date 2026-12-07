import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ContactRecordOrigin } from '@prisma/client';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import {
  contactableWorker,
  KEPT_CONTACT,
} from '../recommendation/contactable-worker';
import { SystemConfigService } from '../system-config/system-config.service';
import {
  openApplicants,
  openApplications,
} from './subscription/applicant-access';
import { BusinessSubscriptionService } from './subscription/business-subscription.service';
import { assertAccountNotBlocked } from '../../common/exceptions/account-not-active.exception';
import {
  type CountryRequest,
  OTHER_COUNTRY_UNLOCK_MESSAGE,
  inCountryScope,
  resolveCountryScope,
  viewerCountry,
} from '../../common/queries/country-scope';

/**
 * The workers whose contact a business unlocked, with the details that unlock
 * paid for. A business gets no WhatsApp, so this list is where it reads them —
 * the same name, phone and email the WhatsApp delivery carries to others.
 * Only its own unlocks (contact_records is the ledger of who paid for whom).
 */
@Injectable()
export class BusinessContactsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptions: BusinessSubscriptionService,
    // Appended and optional: the specs build this service positionally.
    @Optional() private readonly systemConfig?: SystemConfigService,
  ) {}

  async list(profileId: string, workerId?: string) {
    const records = await this.prisma.contactRecord.findMany({
      where: {
        employer_id: profileId,
        ...(workerId ? { worker_id: workerId } : {}),
        worker: KEPT_CONTACT,
      },
      // Every record, without a cap: a contact obtained stays the business's,
      // plan or no plan, and a cap would silently drop the oldest ones.
      orderBy: { unlocked_at: 'desc' },
      select: {
        worker_id: true,
        origin: true,
        unlocked_at: true,
        job_offer: { select: { id: true, title: true, deleted_at: true } },
        worker: {
          select: {
            first_name: true,
            last_name: true,
            avatar_url: true,
            phone: true,
            direct_phone: true,
            email: true,
            city: true,
            category: { select: { name: true } },
          },
        },
      },
    });

    // One row per worker: the latest unlock, and every offer it came through.
    const byWorker = new Map<string, ReturnType<typeof toContact>>();
    for (const r of records) {
      const seen = byWorker.get(r.worker_id);
      const offer =
        r.job_offer && !r.job_offer.deleted_at
          ? { id: r.job_offer.id, title: r.job_offer.title }
          : null;
      if (!seen) {
        byWorker.set(r.worker_id, toContact(r, offer));
      } else if (offer && !seen.offers.some((o) => o.id === offer.id)) {
        seen.offers.push(offer);
      }
    }
    return [...byWorker.values()];
  }

  /** The applicants whose contact opens without spending one (a plan runs). */
  async applicants(profileId: string): Promise<string[]> {
    return [...(await openApplicants(this.prisma, profileId))];
  }

  /**
   * Reveals a worker — no fee, no WhatsApp: the details come back here. With a
   * plan running, one of the business's applicants comes free; a profile found
   * in its search spends a contact of the plan. A worker already unlocked by
   * this business comes back as is, without spending a unit.
   * Only an active, verified worker (the rule every paid unlock follows).
   */
  async unlock(
    profileId: string,
    workerId: string,
    countries: CountryRequest = {},
  ) {
    const [existing] = await this.list(profileId, workerId);
    if (existing) return { contact: existing, spent: false };
    // A new contact is a disclosure: never for a suspended or banned
    // business, whichever caller reaches this.
    const employer = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { status: true, suspension_reason: true },
    });
    if (!employer) throw new NotFoundException('Profil introuvable');
    assertAccountNotBlocked(employer.status, employer.suspension_reason);
    const application = (
      await openApplications(this.prisma, profileId, [workerId])
    ).get(workerId);
    if (application) {
      // Kept, so the contact stays theirs once the plan ends.
      await this.prisma.contactRecord.create({
        data: {
          employer_id: profileId,
          worker_id: workerId,
          origin: ContactRecordOrigin.DIRECT,
          amount: 0,
          unlocked_at: new Date(),
          application_id: application.id,
          job_offer_id: application.job_offer_id,
        },
      });
      const [contact] = await this.list(profileId, workerId);
      return { contact, spent: false };
    }
    // The search it comes from is a plan feature; so is reaching out from it.
    await this.subscriptions.assertFeature(profileId, 'preselection');

    const worker = await this.prisma.profile.findFirst({
      where: {
        id: workerId,
        ...(await contactableWorker(this.systemConfig)),
      },
      select: { id: true, country_code: true },
    });
    if (!worker) {
      throw new NotFoundException("Ce profil n'est plus actif ou vérifié.");
    }
    // Found in the search: in the business's country, unless it explicitly
    // searched the worker's (an applicant, above, came to it on their own).
    const scope = resolveCountryScope(
      await viewerCountry(this.prisma, profileId),
      countries,
    );
    if (!inCountryScope(scope, worker.country_code)) {
      throw new ForbiddenException(OTHER_COUNTRY_UNLOCK_MESSAGE);
    }

    await this.prisma.$transaction(async (tx) => {
      const recordId = randomUUID();
      // The record first: the usage row points at it.
      await tx.contactRecord.create({
        data: {
          id: recordId,
          employer_id: profileId,
          worker_id: workerId,
          origin: ContactRecordOrigin.DIRECT,
          amount: 0,
          unlocked_at: new Date(),
        },
      });
      const covered = await this.subscriptions.consumeDirectUnlock(
        profileId,
        recordId,
        tx,
      );
      // Rolls the record back with it.
      if (!covered) {
        throw new ForbiddenException(
          'Vous avez utilisé tous les contacts inclus dans votre formule. Passez à une formule supérieure depuis « Abonnement ».',
        );
      }
    });

    const [contact] = await this.list(profileId, workerId);
    return { contact, spent: true };
  }
}

function toContact(
  r: {
    worker_id: string;
    origin: string;
    unlocked_at: Date;
    worker: {
      first_name: string;
      last_name: string;
      avatar_url: string | null;
      phone: string;
      direct_phone: string | null;
      email: string | null;
      city: string | null;
      category: { name: string } | null;
    };
  },
  offer: { id: string; title: string } | null,
) {
  return {
    workerId: r.worker_id,
    firstName: r.worker.first_name,
    lastName: r.worker.last_name,
    avatarUrl: r.worker.avatar_url,
    /** The number WhatsApp runs on. */
    phone: r.worker.phone,
    /** A number for calls, when it is not the WhatsApp one. */
    directPhone:
      r.worker.direct_phone && r.worker.direct_phone !== r.worker.phone
        ? r.worker.direct_phone
        : null,
    email: r.worker.email,
    city: r.worker.city,
    categoryName: r.worker.category?.name ?? null,
    unlockedAt: r.unlocked_at.toISOString(),
    origin: r.origin,
    offers: offer ? [offer] : [],
  };
}
