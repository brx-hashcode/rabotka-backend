import { randomInt } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * « Cooptation » (ATS plan, item 4): an employee shares the offer with their
 * own link, `?source=ref-<code>`. The application then says who brought the
 * candidate; any bonus stays between the business and its employee.
 */

/** The source kept on an application that came through someone's link. */
export const REFERRAL_SOURCE = 'cooptation';

/** No 0/o, 1/l/i: a code read aloud or retyped stays right. */
const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const REFERRER_CODE_LENGTH = 8;

export function newReferrerCode(): string {
  let code = '';
  for (let i = 0; i < REFERRER_CODE_LENGTH; i++) {
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

/** The `?source=` their links carry. */
export function referrerSource(code: string): string {
  return `ref-${code}`;
}

/** The code in a `ref-<code>` source; null for any other source. */
export function referrerCodeOf(
  source: string | null | undefined,
): string | null {
  const m = /^ref-([a-z0-9]{8})$/.exec(source ?? '');
  return m ? m[1] : null;
}

/**
 * Where an application came from, once its source is read: a referrer's link
 * becomes « cooptation », with the referrer when they are still on this
 * business's list. A link of someone removed, or of another business, still
 * counts as cooptation, with nobody named.
 */
export async function resolveReferral(
  db: Pick<PrismaClient | Prisma.TransactionClient, 'businessReferrer'>,
  businessId: string,
  source: string | null | undefined,
): Promise<{ source: string | null; referrerId: string | null }> {
  const code = referrerCodeOf(source);
  if (!code) return { source: source ?? null, referrerId: null };
  const referrer = await db.businessReferrer.findFirst({
    where: { code, business_id: businessId, archived_at: null },
    select: { id: true },
  });
  return { source: REFERRAL_SOURCE, referrerId: referrer?.id ?? null };
}
