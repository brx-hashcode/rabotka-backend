import { formatOfferMoney } from '../../../common/services/fx/offer-currency';
import { escapeHtml } from '../../mail/templates/layout';
import type { PracticeLanguage } from './practice-prompts';

export type PracticeReceipt = {
  name: string;
  jobTitle: string;
  businessName: string;
  /** What the network was charged, in `currency`. */
  amount: number;
  currency: string;
  paidAt: Date;
  reference: string;
};

export function practiceReceiptSubject(language: PracticeLanguage): string {
  return language === 'en'
    ? 'Payment confirmed - Interview practice'
    : 'Paiement confirmé - Entraînement à l’entretien';
}

/**
 * The receipt of a practice session bought without an account: the payer has
 * no app to find it in, so this e-mail is the proof of payment.
 */
export function practiceReceiptEmail(
  r: PracticeReceipt,
  language: PracticeLanguage,
): string {
  const en = language === 'en';
  const when = r.paidAt.toLocaleString(en ? 'en-GB' : 'fr-FR', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Africa/Brazzaville',
  });
  const row = (label: string, value: string) =>
    `<tr><td style="padding:8px 0;color:#6b6b66;font-size:14px;">${label}</td><td style="padding:8px 0;font-size:14px;font-weight:500;text-align:right;">${escapeHtml(value)}</td></tr>`;
  return `
    <p>${en ? 'Hello' : 'Bonjour'} <strong>${escapeHtml(r.name)}</strong>,</p>
    <p>${
      en
        ? `Your payment is <strong>confirmed</strong>: one more practice session for your interview « ${escapeHtml(r.jobTitle)} » at ${escapeHtml(r.businessName)} is ready. Go back to your invitation to start it.`
        : `Votre paiement est <strong>confirmé</strong> : une nouvelle séance d’entraînement pour votre entretien « ${escapeHtml(r.jobTitle)} » chez ${escapeHtml(r.businessName)} vous attend. Retournez sur votre invitation pour la commencer.`
    }</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;margin:16px 0;">
      ${row(en ? 'Amount' : 'Montant', formatOfferMoney(r.amount, r.currency))}
      ${row(en ? 'Date' : 'Date', when)}
      ${row(en ? 'Reference' : 'Référence', r.reference)}
    </table>
    <p>${
      en
        ? 'Keep this message: it is your proof of payment.'
        : 'Conservez ce message : il fait foi de paiement.'
    }</p>
    <p>${en ? 'Best regards,' : 'Cordialement,'}<br /><strong>${en ? 'The Rabotka team' : 'L’équipe Rabotka'}</strong></p>
  `;
}
