import { createHash } from 'node:crypto';
import { PASSAGE_MAX } from '../business/candidate-search/candidate-search';
import { NO_COUNTRY, WORKERS_SEARCH_VERSION } from './worker-search.config';

/**
 * Pure parts of « Trouver des profils » on Typesense: what a worker is found
 * by, the text their vector is made from, and how keyword and meaning hits
 * make one list.
 */

/** A CV is searched by its head: enough for titles and skills, not a book. */
export const CV_DOC_MAX = 5_000;
/** Portfolio texts, together. */
const PORTFOLIO_MAX = 2_000;

export type WorkerSource = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  description: string | null;
  country_code: string | null;
  verification_status: string;
  reliability_score: number | null;
  trades: string[];
  missions: string[];
  portfolio: (string | null)[];
  cv: string | null;
};

export type WorkerDocument = {
  id: string;
  name: string;
  trades: string[];
  missions: string[];
  description: string;
  cv: string;
  portfolio: string;
  country_code: string;
  verified: number;
  reliability_score: number;
};

const clean = (v: string | null | undefined): string =>
  (v ?? '').replace(/\s+/g, ' ').trim();

const clip = (v: string, max: number): string =>
  v.length > max ? v.slice(0, max).replace(/\s+\S*$/, '') : v;

const uniq = (values: string[]): string[] => [
  ...new Set(values.map(clean).filter(Boolean)),
];

/** The Typesense document of a worker. Never a contact: the CV text has none. */
export function workerDocument(w: WorkerSource): WorkerDocument {
  return {
    id: w.id,
    name: clean(`${w.first_name ?? ''} ${w.last_name ?? ''}`),
    trades: uniq(w.trades),
    missions: uniq(w.missions),
    description: clean(w.description),
    cv: clip(clean(w.cv), CV_DOC_MAX),
    portfolio: clip(
      uniq(w.portfolio.map((p) => p ?? '')).join(' · '),
      PORTFOLIO_MAX,
    ),
    country_code: clean(w.country_code).toUpperCase() || NO_COUNTRY,
    verified: w.verification_status === 'VERIFIED' ? 1 : 0,
    reliability_score: Math.round(w.reliability_score ?? 100),
  };
}

/**
 * What a worker's vector is made from: what they do, in their words, then
 * where it shows (missions, portfolio, CV). Never a name. Null: nothing to
 * embed. Capped like « Mes profils »: the embedder reads ~256 tokens.
 */
export function workerPassage(doc: WorkerDocument): string | null {
  const parts: string[] = [];
  if (doc.trades.length) parts.push(doc.trades.join(', '));
  if (doc.description) parts.push(doc.description);
  if (doc.missions.length) parts.push(`Missions : ${doc.missions.join(', ')}`);
  if (doc.portfolio) parts.push(doc.portfolio);
  if (doc.cv) parts.push(doc.cv);
  if (parts.length === 0) return null;
  const text = parts.join('. ');
  return text.length > PASSAGE_MAX
    ? `${text.slice(0, PASSAGE_MAX - 1).replace(/\s+\S*$/, '')}…`
    : text;
}

/**
 * The fingerprint stored on the profile: a worker is written again only when
 * it changes. `withVectors` is part of it, so the documents written while the
 * embedder was away get their vector once it is back.
 */
export function workerHash(doc: WorkerDocument, withVectors: boolean): string {
  const h = createHash('sha256')
    .update(JSON.stringify([WORKERS_SEARCH_VERSION, doc]))
    .digest('hex')
    .slice(0, 32);
  return `${withVectors ? 'e5' : 'kw'}:${h}`;
}

/**
 * e5 puts every profile between ~0.80 and ~0.90 of any query, so no fixed
 * distance says « close ». What does is how far the best stands out from the
 * scope's others (same rule as « Mes profils », `closeHits`): when nothing
 * does, meaning only adds noise and the search stays by words.
 *
 * Measured on CVs (2026-12-08); worker passages are shorter, so these are
 * logged at every search (`best`, `median`) to recalibrate on real queries.
 */
export const MEANING_STANDOUT = 0.028;
/** Then the profiles this close to the best one. */
export const MEANING_SPREAD = 0.01;
/** Fewer profiles than this in scope and there is no median to stand out from. */
export const MEANING_MIN_POOL = 8;

/**
 * The largest cosine distance (Typesense: 0 identical … 2 opposite) a
 * meaning-only hit may have, or null when meaning should not be used.
 */
export function meaningCut(distances: number[]): {
  maxDistance: number | null;
  best: number | null;
  median: number | null;
} {
  if (distances.length < MEANING_MIN_POOL) {
    return { maxDistance: null, best: null, median: null };
  }
  const sims = distances.map((d) => 1 - d).sort((a, b) => b - a);
  const best = sims[0];
  const mid = sims.length / 2;
  const median =
    sims.length % 2 ? sims[Math.floor(mid)] : (sims[mid - 1] + sims[mid]) / 2;
  if (best - median < MEANING_STANDOUT)
    return { maxDistance: null, best, median };
  return { maxDistance: 1 - (best - MEANING_SPREAD), best, median };
}

export type Match = 'exact' | 'close';

/** Every word found first (in Typesense's order), then the close ones; each id once. */
export function mergeTiers(
  exact: string[],
  close: string[],
): { id: string; match: Match }[] {
  const seen = new Set<string>();
  const out: { id: string; match: Match }[] = [];
  for (const id of exact) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, match: 'exact' });
  }
  for (const id of close) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, match: 'close' });
  }
  return out;
}

/** A Typesense `filter_by` for a country scope; null scope = every country. */
export function countryFilter(
  scope: readonly string[] | null,
  invert = false,
): string | null {
  if (!scope) return null;
  const codes = [...scope.map((c) => c.toUpperCase()), NO_COUNTRY];
  return `country_code:${invert ? '!=' : '='}[${codes.join(',')}]`;
}
