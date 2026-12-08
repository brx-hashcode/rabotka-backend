import { BadRequestException } from '@nestjs/common';
import { TestAttemptStatus } from '@prisma/client';

/**
 * « Test pratique » (ATS plan, item 11): an offer's questions with right
 * answers and points. The team sends it to the outside candidates it
 * chooses; each takes it from their status page, within an optional time
 * limit, and gets points out of 100 that join their Score Rabotka. Graded by
 * rules, never by a model; the right answers never reach the candidate.
 */

export const TEST_QUESTIONS_MAX = 20;
export const TEST_LABEL_MAX = 300;
export const TEST_OPTION_MAX = 120;
export const TEST_OPTIONS_MIN = 2;
export const TEST_OPTIONS_MAX = 6;
export const TEST_POINTS_MAX = 10;
export const TEST_TIME_LIMIT_MIN = 5;
export const TEST_TIME_LIMIT_MAX = 180;
/** An answer typed for a number question, as long as it can be. */
export const TEST_ANSWER_MAX = 40;
/** Late by a network hiccup, not by choice: a hand-in this close still counts. */
export const TEST_GRACE_MS = 60_000;
export const DEFAULT_TEST_ANSWER_DAYS = 7;

export type TestQuestion =
  | {
      kind: 'CHOICE';
      label: string;
      options: string[];
      /** The right options (indexes); any one of them is a right answer. */
      correct: number[];
      points: number;
    }
  | { kind: 'YES_NO'; label: string; correct: 'yes' | 'no'; points: number }
  | {
      kind: 'NUMBER';
      label: string;
      /** Right when the answer is between them (both included). */
      min: number;
      max: number;
      points: number;
    };

export type TestInput = {
  questions: unknown[];
  timeLimitMinutes?: number | null;
};

export type CleanTest = {
  questions: TestQuestion[];
  timeLimitMinutes: number | null;
};

const bad = (message: string) => new BadRequestException(message);

const text = (v: unknown, max: number, what: string): string => {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  if (!s) throw bad(`${what} est vide.`);
  if (s.length > max) throw bad(`${what} tient en ${max} caractères au plus.`);
  return s;
};

const points = (v: unknown, n: number): number => {
  const p = typeof v === 'number' ? v : Number(v);
  if (!Number.isInteger(p) || p < 1 || p > TEST_POINTS_MAX) {
    throw bad(
      `Question ${n} : des points entre 1 et ${TEST_POINTS_MAX}, sans virgule.`,
    );
  }
  return p;
};

const finite = (v: unknown): number | null => {
  const n =
    typeof v === 'number' ? v : typeof v === 'string' ? parseNumber(v) : NaN;
  return n !== null && Number.isFinite(n) ? n : null;
};

/** « 12,5 », « 1 200 », « 3. » → a number; anything else → null. */
export function parseNumber(raw: string): number | null {
  const s = raw.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  if (!/^-?\d+(\.\d+)?\.?$/.test(s)) return null;
  return Number(s.replace(/\.$/, ''));
}

