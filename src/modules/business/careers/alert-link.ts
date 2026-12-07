import { createHmac, timingSafeEqual } from 'node:crypto';
import { businessSiteUrl } from '../../mail/audience';

/**
 * The links in job alert e-mails: the alert's id signed with the server's
 * secret, one signature per use. Nothing is stored, so every digest carries
 * the same « Ne plus recevoir » link, and a confirmation link can't be bent
 * into an unsubscribe one (or another person's).
 */

export type AlertLinkUse = 'confirm' | 'stop';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function secret(): string {
  const value = process.env.JWT_SECRET;
  if (!value) throw new Error('JWT_SECRET is required to sign alert links');
  return value;
}

function signature(use: AlertLinkUse, id: string, key = secret()): string {
  return createHmac('sha256', key)
    .update(`careers-alert-${use}:${id}`)
    .digest('base64url')
    .slice(0, 32);
}

/** `<id>.<signature>`: what goes in the page's address. */
export function alertToken(
  use: AlertLinkUse,
  alertId: string,
  key?: string,
): string {
  return `${alertId}.${signature(use, alertId, key)}`;
}

/** The alert a link is for, or null when it was altered, made up, or for the other use. */
export function alertOfToken(
  use: AlertLinkUse,
  token: string,
  key?: string,
): string | null {
  const [id, sig, ...rest] = String(token).split('.');
  if (rest.length || !id || !sig || !UUID.test(id)) return null;
  const expected = Buffer.from(signature(use, id, key));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given)
    ? id
    : null;
}

/** The page that confirms the sign-up. */
export function alertConfirmUrl(alertId: string): string {
  return `${businessSiteUrl()}/carrieres/alertes/confirmer/${alertToken('confirm', alertId)}`;
}

/** « Ne plus recevoir ces e-mails »: a page with one button, so a mail scanner stops nothing. */
export function alertStopUrl(alertId: string): string {
  return `${businessSiteUrl()}/carrieres/alertes/arreter/${alertToken('stop', alertId)}`;
}

/**
 * The one-click unsubscribe a mail client offers (RFC 8058): it POSTs here
 * itself, through the business site's API proxy.
 */
export function alertOneClickUrl(alertId: string): string {
  return `${businessSiteUrl()}/api/v1/public/careers/alerts/${alertToken('stop', alertId)}/stop`;
}
