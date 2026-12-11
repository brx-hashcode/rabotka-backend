import { BadRequestException } from '@nestjs/common';
import { headerKey } from './spreadsheet-reader';

/**
 * What one kind of import takes from a file: its fields, each found under
 * one of the headers a business may have written (French or English), or
 * picked by hand. The app names them (`imports.json`); the template's
 * header is `header`.
 */
export type ImportField<K extends string = string> = {
  key: K;
  /** The column's name in the template. */
  header: string;
  /** Headers it is found under, besides `header`. */
  synonyms: string[];
  /** What the template's example row holds. */
  example: string;
};

/** Field → the column (0-based) it is read from; null when none. */
export type Mapping<K extends string = string> = Record<K, number | null>;

/** Why a row is not imported, for the app to say (`imports.json` issue.*). */
export type Issue = { code: string; field?: string };

export type RowStatus = 'ok' | 'duplicate' | 'error';

/** The columns this file names, each given to the field it matches first. */
export function suggestMapping<K extends string>(
  headers: string[],
  fields: readonly ImportField<K>[],
): Mapping<K> {
  const keys = headers.map(headerKey);
  const used = new Set<number>();
  const mapping = {} as Mapping<K>;
  for (const field of fields) {
    const names = [field.header, ...field.synonyms].map(headerKey);
    const at = keys.findIndex((k, i) => !used.has(i) && names.includes(k));
    mapping[field.key] = at >= 0 ? at : null;
    if (at >= 0) used.add(at);
  }
  return mapping;
}

/**
 * The mapping the app sent (JSON, in a multipart field), checked against
 * the file; the suggestion when none was sent. A column given twice is read
 * for the first field only.
 */
export function mappingFrom<K extends string>(
  raw: string | undefined,
  headers: string[],
  fields: readonly ImportField<K>[],
): Mapping<K> {
  if (!raw) return suggestMapping(headers, fields);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BadRequestException('Correspondance des colonnes illisible.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BadRequestException('Correspondance des colonnes illisible.');
  }
  const given = parsed as Record<string, unknown>;
  const used = new Set<number>();
  const mapping = {} as Mapping<K>;
  for (const field of fields) {
    const v = given[field.key];
    const ok =
      typeof v === 'number' &&
      Number.isInteger(v) &&
      v >= 0 &&
      v < headers.length &&
      !used.has(v);
    mapping[field.key] = ok ? v : null;
    if (ok) used.add(v);
  }
  return mapping;
}

/** The columns no field reads: kept as they are, when the import keeps them. */
export function unmappedColumns(
  headers: string[],
  mapping: Record<string, number | null>,
): number[] {
  const used = new Set(Object.values(mapping).filter((v) => v !== null));
  return headers.map((_, i) => i).filter((i) => !used.has(i));
}

/** The synonyms of every field: they find the header below a title line. */
export function allSynonyms(fields: readonly ImportField[]): string[] {
  return fields.flatMap((f) => [f.header, ...f.synonyms]);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Lower-cased and checked; null when empty, an Issue when not an address. */
export function parseEmail(text: string): string | null | Issue {
  const e = text
    .trim()
    .toLowerCase()
    .replace(/^mailto:/, '');
  if (!e) return null;
  return EMAIL.test(e) && e.length <= 254
    ? e
    : { code: 'invalidEmail', field: 'email' };
}

/**
 * Kept as written (a CV's number is read the same way): at least 8 digits,
 * else an Issue. Excel may have turned « 06 123 45 67 » into 61234567 or
 * 6.1234567E7: the digits are what matter, and what duplicates are found by.
 */
export function parsePhone(text: string): string | null | Issue {
  let p = text.trim();
  if (!p) return null;
  if (/^\d+(\.\d+)?E\+?\d+$/i.test(p)) p = Number(p).toFixed(0);
  const digits = p.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15 || p.length > 40) {
    return { code: 'invalidPhone', field: 'phone' };
  }
  return p;
}

export function isIssue(v: unknown): v is Issue {
  return !!v && typeof v === 'object' && 'code' in v;
}
