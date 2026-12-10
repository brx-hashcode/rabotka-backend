import { isPhoneNumber } from 'class-validator';
import { countryOfPhone } from '../../geo/dial-codes';
import { toE164 } from '../../whatsapp/contracts/address';
import {
  BUSINESS_COUNTRIES,
  BUSINESS_COUNTRY_NAMES,
  type OpenBusinessCountry,
} from '../business-catalog';

/**
 * A careers-page applicant's number, as E.164: valid by its country's own
 * numbering rules, and from one of the countries Rabotka Business is open in
 * (the form offers only those). Null otherwise.
 */
export function applicantPhone(raw: string): string | null {
  const phone = toE164(raw);
  const country = countryOfPhone(phone);
  if (
    !country ||
    !BUSINESS_COUNTRIES.includes(country as OpenBusinessCountry)
  ) {
    return null;
  }
  // The 13 are all libphonenumber regions.
  return isPhoneNumber(phone, country as Parameters<typeof isPhoneNumber>[1])
    ? phone
    : null;
}

export const APPLICANT_PHONE_REFUSAL = `Ce numéro n’est pas valide. Choisissez son pays (${BUSINESS_COUNTRIES.map(
  (c) => BUSINESS_COUNTRY_NAMES[c],
).join(', ')}) et indiquez le numéro complet.`;
