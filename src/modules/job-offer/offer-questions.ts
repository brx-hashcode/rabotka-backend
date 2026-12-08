import { BadRequestException } from '@nestjs/common';
import { OfferQuestionKind, Prisma } from '@prisma/client';
import { detectContacts } from '../profile-chat/moderation/detect';

/**
 * « Questions aux candidats »: a few questions an offer asks when a candidate
 * applies, some of them « éliminatoires ». Pure rules, shared by the offer
 * (what a business may ask) and the application (what a candidate answered).
 */

export const MAX_QUESTIONS = 5;
export const LABEL_MAX = 140;
export const OPTION_MAX = 60;
export const ANSWER_MAX = 300;
export const LONG_ANSWER_MAX = 3000;
export const YES = 'yes';
export const NO = 'no';
/** The most points one answer can be worth. */
export const MAX_POINTS = 10;
/** Steps a NUMBER or DATE question can be scored on. */
export const MAX_STEPS = 4;

/**
 * Points each answer is worth, set by the business (0–10), never shown to the
 * candidate. They make the answers score: what the answers got out of the
 * most they could, out of 100 — no model, the same answers always score alike.
 */
export type QuestionScoring =
  /** CHOICE: one per option, in order. */
  | { points: number[] }
  /** YES_NO. */
  | { yes: number; no: number }
  /** NUMBER: the best step whose minimum the answer reaches. */
  | { steps: { min: number; points: number }[] }
  /** DATE: the best step whose date the answer is on or before. */
  | { steps: { until: string; points: number }[] };

export type QuestionInput = {
  kind: OfferQuestionKind;
  label: string;
  options?: string[];
  required?: boolean;
  knockout?: boolean;
  accepted?: string[];
  scoring?: unknown;
};

export type QuestionRow = {
  kind: OfferQuestionKind;
  label: string;
  options: string[];
  required: boolean;
  knockout: boolean;
  accepted: string[];
  /** Prisma.DbNull when the question is not scored. */
  scoring: QuestionScoring | typeof Prisma.DbNull;
  position: number;
};

/** A question as read back: `scoring` is whatever JSON the column holds. */
type StoredQuestion = Omit<QuestionRow, 'scoring'> & {
  id: string;
  scoring?: Prisma.JsonValue | QuestionScoring | null;
};

const bad = (message: string) => new BadRequestException(message);

/** The business's questions, cleaned and checked, ready to store. */
export function normalizeQuestions(input: QuestionInput[]): QuestionRow[] {
  if (input.length > MAX_QUESTIONS) {
    throw bad(`${MAX_QUESTIONS} questions au plus par offre.`);
  }
  return input.map((q, position) => {
    const label = q.label?.trim().replace(/\s+/g, ' ') ?? '';
    if (label.length < 3 || label.length > LABEL_MAX) {
      throw bad(`Chaque question fait entre 3 et ${LABEL_MAX} caractères.`);
    }
    if (detectContacts(label).length > 0) {
      throw bad('Une question ne peut pas contenir de coordonnées.');
    }
    const knockout = !!q.knockout;
    let options: string[] = [];
    let accepted: string[] = [];

    if (q.kind === OfferQuestionKind.CHOICE) {
      options = [
        ...new Set((q.options ?? []).map((o) => o.trim()).filter(Boolean)),
      ];
      if (options.length < 2 || options.length > 6) {
        throw bad(`« ${label} » : proposez de 2 à 6 réponses.`);
      }
      if (options.some((o) => o.length > OPTION_MAX)) {
        throw bad(
          `Une réponse proposée fait ${OPTION_MAX} caractères au plus.`,
        );
      }
      if (knockout) {
        accepted = [...new Set(q.accepted ?? [])].filter((a) =>
          options.includes(a),
        );
        if (accepted.length === 0 || accepted.length === options.length) {
          throw bad(
            `« ${label} » : choisissez les réponses acceptées, sans les prendre toutes.`,
          );
        }
      }
    } else if (q.kind === OfferQuestionKind.YES_NO) {
      if (knockout) {
        const want = q.accepted?.[0];
        if (want !== YES && want !== NO) {
          throw bad(
            `« ${label} » : indiquez la réponse attendue (oui ou non).`,
          );
        }
        accepted = [want];
      }
    } else if (q.kind === OfferQuestionKind.NUMBER) {
      if (knockout) {
        const min = q.accepted?.[0]?.trim() ?? '';
        if (parseNumber(min) === null) {
          throw bad(`« ${label} » : indiquez le minimum accepté.`);
        }
        accepted = [String(parseNumber(min))];
      }
    } else if (q.kind === OfferQuestionKind.DATE) {
      if (knockout) {
        const latest = q.accepted?.[0] ?? '';
        if (!isDay(latest)) {
          throw bad(`« ${label} » : indiquez la date limite acceptée.`);
        }
        accepted = [latest];
      }
    } else if (knockout) {
      throw bad('Une réponse libre ne peut pas être éliminatoire.');
    }

    const scoring = normalizeScoring(q.kind, label, options, q.scoring);
    return {
      kind: q.kind,
      label,
      options,
      // An « éliminatoire » question is always asked.
      required: knockout ? true : q.required !== false,
      knockout,
      accepted,
      scoring: scoring ?? Prisma.DbNull,
      position,
    };
  });
}

