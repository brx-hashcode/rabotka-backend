import { escapeHtml } from './layout';

export function kycRejectedEmail(name: string, reason?: string): string {
  const reasonBlock = reason
    ? `<p><strong>Motif :</strong> ${escapeHtml(reason)}</p>`
    : '';

  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>
      Nous n'avons pas pu vérifier votre identité.
    </p>

    ${reasonBlock}

    <p>
      ${reason ? 'Corrigez ce point, puis envoyez' : 'Envoyez'} de nouveaux documents dans l'application,
      rubrique <strong>Profil › Vérification d'identité</strong>. Nous les
      examinerons.
    </p>

    <p>L'équipe Rabotka</p>
  `;
}
