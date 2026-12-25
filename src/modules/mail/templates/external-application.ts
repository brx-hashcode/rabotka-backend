import { writtenIn } from '../../business/output-language';
import { emailButton, escapeHtml, type MailLanguage } from './layout';

/**
 * The language a candidate is written to in: the job's, from its title and
 * description (French when nothing tells).
 */
export function offerLanguage(offer: {
  title: string;
  description?: string | null;
}): MailLanguage {
  return writtenIn(
    offer.description ? `${offer.title}\n${offer.description}` : null,
    offer.title,
  );
}

/** The candidate's status page, under a decision: a plain line. */
function statusLine(url: string | null, language: MailLanguage): string {
  if (!url) return '';
  return language === 'en'
    ? `<p style="color:#6b7570;font-size:14px;"><a href="${escapeHtml(url)}">Follow my application</a></p>`
    : `<p style="color:#6b7570;font-size:14px;"><a href="${escapeHtml(url)}">Suivre ma candidature</a></p>`;
}

/** Emails around an application from a business's public careers page. */
export function applicationReceivedEmail(
  firstName: string,
  businessName: string,
  jobTitle: string,
  /** They agreed to be kept for other posts: until when, and how to take it back. */
  pool: { until: Date; withdrawUrl: string } | null = null,
  language: MailLanguage = 'fr',
  /** Their status page: where it stands, and « Retirer ma candidature ». */
  statusUrl: string | null = null,
): string {
  if (language === 'en') {
    const untilEn = pool?.until.toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'Africa/Brazzaville',
    });
    return `
    <p>Hello ${escapeHtml(firstName)},</p>
    <p>
      Your application for <strong>${escapeHtml(jobTitle)}</strong> has been
      sent to <strong>${escapeHtml(businessName)}</strong>.
    </p>
    <p>The recruiter will contact you if your application is selected.</p>
    ${statusUrl ? emailButton(statusUrl, 'Follow my application') : ''}
    ${
      pool
        ? `<p style="color:#6b7570;font-size:14px;">
      As you agreed, ${escapeHtml(businessName)} keeps your application
      until ${escapeHtml(untilEn ?? '')} to offer you other jobs.
      <a href="${escapeHtml(pool.withdrawUrl)}">Remove my application from its list</a>.
    </p>`
        : ''
    }
  `;
  }
  const until = pool?.until.toLocaleDateString('fr-FR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Africa/Brazzaville',
  });
  return `
    <p>Bonjour ${escapeHtml(firstName)},</p>
    <p>
      Votre candidature pour <strong>${escapeHtml(jobTitle)}</strong> a bien
      été envoyée à <strong>${escapeHtml(businessName)}</strong>.
    </p>
    <p>Le recruteur vous contactera si votre candidature est retenue.</p>
    ${statusUrl ? emailButton(statusUrl, 'Suivre ma candidature') : ''}
    ${
      pool
        ? `<p style="color:#6b7570;font-size:14px;">
      Comme vous l’avez accepté, ${escapeHtml(businessName)} garde votre candidature
      jusqu’au ${escapeHtml(until ?? '')} pour vous proposer d’autres postes.
      <a href="${escapeHtml(pool.withdrawUrl)}">Retirer ma candidature de sa liste</a>.
    </p>`
        : ''
    }
  `;
}

