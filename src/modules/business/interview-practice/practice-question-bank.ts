import {
  PRACTICE_QUESTIONS_MAX,
  PRACTICE_QUESTIONS_MIN,
} from '../../system-config/practice-questions';
import type { PracticeLanguage } from './practice-prompts';

/**
 * What a practice session asks, slot by slot: the families of questions real
 * interviews are made of (opening, the trade, past facts told with STAR, a
 * situation, the classics, motivation, closing). The AI writes each question
 * from the offer; the plan only says which kind comes where, so the session
 * sounds like a real interview and rotates its themes from one to the next.
 */

export type PracticeFamily =
  | 'OPENING'
  /** The candidate already introduced themselves: straight into the trade. */
  | 'TRADE_OPENING'
  | 'TRADE'
  | 'BEHAVIORAL'
  | 'SITUATIONAL'
  | 'CLASSIC'
  | 'MOTIVATION'
  | 'CLOSING';

export type PracticeSlot = { family: PracticeFamily; variant: string };

type Wording = Record<PracticeLanguage, string>;

const OPENING: Wording = {
  fr: 'ouverture : « Présentez-vous », son parcours en lien avec ce poste et ce qui l’amène à postuler',
  en: 'opening: « Tell me about yourself », their background as it relates to this role and what brings them to apply',
};

const TRADE_OPENING: Wording = {
  fr: 'ouverture qui entre directement dans le métier : son expérience la plus utile pour ce poste. Le candidat s’est déjà présenté lors d’une séance précédente : ne lui demande jamais de se présenter, de raconter son parcours ni pourquoi il veut ce poste',
  en: 'an opening that goes straight into the job: their most useful experience for this role. The candidate already introduced themselves in an earlier session: never ask them to introduce themselves, tell their background or why they want this role',
};

const TRADE: Wording = {
  fr: 'technique : une question que les recruteurs de ce métier posent souvent, sur une compétence, une tâche ou un outil précis cité dans l’offre (comment il s’y prend, concrètement)',
  en: 'technical: a question recruiters in this trade often ask, about a specific skill, task or tool named in the offer (how they go about it, concretely)',
};

const SITUATIONAL: Wording = {
  fr: 'mise en situation (« Que feriez-vous si… ») : un problème réaliste et typique de ce poste, tiré des missions de l’offre',
  en: 'situational (« What would you do if… »): a realistic problem typical of this role, drawn from the offer’s duties',
};

/** Past facts, told with STAR: one theme per question, rotated by the seed. */
const BEHAVIORAL_THEMES: Record<string, Wording> = {
  conflict: {
    fr: 'un désaccord ou un conflit avec un collègue ou un responsable',
    en: 'a disagreement or conflict with a colleague or manager',
  },
  mistake: {
    fr: 'une erreur qu’il a commise et ce qu’il en a tiré',
    en: 'a mistake they made and what they learned from it',
  },
  pressure: {
    fr: 'une échéance serrée ou une forte charge de travail',
    en: 'a tight deadline or a heavy workload',
  },
  client: {
    fr: 'un client, un usager ou un interlocuteur difficile',
    en: 'a difficult client, user or counterpart',
  },
  initiative: {
    fr: 'une initiative qu’il a prise ou une amélioration qu’il a proposée',
    en: 'an initiative they took or an improvement they proposed',
  },
  teamwork: {
    fr: 'un travail d’équipe réussi et son rôle précis dedans',
    en: 'a successful piece of teamwork and their exact part in it',
  },
  learning: {
    fr: 'une compétence ou un outil qu’il a dû apprendre vite',
    en: 'a skill or tool they had to learn fast',
  },
};

const CLASSICS: Record<string, Wording> = {
  strengths: {
    fr: 'ses principales qualités pour ce poste, et un point qu’il travaille à améliorer',
    en: 'their main strengths for this role, and one point they are working to improve',
  },
  why_you: {
    fr: 'pourquoi l’organisation devrait le choisir lui pour ce poste',
    en: 'why the organisation should choose them for this role',
  },
  organisation: {
    fr: 'comment il organise et priorise son travail au quotidien',
    en: 'how they organise and prioritise their work day to day',
  },
  three_years: {
    fr: 'ce qu’il aimerait avoir apporté et appris dans ce poste d’ici trois ans',
    en: 'what they would like to have brought and learned in this role three years from now',
  },
};

/** The opening already asks why this role: these ask something else. */
const MOTIVATIONS: Record<string, Wording> = {
  organisation: {
    fr: 'ce qui l’attire dans cette organisation et ce qu’il en sait',
    en: 'what draws them to this organisation and what they know of it',
  },
  trade: {
    fr: 'ce qui lui plaît dans ce métier',
    en: 'what they enjoy about this trade',
  },
};

