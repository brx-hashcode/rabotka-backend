import type { Prisma, PrismaClient } from '@prisma/client';
import { toE164 } from '../whatsapp/contracts/address';

/**
 * The person behind a WhatsApp number (people): one number, at most one
 * WORKER and one non-business EMPLOYER profile, or one business profile.
 *
 * Every "which profile is this number?" goes through `profileIdForPhone`.
 * `profiles.phone` is no longer unique, so a `findUnique` by phone no longer
 * exists, and a `findFirst` by phone would pick one of two profiles at
 * random.
 */

type Db = Pick<PrismaClient, 'person' | 'profile'> | Prisma.TransactionClient;

/** The number as people.phone holds it. */
export function canonicalPhone(raw: string): string {
  return toE164(raw);
}

/**
 * Which of the person's profiles a number stands for:
 * - `primary` (sign-in, partners, checks): the first profile they created,
 *   while live, else the other one. A sign-in always lands there; the
 *   other account is one switch away in the menu.
 * - `active` (the WhatsApp bot): the profile last switched to, in the app
 *   or on WhatsApp, else the primary one.
 * A person whose profiles are all archived still answers with the newest
 * one, as the unique number did, so callers keep telling an archived
 * account apart.
 */
export async function profileIdForPhone(
  db: Db,
  rawPhone: string,
  as: 'primary' | 'active' = 'primary',
): Promise<string | null> {
  if (!rawPhone?.trim()) return null;
  const phone = canonicalPhone(rawPhone);
  const person = await db.person.findUnique({
    where: { phone },
    select: {
      active_profile_id: true,
      profiles: {
        select: { id: true, deleted_at: true, created_at: true },
      },
    },
  });
  if (person) {
    return pickProfile(
      as === 'active' ? person.active_profile_id : null,
      person.profiles,
    );
  }

  // A number stored in another spelling than its person's (before the
  // backfill normalised them, or written by hand): the profile still says it.
  const legacy = await db.profile.findMany({
    where: { phone: { in: [...new Set([rawPhone.trim(), phone])] } },
    select: { id: true, deleted_at: true, created_at: true },
  });
  return pickProfile(null, legacy);
}

type Candidate = { id: string; deleted_at: Date | null; created_at: Date };

/**
 * The chosen profile if live, else the primary one (the oldest live), else,
 * with nothing live, the newest archived.
 */
export function pickProfile(
  chosenId: string | null,
  profiles: readonly Candidate[],
): string | null {
  if (profiles.length === 0) return null;
  const live = profiles.filter((p) => p.deleted_at === null);
  if (chosenId && live.some((p) => p.id === chosenId)) return chosenId;
  if (live.length > 0) {
    return [...live].sort(
      (a, b) => a.created_at.getTime() - b.created_at.getTime(),
    )[0].id;
  }
  return [...profiles].sort(
    (a, b) => b.created_at.getTime() - a.created_at.getTime(),
  )[0].id;
}

/** The person's other live profiles (none, or the one of the other type). */
export async function siblingProfileIds(
  db: Db,
  profileId: string,
): Promise<string[]> {
  const rows = await db.profile.findMany({
    where: {
      id: { not: profileId },
      deleted_at: null,
      person: { profiles: { some: { id: profileId } } },
    },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/** Records the profile last switched to: the one the WhatsApp bot acts as. */
export async function setActiveProfile(
  db: Db,
  profileId: string,
): Promise<void> {
  await db.person.updateMany({
    where: {
      profiles: { some: { id: profileId } },
      OR: [
        { active_profile_id: null },
        { active_profile_id: { not: profileId } },
      ],
    },
    data: { active_profile_id: profileId },
  });
}

/**
 * Every profile of the person behind this one (itself included): for what
 * belongs to the WhatsApp number rather than to one account, such as the
 * marketing opt-out, the 24h service window or the admin's bot pause.
 */
export function samePerson(profileId: string): Prisma.ProfileWhereInput {
  return { person: { profiles: { some: { id: profileId } } } };
}

/**
 * Which profile an e-mail address signs in as: its person's primary one, as
 * for a number. The address is the person's (people.email is UNIQUE), so
 * `profiles.email`, a copy on each of their profiles, is never looked up.
 */
export async function profileIdForEmail(
  db: Db,
  rawEmail: string,
): Promise<string | null> {
  const email = rawEmail?.trim().toLowerCase();
  if (!email) return null;
  const person = await db.person.findUnique({
    where: { email },
    select: {
      profiles: { select: { id: true, deleted_at: true, created_at: true } },
    },
  });
  if (person) return pickProfile(null, person.profiles);

  // An address stored in another case than its person's, or a profile whose
  // person never got it: the profile still says it.
  const legacy = await db.profile.findMany({
    where: { email: { equals: email, mode: 'insensitive' } },
    select: { id: true, deleted_at: true, created_at: true },
  });
  return pickProfile(null, legacy);
}

/**
 * Sets the person's e-mail and every one of their profiles' copy. Throws
 * Prisma's P2002 on `email` when another person holds the address.
 */
export async function setPersonEmail(
  db: Prisma.TransactionClient,
  personId: string,
  email: string | null,
): Promise<void> {
  const value = email?.trim().toLowerCase() || null;
  await db.person.update({ where: { id: personId }, data: { email: value } });
  await db.profile.updateMany({
    where: { person_id: personId },
    data: { email: value },
  });
}
