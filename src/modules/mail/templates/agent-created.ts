import { escapeHtml } from './layout';

/** Sent when an admin creates a field agent. There is no password to set. */
export function agentCreatedEmail(firstName: string): string {
  return `
    <p>Bonjour ${escapeHtml(firstName)},</p>

    <p>Votre compte agent Rabotka est créé.</p>

    <p>
      Connectez-vous à l'application agent avec cette adresse e-mail. Vous y
      recevrez un code.
    </p>

    <p>
      Si vous n'attendiez pas ce message, contactez l'équipe Rabotka.
    </p>

    <p>
      Bienvenue,<br />L'équipe Rabotka
    </p>
  `;
}
