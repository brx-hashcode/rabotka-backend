import type { OutputLanguage } from '../output-language';

/**
 * « Grille d'entretien » (ATS plan, item 6): the criteria the team rates every
 * candidate of an offer on, 1 to 5, and what each member gets to see. Others'
 * ratings stay hidden until you have rated every criterion yourself, so
 * nobody copies the first one in.
 */

export const MIN_RATING = 1;
export const MAX_RATING = 5;
export const MAX_CRITERIA = 8;
export const MIN_CRITERIA = 1;
export const CRITERION_LABEL_MAX = 120;
export const RATING_COMMENT_MAX = 500;
/** From the CV grid, at most this many; fewer than MIN_FROM_GRID and the defaults are used. */
const MAX_FROM_GRID = 6;
const MIN_FROM_GRID = 3;

const DEFAULT_CRITERIA: Record<OutputLanguage, string[]> = {
  fr: [
    'Compétences pour le poste',
    'Expérience',
    'Communication',
    'Motivation',
    'Esprit d’équipe',
  ],
  en: ['Job skills', 'Experience', 'Communication', 'Motivation', 'Teamwork'],
};

/**
 * The first criteria of an offer: what its CV grid weighs most, when it has
 * enough of them, else a few that fit any job, in the offer's language.
 */
export function initialCriteria(
  gridItems: unknown,
  language: OutputLanguage,
): string[] {
  const fits = (Array.isArray(gridItems) ? gridItems : [])
    .filter(
      (i): i is { kind: 'FIT'; label: string; importance?: number } =>
        !!i &&
        typeof i === 'object' &&
        (i as { kind?: unknown }).kind === 'FIT' &&
        typeof (i as { label?: unknown }).label === 'string',
    )
    .map((i, at) => ({
      label: cleanLabel(i.label),
      importance: i.importance ?? 0,
      at,
    }))
    .filter((i) => i.label.length > 0)
    // The heaviest first; the grid's own order between equals.
    .sort((a, b) => b.importance - a.importance || a.at - b.at);
  const labels = [...new Set(fits.map((i) => i.label))].slice(0, MAX_FROM_GRID);
  return labels.length >= MIN_FROM_GRID ? labels : DEFAULT_CRITERIA[language];
}

export function cleanLabel(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').slice(0, CRITERION_LABEL_MAX);
}

export type Rated = {
  memberId: string;
  criterionId: string;
  rating: number;
  comment: string | null;
  at: Date;
};

export type Rater = { id: string; name: string; role: string };

export type ScorecardView = {
  criteria: { id: string; label: string }[];
  mine: { criterionId: string; rating: number; comment: string | null }[];
  /** Members who rated at least one criterion, you included. */
  raters: number;
  /** You rated every criterion: the team's ratings are shown. */
  complete: boolean;
  /** Null until you are complete. */
  team: {
    /** Over every rating, one decimal; null when none. */
    average: number | null;
    criteria: { criterionId: string; average: number | null; count: number }[];
    members: {
      member: Rater;
      ratings: {
        criterionId: string;
        rating: number;
        comment: string | null;
      }[];
      at: string;
    }[];
  } | null;
};

const round1 = (n: number) => Math.round(n * 10) / 10;
const mean = (xs: number[]) =>
  xs.length ? round1(xs.reduce((s, x) => s + x, 0) / xs.length) : null;

/**
 * What `memberId` sees of a candidate's scorecard. Ratings on a criterion no
 * longer on the grid are left out.
 */
export function scorecardView(
  criteria: { id: string; label: string }[],
  ratings: Rated[],
  members: Map<string, Rater>,
  memberId: string,
): ScorecardView {
  const current = new Set(criteria.map((c) => c.id));
  const rows = ratings.filter((r) => current.has(r.criterionId));
  const mine = rows.filter((r) => r.memberId === memberId);
  const complete =
    criteria.length > 0 &&
    criteria.every((c) => mine.some((r) => r.criterionId === c.id));
  const byMember = new Map<string, Rated[]>();
  for (const r of rows) {
    byMember.set(r.memberId, [...(byMember.get(r.memberId) ?? []), r]);
  }
  const strip = (r: Rated) => ({
    criterionId: r.criterionId,
    rating: r.rating,
    comment: r.comment,
  });
  return {
    criteria,
    mine: mine.map(strip),
    raters: byMember.size,
    complete,
    team: complete
      ? {
          average: mean(rows.map((r) => r.rating)),
          criteria: criteria.map((c) => {
            const on = rows.filter((r) => r.criterionId === c.id);
            return {
              criterionId: c.id,
              average: mean(on.map((r) => r.rating)),
              count: on.length,
            };
          }),
          members: [...byMember]
            .filter(([id]) => members.has(id))
            .map(([id, rs]) => ({
              member: members.get(id)!,
              ratings: rs.map(strip),
              at: new Date(
                Math.max(...rs.map((r) => r.at.getTime())),
              ).toISOString(),
            }))
            // Yours first, then the latest.
            .sort(
              (a, b) =>
                Number(b.member.id === memberId) -
                  Number(a.member.id === memberId) || b.at.localeCompare(a.at),
            ),
        }
      : null,
  };
}

/**
 * The team's ratings as the AI interview report reads them: the average per
 * criterion and how many rated it. No names: the report is about the
 * candidate, not who said what.
 */
export function ratingsForReport(
  criteria: { id: string; label: string }[],
  ratings: { criterionId: string; rating: number }[],
): { label: string; average: number; count: number }[] {
  return criteria.flatMap((c) => {
    const on = ratings
      .filter((r) => r.criterionId === c.id)
      .map((r) => r.rating);
    const average = mean(on);
    return average === null
      ? []
      : [{ label: c.label, average, count: on.length }];
  });
}