/** What a candidate sees: never which answers are accepted. */
export function candidateQuestion(q: StoredQuestion) {
  return {
    id: q.id,
    kind: q.kind,
    label: q.label,
    options: q.options,
    required: q.required,
  };
}

/** What the business sees, to edit its offer. */
export function ownerQuestion(q: StoredQuestion) {
  return {
    ...candidateQuestion(q),
    knockout: q.knockout,
    accepted: q.accepted,
    scoring: readScoring(q),
  };
}

/**
 * An owner's question (findById) as anyone else reads it: what to answer,
 * never which answers pass or what each is worth — a candidate could tune
 * theirs.
 */
export function readerQuestion(q: ReturnType<typeof ownerQuestion>) {
  const { knockout: _k, accepted: _a, scoring: _s, ...rest } = q;
  return rest;
}

const isPoints = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= MAX_POINTS;

/**
 * The points a business set on a question, checked; null when it set none
 * (or only zeros: a question worth nothing is not scored).
 */
function normalizeScoring(
  kind: OfferQuestionKind,
  label: string,
  options: string[],
  raw: unknown,
): QuestionScoring | null {
  if (raw === undefined || raw === null) return null;
  const wrong = () =>
    bad(`« ${label} » : les points vont de 0 à ${MAX_POINTS} par réponse.`);
  if (typeof raw !== 'object') throw wrong();
  const r = raw as Record<string, unknown>;
  let scoring: QuestionScoring;
  if (kind === OfferQuestionKind.CHOICE) {
    const points = r['points'];
    if (!Array.isArray(points) || points.length !== options.length) {
      throw bad(`« ${label} » : donnez des points à chaque réponse proposée.`);
    }
    if (!points.every(isPoints)) throw wrong();
    scoring = { points: points };
  } else if (kind === OfferQuestionKind.YES_NO) {
    if (!isPoints(r['yes']) || !isPoints(r['no'])) throw wrong();
    scoring = { yes: r['yes'], no: r['no'] };
  } else if (
    kind === OfferQuestionKind.NUMBER ||
    kind === OfferQuestionKind.DATE
  ) {
    const steps = r['steps'];
    if (!Array.isArray(steps) || steps.length === 0) return null;
    if (steps.length > MAX_STEPS) {
      throw bad(`« ${label} » : ${MAX_STEPS} paliers au plus.`);
    }
    if (kind === OfferQuestionKind.NUMBER) {
      const read = steps.map((st: Record<string, unknown>) => {
        const min =
          typeof st?.['min'] === 'number'
            ? st['min']
            : parseNumber(String(st?.['min'] ?? ''));
        if (min === null || !Number.isFinite(min) || min < 0) {
          throw bad(`« ${label} » : indiquez le minimum de chaque palier.`);
        }
        if (!isPoints(st['points'])) throw wrong();
        return { min, points: st['points'] };
      });
      scoring = { steps: read.sort((a, b) => a.min - b.min) };
    } else {
      const read = steps.map((st: Record<string, unknown>) => {
        const until = String(st?.['until'] ?? '');
        if (!isDay(until)) {
          throw bad(`« ${label} » : indiquez la date de chaque palier.`);
        }
        if (!isPoints(st['points'])) throw wrong();
        return { until, points: st['points'] };
      });
      scoring = { steps: read.sort((a, b) => a.until.localeCompare(b.until)) };
    }
  } else {
    throw bad(
      `« ${label} » : une réponse libre ou un fichier ne rapporte pas de points.`,
    );
  }
  return maxPoints(scoring) > 0 ? scoring : null;
}

