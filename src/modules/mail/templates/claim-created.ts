import { escapeHtml } from './layout';

export function claimCreatedEmail(name: string, title: string): string {
  return `
    <p>Bonjour ${escapeHtml(name)},</p>
    <p>Nous avons bien reçu votre réclamation <strong>« ${escapeHtml(title)} »</strong>.</p>
    <p>Nous revenons vers vous après l'avoir étudiée.</p>
    <p>L'équipe Rabotka</p>
  `;
}
