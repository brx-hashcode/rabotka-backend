import { escapeHtml } from './layout';

const fcfa = (amount: number) => `${amount.toLocaleString('fr-FR')} FCFA`;

/** Sent when an admin has sent an agent's withdrawal by Mobile Money. */
export function agentWithdrawalPaidEmail(params: {
  firstName: string;
  amount: number;
  momoPhone: string;
  reference: string;
}): string {
  return `
    <p>Bonjour ${escapeHtml(params.firstName)},</p>

    <p>
      Nous avons envoyé votre retrait de
      <strong>${escapeHtml(fcfa(params.amount))}</strong> par Mobile Money au
      ${escapeHtml(params.momoPhone)}.
    </p>

    <p>Référence de la transaction : <strong>${escapeHtml(params.reference)}</strong></p>

    <p>
      Si vous n'avez rien reçu dans quelques heures, contactez-nous avec cette
      référence.
    </p>

    <p>L'équipe Rabotka</p>
  `;
}

/** Sent when an admin refuses an agent's withdrawal; the money is back. */
export function agentWithdrawalRejectedEmail(params: {
  firstName: string;
  amount: number;
  reason: string;
}): string {
  return `
    <p>Bonjour ${escapeHtml(params.firstName)},</p>

    <p>
      Nous n'avons pas pu accepter votre demande de retrait de
      <strong>${escapeHtml(fcfa(params.amount))}</strong>.
    </p>

    <p>Motif : ${escapeHtml(params.reason)}</p>

    <p>
      Le montant est de nouveau dans votre solde. Vous pouvez faire une
      nouvelle demande dans l'application agent.
    </p>

    <p>L'équipe Rabotka</p>
  `;
}
