import { escapeHtml } from './layout';

export function adminUpdatedEmail(name: string): string {
  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>Les informations de votre compte administrateur ont été modifiées.</p>

    <p>
      Si vous n'êtes pas à l'origine de ce changement, contactez tout de suite
      votre super administrateur.
    </p>

    <p>L'équipe Rabotka</p>
  `;
}
