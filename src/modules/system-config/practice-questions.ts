/**
 * How many questions one « S'entraîner à l'entretien » session asks:
 * `business.practice_questions`, 3 to 10, 5 by default. Read when a session
 * starts; a session keeps the count it started with.
 */
export const PRACTICE_QUESTIONS_KEY = 'business.practice_questions';
export const PRACTICE_QUESTIONS_DEFAULT = 5;
export const PRACTICE_QUESTIONS_MIN = 3;
export const PRACTICE_QUESTIONS_MAX = 10;

/** The stored value as a count; anything unreadable or out of range: null. */
export function parsePracticeQuestions(raw: string): number | null {
  if (!/^\s*\d+\s*$/.test(raw)) return null;
  const n = Number(raw.trim());
  return n >= PRACTICE_QUESTIONS_MIN && n <= PRACTICE_QUESTIONS_MAX ? n : null;
}
