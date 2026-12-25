import { emailButton, escapeHtml, type MailLanguage } from './layout';

/**
 * What happens in a business's space while nobody is looking at it: a new
 * Rabotka applicant, a new message. A business is never reached on WhatsApp,
 * so these e-mails (and the in-app feed) are how it hears of them. Paced by
 * the sender: one per offer, or per conversation, for a while.
 */

/** How every e-mail to a business closes, before any small print. */
function signOff(language: MailLanguage): string {
  return language === 'en'
    ? '<p>The Rabotka Business team</p>'
    : "<p>L'équipe Rabotka Business</p>";
}

export function businessNewApplicationEmail(
  name: string,
  workerName: string,
  jobTitle: string,
  url: string,
  language: MailLanguage = 'fr',
): string {
  if (language === 'en') {
    return `
    <p>Hello${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>
      <strong>${escapeHtml(workerName)}</strong> applied to your job
      <strong>${escapeHtml(jobTitle)}</strong> on Rabotka.
    </p>
    
    ${emailButton(url, 'View the candidates')}
    ${signOff('en')}
  `;
  }
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>
      <strong>${escapeHtml(workerName)}</strong> a postulé à votre offre
      <strong>${escapeHtml(jobTitle)}</strong> sur Rabotka.
    </p>
    
    ${emailButton(url, 'Voir les candidats')}
    ${signOff('fr')}
  `;
}

export function businessNewMessageEmail(
  name: string,
  senderName: string,
  jobTitle: string | null,
  url: string,
  language: MailLanguage = 'fr',
): string {
  if (language === 'en') {
    return `
    <p>Hello${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>
      <strong>${escapeHtml(senderName)}</strong> wrote to you${
        jobTitle ? ` about <strong>${escapeHtml(jobTitle)}</strong>` : ''
      }.
    </p>
    ${emailButton(url, 'Read the message')}
    ${signOff('en')}
  `;
  }
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>
      <strong>${escapeHtml(senderName)}</strong> vous a écrit${
        jobTitle ? ` au sujet de <strong>${escapeHtml(jobTitle)}</strong>` : ''
      }.
    </p>
    ${emailButton(url, 'Lire le message')}
    ${signOff('fr')}
  `;
}

export function businessNewApplicationSubject(
  jobTitle: string,
  language: MailLanguage = 'fr',
): string {
  return language === 'en'
    ? `New application: ${jobTitle}`
    : `Nouvelle candidature : ${jobTitle}`;
}

export function businessNewMessageSubject(
  senderName: string,
  language: MailLanguage = 'fr',
): string {
  return language === 'en'
    ? `New message from ${senderName}`
    : `Nouveau message de ${senderName}`;
}

export function businessCvExpiringSubject(
  language: MailLanguage = 'fr',
): string {
  return language === 'en'
    ? 'Some CVs will be deleted soon'
    : 'Des CV vont bientôt être supprimés';
}

/** CVs of closed offers (or analyses) reach the end of their time in a month. */
export function businessCvExpiringEmail(
  name: string,
  items: { title: string; until: Date; url: string }[],
  language: MailLanguage = 'fr',
): string {
  const day = (d: Date) =>
    d.toLocaleDateString(language === 'en' ? 'en-GB' : 'fr-FR', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'Africa/Brazzaville',
    });
  const list = items
    .map(
      (i) =>
        `<li><a href="${escapeHtml(i.url)}">${escapeHtml(i.title)}</a>${
          language === 'en' ? ': from' : ' : à partir du'
        } ${escapeHtml(day(i.until))}</li>`,
    )
    .join('');
  if (language === 'en') {
    return `
    <p>Hello${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>
      The CVs of these closed jobs will soon be deleted, along with the
      candidates' contact details and conversations. Scores and opinions are
      kept.
    </p>
    <ul>${list}</ul>
    <p>Download the ones you still need. If you reopen a job, its CVs are kept.</p>
    ${emailButton(items[0].url, 'View these CVs')}
    ${signOff('en')}
  `;
  }
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>
      Les CV de ces offres fermées seront bientôt supprimés, avec les
      coordonnées et les conversations des candidats. Les notes et les avis
      sont conservés.
    </p>
    <ul>${list}</ul>
    <p>Téléchargez ceux dont vous avez encore besoin. Si vous rouvrez une offre, ses CV sont conservés.</p>
    ${emailButton(items[0].url, 'Voir ces CV')}
    ${signOff('fr')}
  `;
}

/** What a candidate did with a « Proposition d'emploi ». */
export type OfferLetterOutcomeMail =
  'ACCEPTED' | 'DECLINED' | 'EXPIRED' | 'NO_SEAT';

export function businessOfferLetterSubject(
  workerName: string,
  outcome: OfferLetterOutcomeMail,
  language: MailLanguage = 'fr',
): string {
  const en = {
    ACCEPTED: `${workerName} accepted your job offer`,
    DECLINED: `${workerName} declined your job offer`,
    EXPIRED: `${workerName} did not answer your job offer`,
    NO_SEAT: `${workerName} wants to accept, but every post is taken`,
  };
  const fr = {
    ACCEPTED: `${workerName} a accepté votre proposition d’emploi`,
    DECLINED: `${workerName} a refusé votre proposition d’emploi`,
    EXPIRED: `${workerName} n’a pas répondu à votre proposition d’emploi`,
    NO_SEAT: `${workerName} veut accepter, mais tous les postes sont pourvus`,
  };
  return (language === 'en' ? en : fr)[outcome];
}

export function businessOfferLetterEmail(
  name: string,
  workerName: string,
  jobTitle: string,
  outcome: OfferLetterOutcomeMail,
  url: string,
  language: MailLanguage = 'fr',
): string {
  const who = `<strong>${escapeHtml(workerName)}</strong>`;
  const job = `<strong>${escapeHtml(jobTitle)}</strong>`;
  if (language === 'en') {
    const line = {
      ACCEPTED: `${who} accepted your job offer for ${job}. Their application is now selected.`,
      DECLINED: `${who} declined your job offer for ${job}. You can send a new offer or turn down the application.`,
      EXPIRED: `${who} did not answer your job offer for ${job} in time.`,
      NO_SEAT: `${who} wants to accept your job offer for ${job}, but every post is already taken. Free a post or cancel the offer.`,
    }[outcome];
    return `
    <p>Hello${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>${line}</p>
    ${emailButton(url, 'Open the application')}
    ${signOff('en')}
  `;
  }
  const line = {
    ACCEPTED: `${who} a accepté votre proposition d’emploi pour ${job}. Sa candidature est retenue.`,
    DECLINED: `${who} a refusé votre proposition d’emploi pour ${job}. Vous pouvez faire une nouvelle proposition ou refuser la candidature.`,
    EXPIRED: `${who} n’a pas répondu à temps à votre proposition d’emploi pour ${job}.`,
    NO_SEAT: `${who} veut accepter votre proposition d’emploi pour ${job}, mais tous les postes sont déjà pourvus. Libérez un poste ou annulez la proposition.`,
  }[outcome];
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>${line}</p>
    ${emailButton(url, 'Voir la candidature')}
    ${signOff('fr')}
  `;
}

export function businessWaitingSubject(
  count: number,
  language: MailLanguage = 'fr',
): string {
  if (language === 'en') {
    return count === 1
      ? 'An application is waiting for your answer'
      : `${count} applications are waiting for your answer`;
  }
  return count === 1
    ? 'Une candidature attend votre réponse'
    : `${count} candidatures attendent votre réponse`;
}

/** « Rappel hebdomadaire », switched on by the business. */
export function businessWaitingEmail(
  name: string,
  count: number,
  days: number,
  url: string,
  language: MailLanguage = 'fr',
): string {
  if (language === 'en') {
    return `
    <p>Hello${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>
      <strong>${count}</strong> ${count === 1 ? 'candidate has' : 'candidates have'}
      been waiting for more than ${days} days for an answer on your open jobs.
    </p>
    
    ${emailButton(url, 'See the applications')}
    ${signOff('en')}
    <p style="color:#6b7570;font-size:14px;">You can turn off this Monday reminder on the Organisation page.</p>
  `;
  }
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>
      <strong>${count}</strong> ${count === 1 ? 'candidat attend' : 'candidats attendent'}
      depuis plus de ${days} jours une réponse sur vos offres en ligne.
    </p>
    
    ${emailButton(url, 'Voir les candidatures')}
    ${signOff('fr')}
    <p style="color:#6b7570;font-size:14px;">Vous pouvez désactiver ce rappel du lundi sur la page Organisation.</p>
  `;
}

export function businessReferenceSubject(
  refereeName: string,
  workerName: string,
  answered: boolean,
  language: MailLanguage = 'fr',
): string {
  if (language === 'en') {
    return answered
      ? `${refereeName} answered about ${workerName}`
      : `${refereeName} would rather not answer about ${workerName}`;
  }
  return answered
    ? `${refereeName} a répondu à propos de ${workerName}`
    : `${refereeName} préfère ne pas répondre à propos de ${workerName}`;
}

/** A referee answered (or declined) the form the candidate sent them to. */
export function businessReferenceEmail(
  name: string,
  refereeName: string,
  workerName: string,
  jobTitle: string,
  answered: boolean,
  url: string,
  language: MailLanguage = 'fr',
): string {
  const referee = `<strong>${escapeHtml(refereeName)}</strong>`;
  const who = `<strong>${escapeHtml(workerName)}</strong>`;
  const job = `<strong>${escapeHtml(jobTitle)}</strong>`;
  if (language === 'en') {
    return `
    <p>Hello${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>${
      answered
        ? `${referee} has answered your questions about ${who}, who applied for ${job}.`
        : `${referee} would rather not answer about ${who}, who applied for ${job}.`
    }</p>
    ${emailButton(url, 'Open the application')}
    ${signOff('en')}
    
  `;
  }
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>${
      answered
        ? `${referee} a répondu à vos questions sur ${who}, pour le poste ${job}.`
        : `${referee} préfère ne pas répondre à propos de ${who}, pour le poste ${job}.`
    }</p>
    ${emailButton(url, 'Ouvrir la candidature')}
    ${signOff('fr')}
    
  `;
}

export function businessTestSubject(
  workerName: string,
  score: number,
  language: MailLanguage = 'fr',
): string {
  return language === 'en'
    ? `${workerName} took the test: ${score}/100`
    : `${workerName} a passé le test : ${score}/100`;
}

/**
 * A candidate handed in their « Test pratique », their time ran out, or they
 * left the page once too often.
 */
export function businessTestEmail(
  name: string,
  workerName: string,
  jobTitle: string,
  score: number,
  ended: 'SUBMITTED' | 'TIME_UP' | 'LEFT_PAGE',
  url: string,
  language: MailLanguage = 'fr',
): string {
  const who = `<strong>${escapeHtml(workerName)}</strong>`;
  const job = `<strong>${escapeHtml(jobTitle)}</strong>`;
  if (language === 'en') {
    return `
    <p>Hello${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>${
      ended === 'LEFT_PAGE'
        ? `${who} left the ${job} test page, which ended the test. The answers they saved score <strong>${score}/100</strong>.`
        : ended === 'TIME_UP'
          ? `${who} ran out of time on the ${job} test. The answers they saved score <strong>${score}/100</strong>.`
          : `${who} finished the ${job} test and scored <strong>${score}/100</strong>.`
    }</p>
    ${emailButton(url, 'See the answers')}
    ${signOff('en')}
  `;
  }
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>${
      ended === 'LEFT_PAGE'
        ? `${who} a quitté la page du test ${job}, ce qui y a mis fin. Ses réponses enregistrées obtiennent <strong>${score}/100</strong>.`
        : ended === 'TIME_UP'
          ? `Le temps du test ${job} de ${who} est écoulé. Ses réponses enregistrées obtiennent <strong>${score}/100</strong>.`
          : `${who} a terminé le test ${job} et obtient <strong>${score}/100</strong>.`
    }</p>
    ${emailButton(url, 'Voir les réponses')}
    ${signOff('fr')}
  `;
}

// ── Offer approval (ATS plan, item 13) ──────────────────────────────────

export function offerApprovalRequestedSubject(
  jobTitle: string,
  language: MailLanguage = 'fr',
): string {
  return language === 'en'
    ? `A job to approve: ${jobTitle}`
    : `Une offre à valider : ${jobTitle}`;
}

/** To the administrators: a Recruteur's offer waits for them. */
export function offerApprovalRequestedEmail(
  name: string,
  memberName: string | null,
  jobTitle: string,
  url: string,
  language: MailLanguage = 'fr',
): string {
  if (language === 'en') {
    return `
    <p>Hello${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>
      ${memberName ? `<strong>${escapeHtml(memberName)}</strong>` : 'A recruiter'} wrote the job
      <strong>${escapeHtml(jobTitle)}</strong>. It will go online once an administrator approves it.
    </p>
    ${emailButton(url, 'Review the job')}
    ${signOff('en')}
    
  `;
  }
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>
      ${memberName ? `<strong>${escapeHtml(memberName)}</strong>` : 'Un recruteur'} a écrit l'offre
      <strong>${escapeHtml(jobTitle)}</strong>. Elle sera mise en ligne dès qu'un administrateur l'aura validée.
    </p>
    ${emailButton(url, "Voir l'offre")}
    ${signOff('fr')}
    
  `;
}

export function offerApprovalDecidedSubject(
  jobTitle: string,
  approved: boolean,
  language: MailLanguage = 'fr',
): string {
  if (language === 'en') {
    return approved
      ? `Your job is online: ${jobTitle}`
      : `Your job needs changes: ${jobTitle}`;
  }
  return approved
    ? `Votre offre est en ligne : ${jobTitle}`
    : `Votre offre est à revoir : ${jobTitle}`;
}

/** To the Recruteur who wrote it: approved, or sent back with the reason. */
export function offerApprovalDecidedEmail(
  name: string,
  jobTitle: string,
  approved: boolean,
  reason: string | null,
  url: string,
  language: MailLanguage = 'fr',
): string {
  const why = reason
    ? `<p style="padding:12px 16px;background:#f4f6f3;border-radius:12px;">${escapeHtml(reason)}</p>`
    : '';
  if (language === 'en') {
    return `
    <p>Hello${name ? ` ${escapeHtml(name)}` : ''},</p>
    ${
      approved
        ? `<p>Your job <strong>${escapeHtml(jobTitle)}</strong> has been approved and is now online.</p>`
        : `<p>Your job <strong>${escapeHtml(jobTitle)}</strong> needs changes before it can go online.</p>${why}<p>Edit it, then send it again for approval.</p>`
    }
    ${emailButton(url, 'Open the job')}
    ${signOff('en')}
  `;
  }
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    ${
      approved
        ? `<p>Votre offre <strong>${escapeHtml(jobTitle)}</strong> a été validée et est maintenant en ligne.</p>`
        : `<p>Votre offre <strong>${escapeHtml(jobTitle)}</strong> est à revoir avant d'être mise en ligne.</p>${why}<p>Modifiez-la, puis renvoyez-la pour validation.</p>`
    }
    ${emailButton(url, "Ouvrir l'offre")}
    ${signOff('fr')}
  `;
}
