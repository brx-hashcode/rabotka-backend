import type { Request } from 'express';
import { clientIp } from '../../common/utils/request-meta.util';

/**
 * Who opened a QR sign-in on the computer, as stored with the session and
 * shown on the phone that approves it. The admin approving must be able to
 * tell their own browser from someone else's: a QR shown by an attacker and
 * scanned by a signed-in admin is the one way this flow can be abused.
 */
export type QrRequester = {
  ip?: string;
  userAgent?: string;
  /** ISO country code, from Cloudflare's `CF-IPCountry`. */
  country?: string;
  /** From `CF-IPCity`, only when the zone adds visitor location headers. */
  city?: string;
};

const MAX_HEADER = 300;

function header(req: Request, name: string): string | undefined {
  const value = req.headers?.[name];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().slice(0, MAX_HEADER);
  return trimmed || undefined;
}

export function qrRequesterFrom(req: Request): QrRequester {
  const country = header(req, 'cf-ipcountry');
  return {
    ip: clientIp(req),
    userAgent: header(req, 'user-agent'),
    // `XX` and `T1` are Cloudflare's « unknown » and « Tor ».
    country:
      country && /^[A-Z]{2}$/.test(country) && country !== 'XX'
        ? country
        : undefined,
    city: header(req, 'cf-ipcity'),
  };
}

const BROWSERS: ReadonlyArray<[RegExp, string]> = [
  [/Edg(e|A|iOS)?\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/SamsungBrowser\//, 'Samsung Internet'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];

const SYSTEMS: ReadonlyArray<[RegExp, string]> = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/Mac OS X|Macintosh/, 'macOS'],
  [/CrOS/, 'ChromeOS'],
  [/Linux/, 'Linux'],
];

/** « Chrome on macOS », or the parts that could be told, or null. */
export function describeUserAgent(ua: string | undefined): {
  browser: string | null;
  os: string | null;
} {
  if (!ua) return { browser: null, os: null };
  const browser = BROWSERS.find(([pattern]) => pattern.test(ua))?.[1] ?? null;
  const os = SYSTEMS.find(([pattern]) => pattern.test(ua))?.[1] ?? null;
  return { browser, os };
}
