import { escapeHtml } from './layout';

export function kycApprovedEmail(name: string): string {
  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>Votre identité est vérifiée.</p>

    <p>
      Ouvrez l'application Rabotka pour activer votre compte.
    </p>

    <p>L'équipe Rabotka</p>
  `;
}
