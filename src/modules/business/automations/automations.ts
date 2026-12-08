import { BadRequestException } from '@nestjs/common';
import { detectContacts } from '../../profile-chat/moderation/detect';

/** « Refus automatique »: never sooner, so the team has time to step in. */
export const AUTO_REFUSE_MIN_DAYS = 3;
export const AUTO_REFUSE_MAX_DAYS = 60;
export const AUTO_REFUSE_DEFAULT_DAYS = 5;
/** A refusal is as long as one written by hand (REFUSAL_MESSAGE_MAX). */
export const AUTO_REFUSE_MESSAGE_MAX = 500;
/** The présélection message, as long as a message to several candidates. */
export const AUTOMATION_MESSAGE_MAX = 2000;
/** « Rappel hebdomadaire »: a candidate waits « too long » after this. */
export const WAITING_DAYS = 7;
/** Candidates refused per offer per run: the next hour takes the rest. */
export const AUTO_REFUSE_BATCH = 50;

/** The activity line an automatic refusal leaves, with no member. */
export const AUTO_REFUSE_ACTION = 'AUTO /refuse';

const DAY_MS = 24 * 60 * 60 * 1000;

export function daysAgo(days: number, now = new Date()): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

/**
 * A message an automation sends, as it is saved: trimmed, null when empty,
 * and never with contact details (a Rabotka candidate gets it in the app,
 * where the contact is obtained, not slipped in a message).
 */
export function automationMessage(
  text: string | null | undefined,
  max = AUTOMATION_MESSAGE_MAX,
): string | null {
  const t = text?.trim().slice(0, max) ?? '';
  if (!t) return null;
  if (detectContacts(t).length > 0) {
    throw new BadRequestException(
      'Le message ne peut pas contenir de coordonnées (téléphone, e-mail, lien) : retirez-les.',
    );
  }
  return t;
}

/** An offer's « Refus automatique » as the columns hold it; null input: off. */
export function autoRefuseColumns(
  input: { days: number; message?: string | null } | null,
): { auto_refuse_days: number | null; auto_refuse_message: string | null } {
  if (!input) return { auto_refuse_days: null, auto_refuse_message: null };
  if (
    !Number.isInteger(input.days) ||
    input.days < AUTO_REFUSE_MIN_DAYS ||
    input.days > AUTO_REFUSE_MAX_DAYS
  ) {
    throw new BadRequestException(
      `Le refus automatique part entre ${AUTO_REFUSE_MIN_DAYS} et ${AUTO_REFUSE_MAX_DAYS} jours après la candidature.`,
    );
  }
  return {
    auto_refuse_days: input.days,
    auto_refuse_message: automationMessage(
      input.message,
      AUTO_REFUSE_MESSAGE_MAX,
    ),
  };
}

/** What the offer form reads back. */
export function autoRefuseView(offer: {
  auto_refuse_days: number | null;
  auto_refuse_message: string | null;
}): { days: number; message: string | null } | null {
  return offer.auto_refuse_days
    ? { days: offer.auto_refuse_days, message: offer.auto_refuse_message }
    : null;
}
