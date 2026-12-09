import {
  ApplicationStatus,
  ExternalApplicationStatus,
  Prisma,
} from '@prisma/client';

/**
 * Posts of an offer taken right now, by Rabotka candidates and outside ones.
 * Call it with the offer's row locked, or two hires can take the last post.
 */
export async function takenSeats(
  tx: Prisma.TransactionClient,
  jobOfferId: string,
): Promise<number> {
  const [rabotka, outside] = await Promise.all([
    tx.application.count({
      where: {
        job_offer_id: jobOfferId,
        status: {
          in: [
            ApplicationStatus.ACCEPTED,
            ApplicationStatus.WAITING_PAYMENT,
            ApplicationStatus.STARTED,
          ],
        },
      },
    }),
    tx.externalApplication.count({
      where: {
        job_offer_id: jobOfferId,
        status: ExternalApplicationStatus.RETAINED,
      },
    }),
  ]);
  return rabotka + outside;
}

/**
 * Whether `taken` posts fill the offer. An offer without a number of posts
 * (`quantity` null, a business that did not say) is never full: it takes
 * candidates on until it is closed.
 */
export function seatsFull(taken: number, quantity: number | null): boolean {
  return quantity !== null && taken >= quantity;
}

/** Posts still free; null when the offer has no number of posts. */
export function seatsLeft(
  quantity: number | null,
  taken: number,
): number | null {
  return quantity === null ? null : Math.max(quantity - taken, 0);
}

/**
 * The status of an offer still recruiting once `taken` posts are taken:
 * FILLED when that fills it, PARTIALLY_FILLED with someone taken, else ACTIVE.
 */
export function statusForSeats(
  taken: number,
  quantity: number | null,
): 'FILLED' | 'PARTIALLY_FILLED' | 'ACTIVE' {
  if (seatsFull(taken, quantity)) return 'FILLED';
  return taken > 0 ? 'PARTIALLY_FILLED' : 'ACTIVE';
}
