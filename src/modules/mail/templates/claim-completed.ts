import { escapeHtml } from './layout';

export function claimCompletedEmail(name: string, title: string): string {
  return `
    <p>Bonjour ${escapeHtml(name)},</p>
    <p>Votre réclamation <strong>« ${escapeHtml(title)} »</strong> est résolue.</p>
    <p>Si le problème continue, écrivez-nous.</p>
    <p>L'équipe Rabotka</p>
  `;
}
