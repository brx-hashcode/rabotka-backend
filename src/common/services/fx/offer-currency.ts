import { isCfa } from './local-price';

/**
 * The currency an employer's offers pay in, from its organisation's country
 * (a private employer's own). Central Africa's franc and West Africa's are
 * both « FCFA » on screen; the DRC pays in dollars, as Kinshasa quotes its
 * salaries and as its mobile money is charged. Elsewhere, the national
 * currency. An unknown or missing country keeps FCFA, as every offer had
 * before currencies existed.
 */
const XAF_ZONE = new Set(['CM', 'CF', 'TD', 'CG', 'GA', 'GQ']);
const XOF_ZONE = new Set(['BJ', 'BF', 'CI', 'GW', 'ML', 'NE', 'SN', 'TG']);
const NATIONAL: Record<string, string> = {
  CD: 'USD',
  AO: 'AOA',
  BI: 'BIF',
  BW: 'BWP',
  CV: 'CVE',
  DJ: 'DJF',
  DZ: 'DZD',
  EG: 'EGP',
  ER: 'ERN',
  ET: 'ETB',
  GH: 'GHS',
  GM: 'GMD',
  GN: 'GNF',
  KE: 'KES',
  KM: 'KMF',
  LR: 'LRD',
  LS: 'LSL',
  LY: 'LYD',
  MA: 'MAD',
  MG: 'MGA',
  MR: 'MRU',
  MU: 'MUR',
  MW: 'MWK',
  MZ: 'MZN',
  NA: 'NAD',
  NG: 'NGN',
  RW: 'RWF',
  SC: 'SCR',
  SD: 'SDG',
  SL: 'SLE',
  SO: 'SOS',
  SS: 'SSP',
  ST: 'STN',
  SZ: 'SZL',
  TN: 'TND',
  TZ: 'TZS',
  UG: 'UGX',
  ZA: 'ZAR',
  ZM: 'ZMW',
  ZW: 'USD',
};

/**
 * Every currency an offer's pay may be in: the two CFA francs, the US dollar
 * and each national currency above.
 */
export const OFFER_CURRENCIES: readonly string[] = [
  ...new Set(['XAF', 'XOF', 'USD', ...Object.values(NATIONAL)]),
].sort();

export function offerCurrencyFor(country: string | null | undefined): string {
  const code = (country ?? '').trim().toUpperCase();
  if (XAF_ZONE.has(code)) return 'XAF';
  if (XOF_ZONE.has(code)) return 'XOF';
  return NATIONAL[code] ?? 'XAF';
}

/** « 15 000 FCFA », « 50 $ », « 2 500 KES »: an amount in its own currency. */
export function formatOfferMoney(amount: number, currency: string): string {
  if (isCfa(currency)) {
    return `${Math.round(amount).toLocaleString('fr-FR')} FCFA`;
  }
  const whole = Number.isInteger(amount);
  try {
    return new Intl.NumberFormat('fr-FR', {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${amount.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} ${currency}`;
  }
}
