import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  ExternalApplicationStatus,
  JobOfferStatus,
  Prisma,
} from '@prisma/client';
import { takenSeats } from '../../job-offer/utils/offer-seats';

/** Statuses in which an offer still takes candidates on. */
export const RECRUITING: JobOfferStatus[] = [
  JobOfferStatus.ACTIVE,
  JobOfferStatus.PARTIALLY_FILLED,
];

/**
 * « Retenir » an outside candidate inside the caller's transaction: the offer
 * row locked, a free post checked, the application RETAINED and the offer
 * FILLED or PARTIALLY_FILLED. Shared by the button and by a candidate's
 * « J'accepte » on a proposition, so both take a seat the same way.
 */
export async function retainSeat(
  tx: Prisma.TransactionClient,
  applicationId: string,
  offerId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT id FROM "job_offers" WHERE id = ${offerId}::uuid FOR UPDATE`;
  const offer = await tx.jobOffer.findUnique({
    where: { id: offerId },
    select: { status: true, quantity: true, deleted_at: true },
  });
  if (!offer || offer.deleted_at || !RECRUITING.includes(offer.status)) {
    throw new BadRequestException('Cette offre ne recrute plus.');
  }
  const taken = (await takenSeats(tx, offerId)) + 1;
  if (taken > offer.quantity) {
    throw new ConflictException(
      'Tous les postes de cette offre sont déjà pourvus.',
    );
  }
  await tx.externalApplication.update({
    where: { id: applicationId },
    data: {
      status: ExternalApplicationStatus.RETAINED,
      retained_at: new Date(),
    },
  });
  await tx.jobOffer.update({
    where: { id: offerId },
    data: {
      status:
        taken >= offer.quantity
          ? JobOfferStatus.FILLED
          : JobOfferStatus.PARTIALLY_FILLED,
    },
  });
}
