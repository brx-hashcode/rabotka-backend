import { escapeHtml } from './layout';

export function adminCreatedEmail(name: string): string {
  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>Votre compte administrateur Rabotka est créé.</p>

    <p>
      Connectez-vous à l'administration avec cette adresse e-mail.
    </p>

    <p>
      Si vous n'attendiez pas cet e-mail, contactez votre super administrateur.
    </p>

    <p>
      Bienvenue,<br />L'équipe Rabotka
    </p>
  `;
}
