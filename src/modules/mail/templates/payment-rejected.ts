import { escapeHtml } from './layout';

export function paymentRejectedEmail(reason?: string): string {
  const reasonBlock = reason
    ? `<p><strong>Motif :</strong> ${escapeHtml(reason)}</p>`
    : '';

  return `
    <p>
      Nous n'avons pas pu valider votre paiement.
    </p>

    ${reasonBlock}

    <p>
      Vous pouvez réessayer dans l'application. Si vous pensez qu'il s'agit
      d'une erreur, contactez-nous.
    </p>

    <p>L'équipe Rabotka</p>
  `;
}
