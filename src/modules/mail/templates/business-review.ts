import { emailButton, escapeHtml, type MailLanguage } from './layout';

/**
 * The business review's decisions. By email, never WhatsApp: a business works
 * from its dashboard and its phone was never verified. Sent with the layout's
 * « Business » label, signed by Rabotka Business.
 */
export function businessApprovedEmail(
  name: string,
  businessName: string,
  dashboardUrl: string,
  language: MailLanguage = 'fr',
): string {
  if (language === 'en') {
    return `
    <p>Hello ${escapeHtml(name)},</p>

    <p>
      <strong>${escapeHtml(businessName)}</strong> is verified. You can now
      publish your jobs and search for profiles on Rabotka Business.
    </p>

    ${emailButton(dashboardUrl, 'Go to my workspace')}

    <p>The Rabotka Business team</p>
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>
      <strong>${escapeHtml(businessName)}</strong> est vérifiée. Vous pouvez
      maintenant publier vos offres et chercher des profils sur Rabotka
      Business.
    </p>

    ${emailButton(dashboardUrl, 'Accéder à mon espace')}

    <p>L'équipe Rabotka Business</p>
  `;
}

export function businessRejectedEmail(
  name: string,
  businessName: string,
  reason: string | undefined,
  organisationUrl: string,
  language: MailLanguage = 'fr',
): string {
  const reasonBlock = reason
    ? `<p><strong>Motif :</strong> ${escapeHtml(reason)}</p>`
    : '';

  if (language === 'en') {
    return `
    <p>Hello ${escapeHtml(name)},</p>

    <p>
      We could not verify <strong>${escapeHtml(businessName)}</strong>.
    </p>

    ${reason ? `<p><strong>Reason:</strong> ${escapeHtml(reason)}</p>` : ''}

    <p>
      Correct your information or send new documents in the “My organisation”
      section. We will then check your file again.
    </p>

    ${emailButton(organisationUrl, 'Correct my file')}

    <p>The Rabotka Business team</p>
  `;
  }

  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>
      Nous n'avons pas pu vérifier <strong>${escapeHtml(businessName)}</strong>.
    </p>

    ${reasonBlock}

    <p>
      Corrigez vos informations ou envoyez de nouveaux documents dans la
      rubrique « Mon organisation ». Nous vérifierons de nouveau votre dossier.
    </p>

    ${emailButton(organisationUrl, 'Corriger mon dossier')}

    <p>L'équipe Rabotka Business</p>
  `;
}

/** One paper refused on its own: the business replaces it from its space. */
export function businessDocumentRejectedEmail(
  name: string,
  businessName: string,
  documentLabel: string,
  reason: string | undefined,
  organisationUrl: string,
  language: MailLanguage = 'fr',
): string {
  const reasonBlock = reason
    ? `<p><strong>Motif :</strong> ${escapeHtml(reason)}</p>`
    : '';

  if (language === 'en') {
    return `
    <p>Hello ${escapeHtml(name)},</p>

    <p>
      We could not accept the document
      <strong>${escapeHtml(documentLabel)}</strong> sent for
      <strong>${escapeHtml(businessName)}</strong>.
    </p>

    ${reason ? `<p><strong>Reason:</strong> ${escapeHtml(reason)}</p>` : ''}

    <p>
      Please send a new version in the “My organisation” section.
    </p>

    ${emailButton(organisationUrl, 'Replace the document')}

    <p>The Rabotka Business team</p>
  `;
  }

  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>
      Nous n'avons pas pu accepter le document
      <strong>${escapeHtml(documentLabel)}</strong> envoyé pour
      <strong>${escapeHtml(businessName)}</strong>.
    </p>

    ${reasonBlock}

    <p>
      Merci d'en envoyer une nouvelle version dans la rubrique
      « Mon organisation ».
    </p>

    ${emailButton(organisationUrl, 'Remplacer le document')}

    <p>L'équipe Rabotka Business</p>
  `;
}

export function businessApprovedSubject(
  businessName: string,
  language: MailLanguage = 'fr',
): string {
  return language === 'en'
    ? `${businessName} is verified on Rabotka Business`
    : `${businessName} est vérifiée sur Rabotka Business`;
}

export function businessRejectedSubject(
  businessName: string,
  language: MailLanguage = 'fr',
): string {
  return language === 'en'
    ? `Verification of ${businessName}: file to correct`
    : `Vérification de ${businessName} : dossier à corriger`;
}

export function businessDocumentRejectedSubject(
  documentLabel: string,
  language: MailLanguage = 'fr',
): string {
  return language === 'en'
    ? `${documentLabel}: document to replace`
    : `${documentLabel} : document à remplacer`;
}
