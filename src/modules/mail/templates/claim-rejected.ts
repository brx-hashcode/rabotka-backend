import { escapeHtml } from './layout';

export function claimRejectedEmail(name: string, title: string): string {
  return `
    <p>Bonjour ${escapeHtml(name)},</p>
    <p>Nous n'avons pas pu donner suite à votre réclamation <strong>« ${escapeHtml(title)} »</strong>.</p>
    <p>Si vous n'êtes pas d'accord avec cette décision, contactez-nous.</p>
    <p>L'équipe Rabotka</p>
  `;
}
