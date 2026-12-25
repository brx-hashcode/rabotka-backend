import { emailButton, escapeHtml } from './layout';

/** Emails to a business about the end of its own offer. */
export function jobOfferExpiringEmail(
  firstName: string,
  jobTitle: string,
  endsAt: string,
  url: string,
  /** A CDI/CDD/stage's application deadline: it does not end the offer. */
  deadline = false,
): string {
  if (deadline) {
    return `
    <p>Bonjour ${escapeHtml(firstName)},</p>
    <p>
      Les candidatures à votre offre <strong>${escapeHtml(jobTitle)}</strong>
      se ferment le <strong>${escapeHtml(endsAt)}</strong>.
    </p>
    <p>
      Après cette date, l'offre ne recevra plus de candidatures. Vous gardez
      celles déjà reçues.
    </p>
    ${emailButton(url, "Voir l'offre")}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(firstName)},</p>
    <p>
      Votre offre <strong>${escapeHtml(jobTitle)}</strong> se termine le
      <strong>${escapeHtml(endsAt)}</strong> et aucun candidat n'est encore
      retenu.
    </p>
    <p>Consultez vos candidatures avant cette date.</p>
    ${emailButton(url, "Voir l'offre")}
  `;
}

export function jobOfferExpiredEmail(
  firstName: string,
  jobTitle: string,
  url: string,
): string {
  return `
    <p>Bonjour ${escapeHtml(firstName)},</p>
    <p>
      Votre offre <strong>${escapeHtml(jobTitle)}</strong> est terminée et n'est plus en ligne. Aucun candidat n'a été retenu.
    </p>
    <p>Vous pouvez la republier avec une nouvelle date.</p>
    ${emailButton(url, "Voir l'offre")}
  `;
}
