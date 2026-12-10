import { createHmac, timingSafeEqual } from 'node:crypto';
import { ExternalApplicationOrigin } from '@prisma/client';
import { businessSiteUrl } from '../../mail/audience';

/**
 * The outside candidate's status page link: their application's id signed
 * with the server's secret. No table and no token to keep, so every e-mail —
 * the first and any later one — carries the same link, and it can't be bent
 * to another application.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function secret(): string {
  const value = process.env.JWT_SECRET;
  if (!value) throw new Error('JWT_SECRET is required to sign status links');
  return value;
}

function signature(applicationId: string, key = secret()): string {
  return createHmac('sha256', key)
    .update(`careers-status:${applicationId}`)
    .digest('base64url')
    .slice(0, 32);
}

/** `<id>.<signature>`: what goes in the page's address. */
export function statusToken(applicationId: string, key?: string): string {
  return `${applicationId}.${signature(applicationId, key)}`;
}

/** The application a link is for, or null when it was altered or made up. */
export function applicationOfStatusToken(
  token: string,
  key?: string,
): string | null {
  const [id, sig, ...rest] = String(token).split('.');
  if (rest.length || !id || !sig || !UUID.test(id)) return null;
  const expected = Buffer.from(signature(id, key));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given)
    ? id
    : null;
}

/**
 * « Suivre ma candidature »: the page on the business site. Only for someone
 * who applied (an import was never told), and null rather than a throw when
 * the secret is missing, so an e-mail still goes without it.
 */
export function statusUrl(application: {
  id: string;
  origin: ExternalApplicationOrigin;
}): string | null {
  if (application.origin !== ExternalApplicationOrigin.CAREERS) return null;
  if (!process.env.JWT_SECRET) return null;
  return `${businessSiteUrl()}/careers/status/${statusToken(application.id)}`;
}

/**
 * A Rabotka applicant's link, for what a business asks of them (« Test
 * pratique », « Références »): they have no status page, so their
 * application has its own link, signed the same way for another purpose
 * (`r.<id>.<signature>`): a careers token is never taken for one of these.
 * The purpose string says « test », where it began; changing it would void
 * the links already sent.
 */
function rabotkaSignature(applicationId: string, key = secret()): string {
  return createHmac('sha256', key)
    .update(`rabotka-test:${applicationId}`)
    .digest('base64url')
    .slice(0, 32);
}

export function rabotkaToken(applicationId: string, key?: string): string {
  return `r.${applicationId}.${rabotkaSignature(applicationId, key)}`;
}

/** The Rabotka application a link is for, or null. */
export function applicationOfRabotkaToken(
  token: string,
  key?: string,
): string | null {
  const [kind, id, sig, ...rest] = String(token).split('.');
  if (kind !== 'r' || rest.length || !id || !sig || !UUID.test(id)) {
    return null;
  }
  const expected = Buffer.from(rabotkaSignature(id, key));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given)
    ? id
    : null;
}
