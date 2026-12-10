/**
 * The price of one more « S'entraîner à l'entretien » session, per country:
 * `fees.interview_practice_by_country`, one JSON value `{"CG": 1000, …}` in
 * XAF, like the welcome credit table. The apps show it in the country's
 * currency (`localPricesFor`); the ledger never converts.
 *
 * The country is the interview's offer's (else the business's). A country
 * absent from the table, or priced 0, has no price: extra sessions there are
 * free (still capped per day, interview-practice/practice-allowance.ts).
 */
export const INTERVIEW_PRACTICE_PRICES_KEY =
  'fees.interview_practice_by_country';

export type InterviewPracticePriceTable = Record<string, number>;

const ISO_ALPHA2 = /^[A-Z]{2}$/;

/** The table in a stored value; a French message on anything malformed. */
export function parseInterviewPracticePrices(
  raw: string,
): InterviewPracticePriceTable {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(
      'Le prix de l’entraînement par pays doit être un JSON valide',
    );
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(
      'Le prix de l’entraînement par pays doit être un objet { "CG": 1000 }',
    );
  }
  const table: InterviewPracticePriceTable = {};
  for (const [code, value] of Object.entries(data as Record<string, unknown>)) {
    if (!ISO_ALPHA2.test(code)) {
      throw new Error(
        `Code pays invalide : « ${code} » (2 lettres majuscules)`,
      );
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new Error(
        `${code} : le prix doit être un entier positif ou nul (XAF)`,
      );
    }
    table[code] = value;
  }
  return table;
}

/** The price for a country, in XAF; null when it has none (free). */
export function interviewPracticePriceFor(
  table: InterviewPracticePriceTable,
  countryCode: string | null | undefined,
): number | null {
  const code = countryCode?.trim().toUpperCase();
  if (!code) return null;
  const price = table[code];
  return price && price > 0 ? price : null;
}
