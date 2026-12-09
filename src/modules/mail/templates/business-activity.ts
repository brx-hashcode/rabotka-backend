import { emailButton, escapeHtml, type MailLanguage } from './layout';

/**
 * What happens in a business's space while nobody is looking at it: a new
 * Rabotka applicant, a new message. A business is never reached on WhatsApp,
 * so these e-mails (and the in-app feed) are how it hears of them. Paced by
 * the sender: one per offer, or per conversation, for a while.
 */

/** How every e-mail to a business closes, before any small print. */
function thanks(language: MailLanguage): string {
  return language === 'en'
    ? `<p>Thank you for your trust,<br /><strong>The Rabotka Business team</strong></p>`
    : `<p>Merci de votre confiance,<br /><strong>L'équipe Rabotka Business</strong></p>`;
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
    <p>Find all its candidates on the job, ranked from most to least suited.</p>
    ${emailButton(url, 'View the candidates')}
    <p>
      Thank you for your trust,<br />
      <strong>The Rabotka Business team</strong>
    </p>
  `;
  }
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>
      <strong>${escapeHtml(workerName)}</strong> a postulé à votre offre
      <strong>${escapeHtml(jobTitle)}</strong> sur Rabotka.
    </p>
    <p>Retrouvez sur l'offre tous ses candidats, classés du plus adapté au moins adapté.</p>
    ${emailButton(url, 'Voir les candidats')}
    <p>
      Merci de votre confiance,<br />
      <strong>L'équipe Rabotka Business</strong>
    </p>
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
    <p>
      Thank you for your trust,<br />
      <strong>The Rabotka Business team</strong>
    </p>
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
    <p>
      Merci de votre confiance,<br />
      <strong>L'équipe Rabotka Business</strong>
    </p>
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
        `<li><a href="${escapeHtml(i.url)}">${escapeHtml(i.title)}</a> : ${
          language === 'en' ? 'from' : 'à partir du'
        } ${escapeHtml(day(i.until))}</li>`,
    )
    .join('');
  if (language === 'en') {
    return `
    <p>Hello${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>
      The CVs of these jobs reach the end of the time they are kept after
      closing. Their files, contact details and conversations will be deleted;
      scores and opinions stay.
    </p>
    <ul>${list}</ul>
    <p>Reopening a job keeps its CVs. Download the ones you still need.</p>
    ${emailButton(items[0].url, 'View these CVs')}
    <p>
      Thank you for your trust,<br />
      <strong>The Rabotka Business team</strong>
    </p>
  `;
  }
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>
      Les CV de ces offres arrivent au bout de leur durée de conservation
      après la clôture. Leurs fichiers, coordonnées et conversations seront
      supprimés ; les notes et les avis restent.
    </p>
    <ul>${list}</ul>
    <p>Rouvrir une offre garde ses CV. Téléchargez ceux dont vous avez encore besoin.</p>
    ${emailButton(items[0].url, 'Voir ces CV')}
    <p>
      Merci de votre confiance,<br />
      <strong>L'équipe Rabotka Business</strong>
    </p>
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
      ACCEPTED: `${who} accepted your job offer for ${job}: their application is now retained.`,
      DECLINED: `${who} declined your job offer for ${job}. Their application stays where it was: you can send a new offer or turn them down.`,
      EXPIRED: `${who} did not answer your job offer for ${job} in time. Their application stays where it was.`,
      NO_SEAT: `${who} wants to accept your job offer for ${job}, but every post is already taken. Free a post or cancel the offer.`,
    }[outcome];
    return `
    <p>Hello${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>${line}</p>
    ${emailButton(url, 'Open the application')}
    <p>
      Thank you for your trust,<br />
      <strong>The Rabotka Business team</strong>
    </p>
  `;
  }
  const line = {
    ACCEPTED: `${who} a accepté votre proposition d’emploi pour ${job} : sa candidature est retenue.`,
    DECLINED: `${who} a refusé votre proposition d’emploi pour ${job}. Sa candidature reste où elle était : vous pouvez faire une nouvelle proposition ou refuser la candidature.`,
    EXPIRED: `${who} n’a pas répondu à temps à votre proposition d’emploi pour ${job}. Sa candidature reste où elle était.`,
    NO_SEAT: `${who} veut accepter votre proposition d’emploi pour ${job}, mais tous les postes sont déjà pourvus. Libérez un poste ou annulez la proposition.`,
  }[outcome];
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>${line}</p>
    ${emailButton(url, 'Voir la candidature')}
    <p>
      Merci de votre confiance,<br />
      <strong>L'équipe Rabotka Business</strong>
    </p>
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
    <p>A quick answer, even a no, keeps your page’s reputation good.</p>
    ${emailButton(url, 'See the applications')}
    ${thanks('en')}
    <p style="color:#6b7570;font-size:14px;">You get this e-mail every Monday because the weekly reminder is on (Organisation page).</p>
  `;
  }
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>
      <strong>${count}</strong> ${count === 1 ? 'candidat attend' : 'candidats attendent'}
      depuis plus de ${days} jours une réponse sur vos offres en ligne.
    </p>
    <p>Une réponse rapide, même négative, garde la bonne réputation de votre page.</p>
    ${emailButton(url, 'Voir les candidatures')}
    ${thanks('fr')}
    <p style="color:#6b7570;font-size:14px;">Vous recevez cet e-mail chaque lundi car le rappel hebdomadaire est activé (page Organisation).</p>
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
        ? `${referee}, a reference named by ${who} for ${job}, has answered.`
        : `${referee}, a reference named by ${who} for ${job}, would rather not answer.`
    }</p>
    ${emailButton(url, 'Open the application')}
    ${thanks('en')}
    <p style="color:#6b7570;font-size:14px;">The candidate never sees what a reference wrote.</p>
  `;
  }
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>${
      answered
        ? `${referee}, référence indiquée par ${who} pour ${job}, a répondu.`
        : `${referee}, référence indiquée par ${who} pour ${job}, préfère ne pas répondre.`
    }</p>
    ${emailButton(url, 'Ouvrir la candidature')}
    ${thanks('fr')}
    <p style="color:#6b7570;font-size:14px;">Le candidat ne voit jamais ce qu’une référence a écrit.</p>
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
        ? `${who} left the ${job} test page, so the test ended: the answers they saved score <strong>${score}/100</strong>.`
        : ended === 'TIME_UP'
          ? `${who}'s time for the ${job} test ran out: the answers they saved score <strong>${score}/100</strong>.`
          : `${who} finished the ${job} test: <strong>${score}/100</strong>.`
    }</p>
    ${emailButton(url, 'See the answers')}
    ${thanks('en')}
  `;
  }
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>${
      ended === 'LEFT_PAGE'
        ? `${who} a quitté la page du test ${job}, qui s’est donc terminé : ses réponses enregistrées obtiennent <strong>${score}/100</strong>.`
        : ended === 'TIME_UP'
          ? `Le temps du test ${job} de ${who} est écoulé : ses réponses enregistrées obtiennent <strong>${score}/100</strong>.`
          : `${who} a terminé le test ${job} : <strong>${score}/100</strong>.`
    }</p>
    ${emailButton(url, 'Voir les réponses')}
    ${thanks('fr')}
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
      <strong>${escapeHtml(jobTitle)}</strong>. It goes online, on your careers page and on Rabotka, as soon as an administrator approves it.
    </p>
    ${emailButton(url, 'Review the job')}
    ${thanks('en')}
    <p style="color:#6b7570;font-size:14px;">Your organisation asks for recruiters’ jobs to be approved (Team page).</p>
  `;
  }
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    <p>
      ${memberName ? `<strong>${escapeHtml(memberName)}</strong>` : 'Un recruteur'} a écrit l'offre
      <strong>${escapeHtml(jobTitle)}</strong>. Elle sera en ligne, sur votre page carrières et sur Rabotka, dès qu'un administrateur la valide.
    </p>
    ${emailButton(url, "Voir l'offre")}
    ${thanks('fr')}
    <p style="color:#6b7570;font-size:14px;">Votre organisation demande que les offres des recruteurs soient validées (page Équipe).</p>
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
        ? `<p>Your job <strong>${escapeHtml(jobTitle)}</strong> was approved: it is online.</p>`
        : `<p>Your job <strong>${escapeHtml(jobTitle)}</strong> was not approved yet.</p>${why}<p>Edit it, then send it again for approval.</p>`
    }
    ${emailButton(url, 'Open the job')}
    ${thanks('en')}
  `;
  }
  return `
    <p>Bonjour${name ? ` ${escapeHtml(name)}` : ''},</p>
    ${
      approved
        ? `<p>Votre offre <strong>${escapeHtml(jobTitle)}</strong> a été validée : elle est en ligne.</p>`
        : `<p>Votre offre <strong>${escapeHtml(jobTitle)}</strong> n'a pas encore été validée.</p>${why}<p>Modifiez-la, puis renvoyez-la pour validation.</p>`
    }
    ${emailButton(url, "Ouvrir l'offre")}
    ${thanks('fr')}
  `;
}
