/**
 * The country behind a phone number's calling code, for the countries where
 * that code names exactly one.
 *
 * Used to give a profile a country when the client sent none: the WhatsApp
 * number is the one thing every sign-up proves, so its calling code is the most
 * reliable country we have. Codes shared by several countries (+1, +7, +44 for
 * the Crown dependencies, +262 Réunion/Mayotte, +212 Morocco/Western Sahara…)
 * resolve to the country that holds most of the numbers, or not at all when
 * none does: a wrong country is worse than none, since it scopes every list.
 */
const DIAL_CODES: Readonly<Record<string, string>> = {
  // Central Africa
  '237': 'CM',
  '236': 'CF',
  '235': 'TD',
  '242': 'CG',
  '243': 'CD',
  '240': 'GQ',
  '241': 'GA',
  '239': 'ST',
  '244': 'AO',
  // West Africa
  '229': 'BJ',
  '226': 'BF',
  '238': 'CV',
  '225': 'CI',
  '220': 'GM',
  '233': 'GH',
  '224': 'GN',
  '245': 'GW',
  '231': 'LR',
  '223': 'ML',
  '222': 'MR',
  '227': 'NE',
  '234': 'NG',
  '221': 'SN',
  '232': 'SL',
  '228': 'TG',
  // East and Southern Africa
  '257': 'BI',
  '269': 'KM',
  '253': 'DJ',
  '291': 'ER',
  '251': 'ET',
  '254': 'KE',
  '261': 'MG',
  '265': 'MW',
  '230': 'MU',
  '258': 'MZ',
  '250': 'RW',
  '248': 'SC',
  '252': 'SO',
  '211': 'SS',
  '255': 'TZ',
  '256': 'UG',
  '260': 'ZM',
  '263': 'ZW',
  '267': 'BW',
  '266': 'LS',
  '264': 'NA',
  '268': 'SZ',
  '27': 'ZA',
  '262': 'RE',
  // North Africa
  '213': 'DZ',
  '20': 'EG',
  '218': 'LY',
  '212': 'MA',
  '249': 'SD',
  '216': 'TN',
  // Where the diaspora signs up from most
  '33': 'FR',
  '32': 'BE',
  '41': 'CH',
  '49': 'DE',
  '39': 'IT',
  '34': 'ES',
  '351': 'PT',
  '86': 'CN',
  '90': 'TR',
  '971': 'AE',
};

/** Longest first, so +242 is never read as +24… of another code. */
const PREFIXES = Object.keys(DIAL_CODES).sort((a, b) => b.length - a.length);

/**
 * The ISO 3166-1 alpha-2 country of an E.164 number (`+242…`), or null when the
 * number has no `+` or its calling code is unknown or shared.
 */
export function countryOfPhone(
  phone: string | null | undefined,
): string | null {
  const value = phone?.trim();
  if (!value?.startsWith('+')) return null;
  const digits = value.slice(1);
  const prefix = PREFIXES.find((p) => digits.startsWith(p));
  return prefix ? DIAL_CODES[prefix] : null;
}
