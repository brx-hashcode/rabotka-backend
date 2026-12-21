import { EmploymentType, Prisma } from '@prisma/client';

/**
 * www.rabotka.work's public job board (« Offres d'emploi »): the open offers
 * of every verified business that lets its offers be distributed, the same
 * set as the aggregators' feed. Anyone applies with no account, through the
 * careers endpoints. The query's pure parts live here.
 */

export const JOB_BOARD_PAGE = 20;
export const JOB_BOARD_MAX_PAGE = 50;

export type JobBoardFilters = {
  /** Words of the title. */
  q?: string;
  city?: string;
  /** A trade's slug. */
  category?: string;
  contract?: EmploymentType;
};

/** What the visitor's filters add to the open-offers condition. */
export function jobBoardWhere(f: JobBoardFilters): Prisma.JobOfferWhereInput[] {
  const and: Prisma.JobOfferWhereInput[] = [];
  const q = f.q?.trim();
  if (q) and.push({ title: { contains: q, mode: 'insensitive' } });
  const city = f.city?.trim();
  if (city) and.push({ city: { equals: city, mode: 'insensitive' } });
  if (f.category) and.push({ category: { slug: f.category } });
  if (f.contract) and.push({ employment_type: f.contract });
  return and;
}

/** A page's size: the default when absent, never more than the maximum. */
export function jobBoardPageSize(limit?: number): number {
  if (!limit || !Number.isFinite(limit) || limit < 1) return JOB_BOARD_PAGE;
  return Math.min(Math.floor(limit), JOB_BOARD_MAX_PAGE);
}

/**
 * The rows fetched (one more than the page) cut to the page, and where the
 * next page starts: the last row shown, or null at the end.
 */
export function jobBoardPage<T extends { id: string }>(
  rows: T[],
  size: number,
): { items: T[]; nextCursor: string | null } {
  if (rows.length <= size) return { items: rows, nextCursor: null };
  const items = rows.slice(0, size);
  return { items, nextCursor: items[items.length - 1].id };
}

/** Distinct values with how many open offers carry each, most first. */
export function jobBoardFacet<K>(
  groups: { key: K | null; count: number }[],
): { value: K; count: number }[] {
  return groups
    .filter(
      (g): g is { key: K; count: number } => g.key !== null && g.key !== '',
    )
    .map((g) => ({ value: g.key, count: g.count }))
    .sort((a, b) => b.count - a.count);
}
