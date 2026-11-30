import {
  AccountStatus,
  type Prisma,
  SuspensionSource,
  VerificationStatus,
} from '@prisma/client';

/** Blocked by a rule of the account itself, not by an admin. */
const AUTOMATIC: SuspensionSource[] = [
  SuspensionSource.UNPAID_PENALTIES,
  SuspensionSource.REPEATED_CANCELLATIONS,
];

/**
 * An admin's ban or suspension is the person's, not one account's: a banned
 * worker must not carry on as an employer with the same identity. Written
 * to the person's other live profile in the admin's transaction.
 *
 * - SUSPENDED: an active or pending sibling is suspended (source ADMIN, the
 *   same reason); one already suspended or banned stays as it is.
 * - BANNED: the sibling is banned; its own suspension, if any, is kept.
 * - Any other status (the admin lifts it): a sibling the admin's decision
 *   holds (banned, or suspended by an admin) is released: back to its own
 *   automatic suspension when it still has one (unpaid penalties, repeated
 *   cancellations: only paying or an admin lifts those), else active once
 *   verified, pending otherwise.
 */
export async function applyAdminStatusToSiblings(
  tx: Prisma.TransactionClient,
  profileId: string,
  status: AccountStatus,
  reason: string | null,
): Promise<void> {
  const siblings = await tx.profile.findMany({
    where: {
      id: { not: profileId },
      deleted_at: null,
      person: { profiles: { some: { id: profileId } } },
    },
    select: {
      id: true,
      status: true,
      suspension_source: true,
      verification_status: true,
    },
  });
  const now = new Date();
  for (const s of siblings) {
    if (status === AccountStatus.SUSPENDED) {
      if (
        s.status === AccountStatus.ACTIVE ||
        s.status === AccountStatus.PENDING_ACTIVATION
      ) {
        await tx.profile.update({
          where: { id: s.id },
          data: {
            status: AccountStatus.SUSPENDED,
            suspension_reason: reason,
            suspended_at: now,
            suspension_source: SuspensionSource.ADMIN,
          },
        });
      }
      continue;
    }
    if (status === AccountStatus.BANNED) {
      if (s.status !== AccountStatus.BANNED) {
        await tx.profile.update({
          where: { id: s.id },
          data: { status: AccountStatus.BANNED },
        });
      }
      continue;
    }
    const heldByAdmin =
      s.status === AccountStatus.BANNED ||
      (s.status === AccountStatus.SUSPENDED &&
        s.suspension_source === SuspensionSource.ADMIN);
    if (!heldByAdmin) continue;
    const ownSuspension =
      s.suspension_source !== null && AUTOMATIC.includes(s.suspension_source);
    await tx.profile.update({
      where: { id: s.id },
      data: ownSuspension
        ? { status: AccountStatus.SUSPENDED }
        : {
            status:
              s.verification_status === VerificationStatus.VERIFIED
                ? AccountStatus.ACTIVE
                : AccountStatus.PENDING_ACTIVATION,
            suspension_reason: null,
            suspended_at: null,
            suspension_source: null,
          },
    });
  }
}
