/**
 * Pure parts of « Mes profils » search: the text a CV is embedded from, and
 * how its semantic hits and the keyword matches make one ranking.
 */

/**
 * The embedder reads ~256 tokens; French runs ~2.5 characters a token at
 * worst. Past this the vector is silently computed from a clipped text.
 */
export const PASSAGE_MAX = 600;

type Experience = { title?: unknown; employer?: unknown };
type CandidateJson = {
  currentTitle?: unknown;
  city?: unknown;
  yearsExperience?: unknown;
  experiences?: unknown;
};

const str = (v: unknown): string =>
  typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';

/**
 * What a CV is searched by: who the person is as work goes — title, city,
 * years, the roles they held. Never a name or a contact: those are found by
 * keyword. Never the analysis's summary either: it judges the CV against one
 * offer and often names what the person is not (« aucune expérience de
 * conduite »), so a developer came up first for « chauffeur ». Null: nothing
 * to embed.
 */
export function candidatePassage(candidate: unknown): string | null {
  const c = (
    candidate && typeof candidate === 'object' ? candidate : {}
  ) as CandidateJson;
  const parts: string[] = [];
  const title = str(c.currentTitle);
  if (title) parts.push(title);
  const city = str(c.city);
  if (city) parts.push(city);
  if (typeof c.yearsExperience === 'number' && c.yearsExperience > 0) {
    parts.push(`${Math.round(c.yearsExperience)} ans d'expérience`);
  }
  const roles = (Array.isArray(c.experiences) ? c.experiences : [])
    .map((e: Experience) => {
      const role = str(e?.title);
      const where = str(e?.employer);
      return role ? (where ? `${role} (${where})` : role) : '';
    })
    .filter(Boolean)
    .slice(0, 6);
  if (roles.length) parts.push(`Parcours : ${roles.join(', ')}`);
  if (parts.length === 0) return null;
  const text = parts.join('. ');
  return text.length > PASSAGE_MAX
    ? `${text.slice(0, PASSAGE_MAX - 1).replace(/\s+\S*$/, '')}…`
    : text;
}

/**
 * e5 packs every CV between ~0.80 and ~0.90 for any query, so no fixed score
 * says « relevant ». What does is how far the best CV stands out from the
 * business's others. Measured on a 34-CV pool (2026-12-08): a query something
 * answers stood 0.033–0.047 above the median (« développeur web », « juriste »,
 * « enseignant »), one nothing answers 0.012–0.019 (« infirmière »,
 * « gestionnaire de stock »).
 */
export const SEMANTIC_STANDOUT = 0.028;
/** Then the hits this close to the best one. */
export const SEMANTIC_SPREAD = 0.01;
/** Fewer CVs than this and there is no median to stand out from. */
export const SEMANTIC_MIN_POOL = 8;

/**
 * The hits worth showing, or none: when nothing stands out, meaning adds
 * nothing but noise and the search stays by keyword. `hits` is everything
 * Qdrant returned for the business (best 100); in a larger pool its median is
 * higher, so the cut only gets stricter.
 */
export function closeHits<T extends { score: number }>(hits: T[]): T[] {
  if (hits.length < SEMANTIC_MIN_POOL) return [];
  const scores = hits.map((h) => h.score).sort((a, b) => b - a);
  const best = scores[0];
  const mid = scores.length / 2;
  const median =
    scores.length % 2
      ? scores[Math.floor(mid)]
      : (scores[mid - 1] + scores[mid]) / 2;
  if (best - median < SEMANTIC_STANDOUT) return [];
  return hits.filter((h) => h.score >= best - SEMANTIC_SPREAD);
}

const RRF_K = 60;

/**
 * One ranking from the words (rows in their keyword order: every word found,
 * newest first) and the meaning (semantic hits, best first), by reciprocal
 * rank fusion: found by both comes first, then by either. `key` ties a row
 * to its CV's point; a row without one is ranked by its words alone.
 */
export function rankHybrid(
  rows: { id: string; key: string | null; keyword: boolean }[],
  semantic: { key: string; score: number }[],
): string[] {
  const semRank = new Map(
    [...semantic]
      .sort((a, b) => b.score - a.score)
      .map((h, i) => [h.key, i] as const),
  );
  let kw = 0;
  const scored = rows.map((r, order) => {
    const k = r.keyword ? 1 / (RRF_K + kw++) : 0;
    const rank = r.key !== null ? semRank.get(r.key) : undefined;
    const s = rank !== undefined ? 1 / (RRF_K + rank) : 0;
    return { id: r.id, score: k + s, order };
  });
  return scored
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map((r) => r.id);
}
