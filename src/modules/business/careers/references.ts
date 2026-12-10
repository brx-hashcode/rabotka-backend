import { BadRequestException } from '@nestjs/common';
import {
  ApplicationStatus,
  ExternalApplicationStatus,
  Prisma,
  ReferenceRehire,
  ReferenceStatus,
} from '@prisma/client';

/**
 * « Références » (ATS plan, item 3): the business asks an outside candidate
 * for referees, the candidate names them on their status page, each answers
 * a short form by link. The answers are the business's only, and shown, not
 * scored.
 */

export const REFERENCES_MAX = 3;
export const DEFAULT_REMINDER_DAYS = 3;
export const DEFAULT_EXPIRY_DAYS = 10;
/** Each free answer, as long as a short paragraph. */
export const REFERENCE_TEXT_MAX = 1000;
/** The free questions a recruiter may send, on top of « Retravailleriez-vous… ». */
export const REFERENCE_QUESTIONS_MAX = 6;
export const REFERENCE_QUESTION_MAX = 200;

/** What the dialog starts from, in the offer's language; the recruiter rewords it. */
export function defaultReferenceQuestions(language: 'fr' | 'en'): string[] {
  return language === 'en'
    ? [
        'When and in what setting did you work together?',
        'What was their role?',
        'What are their strengths?',
        'Anything to watch for?',
      ]
    : [
        'Quand et dans quel cadre avez-vous travaillé ensemble ?',
        'Quel était son rôle ?',
        'Quels sont ses points forts ?',
        'Y a-t-il des points d’attention ?',
      ];
}

/**
 * The recruiter's questions, cleaned: trimmed, blank and repeated ones
 * dropped. None is fine (the would-rehire question is always asked).
 */
export function cleanQuestions(input: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    const q = raw.replace(/\s+/g, ' ').trim();
    if (!q || seen.has(q.toLowerCase())) continue;
    if (q.length > REFERENCE_QUESTION_MAX) {
      throw new BadRequestException(
        `Une question tient en ${REFERENCE_QUESTION_MAX} caractères au plus.`,
      );
    }
    seen.add(q.toLowerCase());
    out.push(q);
  }
  if (out.length > REFERENCE_QUESTIONS_MAX) {
    throw new BadRequestException(
      `Posez ${REFERENCE_QUESTIONS_MAX} questions au plus.`,
    );
  }
  return out;
}

/** Where references can be asked, and stay answerable. */
export const REFERENCES_OPEN: ExternalApplicationStatus[] = [
  ExternalApplicationStatus.PENDING,
  ExternalApplicationStatus.RETAINED,
];

/**
 * The same for a Rabotka applicant (references and « Test pratique »):
 * waiting, or retained (paying for the contact included), as a careers-page
 * one is « Retenu ». Not once the mission started, nor after a refusal.
 */
export const RABOTKA_APPLICATION_OPEN: ApplicationStatus[] = [
  ApplicationStatus.PENDING,
  ApplicationStatus.VIEWED,
  ApplicationStatus.WAITING_PAYMENT,
  ApplicationStatus.ACCEPTED,
];

export const REFERENCE_SELECT = {
  id: true,
  name: true,
  email: true,
  relationship: true,
  company: true,
  status: true,
  rehire: true,
  answers: true,
  answered_at: true,
  expires_at: true,
  created_at: true,
} satisfies Prisma.ReferenceSelect;

export type ReferenceRow = Prisma.ReferenceGetPayload<{
  select: typeof REFERENCE_SELECT;
}>;

/**
 * A referee's free answers, each kept with the question as it was asked, so
 * they read right whatever the recruiter's wording was.
 */
export type ReferenceAnswers = { question: string; answer: string | null }[];

/** A REQUESTED one past its date reads as expired before the sweep runs. */
export function effectiveReferenceStatus(
  r: { status: ReferenceStatus; expires_at: Date },
  now = new Date(),
): ReferenceStatus {
  return r.status === ReferenceStatus.REQUESTED && r.expires_at <= now
    ? ReferenceStatus.EXPIRED
    : r.status;
}

function readAnswers(raw: Prisma.JsonValue | null): ReferenceAnswers | null {
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const { question, answer } = item as Record<string, unknown>;
    if (typeof question !== 'string' || !question) return [];
    return [
      {
        question,
        answer: typeof answer === 'string' && answer ? answer : null,
      },
    ];
  });
}

