import { escapeHtml } from './layout';

export function claimInProgressEmail(name: string, title: string): string {
  return `
    <p>Bonjour ${escapeHtml(name)},</p>
    <p>Nous avons commencé à traiter votre réclamation <strong>« ${escapeHtml(title)} »</strong>.</p>
    <p>Nous vous écrirons dès qu'il y aura du nouveau.</p>
    <p>L'équipe Rabotka</p>
  `;
}
