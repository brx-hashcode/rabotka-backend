import { clip, posterContent } from './poster';

/** Days an offer counts as « Nouveau » after it is published. */
export const NEW_FOR_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;

/**
 * A few lines that say what an offer is, for a card that links to it: its
 * first paragraph past the company's presentation, else its first points.
 * Plain text; null when the description has nothing to show.
 */
export function offerSummary(
  description: string | null | undefined,
  max = 180,
): string | null {
  const { intro, points } = posterContent(description, {
    intro: max,
    points: 3,
  });
  if (intro) return intro;
  return points.length ? clip(points.join(' · '), max) : null;
}

/** Published within the last {@link NEW_FOR_DAYS} days. */
export function isNewOffer(publishedAt: Date, now: Date): boolean {
  return now.getTime() - publishedAt.getTime() < NEW_FOR_DAYS * DAY;
}

/**
 * Days left before applications close, rounded up: 1 while less than a day
 * remains, 0 once past. Null when the offer has no closing date.
 */
export function closesInDays(closesAt: Date | null, now: Date): number | null {
  if (!closesAt) return null;
  return Math.max(0, Math.ceil((closesAt.getTime() - now.getTime()) / DAY));
}
