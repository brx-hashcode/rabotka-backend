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
      Ensuite, l'offre ne reçoit plus de candidatures et quitte les recherches.
      Vous gardez celles déjà reçues et clôturez l'offre quand vous le décidez.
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
      Votre offre <strong>${escapeHtml(jobTitle)}</strong> est arrivée à
      échéance sans recrutement. Elle n'est plus en ligne.
    </p>
    <p>Vous pouvez la republier avec une nouvelle date.</p>
    ${emailButton(url, "Voir l'offre")}
  `;
}
