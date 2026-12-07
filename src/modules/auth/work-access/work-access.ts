import { type Prisma, VerificationStatus } from '@prisma/client';
import { assertKycVerified } from '../../../common/exceptions/kyc-not-verified.exception';

/** What the rule reads of the switch (SystemConfigService). */
export type WorkSwitch = { unverifiedCanWork(): Promise<boolean> };

/** What the rule reads of the acting profile. */
export type WorkProfile = {
  verification_status: VerificationStatus;
  is_business?: boolean | null;
};

/**
 * Whether a profile may work — apply, publish, accept, reach a contact —
 * before its identity is checked. A profile may, unless the admin switched
 * `profiles.unverified_can_work` off: the « vérifié » badge is the trust
 * signal, and a refused dossier is treated as an unchecked one. A business
 * always needs its organisation approved first.
 */
export async function canWork(
  settings: WorkSwitch,
  profile: WorkProfile,
): Promise<boolean> {
  if (profile.verification_status === VerificationStatus.VERIFIED) return true;
  if (profile.is_business) return false;
  return settings.unverifiedCanWork();
}

/** `canWork`, or the KYC 403 the apps already understand. */
export async function assertCanWork(
  settings: WorkSwitch,
  profile: WorkProfile,
): Promise<void> {
  if (!(await canWork(settings, profile))) {
    assertKycVerified(profile.verification_status);
  }
}

/**
 * The verification clause of a worker query (suggestions, search, who may be
 * reached): none while unverified profiles work, VERIFIED otherwise.
 */
export async function workerVerificationWhere(
  settings: WorkSwitch,
): Promise<Prisma.ProfileWhereInput> {
  return (await settings.unverifiedCanWork())
    ? {}
    : { verification_status: VerificationStatus.VERIFIED };
}

/**
 * A worker query split in two, verified profiles first: the tiers to page
 * across (`pageAcross`) so the badge ranks first on every page, not only
 * within one. A query that already pins the verification (unverified profiles
 * may not work) stays one tier.
 */
export function verifiedFirst(
  where: Prisma.ProfileWhereInput,
): Prisma.ProfileWhereInput[] {
  if (where.verification_status !== undefined) return [where];
  return [
    { ...where, verification_status: VerificationStatus.VERIFIED },
    { ...where, verification_status: { not: VerificationStatus.VERIFIED } },
  ];
}

/**
 * The first `take` rows across tiers, in order — `pageAcross` for the first
 * page only, without counting. A row met twice is kept once.
 */
export async function firstAcross<K, T extends { id: string }>(
  tiers: readonly K[],
  take: number,
  rows: (tier: K, take: number) => Promise<T[]>,
): Promise<T[]> {
  const out = new Map<string, T>();
  for (const tier of tiers) {
    if (out.size >= take) break;
    for (const r of await rows(tier, take - out.size)) {
      if (!out.has(r.id)) out.set(r.id, r);
    }
  }
  return [...out.values()].slice(0, take);
}

/** Verified rows first, each group in the order it came (a ranking's). */
export function verifiedBeforeOthers<
  T extends { verification_status: string | null },
>(rows: readonly T[]): T[] {
  const verified = (r: T) =>
    r.verification_status === VerificationStatus.VERIFIED;
  return [...rows.filter(verified), ...rows.filter((r) => !verified(r))];
}
