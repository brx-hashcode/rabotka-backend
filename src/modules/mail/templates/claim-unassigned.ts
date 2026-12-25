import { escapeHtml } from './layout';

export function claimUnassignedEmail(adminName: string, title: string): string {
  return `
    <p>Bonjour ${escapeHtml(adminName)},</p>
    <p>La réclamation <strong>« ${escapeHtml(title)} »</strong> ne vous est plus assignée. Vous n'avez rien à faire.</p>
    
    <p>L'équipe Rabotka</p>
  `;
}