export function applicationRefusedEmail(
  firstName: string,
  businessName: string,
  jobTitle: string,
  message: string | null,
  language: MailLanguage = 'fr',
  statusUrl: string | null = null,
): string {
  if (language === 'en') {
    return `
    <p>Hello ${escapeHtml(firstName)},</p>
    <p>
      Thank you for applying for <strong>${escapeHtml(jobTitle)}</strong>.
      ${escapeHtml(businessName)} has not selected your application.
    </p>
    ${message ? `<p>${escapeHtml(message)}</p>` : ''}
    <p>We wish you all the best.</p>
    ${statusLine(statusUrl, 'en')}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(firstName)},</p>
    <p>
      Merci d'avoir postulé au poste <strong>${escapeHtml(jobTitle)}</strong>.
      ${escapeHtml(businessName)} n'a pas retenu votre candidature.
    </p>
    ${message ? `<p>${escapeHtml(message)}</p>` : ''}
    <p>Nous vous souhaitons une bonne continuation.</p>
    ${statusLine(statusUrl, 'fr')}
  `;
}

/** No one decided here: the offer ended with this application still open. */
export function applicationClosedEmail(
  firstName: string,
  businessName: string,
  jobTitle: string,
  language: MailLanguage = 'fr',
  statusUrl: string | null = null,
): string {
  if (language === 'en') {
    return `
    <p>Hello ${escapeHtml(firstName)},</p>
    <p>
      The job <strong>${escapeHtml(jobTitle)}</strong> at
      ${escapeHtml(businessName)} is now closed, so your application will not go any further.
    </p>
    <p>Thank you for applying.</p>
    ${statusLine(statusUrl, 'en')}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(firstName)},</p>
    <p>
      L'offre <strong>${escapeHtml(jobTitle)}</strong> de
      ${escapeHtml(businessName)} est maintenant fermée. Votre candidature n'ira donc pas plus loin.
    </p>
    <p>Merci d'avoir postulé.</p>
    ${statusLine(statusUrl, 'fr')}
  `;
}

export function applicationRetainedEmail(
  firstName: string,
  businessName: string,
  jobTitle: string,
  language: MailLanguage = 'fr',
  statusUrl: string | null = null,
): string {
  if (language === 'en') {
    return `
    <p>Hello ${escapeHtml(firstName)},</p>
    <p>
      ${escapeHtml(businessName)} has selected your application for
      <strong>${escapeHtml(jobTitle)}</strong>.
    </p>
    <p>The recruiter will contact you about the next steps.</p>
    ${statusLine(statusUrl, 'en')}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(firstName)},</p>
    <p>
      ${escapeHtml(businessName)} a retenu votre candidature
      pour <strong>${escapeHtml(jobTitle)}</strong>.
    </p>
    <p>Le recruteur vous contactera pour la suite.</p>
    ${statusLine(statusUrl, 'fr')}
  `;
}

/** A retention taken back: the candidate is back among those considered. */
export function applicationRetainCancelledEmail(
  firstName: string,
  businessName: string,
  jobTitle: string,
  language: MailLanguage = 'fr',
  statusUrl: string | null = null,
): string {
  if (language === 'en') {
    return `
    <p>Hello ${escapeHtml(firstName)},</p>
    <p>
      ${escapeHtml(businessName)} has changed its decision for
      <strong>${escapeHtml(jobTitle)}</strong>. Your application is no longer
      selected for now, but it is still under review.
    </p>
    <p>The recruiter will contact you if the decision changes.</p>
    ${statusLine(statusUrl, 'en')}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(firstName)},</p>
    <p>
      ${escapeHtml(businessName)} revient sur sa décision pour
      <strong>${escapeHtml(jobTitle)}</strong>. Votre candidature n'est plus
      retenue pour le moment, mais elle reste à l'étude.
    </p>
    <p>Le recruteur vous recontactera si sa décision change.</p>
    ${statusLine(statusUrl, 'fr')}
  `;
}

export function newExternalApplicationEmail(
  candidateName: string,
  jobTitle: string,
  url: string,
  /** The reader's (a member of the team), not the job's. */
  language: MailLanguage = 'fr',
): string {
  if (language === 'en') {
    return `
    <p>Hello,</p>
    <p>
      <strong>${escapeHtml(candidateName)}</strong> applied to your job
      <strong>${escapeHtml(jobTitle)}</strong> from your careers page.
    </p>
    ${emailButton(url, 'See the application')}
    <p>The Rabotka Business team</p>
  `;
  }
  return `
    <p>Bonjour,</p>
    <p>
      <strong>${escapeHtml(candidateName)}</strong> a postulé à votre offre
      <strong>${escapeHtml(jobTitle)}</strong> depuis votre page carrières.
    </p>
    ${emailButton(url, 'Voir la candidature')}
    <p>L'équipe Rabotka Business</p>
  `;
}

/**
 * A business writes to someone who applied on its careers page (« Envoyer
 * un message »): its words as they are, and how to answer it.
 */
export function businessMessageEmail(args: {
  firstName: string;
  businessName: string;
  jobTitle: string;
  body: string;
  /** Where the candidate answers: the member who wrote, or the business. */
  replyTo: string | null;
  language?: MailLanguage;
}): string {
  const paragraphs = escapeHtml(args.body)
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/\n/g, '<br />')}</p>`)
    .join('');
  if (args.language === 'en') {
    return `
    <p>Hello ${escapeHtml(args.firstName)},</p>
    <p>
      ${escapeHtml(args.businessName)} is writing to you about your application for
      <strong>${escapeHtml(args.jobTitle)}</strong>:
    </p>
    <div style="margin:20px 0;padding:16px 20px;border-radius:12px;background:#f1f4f8;">${paragraphs}</div>
    ${
      args.replyTo
        ? `${emailButton(`mailto:${args.replyTo}`, `Reply to ${args.businessName}`)}
    <p style="color:#6b7570;font-size:14px;">You can also write to ${escapeHtml(args.replyTo)}.</p>`
        : ''
    }
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(args.firstName)},</p>
    <p>
      ${escapeHtml(args.businessName)} vous écrit à propos de votre candidature pour
      <strong>${escapeHtml(args.jobTitle)}</strong> :
    </p>
    <div style="margin:20px 0;padding:16px 20px;border-radius:12px;background:#f1f4f8;">${paragraphs}</div>
    ${
      args.replyTo
        ? `${emailButton(`mailto:${args.replyTo}`, `Répondre à ${args.businessName}`)}
    <p style="color:#6b7570;font-size:14px;">Vous pouvez aussi écrire à ${escapeHtml(args.replyTo)}.</p>`
        : ''
    }
  `;
}

/**
 * A business invites someone it kept (a careers-page candidate who agreed,
 * or a CV it analysed) to apply to another of its offers.
 */
export function poolInviteEmail(args: {
  firstName: string;
  businessName: string;
  jobTitle: string;
  url: string;
  language?: MailLanguage;
}): string {
  if (args.language === 'en') {
    return `
    <p>Hello ${escapeHtml(args.firstName)},</p>
    <p>
      ${escapeHtml(args.businessName)} invites you to apply for its job
      <strong>${escapeHtml(args.jobTitle)}</strong>.
    </p>
    ${emailButton(args.url, 'View the job and apply')}
    
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(args.firstName)},</p>
    <p>
      ${escapeHtml(args.businessName)} vous invite à postuler à son offre
      <strong>${escapeHtml(args.jobTitle)}</strong>.
    </p>
    ${emailButton(args.url, 'Voir l’offre et postuler')}
    
  `;
}

/**
 * « Vérifier l'identité »: the business asks the candidate to confirm who they
 * are with their Rabotka account. The status page does the rest.
 */
export function identityRequestEmail(args: {
  firstName: string;
  businessName: string;
  jobTitle: string;
  url: string;
  expiresAt: Date;
  language?: MailLanguage;
}): string {
  const language = args.language ?? 'fr';
  const day = args.expiresAt.toLocaleDateString(
    language === 'en' ? 'en-GB' : 'fr-FR',
    { day: 'numeric', month: 'long', timeZone: 'Africa/Brazzaville' },
  );
  if (language === 'en') {
    return `
    <p>Hello ${escapeHtml(args.firstName)},</p>
    <p>
      ${escapeHtml(args.businessName)} is considering your application for
      <strong>${escapeHtml(args.jobTitle)}</strong> and asks you to confirm
      your identity.
    </p>
    <p>
      You need a Rabotka account that is already verified. Enter your WhatsApp
      number, then approve the request you receive there.
      ${escapeHtml(args.businessName)} does not receive your documents.
    </p>
    ${emailButton(args.url, 'Confirm my identity')}
    <p style="color:#6b7570;font-size:14px;">You have until ${escapeHtml(day)}.</p>
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(args.firstName)},</p>
    <p>
      ${escapeHtml(args.businessName)} étudie votre candidature pour
      <strong>${escapeHtml(args.jobTitle)}</strong> et vous demande de
      confirmer votre identité.
    </p>
    <p>
      Il vous faut un compte Rabotka déjà vérifié. Indiquez votre numéro
      WhatsApp, puis acceptez la demande que vous y recevrez.
      ${escapeHtml(args.businessName)} ne reçoit pas vos documents.
    </p>
    ${emailButton(args.url, 'Confirmer mon identité')}
    <p style="color:#6b7570;font-size:14px;">Vous avez jusqu’au ${escapeHtml(day)}.</p>
  `;
}

/** « Proposition d'emploi »: the terms in short, and the button to answer. */
export function offerLetterEmail(args: {
  firstName: string;
  businessName: string;
  position: string;
  contract: string;
  /** Null: « à convenir ». */
  pay: string | null;
  url: string;
  expiresAt: Date;
  language?: MailLanguage;
}): string {
  const language = args.language ?? 'fr';
  const day = args.expiresAt.toLocaleDateString(
    language === 'en' ? 'en-GB' : 'fr-FR',
    { day: 'numeric', month: 'long', timeZone: 'Africa/Brazzaville' },
  );
  if (language === 'en') {
    return `
    <p>Hello ${escapeHtml(args.firstName)},</p>
    <p>
      ${escapeHtml(args.businessName)} offers you the position of
      <strong>${escapeHtml(args.position)}</strong>
      (${escapeHtml(args.contract)}${args.pay ? `, ${escapeHtml(args.pay)}` : ''}).
    </p>
    
    ${emailButton(args.url, 'See the offer')}
    <p style="color:#6b7570;font-size:14px;">You can accept or decline it until ${escapeHtml(day)}.</p>
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(args.firstName)},</p>
    <p>
      ${escapeHtml(args.businessName)} vous propose le poste de
      <strong>${escapeHtml(args.position)}</strong>
      (${escapeHtml(args.contract)}${args.pay ? `, ${escapeHtml(args.pay)}` : ''}).
    </p>
    
    ${emailButton(args.url, 'Voir la proposition')}
    <p style="color:#6b7570;font-size:14px;">Vous pouvez l’accepter ou la refuser jusqu’au ${escapeHtml(day)}.</p>
  `;
}

/** « Demander des références »: the candidate names their referees on their page. */
export function referencesAskedEmail(args: {
  firstName: string;
  businessName: string;
  jobTitle: string;
  count: number;
  url: string;
  language?: MailLanguage;
}): string {
  const many = args.count > 1;
  if (args.language === 'en') {
    return `
    <p>Hello ${escapeHtml(args.firstName)},</p>
    <p>
      ${escapeHtml(args.businessName)} would like ${many ? `${args.count} references` : 'a reference'}
      for your application for <strong>${escapeHtml(args.jobTitle)}</strong>.
    </p>
    <p>Give the name and e-mail address of ${many ? `${args.count} people` : 'someone'} you have worked with.</p>
    ${emailButton(args.url, 'Add my references')}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(args.firstName)},</p>
    <p>
      ${escapeHtml(args.businessName)} aimerait ${many ? `${args.count} références` : 'une référence'}
      pour votre candidature au poste <strong>${escapeHtml(args.jobTitle)}</strong>.
    </p>
    <p>Indiquez le nom et l’adresse e-mail ${many ? `de ${args.count} personnes` : 'd’une personne'} avec qui vous avez travaillé.</p>
    ${emailButton(args.url, 'Indiquer mes références')}
  `;
}

/** The referee's form, first sent and once more as a reminder. */
export function refereeEmail(args: {
  refereeName: string;
  candidateName: string;
  businessName: string;
  jobTitle: string;
  url: string;
  expiresAt: Date;
  reminder?: boolean;
  language?: MailLanguage;
}): string {
  const en = args.language === 'en';
  const day = args.expiresAt.toLocaleDateString(en ? 'en-GB' : 'fr-FR', {
    day: 'numeric',
    month: 'long',
    timeZone: 'Africa/Brazzaville',
  });
  const candidate = `<strong>${escapeHtml(args.candidateName)}</strong>`;
  if (en) {
    return `
    <p>Hello ${escapeHtml(args.refereeName)},</p>
    <p>
      ${candidate} named you as a reference for their application
      for <strong>${escapeHtml(args.jobTitle)}</strong> at ${escapeHtml(args.businessName)}.
    </p>
    <p>${args.reminder ? 'We have not received your answer yet. ' : ''}Could you answer a few questions about your work together?</p>
    ${emailButton(args.url, 'Answer')}
    <p style="color:#6b7570;font-size:14px;">You have until ${escapeHtml(day)}. If you don't know this person, you can say so on the same page.</p>
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(args.refereeName)},</p>
    <p>
      ${candidate} vous a indiqué comme référence pour sa candidature
      au poste <strong>${escapeHtml(args.jobTitle)}</strong> chez ${escapeHtml(args.businessName)}.
    </p>
    <p>${args.reminder ? 'Nous n’avons pas encore reçu votre réponse. ' : ''}Pouvez-vous répondre à quelques questions sur votre travail ensemble ?</p>
    ${emailButton(args.url, 'Répondre')}
    <p style="color:#6b7570;font-size:14px;">Vous avez jusqu’au ${escapeHtml(day)}. Si vous ne connaissez pas cette personne, vous pouvez le signaler sur la même page.</p>
  `;
}

/** « Envoyer le test »: the candidate takes it from their application page. */
export function practicalTestEmail(args: {
  firstName: string;
  businessName: string;
  jobTitle: string;
  questions: number;
  timeLimitMinutes: number | null;
  expiresAt: Date;
  url: string;
  language?: MailLanguage;
}): string {
  const en = args.language === 'en';
  const day = args.expiresAt.toLocaleDateString(en ? 'en-GB' : 'fr-FR', {
    day: 'numeric',
    month: 'long',
    timeZone: 'Africa/Brazzaville',
  });
  const limit = args.timeLimitMinutes;
  if (en) {
    return `
    <p>Hello ${escapeHtml(args.firstName)},</p>
    <p>
      Following your application for <strong>${escapeHtml(args.jobTitle)}</strong>,
      ${escapeHtml(args.businessName)} invites you to take a test of ${args.questions} question${args.questions > 1 ? 's' : ''}.${limit ? ` You will have ${limit} minute${limit > 1 ? 's' : ''} to answer.` : ''}
    </p>
    ${emailButton(args.url, 'Take the test')}
    <p style="color:#6b7570;font-size:14px;">You have until ${escapeHtml(day)}. Please note: if you leave the page twice, the test ends.</p>
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(args.firstName)},</p>
    <p>
      Suite à votre candidature au poste <strong>${escapeHtml(args.jobTitle)}</strong>,
      ${escapeHtml(args.businessName)} vous invite à passer un test ${args.questions > 1 ? `de ${args.questions} questions` : 'd’une question'}.${limit ? ` Vous aurez ${limit} minute${limit > 1 ? 's' : ''} pour y répondre.` : ''}
    </p>
    ${emailButton(args.url, 'Passer le test')}
    <p style="color:#6b7570;font-size:14px;">Vous avez jusqu’au ${escapeHtml(day)}. Attention : si vous quittez la page deux fois, le test s’arrête.</p>
  `;
}

/** Subjects and preview texts of the e-mails to a careers-page applicant. */
export const externalApplicationSubject = {
  received: (businessName: string, language: MailLanguage = 'fr') =>
    language === 'en'
      ? `Application sent to ${businessName}`
      : `Candidature envoyée à ${businessName}`,
  /** Retained, retention cancelled, refused, closed. */
  update: (businessName: string, language: MailLanguage = 'fr') =>
    language === 'en'
      ? `Your application at ${businessName}`
      : `Votre candidature chez ${businessName}`,
  poolInvite: (
    businessName: string,
    jobTitle: string,
    language: MailLanguage = 'fr',
  ) =>
    language === 'en'
      ? `${businessName} invites you to apply · ${jobTitle}`
      : `${businessName} vous invite à postuler · ${jobTitle}`,
  referencesAsked: (businessName: string, language: MailLanguage = 'fr') =>
    language === 'en'
      ? `${businessName} asks for your references`
      : `${businessName} vous demande des références`,
  practicalTest: (businessName: string, language: MailLanguage = 'fr') =>
    language === 'en'
      ? `${businessName} invites you to take a test`
      : `${businessName} vous invite à passer un test`,
  referee: (
    candidateName: string,
    reminder: boolean,
    language: MailLanguage = 'fr',
  ) =>
    language === 'en'
      ? `${reminder ? 'Reminder: a' : 'A'} reference for ${candidateName}`
      : `${reminder ? 'Rappel : une' : 'Une'} référence pour ${candidateName}`,
  offerLetter: (businessName: string, language: MailLanguage = 'fr') =>
    language === 'en'
      ? `${businessName} offers you a job`
      : `${businessName} vous fait une proposition d’emploi`,
  identity: (businessName: string, language: MailLanguage = 'fr') =>
    language === 'en'
      ? `${businessName} asks you to confirm your identity`
      : `${businessName} vous demande de confirmer votre identité`,
  poolInvitePreview: (jobTitle: string, language: MailLanguage = 'fr') =>
    language === 'en'
      ? `A job for you: ${jobTitle}`
      : `Une offre pour vous : ${jobTitle}`,
};
