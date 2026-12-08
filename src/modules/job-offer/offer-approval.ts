import { BadRequestException } from '@nestjs/common';
import { JobOfferStatus } from '@prisma/client';
import type { PrismaService } from '../../common/services/prisma/prisma.service';

/**
 * « Les offres des recruteurs doivent être validées » (ATS plan, item 13).
 * Emitted with `{ offerId }` when a Recruteur's offer starts waiting (new,
 * republished, or sent again after a refusal); the business module tells the
 * administrators.
 */
export const OFFER_APPROVAL_REQUESTED_EVENT =
  'business.offer.approval_requested';

/** Who publishes, as far as approval goes. */
export type OfferActor = { memberId?: string | null };

/**
 * What a business's offer starts as. A Recruteur of an organisation that asks
 * for approval: waiting. The account holder (no member) and Administrateurs:
 * online. Anyone else (a worker's own offer, no organisation): online, as
 * always. `managerId`, when given, must be an active member of the team.
 */
export async function offerApproval(
  prisma: Pick<PrismaService, 'business' | 'businessMember'>,
  employerId: string,
  actor: OfferActor | undefined,
  managerId?: string | null,
): Promise<{
  pending: boolean;
  createdBy: string | null;
  managerId: string | null;
}> {
  const memberId = actor?.memberId ?? null;
  if (!memberId && !managerId) {
    return { pending: false, createdBy: null, managerId: null };
  }
  const business = await prisma.business.findUnique({
    where: { profile_id: employerId },
    select: { id: true, offers_need_approval: true },
  });
  if (!business) return { pending: false, createdBy: null, managerId: null };
  const [member, manager] = await Promise.all([
    memberId
      ? prisma.businessMember.findFirst({
          where: { id: memberId, business_id: business.id },
          select: { id: true, role: true },
        })
      : null,
    managerId ? activeMember(prisma, business.id, managerId) : null,
  ]);
  if (managerId && !manager) {
    throw new BadRequestException(
      'Le responsable du recrutement doit être un membre actif de votre équipe.',
    );
  }
  return {
    pending: business.offers_need_approval && member?.role === 'RECRUITER',
    createdBy: member?.id ?? null,
    managerId: manager?.id ?? null,
  };
}

/** An active member of this business, or null. */
export function activeMember(
  prisma: Pick<PrismaService, 'businessMember'>,
  businessId: string,
  memberId: string,
) {
  return prisma.businessMember.findFirst({
    where: { id: memberId, business_id: businessId, status: 'ACTIVE' },
    select: { id: true, role: true, name: true, email: true },
  });
}

/** The status an offer goes online with, or waits in. */
export function publishStatus(
  pending: boolean,
  seatsTaken = 0,
): JobOfferStatus {
  if (pending) return JobOfferStatus.PENDING_APPROVAL;
  return seatsTaken > 0
    ? JobOfferStatus.PARTIALLY_FILLED
    : JobOfferStatus.ACTIVE;
}

/**
 * A where-clause part: an offer waiting for approval is seen by its own
 * employer only. Most public reads already ask for ACTIVE / PARTIALLY_FILLED;
 * this covers the ones that read any status (an offer page, saved jobs).
 */
export function hiddenWhilePending(viewerId?: string | null) {
  return {
    OR: [
      { status: { not: JobOfferStatus.PENDING_APPROVAL } },
      ...(viewerId ? [{ employer_id: viewerId }] : []),
    ],
  };
}
