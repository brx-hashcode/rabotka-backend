import { PartnerService } from '@prisma/client';

/**
 * What a partner app pays per service, in FCFA: one global key per service
 * (`fees.partner_price_*`), which an app may override in `OAuthApp.prices`.
 *
 * The defaults are 0: a price only starts being charged once an admin sets
 * it, so existing partners — whose wallets start empty — are not cut off by
 * the release that introduced billing.
 */
export const PARTNER_PRICE_KEYS: Record<PartnerService, string> = {
  LOGIN: 'fees.partner_price_login',
  OTP: 'fees.partner_price_otp',
  KYC: 'fees.partner_price_kyc',
  WORKER_CONTACT: 'fees.partner_price_worker_contact',
};

export const PARTNER_PRICE_LABELS: Record<PartnerService, string> = {
  LOGIN: 'Prix partenaire – Connexion avec Rabotka (FCFA)',
  OTP: 'Prix partenaire – Code OTP envoyé (FCFA)',
  KYC: "Prix partenaire – Vérification d'identité (FCFA)",
  WORKER_CONTACT: "Prix partenaire – Contact d'un travailleur (FCFA)",
};

/**
 * The key used in the API and in `OAuthApp.prices` for each service:
 * lower-case, as partners and the admin app read it.
 */
export const PARTNER_SERVICE_SLUGS: Record<PartnerService, string> = {
  LOGIN: 'login',
  OTP: 'otp',
  KYC: 'kyc',
  WORKER_CONTACT: 'worker_contact',
};

export const PARTNER_SERVICES = Object.keys(
  PARTNER_PRICE_KEYS,
) as PartnerService[];

/** Largest price an admin may set, per call. A typo guard, not a policy. */
export const PARTNER_PRICE_MAX = 1_000_000;

export type PartnerPriceOverrides = Partial<Record<PartnerService, number>>;

/**
 * Reads `OAuthApp.prices`, keyed by slug (`{"otp": 25}`). Anything that is
 * not a whole, non-negative amount is ignored rather than trusted: the column
 * is only written through `parsePartnerPriceOverrides`, so a bad value means a
 * hand edit, and the global price is the safe reading of it.
 */
export function readPartnerPriceOverrides(
  raw: unknown,
): PartnerPriceOverrides {
  const out: PartnerPriceOverrides = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const rec = raw as Record<string, unknown>;
  for (const service of PARTNER_SERVICES) {
    const v = rec[PARTNER_SERVICE_SLUGS[service]];
    if (
      typeof v === 'number' &&
      Number.isInteger(v) &&
      v >= 0 &&
      v <= PARTNER_PRICE_MAX
    ) {
      out[service] = v;
    }
  }
  return out;
}

/**
 * Validates an admin's overrides (`{"otp": 25, "kyc": null}`) and returns the
 * JSON to store, or null when nothing is overridden. `null` for a service
 * clears its override; an unknown key or a bad amount is refused.
 */
export function parsePartnerPriceOverrides(
  input: Record<string, unknown>,
): Record<string, number> | null {
  const bySlug = new Map(
    PARTNER_SERVICES.map((s) => [PARTNER_SERVICE_SLUGS[s], s] as const),
  );
  const out: Record<string, number> = {};
  for (const [slug, value] of Object.entries(input)) {
    if (!bySlug.has(slug)) {
      throw new Error(`Service inconnu : "${slug}"`);
    }
    if (value === null || value === undefined) continue;
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > PARTNER_PRICE_MAX
    ) {
      throw new Error(
        `Le prix "${slug}" doit être un entier entre 0 et ${PARTNER_PRICE_MAX}`,
      );
    }
    out[slug] = value;
  }
  return Object.keys(out).length ? out : null;
}
