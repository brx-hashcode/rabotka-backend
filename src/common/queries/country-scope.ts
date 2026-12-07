import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { parseBooleanQueryValue } from '../utils/query-boolean.util';

/**
 * The one place that decides which countries a list may show.
 *
 * Every suggestion, feed and search is scoped to the viewer's own country by
 * default: a business in Brazzaville is shown workers in Congo, a worker in
 * Douala offers in Cameroon. Reaching another country is a deliberate choice,
 * made with an explicit filter (`countries=` or `allCountries=true`), never
 * the default — and never by a fallback that quietly drops the filter.
 *
 * Two things are let through every scope, on purpose:
 * - a profile or offer with no country: unknown is not elsewhere, and hiding
 *   them would make them vanish from every list (sign-up now derives the
 *   country from the phone, so these are rare);
 * - a remote offer: it can be done from anywhere, so it is shown everywhere.
 *
 * A viewer with no country of its own is not scoped: there is nothing to
 * scope it to.
 */

/** The countries a list is limited to, or null for every country. */
export type CountryScope = readonly string[] | null;

const ISO_ALPHA2 = /^[A-Z]{2}$/;

/** `'cg, CD'` → `['CG', 'CD']`; 400 on anything that is not an alpha-2 code. */
export function parseCountriesQuery(
  raw: string | string[] | null | undefined,
): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const parts = (Array.isArray(raw) ? raw : [raw])
    .flatMap((v) => v.split(','))
    .map((v) => v.trim().toUpperCase())
    .filter(Boolean);
  if (parts.length === 0) return undefined;
  const bad = parts.find((p) => !ISO_ALPHA2.test(p));
  if (bad) {
    throw new BadRequestException(`Code pays invalide : ${bad}`);
  }
  return [...new Set(parts)];
}

/** What a request asked for, read off its query string. */
export type CountryRequest = {
  /** Explicit countries to look in, the viewer's own or others. */
  countries?: string[];
  /** Every country, the viewer's included. */
  allCountries?: boolean;
};

export function countryRequestFromQuery(query: {
  countries?: string | string[];
  allCountries?: string | boolean;
}): CountryRequest {
  return {
    countries: parseCountriesQuery(query.countries),
    allCountries: parseBooleanQueryValue(query.allCountries) === true,
  };
}

/**
 * The scope a viewer gets: what it explicitly asked for, else its own country,
 * else (no country of its own) every country.
 */
export function resolveCountryScope(
  viewerCountry: string | null | undefined,
  request: CountryRequest = {},
): CountryScope {
  if (request.allCountries) return null;
  if (request.countries && request.countries.length > 0) {
    return request.countries;
  }
  const own = normalizeCountry(viewerCountry);
  return own ? [own] : null;
}

/** Upper-cased and trimmed, or null when there is no code. */
export function normalizeCountry(
  code: string | null | undefined,
): string | null {
  const value = code?.trim().toUpperCase();
  return value ? value : null;
}

/**
 * True when both countries are known and differ — a worker in another country
 * than the business looking at it. Unknown on either side is not "other".
 */
export function isOtherCountry(
  viewerCountry: string | null | undefined,
  targetCountry: string | null | undefined,
): boolean {
  const a = normalizeCountry(viewerCountry);
  const b = normalizeCountry(targetCountry);
  return a !== null && b !== null && a !== b;
}

/** Profiles (workers) in the scope, or with no country. */
export function profileCountryWhere(
  scope: CountryScope,
): Prisma.ProfileWhereInput {
  if (!scope) return {};
  return {
    OR: [{ country_code: { in: [...scope] } }, { country_code: null }],
  };
}

/**
 * Open offers in the scope: by the offer's own country, else its employer's;
 * remote offers and offers with no country anywhere are always in.
 */
export function offerCountryWhere(
  scope: CountryScope,
): Prisma.JobOfferWhereInput {
  if (!scope) return {};
  const codes = [...scope];
  return {
    OR: [
      { is_remote: true },
      { country_code: { in: codes } },
      { country_code: null, employer: { country_code: { in: codes } } },
      { country_code: null, employer: { country_code: null } },
    ],
  };
}

/**
 * The Qdrant `must` clause for the same scope. A point with no country carries
 * `''` (see `geoPayload`), and a remote offer is indexed with `''` too, so both
 * match every scope, as they do in Postgres.
 */
export function qdrantCountryClause(
  scope: CountryScope,
): Array<Record<string, unknown>> {
  if (!scope) return [];
  return [{ key: 'countryCode', match: { any: [...scope, ''] } }];
}

/**
 * Adds a clause to a `where` that may already carry an `AND`, without
 * replacing it (same reason as `withCityFilter`).
 */
export function withAnd<T extends object>(where: T, clause: object): T {
  if (Object.keys(clause).length === 0) return where;
  const existing = (where as { AND?: unknown }).AND;
  const list = Array.isArray(existing) ? existing : existing ? [existing] : [];
  return { ...where, AND: [...list, clause] };
}

type ProfileCountryReader = {
  profile: {
    findUnique(args: {
      where: { id: string };
      select: {
        country_code: true;
        business: { select: { country_code: true } };
      };
    }): Promise<{
      country_code: string | null;
      business: { country_code: string | null } | null;
    } | null>;
  };
};

/**
 * The country a profile sees the platform from: its business's when it is
 * one (the business's own column is the one its owner edits), else its own.
 */
export async function viewerCountry(
  prisma: ProfileCountryReader,
  profileId: string,
): Promise<string | null> {
  const row = await prisma.profile.findUnique({
    where: { id: profileId },
    select: {
      country_code: true,
      business: { select: { country_code: true } },
    },
  });
  return normalizeCountry(row?.business?.country_code ?? row?.country_code);
}

/** True when a worker (or offer) in `country` falls inside `scope`. */
export function inCountryScope(
  scope: CountryScope,
  country: string | null | undefined,
): boolean {
  if (!scope) return true;
  const code = normalizeCountry(country);
  return code === null || scope.includes(code);
}

/** Why an unlock outside the business's country was refused. */
export const OTHER_COUNTRY_UNLOCK_MESSAGE =
  'Ce profil est dans un autre pays. Élargissez la recherche à ce pays pour le contacter.';

/**
 * `offerCountryWhere` for raw SQL over `job_offers` aliased `jo`, as an
 * `AND …` fragment (empty when there is no scope).
 */
export function offerCountrySql(scope: CountryScope): Prisma.Sql {
  if (!scope) return Prisma.empty;
  const codes = Prisma.join([...scope]);
  return Prisma.sql`AND (
    jo.is_remote
    OR jo.country_code IN (${codes})
    OR (jo.country_code IS NULL AND EXISTS (
      SELECT 1 FROM profiles scope_e
      WHERE scope_e.id = jo.employer_id
        AND (scope_e.country_code IN (${codes}) OR scope_e.country_code IS NULL)
    ))
  )`;
}
