/**
 * The contact fees, per country: `fees.contact_fees_by_country`.
 *
 * One JSON value — `{"CG": {"employer": 500, "worker": 100, "recommendation":
 * 1000}, …}` — saved, validated and cached as one setting, like the welcome
 * credit table. Amounts are XAF, like every amount the books keep; the apps
 * show them in the country's currency.
 *
 * Whose country:
 * - the contact unlock (employer and worker): the offer's — one offer, one
 *   price, whoever pays (the employer's own country when the offer has none);
 * - the recommendation contact: the employer's, who pays it.
 *
 * A country absent from the table pays the default fees
 * (`fees.contact_unlock_fee_employer`, `…_worker`,
 * `fees.contact_recommendation_fee_employer`): the table only overrides.
 */
export const CONTACT_FEES_KEY = 'fees.contact_fees_by_country';

export type ContactFees = {
  employer: number;
  worker: number;
  recommendation: number;
};
export type ContactFeeTable = Record<string, ContactFees>;

const ISO_ALPHA2 = /^[A-Z]{2}$/;
const AMOUNTS = ['employer', 'worker', 'recommendation'] as const;

/**
 * The table in a stored value. Throws a French message on anything malformed,
 * so a bad admin save is refused rather than silently charging the default.
 */
export function parseContactFees(raw: string): ContactFeeTable {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(
      'Les frais de contact par pays doivent être un JSON valide',
    );
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(
      'Les frais de contact par pays doivent être un objet { "CG": { "employer": 500, "worker": 100, "recommendation": 1000 } }',
    );
  }
  const table: ContactFeeTable = {};
  for (const [code, entry] of Object.entries(data as Record<string, unknown>)) {
    if (!ISO_ALPHA2.test(code)) {
      throw new Error(
        `Code pays invalide : « ${code} » (2 lettres majuscules)`,
      );
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Montants manquants pour ${code}`);
    }
    const values = entry as Record<string, unknown>;
    for (const name of AMOUNTS) {
      const value = values[name];
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
        throw new Error(
          `${code} : le montant « ${name} » doit être un entier positif ou nul (XAF)`,
        );
      }
    }
    table[code] = {
      employer: values.employer as number,
      worker: values.worker as number,
      recommendation: values.recommendation as number,
    };
  }
  return table;
}

/** A country's row; null when it has none: the default fees apply. */
export function contactFeesFor(
  table: ContactFeeTable,
  countryCode: string | null | undefined,
): ContactFees | null {
  const code = countryCode?.trim().toUpperCase();
  return (code && table[code]) || null;
}
