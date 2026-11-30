import type { ProfileType } from '@prisma/client';

/** How each account is named to the person, as in the app. */
export function accountLabel(type: ProfileType): string {
  return type === 'EMPLOYER' ? 'Employeur' : 'Travailleur';
}

/** The line the menu card carries for a person with two accounts. */
export function accountSwitchLine(type: ProfileType): string {
  return `Compte : *${accountLabel(type)}* · répondez *Changer de compte* pour passer à l’autre.`;
}

/** After « Changer de compte »: which account the bot now speaks for. */
export function switchedAccountMessage(type: ProfileType): string {
  return `C’est fait : vous êtes sur votre compte *${accountLabel(type)}*. Répondez *Changer de compte* pour revenir.`;
}

/**
 * « Changer de compte » from someone with a single account: where to add the
 * other one (the app's profile, which the card that follows opens).
 */
export function noOtherAccountMessage(type: ProfileType): string {
  const other = type === 'EMPLOYER' ? 'Travailleur' : 'Employeur';
  return `Vous n’avez qu’un compte sur ce numéro : *${accountLabel(type)}*. Pour ajouter un compte *${other}*, ouvrez votre profil dans l’application.`;
}

/** A business account stays alone on its number. */
export function businessHasOneAccountMessage(): string {
  return 'Un compte entreprise reste seul sur son numéro : il n’y a pas d’autre compte vers lequel passer.';
}

/** The other account exists but cannot be used (closed by the team). */
export function otherAccountUnavailableMessage(type: ProfileType): string {
  return `Votre compte *${accountLabel(type)}* n’est pas disponible. Écrivez *support* si vous pensez que c’est une erreur.`;
}
