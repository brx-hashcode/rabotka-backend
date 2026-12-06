/**
 * The welcome credit, per country: `fees.welcome_credits_by_country`.
 *
 * One JSON value — `{"CG": {"worker": 100, "employer": 500}, …}` — so the
 * whole table is saved, validated and cached as one setting, and the admin
 * edits it in one card. Amounts are XAF, like every amount the books keep:
 * the apps show them in the country's currency (`localPricesFor`), the
 * ledger never converts.
 *
 * A country that is not in the table gets NO credit. That is the rule, not a
 * fallback: a silent default would pay francs CFA to a country nobody priced.
 */
export const WELCOME_CREDITS_KEY = 'fees.welcome_credits_by_country';

export type WelcomeCredit = { worker: number; employer: number };
export type WelcomeCreditTable = Record<string, WelcomeCredit>;

/** Where Rabotka Business is open at launch, at the amounts used until then. */
export const DEFAULT_WELCOME_CREDITS: WelcomeCreditTable = Object.fromEntries(
  [
    'CG',
    'CD',
    'CM',
    'GA',
    'BJ',
    'CI',
    'SN',
    'SL',
    'KE',
    'UG',
    'RW',
    'ZM',
    'MZ',
  ].map((code) => [code, { worker: 100, employer: 500 }]),
);

const ISO_ALPHA2 = /^[A-Z]{2}$/;

/**
 * The table in a stored value. Throws a French message on anything malformed,
 * so a bad admin save is refused rather than silently paying nobody.
 */
export function parseWelcomeCredits(raw: string): WelcomeCreditTable {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('Le crédit de bienvenue par pays doit être un JSON valide');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(
      'Le crédit de bienvenue par pays doit être un objet { "CG": { "worker": 100, "employer": 500 } }',
    );
  }
  const table: WelcomeCreditTable = {};
  for (const [code, entry] of Object.entries(data as Record<string, unknown>)) {
    if (!ISO_ALPHA2.test(code)) {
      throw new Error(
        `Code pays invalide : « ${code} » (2 lettres majuscules)`,
      );
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Montants manquants pour ${code}`);
    }
    const { worker, employer } = entry as Record<string, unknown>;
    for (const [name, value] of [
      ['worker', worker],
      ['employer', employer],
    ] as const) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
        throw new Error(
          `${code} : le montant « ${name} » doit être un entier positif ou nul (XAF)`,
        );
      }
    }
    table[code] = { worker: worker as number, employer: employer as number };
  }
  return table;
}

/**
 * The credit for a country and profile type, in XAF; null when the country is
 * not configured (no country at all included).
 */
export function welcomeCreditFor(
  table: WelcomeCreditTable,
  countryCode: string | null | undefined,
  kind: 'worker' | 'employer',
): number | null {
  const code = countryCode?.trim().toUpperCase();
  if (!code) return null;
  const entry = table[code];
  return entry ? entry[kind] : null;
}
