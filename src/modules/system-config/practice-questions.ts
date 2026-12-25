/**
 * How many questions one « S'entraîner à l'entretien » session asks, 3 to 10:
 * `business.practice_questions` for a free session (5 by default),
 * `business.practice_questions_paid` for one paid for (8 by default). Read
 * when a session starts; a session keeps the count it started with.
 */
export const PRACTICE_QUESTIONS_KEY = 'business.practice_questions';
export const PRACTICE_QUESTIONS_DEFAULT = 5;
export const PRACTICE_QUESTIONS_PAID_KEY = 'business.practice_questions_paid';
export const PRACTICE_QUESTIONS_PAID_DEFAULT = 8;
export const PRACTICE_QUESTIONS_MIN = 3;
export const PRACTICE_QUESTIONS_MAX = 10;

/** The stored value as a count; anything unreadable or out of range: null. */
export function parsePracticeQuestions(raw: string): number | null {
  if (!/^\s*\d+\s*$/.test(raw)) return null;
  const n = Number(raw.trim());
  return n >= PRACTICE_QUESTIONS_MIN && n <= PRACTICE_QUESTIONS_MAX ? n : null;
}
