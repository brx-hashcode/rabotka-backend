import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  countryRequestFromQuery,
  inCountryScope,
  isOtherCountry,
  offerCountrySql,
  offerCountryWhere,
  parseCountriesQuery,
  profileCountryWhere,
  qdrantCountryClause,
  resolveCountryScope,
  viewerCountry,
  withAnd,
} from '../country-scope';

/**
 * The one rule every list follows: the viewer's own country by default,
 * other countries only when asked for explicitly.
 */
describe('resolveCountryScope()', () => {
  it("scopes to the viewer's own country by default", () => {
    expect(resolveCountryScope('CG')).toEqual(['CG']);
    expect(resolveCountryScope(' cg ')).toEqual(['CG']);
  });

  it('takes the countries asked for, the viewer’s own or not', () => {
    expect(resolveCountryScope('CG', { countries: ['CM', 'GA'] })).toEqual([
      'CM',
      'GA',
    ]);
  });

  it('opens every country only when asked to', () => {
    expect(resolveCountryScope('CG', { allCountries: true })).toBeNull();
    expect(resolveCountryScope('CG', { allCountries: false })).toEqual(['CG']);
  });

  it('does not scope a viewer with no country', () => {
    expect(resolveCountryScope(null)).toBeNull();
    expect(resolveCountryScope('')).toBeNull();
  });

  it('never confuses Congo-Brazzaville and the DRC', () => {
    expect(inCountryScope(resolveCountryScope('CG'), 'CD')).toBe(false);
    expect(inCountryScope(resolveCountryScope('CD'), 'CG')).toBe(false);
  });
});

describe('parseCountriesQuery() / countryRequestFromQuery()', () => {
  it('reads a comma list, upper-cased and deduplicated', () => {
    expect(parseCountriesQuery('cm, GA,cm')).toEqual(['CM', 'GA']);
    expect(parseCountriesQuery(['CM', 'ga'])).toEqual(['CM', 'GA']);
  });

  it('reads nothing as no request', () => {
    expect(parseCountriesQuery(undefined)).toBeUndefined();
    expect(parseCountriesQuery(' , ')).toBeUndefined();
  });

  it.each(['Congo', 'COG', 'C', '12'])('refuses « %s »', (raw) => {
    expect(() => parseCountriesQuery(raw)).toThrow(BadRequestException);
  });

  it('reads allCountries as a boolean flag, false otherwise', () => {
    expect(countryRequestFromQuery({ allCountries: 'true' })).toEqual({
      countries: undefined,
      allCountries: true,
    });
    expect(
      countryRequestFromQuery({ allCountries: 'false' }).allCountries,
    ).toBe(false);
    expect(countryRequestFromQuery({}).allCountries).toBe(false);
  });
});

describe('profileCountryWhere()', () => {
  it('keeps workers of the scope, and those with no country', () => {
    expect(profileCountryWhere(['CG'])).toEqual({
      OR: [{ country_code: { in: ['CG'] } }, { country_code: null }],
    });
  });

  it('adds nothing without a scope', () => {
    expect(profileCountryWhere(null)).toEqual({});
  });
});

describe('offerCountryWhere()', () => {
  it("keeps offers of the scope, by their own country or else their employer's, remote ones anywhere", () => {
    expect(offerCountryWhere(['CG'])).toEqual({
      OR: [
        { is_remote: true },
        { country_code: { in: ['CG'] } },
        { country_code: null, employer: { country_code: { in: ['CG'] } } },
        { country_code: null, employer: { country_code: null } },
      ],
    });
  });

  it('adds nothing without a scope', () => {
    expect(offerCountryWhere(null)).toEqual({});
  });
});

describe('qdrantCountryClause()', () => {
  it('matches the scope and points with no country (``)', () => {
    expect(qdrantCountryClause(['CG'])).toEqual([
      { key: 'countryCode', match: { any: ['CG', ''] } },
    ]);
  });

  it('is empty without a scope', () => {
    expect(qdrantCountryClause(null)).toEqual([]);
  });
});

describe('offerCountrySql()', () => {
  it('is empty without a scope', () => {
    expect(offerCountrySql(null)).toBe(Prisma.empty);
  });

  it('binds the codes as parameters, never inline', () => {
    const sql = offerCountrySql(['CG', 'CD']);
    expect(sql.values).toEqual(['CG', 'CD', 'CG', 'CD']);
    expect(sql.sql).toContain('jo.is_remote');
    expect(sql.sql).not.toContain("'CG'");
  });
});

describe('inCountryScope() / isOtherCountry()', () => {
  it('lets in a worker of the scope, or with no country', () => {
    expect(inCountryScope(['CG'], 'CG')).toBe(true);
    expect(inCountryScope(['CG'], 'cg')).toBe(true);
    expect(inCountryScope(['CG'], null)).toBe(true);
    expect(inCountryScope(['CG'], 'CM')).toBe(false);
    expect(inCountryScope(null, 'CM')).toBe(true);
  });

  it('calls a country "other" only when both are known', () => {
    expect(isOtherCountry('CG', 'CM')).toBe(true);
    expect(isOtherCountry('CG', 'cg')).toBe(false);
    expect(isOtherCountry(null, 'CM')).toBe(false);
  });
});

describe('viewerCountry()', () => {
  const prismaWith = (row: unknown) =>
    ({ profile: { findUnique: jest.fn().mockResolvedValue(row) } }) as never;

  it("is the business's country when the profile is one", async () => {
    expect(
      await viewerCountry(
        prismaWith({ country_code: 'CG', business: { country_code: 'GA' } }),
        'p-1',
      ),
    ).toBe('GA');
  });

  it("is the profile's own otherwise", async () => {
    expect(
      await viewerCountry(
        prismaWith({ country_code: 'cm', business: null }),
        'p-1',
      ),
    ).toBe('CM');
    expect(await viewerCountry(prismaWith(null), 'p-1')).toBeNull();
  });
});

describe('withAnd()', () => {
  it('appends to an existing AND without replacing it', () => {
    expect(withAnd({ AND: [{ a: 1 }] }, { b: 2 })).toEqual({
      AND: [{ a: 1 }, { b: 2 }],
    });
    expect(withAnd({ AND: { a: 1 } }, { b: 2 })).toEqual({
      AND: [{ a: 1 }, { b: 2 }],
    });
  });

  it('leaves the where alone for an empty clause', () => {
    const where = { x: 1 };
    expect(withAnd(where, {})).toBe(where);
  });
});