/** One question as the recruiter wrote it, checked; `n` counts from 1. */
export function cleanQuestion(raw: unknown, n: number): TestQuestion {
  if (!raw || typeof raw !== 'object') throw bad(`Question ${n} : illisible.`);
  const q = raw as Record<string, unknown>;
  const label = text(q.label, TEST_LABEL_MAX, `La question ${n}`);
  switch (q.kind) {
    case 'CHOICE': {
      const options = Array.isArray(q.options)
        ? q.options.map((o, i) =>
            text(o, TEST_OPTION_MAX, `La réponse ${i + 1} de la question ${n}`),
          )
        : [];
      if (
        options.length < TEST_OPTIONS_MIN ||
        options.length > TEST_OPTIONS_MAX
      ) {
        throw bad(
          `Question ${n} : entre ${TEST_OPTIONS_MIN} et ${TEST_OPTIONS_MAX} réponses proposées.`,
        );
      }
      if (
        new Set(options.map((o) => o.toLowerCase())).size !== options.length
      ) {
        throw bad(`Question ${n} : deux réponses proposées sont identiques.`);
      }
      const correct = [
        ...new Set(
          (Array.isArray(q.correct) ? q.correct : []).filter(
            (i): i is number =>
              Number.isInteger(i) &&
              (i as number) >= 0 &&
              (i as number) < options.length,
          ),
        ),
      ].sort((a, b) => a - b);
      if (correct.length === 0) {
        throw bad(`Question ${n} : indiquez la bonne réponse.`);
      }
      if (correct.length === options.length) {
        throw bad(
          `Question ${n} : toutes les réponses ne peuvent pas être bonnes.`,
        );
      }
      return {
        kind: 'CHOICE',
        label,
        options,
        correct,
        points: points(q.points, n),
      };
    }
    case 'YES_NO': {
      if (q.correct !== 'yes' && q.correct !== 'no') {
        throw bad(`Question ${n} : indiquez la bonne réponse (oui ou non).`);
      }
      return {
        kind: 'YES_NO',
        label,
        correct: q.correct,
        points: points(q.points, n),
      };
    }
    case 'NUMBER': {
      const min = finite(q.min);
      const max = finite(q.max ?? q.min);
      if (min === null || max === null) {
        throw bad(`Question ${n} : indiquez le nombre attendu.`);
      }
      if (min > max) {
        throw bad(`Question ${n} : le minimum dépasse le maximum.`);
      }
      return { kind: 'NUMBER', label, min, max, points: points(q.points, n) };
    }
    default:
      throw bad(`Question ${n} : choix, oui/non ou nombre.`);
  }
}

/** A test as the recruiter saves it, checked. */
export function cleanTest(input: TestInput): CleanTest {
  const raw = Array.isArray(input.questions) ? input.questions : [];
  if (raw.length === 0) throw bad('Ajoutez au moins une question.');
  if (raw.length > TEST_QUESTIONS_MAX) {
    throw bad(`Un test compte ${TEST_QUESTIONS_MAX} questions au plus.`);
  }
  const questions = raw.map((q, i) => cleanQuestion(q, i + 1));
  const labels = questions.map((q) => q.label.toLowerCase());
  if (new Set(labels).size !== labels.length) {
    throw bad('Deux questions sont identiques.');
  }
  const limit = input.timeLimitMinutes ?? null;
  if (
    limit !== null &&
    (!Number.isInteger(limit) ||
      limit < TEST_TIME_LIMIT_MIN ||
      limit > TEST_TIME_LIMIT_MAX)
  ) {
    throw bad(
      `Une durée entre ${TEST_TIME_LIMIT_MIN} et ${TEST_TIME_LIMIT_MAX} minutes, ou aucune.`,
    );
  }
  return { questions, timeLimitMinutes: limit };
}

/** Stored questions read back; one that no longer reads is left out. */
export function readQuestions(raw: unknown): TestQuestion[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((q, i) => {
    try {
      return [cleanQuestion(q, i + 1)];
    } catch {
      return [];
    }
  });
}

/** What the candidate reads: the question, never its answer nor its points. */
export function candidateQuestions(questions: TestQuestion[]) {
  return questions.map((q) =>
    q.kind === 'CHOICE'
      ? { kind: q.kind, label: q.label, options: q.options }
      : { kind: q.kind, label: q.label },
  );
}

/** Answers as kept: one per question, null when skipped or unreadable. */
export function cleanTestAnswers(
  questions: TestQuestion[],
  answers: unknown[],
): (string | null)[] {
  return questions.map((q, i) => {
    const a = answers[i];
    if (typeof a !== 'string' || !a.trim()) return null;
    const v = a.trim().slice(0, TEST_ANSWER_MAX);
    if (q.kind === 'CHOICE') {
      const n = Number(v);
      return Number.isInteger(n) && n >= 0 && n < q.options.length
        ? String(n)
        : null;
    }
    if (q.kind === 'YES_NO') return v === 'yes' || v === 'no' ? v : null;
    return v;
  });
}

