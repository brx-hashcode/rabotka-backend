import { AccountStatus, type Prisma, ProfileType } from '@prisma/client';
import {
  workerVerificationWhere,
  type WorkSwitch,
} from '../auth/work-access/work-access';

/**
 * Who an employer may pay to reach through a recommendation: an active,
 * non-archived WORKER — verified or not while unverified profiles work
 * (`contactableWorker` adds the verification clause when they may not).
 *
 * One predicate for both ends of the purchase — the wallet path and the
 * mobile-money link check it before charging, and the mobile-money settlement
 * checks it again before delivering the contact, since a link can be paid long
 * after it was created. Pentest A2-F09 (#865): the creation check had no
 * profile_type or deleted_at, so an employer's or an archived worker's phone
 * could be bought. A2-F18 (#874): delivery did not check at all.
 */
export const CONTACTABLE_WORKER: Prisma.ProfileWhereInput = {
  profile_type: ProfileType.WORKER,
  status: AccountStatus.ACTIVE,
  deleted_at: null,
};

/**
 * `CONTACTABLE_WORKER` under the admin's switch: verified only once
 * `profiles.unverified_can_work` is off. Without settings (specs), the
 * switch's default — unverified workers may be reached.
 */
export async function contactableWorker(
  settings?: WorkSwitch,
): Promise<Prisma.ProfileWhereInput> {
  return {
    ...CONTACTABLE_WORKER,
    ...(settings ? await workerVerificationWhere(settings) : {}),
  };
}

/**
 * A worker whose contact an employer that holds it may still read: not
 * archived, not banned. A suspension is temporary and keeps the contact.
 * Paying once is not a permanent window onto someone the platform removed
 * (pentest A2-NV04, #880; security audit run 2 for the business routes).
 */
export const KEPT_CONTACT: Prisma.ProfileWhereInput = {
  deleted_at: null,
  status: { not: AccountStatus.BANNED },
};
