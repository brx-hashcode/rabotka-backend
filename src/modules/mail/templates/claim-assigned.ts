import { escapeHtml } from './layout';

export function claimAssignedEmail(adminName: string, title: string): string {
  return `
    <p>Bonjour ${escapeHtml(adminName)},</p>
    <p>La réclamation <strong>« ${escapeHtml(title)} »</strong> vous est assignée.</p>
    <p>Vous pouvez la traiter depuis l'administration.</p>
    <p>L'équipe Rabotka</p>
  `;
}