/** The scoring stored on a question, if it is one this kind can use. */
export function readScoring(q: {
  kind: OfferQuestionKind;
  options: string[];
  scoring?: Prisma.JsonValue | QuestionScoring | null;
}): QuestionScoring | null {
  const raw = q.scoring;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  try {
    return normalizeScoring(q.kind, '', q.options, raw);
  } catch {
    return null;
  }
}

function maxPoints(scoring: QuestionScoring): number {
  if ('points' in scoring) return Math.max(0, ...scoring.points);
  if ('yes' in scoring) return Math.max(scoring.yes, scoring.no);
  return Math.max(0, ...scoring.steps.map((st) => st.points));
}

/**
 * What one answer is worth on a scored question: its points and the most the
 * question gives. Null when the question is not scored.
 */
export function answerPoints(
  q: {
    kind: OfferQuestionKind;
    options: string[];
    scoring?: Prisma.JsonValue | QuestionScoring | null;
  },
  value: string,
): { points: number; max: number } | null {
  const scoring = readScoring(q);
  if (!scoring) return null;
  const max = maxPoints(scoring);
  let points = 0;
  if ('points' in scoring) {
    const i = q.options.indexOf(value);
    points = i >= 0 ? (scoring.points[i] ?? 0) : 0;
  } else if ('yes' in scoring) {
    points = value === YES ? scoring.yes : value === NO ? scoring.no : 0;
  } else if (q.kind === OfferQuestionKind.NUMBER) {
    const n = parseNumber(value);
    for (const st of scoring.steps as { min: number; points: number }[]) {
      if (n !== null && n >= st.min) points = Math.max(points, st.points);
    }
  } else {
    for (const st of scoring.steps as { until: string; points: number }[]) {
      if (isDay(value) && value <= st.until)
        points = Math.max(points, st.points);
    }
  }
  return { points, max };
}

/**
 * The answers score, out of 100: points got over the most the scored
 * questions give. A scored question left unanswered counts for nothing got.
 * Null when the offer scores no question, or nothing was answered at all.
 */
export function answersScore(
  questions: {
    id: string;
    kind: OfferQuestionKind;
    options: string[];
    scoring?: Prisma.JsonValue | QuestionScoring | null;
  }[],
  rows: { question_id: string | null; points?: number | null }[],
): number | null {
  let max = 0;
  for (const q of questions) {
    const s = readScoring(q);
    if (s) max += maxPoints(s);
  }
  if (max === 0 || rows.length === 0) return null;
  const got = rows.reduce((sum, r) => sum + (r.points ?? 0), 0);
  return Math.round((Math.min(got, max) / max) * 100);
}

export type AnswerInput = { questionId: string; value: string };

export type AnswerRow = {
  question_id: string;
  label: string;
  kind: OfferQuestionKind;
  value: string;
  passed: boolean | null;
  /** Null when the question is not scored. */
  points: number | null;
  max_points: number | null;
};

/**
 * A candidate's answers against the offer's questions. `answers` undefined
 * (the mobile app, a field agent applying for someone) is no check at all:
 * the application simply has no answers. Given, they must be complete and
 * valid. A wrong answer to an « éliminatoire » question is not refused here:
 * the application is kept and flagged (`knockedOut`).
 */
