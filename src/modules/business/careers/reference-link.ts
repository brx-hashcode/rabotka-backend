import { createHmac, timingSafeEqual } from 'node:crypto';
import { businessSiteUrl } from '../../mail/audience';

/**
 * A referee's link: their reference's id signed with the server's secret, as
 * the status page's (status-link.ts), under its own purpose so neither link
 * opens the other's page. No token is stored; the reference's status says
 * whether it is still answerable.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function secret(): string {
  const value = process.env.JWT_SECRET;
  if (!value) throw new Error('JWT_SECRET is required to sign reference links');
  return value;
}

function signature(referenceId: string, key = secret()): string {
  return createHmac('sha256', key)
    .update(`careers-reference:${referenceId}`)
    .digest('base64url')
    .slice(0, 32);
}

export function referenceToken(referenceId: string, key?: string): string {
  return `${referenceId}.${signature(referenceId, key)}`;
}

/** The reference a link is for, or null when it was altered or made up. */
export function referenceOfToken(token: string, key?: string): string | null {
  const [id, sig, ...rest] = String(token).split('.');
  if (rest.length || !id || !sig || !UUID.test(id)) return null;
  const expected = Buffer.from(signature(id, key));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given)
    ? id
    : null;
}

/** The referee's page on the business site, among the candidates' pages (no session). */
export function referenceUrl(referenceId: string): string {
  return `${businessSiteUrl()}/carrieres/reference/${referenceToken(referenceId)}`;
}