/** What the business reads: the referee, where it stands, and the answers. */
export function businessReferenceView(r: ReferenceRow, now = new Date()) {
  return {
    id: r.id,
    name: r.name,
    email: r.email,
    relationship: r.relationship,
    company: r.company,
    status: effectiveReferenceStatus(r, now),
    rehire: r.rehire,
    answers: readAnswers(r.answers),
    answeredAt: r.answered_at?.toISOString() ?? null,
    expiresAt: r.expires_at.toISOString(),
  };
}

/**
 * What the candidate reads on their status page: who they named and whether
 * it is done — never the answer, nor even whether it was a decline.
 */
export function candidateReferenceView(r: ReferenceRow, now = new Date()) {
  const status = effectiveReferenceStatus(r, now);
  return {
    name: r.name,
    relationship: r.relationship,
    company: r.company,
    status:
      status === ReferenceStatus.ANSWERED || status === ReferenceStatus.DECLINED
        ? ('DONE' as const)
        : status === ReferenceStatus.REQUESTED
          ? ('WAITING' as const)
          : ('CLOSED' as const),
  };
}

/** A card's chip: how many answered, and their « réembaucheriez-vous ». */
export function referenceSummary(
  rows: { status: ReferenceStatus; rehire: ReferenceRehire | null }[],
  asked: number,
) {
  const answered = rows.filter((r) => r.status === ReferenceStatus.ANSWERED);
  const count = (v: ReferenceRehire) =>
    answered.filter((r) => r.rehire === v).length;
  return {
    asked,
    named: rows.filter((r) => r.status !== ReferenceStatus.CANCELLED).length,
    answered: answered.length,
    yes: count(ReferenceRehire.YES),
    maybe: count(ReferenceRehire.MAYBE),
    no: count(ReferenceRehire.NO),
  };
}

export type RefereeInput = {
  name: string;
  email: string;
  relationship: string;
  company?: string | null;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The referees a candidate names, cleaned: each with a name, a relationship
 * and a valid e-mail, never their own, never twice, never more than `room`.
 */
export function cleanReferees(
  input: RefereeInput[],
  opts: { room: number; candidateEmail: string | null; taken: string[] },
): RefereeInput[] {
  if (input.length === 0) {
    throw new BadRequestException('Indiquez au moins une référence.');
  }
  if (input.length > opts.room) {
    throw new BadRequestException(
      opts.room === 0
        ? 'Vous avez déjà indiqué toutes les références demandées.'
        : `Le recruteur demande encore ${opts.room} référence${opts.room > 1 ? 's' : ''} au plus.`,
    );
  }
  const seen = new Set(opts.taken.map((e) => e.toLowerCase()));
  const own = opts.candidateEmail?.trim().toLowerCase() ?? null;
  return input.map((r) => {
    const email = r.email.trim().toLowerCase();
    const name = r.name.trim();
    const relationship = r.relationship.trim();
    if (!name || !relationship) {
      throw new BadRequestException(
        'Chaque référence a un nom et un lien avec vous.',
      );
    }
    if (!EMAIL.test(email)) {
      throw new BadRequestException(
        `L’adresse e-mail « ${r.email} » n’est pas valide.`,
      );
    }
    if (email === own) {
      throw new BadRequestException(
        'Une référence est quelqu’un d’autre que vous : indiquez son adresse e-mail.',
      );
    }
    if (seen.has(email)) {
      throw new BadRequestException(
        `« ${r.email} » est indiquée deux fois : une adresse par référence.`,
      );
    }
    seen.add(email);
    return {
      name,
      email,
      relationship,
      company: r.company?.trim() || null,
    };
  });
}

/**
 * A referee's answers as they are kept: one per question asked, in order,
 * trimmed, null when left empty, bounded. More answers than questions: refused.
 */
export function cleanAnswers(
  questions: string[],
  answers: (string | null | undefined)[],
): ReferenceAnswers {
  if (answers.length > questions.length) {
    throw new BadRequestException(
      'Ces réponses ne correspondent pas aux questions posées : rechargez la page.',
    );
  }
  return questions.map((question, i) => ({
    question,
    answer: answers[i]?.trim().slice(0, REFERENCE_TEXT_MAX) || null,
  }));
}