export function checkAnswers(
  questions: StoredQuestion[],
  answers: AnswerInput[] | undefined,
): { rows: AnswerRow[]; knockedOut: boolean; answersScore: number | null } {
  if (answers === undefined || questions.length === 0) {
    return { rows: [], knockedOut: false, answersScore: null };
  }
  const byId = new Map(answers.map((a) => [a.questionId, a.value]));
  const rows: AnswerRow[] = [];

  for (const q of [...questions].sort((a, b) => a.position - b.position)) {
    const raw = byId.get(q.id);
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!value) {
      if (q.required) throw bad(`Répondez à la question « ${q.label} ».`);
      continue;
    }
    if (q.kind === OfferQuestionKind.YES_NO && value !== YES && value !== NO) {
      throw bad(`« ${q.label} » : répondez par oui ou par non.`);
    }
    if (q.kind === OfferQuestionKind.CHOICE && !q.options.includes(value)) {
      throw bad(`« ${q.label} » : choisissez une des réponses proposées.`);
    }
    if (q.kind === OfferQuestionKind.NUMBER && parseNumber(value) === null) {
      throw bad(`« ${q.label} » : répondez par un nombre.`);
    }
    if (q.kind === OfferQuestionKind.DATE && !isDay(value)) {
      throw bad(`« ${q.label} » : indiquez une date.`);
    }
    // Which file is the caller's to check (its owner, its offer): only its shape here.
    if (q.kind === OfferQuestionKind.FILE && !fileAnswer(value)) {
      throw bad(`« ${q.label} » : joignez un fichier.`);
    }
    if (q.kind === OfferQuestionKind.VOICE && !fileAnswer(value)) {
      throw bad(`« ${q.label} » : enregistrez votre réponse.`);
    }
    const free =
      q.kind === OfferQuestionKind.SHORT_TEXT ||
      q.kind === OfferQuestionKind.LONG_TEXT;
    if (free) {
      const max =
        q.kind === OfferQuestionKind.LONG_TEXT ? LONG_ANSWER_MAX : ANSWER_MAX;
      if (value.length > max) {
        throw bad(`« ${q.label} » : ${max} caractères au plus.`);
      }
      if (detectContacts(value).length > 0) {
        throw bad(
          'Votre réponse ne peut pas contenir de coordonnées (téléphone, e-mail, lien) : retirez-les.',
        );
      }
    }
    const stored =
      q.kind === OfferQuestionKind.NUMBER ? String(parseNumber(value)) : value;
    const scored = answerPoints(q, stored);
    rows.push({
      question_id: q.id,
      label: q.label,
      kind: q.kind,
      value: stored,
      passed: q.knockout ? passes(q, value) : null,
      points: scored?.points ?? null,
      max_points: scored?.max ?? null,
    });
  }
  return {
    rows,
    knockedOut: rows.some((r) => r.passed === false),
    answersScore: answersScore(questions, rows),
  };
}

const FILE_ANSWER = /^([0-9a-f-]{36}):(.{1,200})$/s;

/** A FILE answer's value: the AnswerFile and the name the candidate gave it. */
export function fileAnswer(value: string): { id: string; name: string } | null {
  const m = FILE_ANSWER.exec(value);
  return m ? { id: m[1], name: m[2] } : null;
}

/** The value a FILE answer is stored with. */
export function fileAnswerValue(id: string, name: string): string {
  return `${id}:${
    name
      .replace(/[\r\n]+/g, ' ')
      .trim()
      .slice(0, 200) || 'fichier'
  }`;
}

/** The kinds answered with a stored file: a document (FILE) or a recording (VOICE). */
export const STORED_ANSWER_KINDS: readonly OfferQuestionKind[] = [
  OfferQuestionKind.FILE,
  OfferQuestionKind.VOICE,
];

/** A FILE or VOICE answer's file, for the business to open it; null for any other answer. */
export function answerFileId(a: {
  kind: OfferQuestionKind;
  value: string;
}): string | null {
  return STORED_ANSWER_KINDS.includes(a.kind)
    ? (fileAnswer(a.value)?.id ?? null)
    : null;
}

/** An answer as the business reads it. */
export function answerText(a: { kind: OfferQuestionKind; value: string }) {
  if (a.kind === OfferQuestionKind.FILE) {
    return fileAnswer(a.value)?.name ?? a.value;
  }
  if (a.kind === OfferQuestionKind.VOICE) return 'Réponse vocale';
  if (a.kind === OfferQuestionKind.YES_NO)
    return a.value === YES ? 'Oui' : 'Non';
  if (a.kind === OfferQuestionKind.DATE && isDay(a.value)) {
    return new Date(`${a.value}T12:00:00Z`).toLocaleDateString('fr-FR', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }
  return a.value;
}

/** Whether an answer meets an « éliminatoire » question. */
function passes(q: StoredQuestion, value: string): boolean {
  if (q.kind === OfferQuestionKind.NUMBER) {
    return (parseNumber(value) ?? -Infinity) >= Number(q.accepted[0]);
  }
  // Same-length YYYY-MM-DD strings compare as dates.
  if (q.kind === OfferQuestionKind.DATE) return value <= q.accepted[0];
  return q.accepted.includes(value);
}

/** « 3 », « 2,5 » or « 2.5 »; null for anything else. */
export function parseNumber(raw: string): number | null {
  const s = raw.trim().replace(',', '.');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return null;
  return Number(s);
}

function isDay(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const d = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(raw);
}