const CLOSINGS: Record<string, Wording> = {
  availability: {
    fr: 'clôture : sa disponibilité pour commencer, et s’il a des questions sur le poste ou l’équipe',
    en: 'closing: when they could start, and whether they have questions about the role or the team',
  },
  questions: {
    fr: 'clôture : ce qu’il aimerait savoir du poste ou de l’équipe, ses questions pour le recruteur',
    en: 'closing: what they would like to know about the role or the team, their questions for the recruiter',
  },
};

/**
 * Between the opening and the closing, in the order they are asked and kept:
 * a short session gets the first ones. Two BEHAVIORAL or two TRADE get
 * different themes. Long enough for PRACTICE_QUESTIONS_MAX.
 */
const MIDDLE: PracticeFamily[] = [
  'TRADE',
  'BEHAVIORAL',
  'SITUATIONAL',
  'TRADE',
  'CLASSIC',
  'MOTIVATION',
  'BEHAVIORAL',
  'SITUATIONAL',
];

const rotate = (keys: string[], seed: number, nth: number) =>
  keys[(Math.abs(Math.trunc(seed)) + nth) % keys.length];

/**
 * The n slots of a session. `seed` turns the themes so sessions differ;
 * `introduced`: the candidate already presented themselves, so the opening
 * goes into the trade and nothing asks again why this role.
 */
export function sessionPlan(
  n: number,
  seed: number,
  introduced = false,
): PracticeSlot[] {
  const count = Math.min(
    PRACTICE_QUESTIONS_MAX,
    Math.max(PRACTICE_QUESTIONS_MIN, Math.trunc(n) || PRACTICE_QUESTIONS_MIN),
  );
  const seen: Partial<Record<PracticeFamily, number>> = {};
  const middle = MIDDLE.slice(0, count - 2).map((family): PracticeSlot => {
    // Once introduced, the motivation was heard: one more classic instead.
    const f = introduced && family === 'MOTIVATION' ? 'CLASSIC' : family;
    const nth = seen[f] ?? 0;
    seen[f] = nth + 1;
    if (f === 'BEHAVIORAL') {
      return {
        family: f,
        variant: rotate(Object.keys(BEHAVIORAL_THEMES), seed, nth),
      };
    }
    if (f === 'CLASSIC') {
      return { family: f, variant: rotate(Object.keys(CLASSICS), seed, nth) };
    }
    if (f === 'MOTIVATION') {
      return {
        family: f,
        variant: rotate(Object.keys(MOTIVATIONS), seed, nth),
      };
    }
    return { family: f, variant: String(nth + 1) };
  });
  return [
    { family: introduced ? 'TRADE_OPENING' : 'OPENING', variant: '1' },
    ...middle,
    { family: 'CLOSING', variant: rotate(Object.keys(CLOSINGS), seed, 0) },
  ];
}

/** What the AI is told to ask in one slot. */
export function slotInstruction(
  slot: PracticeSlot,
  language: PracticeLanguage,
): string {
  const fr = language === 'fr';
  switch (slot.family) {
    case 'OPENING':
      return OPENING[language];
    case 'TRADE_OPENING':
      return TRADE_OPENING[language];
    case 'TRADE':
      return slot.variant === '1'
        ? TRADE[language]
        : `${TRADE[language]}${fr ? ', sur une autre compétence que la précédente' : ', on a different skill from the previous one'}`;
    case 'SITUATIONAL':
      return slot.variant === '1'
        ? SITUATIONAL[language]
        : `${SITUATIONAL[language]}${fr ? ', différente de la précédente' : ', unlike the previous one'}`;
    case 'BEHAVIORAL':
      return fr
        ? `comportementale, sur un fait passé (« Parlez-moi d’une fois où… ») : ${BEHAVIORAL_THEMES[slot.variant].fr}, dans le cadre de ce métier ; une bonne réponse raconte la situation, sa mission, ce qu’il a fait et le résultat (méthode STAR)`
        : `behavioral, about a past fact (« Tell me about a time when… »): ${BEHAVIORAL_THEMES[slot.variant].en}, in this line of work; a good answer tells the situation, their task, what they did and the result (STAR)`;
    case 'CLASSIC':
      return `${fr ? 'classique d’entretien' : 'classic interview question'} : ${CLASSICS[slot.variant][language]}`;
    case 'MOTIVATION':
      return `${fr ? 'motivation' : 'motivation'} : ${MOTIVATIONS[slot.variant][language]}`;
    case 'CLOSING':
      return CLOSINGS[slot.variant][language];
  }
}