export function readTestAnswers(raw: unknown): (string | null)[] {
  return Array.isArray(raw)
    ? raw.map((a) => (typeof a === 'string' && a ? a : null))
    : [];
}

function isRight(q: TestQuestion, answer: string | null): boolean {
  if (answer === null) return false;
  if (q.kind === 'CHOICE') return q.correct.includes(Number(answer));
  if (q.kind === 'YES_NO') return answer === q.correct;
  const n = parseNumber(answer);
  return n !== null && n >= q.min && n <= q.max;
}

/** Points for each question, and the total out of 100. */
export function gradeTest(
  questions: TestQuestion[],
  answers: (string | null)[],
) {
  const rows = questions.map((q, i) => {
    const answer = answers[i] ?? null;
    const right = isRight(q, answer);
    return { answer, right, points: right ? q.points : 0, max: q.points };
  });
  const points = rows.reduce((sum, r) => sum + r.points, 0);
  const maxPoints = rows.reduce((sum, r) => sum + r.max, 0);
  return {
    rows,
    points,
    maxPoints,
    score: maxPoints > 0 ? Math.round((100 * points) / maxPoints) : 0,
  };
}

/** A STARTED one past its time (and the grace) reads as handed in. */
export function timeIsUp(
  a: { deadline_at: Date | null; expires_at: Date },
  now = new Date(),
): boolean {
  const end = a.deadline_at ?? a.expires_at;
  return now.getTime() > end.getTime() + TEST_GRACE_MS;
}

/**
 * The deadline once started: the time limit from now, never past the date
 * to finish by; no limit: that date.
 */
export function deadlineFrom(
  startedAt: Date,
  limitMinutes: number | null,
  expiresAt: Date,
): Date | null {
  if (limitMinutes === null) return null;
  const end = new Date(startedAt.getTime() + limitMinutes * 60_000);
  return end < expiresAt ? end : expiresAt;
}

/** The card's badge: where it stands, and the points once handed in. */
export function testBadge(
  a:
    | { status: TestAttemptStatus; score: number | null; expires_at: Date }
    | null
    | undefined,
  now = new Date(),
) {
  if (!a) return null;
  const status =
    a.status === TestAttemptStatus.SENT && a.expires_at <= now
      ? TestAttemptStatus.EXPIRED
      : a.status;
  return {
    status,
    score: status === TestAttemptStatus.SUBMITTED ? a.score : null,
  };
}

/**
 * Where the card's score comes from. CV_TEST: the CV analysis mixed with the
 * test; CV: the analysis alone; RULES: answers and test, no analysis yet;
 * ANSWERS: the answers alone.
 */
export type CardScoreKind = 'CV_TEST' | 'CV' | 'RULES' | 'ANSWERS';

/**
 * The one score a careers-page candidate's card shows and the offer ranks
 * by. Once both are in, the CV analysis and the test, the test counting for
 * `cvWeight` % (business.test_cv_weight; 0: the analysis alone).
 */
export function cardScore(
  marks: {
    cvScore: number | null;
    testScore: number | null;
    rulesScore: number | null;
  },
  cvWeight: number,
): { score: number | null; kind: CardScoreKind | null } {
  const { cvScore, testScore, rulesScore } = marks;
  if (cvScore !== null) {
    if (testScore === null || cvWeight <= 0)
      return { score: cvScore, kind: 'CV' };
    const w = Math.min(cvWeight, 100) / 100;
    return {
      score: Math.round(cvScore * (1 - w) + testScore * w),
      kind: 'CV_TEST',
    };
  }
  if (rulesScore === null) return { score: null, kind: null };
  return { score: rulesScore, kind: testScore !== null ? 'RULES' : 'ANSWERS' };
}
