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
    <p>The recruiter will get back to you directly if your profile is hired.</p>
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
    <p>Le recruteur revient vers vous directement si votre profil est retenu.</p>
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
      ${escapeHtml(businessName)} has reviewed your application for
      <strong>${escapeHtml(jobTitle)}</strong> and will not take it further.
    </p>
    ${message ? `<p>${escapeHtml(message)}</p>` : ''}
    <p>Thank you for your interest, and all the best.</p>
    ${statusLine(statusUrl, 'en')}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(firstName)},</p>
    <p>
      ${escapeHtml(businessName)} a étudié votre candidature pour
      <strong>${escapeHtml(jobTitle)}</strong> et ne donne pas suite.
    </p>
    ${message ? `<p>${escapeHtml(message)}</p>` : ''}
    <p>Merci de votre intérêt, et bonne continuation.</p>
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
      ${escapeHtml(businessName)} is now closed. Your application could
      therefore not go through.
    </p>
    <p>Thank you for your interest, and all the best.</p>
    ${statusLine(statusUrl, 'en')}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(firstName)},</p>
    <p>
      L'offre <strong>${escapeHtml(jobTitle)}</strong> de
      ${escapeHtml(businessName)} est maintenant fermée. Votre candidature
      n'a donc pas pu aboutir.
    </p>
    <p>Merci de votre intérêt, et bonne continuation.</p>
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
      Good news: ${escapeHtml(businessName)} has hired you for
      <strong>${escapeHtml(jobTitle)}</strong>.
    </p>
    <p>The recruiter will contact you directly for the next steps.</p>
    ${statusLine(statusUrl, 'en')}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(firstName)},</p>
    <p>
      Bonne nouvelle : ${escapeHtml(businessName)} a retenu votre candidature
      pour <strong>${escapeHtml(jobTitle)}</strong>.
    </p>
    <p>Le recruteur vous contacte directement pour la suite.</p>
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
      ${escapeHtml(businessName)} is reversing its decision for
      <strong>${escapeHtml(jobTitle)}</strong>: you are no longer hired for
      now, but your application is still under review.
    </p>
    <p>The recruiter will contact you again if it goes ahead.</p>
    ${statusLine(statusUrl, 'en')}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(firstName)},</p>
    <p>
      ${escapeHtml(businessName)} revient sur sa décision pour
      <strong>${escapeHtml(jobTitle)}</strong> : votre candidature n'est plus
      retenue pour le moment, mais elle reste à l'étude.
    </p>
    <p>Le recruteur vous recontacte s'il donne suite.</p>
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
    <p>
      Thank you for your trust,<br />
      <strong>The Rabotka Business team</strong>
    </p>
  `;
  }
  return `
    <p>Bonjour,</p>
    <p>
      <strong>${escapeHtml(candidateName)}</strong> a postulé à votre offre
      <strong>${escapeHtml(jobTitle)}</strong> depuis votre page carrières.
    </p>
    ${emailButton(url, 'Voir la candidature')}
    <p>
      Merci de votre confiance,<br />
      <strong>L'équipe Rabotka Business</strong>
    </p>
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
    <p style="color:#6b7570;font-size:14px;">Or write to ${escapeHtml(args.replyTo)}.</p>`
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
    <p style="color:#6b7570;font-size:14px;">Ou écrivez à ${escapeHtml(args.replyTo)}.</p>`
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
      ${escapeHtml(args.businessName)} thought of you for its job
      <strong>${escapeHtml(args.jobTitle)}</strong> and invites you to apply.
    </p>
    ${emailButton(args.url, 'View the job and apply')}
    <p style="color:#6b7570;font-size:14px;">Applying only takes a few minutes, without creating an account.</p>
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(args.firstName)},</p>
    <p>
      ${escapeHtml(args.businessName)} a pensé à vous pour son offre
      <strong>${escapeHtml(args.jobTitle)}</strong> et vous invite à postuler.
    </p>
    ${emailButton(args.url, 'Voir l’offre et postuler')}
    <p style="color:#6b7570;font-size:14px;">Postuler ne prend que quelques minutes, sans créer de compte.</p>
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
      your identity with Rabotka.
    </p>
    <p>
      Open your application, enter your WhatsApp number, then approve the
      request you receive on WhatsApp. ${escapeHtml(args.businessName)} only
      learns whether your identity is verified, never your documents.
    </p>
    ${emailButton(args.url, 'Confirm my identity')}
    <p style="color:#6b7570;font-size:14px;">Until ${escapeHtml(day)}. This takes a Rabotka account whose identity is verified.</p>
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(args.firstName)},</p>
    <p>
      ${escapeHtml(args.businessName)} étudie votre candidature pour
      <strong>${escapeHtml(args.jobTitle)}</strong> et vous demande de
      confirmer votre identité avec Rabotka.
    </p>
    <p>
      Ouvrez votre candidature, indiquez votre numéro WhatsApp, puis acceptez
      la demande reçue sur WhatsApp. ${escapeHtml(args.businessName)} saura
      seulement si votre identité est vérifiée, jamais vos documents.
    </p>
    ${emailButton(args.url, 'Confirmer mon identité')}
    <p style="color:#6b7570;font-size:14px;">Jusqu’au ${escapeHtml(day)}. Il faut un compte Rabotka dont l’identité est vérifiée.</p>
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
    <p>Read the full offer, then accept or decline it from your application page.</p>
    ${emailButton(args.url, 'See the offer')}
    <p style="color:#6b7570;font-size:14px;">You can answer until ${escapeHtml(day)}.</p>
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(args.firstName)},</p>
    <p>
      ${escapeHtml(args.businessName)} vous propose le poste de
      <strong>${escapeHtml(args.position)}</strong>
      (${escapeHtml(args.contract)}${args.pay ? `, ${escapeHtml(args.pay)}` : ''}).
    </p>
    <p>Lisez la proposition complète, puis acceptez-la ou refusez-la depuis le suivi de votre candidature.</p>
    ${emailButton(args.url, 'Voir la proposition')}
    <p style="color:#6b7570;font-size:14px;">Vous pouvez répondre jusqu’au ${escapeHtml(day)}.</p>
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
      for your application for <strong>${escapeHtml(args.jobTitle)}</strong>:
      ${many ? 'people' : 'someone'} you worked with who can speak about your work.
    </p>
    <p>Add their name and e-mail address from your application page. They get a short form; what they write goes to the recruiter only.</p>
    ${emailButton(args.url, 'Add my references')}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(args.firstName)},</p>
    <p>
      ${escapeHtml(args.businessName)} aimerait ${many ? `${args.count} références` : 'une référence'}
      pour votre candidature au poste <strong>${escapeHtml(args.jobTitle)}</strong> :
      ${many ? 'des personnes' : 'une personne'} avec qui vous avez travaillé et qui peu${many ? 'vent' : 't'} parler de votre travail.
    </p>
    <p>Indiquez leur nom et leur adresse e-mail depuis le suivi de votre candidature. Elles reçoivent un court formulaire ; leurs réponses vont au recruteur seulement.</p>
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
      ${args.reminder ? 'A reminder: ' : ''}${candidate} named you as a reference for their application
      for <strong>${escapeHtml(args.jobTitle)}</strong> at ${escapeHtml(args.businessName)}.
    </p>
    <p>A few short questions, no account needed. Your answers go to the recruiter only, never to ${escapeHtml(args.candidateName)}.</p>
    ${emailButton(args.url, 'Answer')}
    <p style="color:#6b7570;font-size:14px;">You can answer until ${escapeHtml(day)}. If you don't know this person, say so from the same page.</p>
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(args.refereeName)},</p>
    <p>
      ${args.reminder ? 'Un petit rappel : ' : ''}${candidate} vous a indiqué comme référence pour sa candidature
      au poste <strong>${escapeHtml(args.jobTitle)}</strong> chez ${escapeHtml(args.businessName)}.
    </p>
    <p>Quelques questions courtes, sans compte. Vos réponses vont au recruteur seulement, jamais à ${escapeHtml(args.candidateName)}.</p>
    ${emailButton(args.url, 'Répondre')}
    <p style="color:#6b7570;font-size:14px;">Vous pouvez répondre jusqu’au ${escapeHtml(day)}. Si vous ne connaissez pas cette personne, dites-le depuis la même page.</p>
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
      ${escapeHtml(args.businessName)} invites you to take a short test for your application
      for <strong>${escapeHtml(args.jobTitle)}</strong>: ${args.questions} question${args.questions > 1 ? 's' : ''}${limit ? `, ${limit} minutes once you start` : ''}.
    </p>
    <p>Take it from your application page${limit ? ' when you have the time to do it in one go' : ''}. Stay on the page until you finish: leaving it a second time ends the test.</p>
    ${emailButton(args.url, 'Take the test')}
    <p style="color:#6b7570;font-size:14px;">You can take it until ${escapeHtml(day)}.</p>
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(args.firstName)},</p>
    <p>
      ${escapeHtml(args.businessName)} vous propose un court test pour votre candidature
      au poste <strong>${escapeHtml(args.jobTitle)}</strong> : ${args.questions} question${args.questions > 1 ? 's' : ''}${limit ? `, ${limit} minutes une fois commencé` : ''}.
    </p>
    <p>Passez-le depuis le suivi de votre candidature${limit ? ', quand vous avez le temps de le faire d’une traite' : ''}. Restez sur la page jusqu’à la fin : la quitter une deuxième fois termine le test.</p>
    ${emailButton(args.url, 'Passer le test')}
    <p style="color:#6b7570;font-size:14px;">Vous pouvez le passer jusqu’au ${escapeHtml(day)}.</p>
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
      ? `${businessName} invites you to a test`
      : `${businessName} vous propose un test`,
  referee: (
    candidateName: string,
    reminder: boolean,
    language: MailLanguage = 'fr',
  ) =>
    language === 'en'
      ? `${reminder ? 'Reminder: ' : ''}a reference for ${candidateName}`
      : `${reminder ? 'Rappel : ' : ''}une référence pour ${candidateName}`,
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
