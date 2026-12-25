import { emailButton, escapeHtml, type MailLanguage } from './layout';

/**
 * Business subscription messages. By email (and in-app), never WhatsApp;
 * sent with the layout's « Business » label, signed by Rabotka Business.
 */

const SIGN_OFF = "<p>L'équipe Rabotka Business</p>";

const SIGN_OFF_EN = '<p>The Rabotka Business team</p>';

function frDate(date: Date): string {
  return date.toLocaleDateString('fr-FR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Africa/Brazzaville',
  });
}

function enDate(date: Date): string {
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Africa/Brazzaville',
  });
}

export function businessTrialStartedEmail(
  name: string,
  p: {
    businessName: string;
    planName: string;
    endsAt: Date;
    url: string;
    /** The reader's language; French unless said. */
    language?: MailLanguage;
  },
): string {
  if (p.language === 'en') {
    return `
    <p>Hello ${escapeHtml(name)},</p>

    <p>
      <strong>${escapeHtml(p.businessName)}</strong> is verified. Your free
      trial of the <strong>${escapeHtml(p.planName)}</strong> plan starts
      today and runs until <strong>${enDate(p.endsAt)}</strong>.
    </p>

    <p>
      You can now publish your jobs. To continue after the trial, choose a
      plan in the “Subscription” section.
    </p>

    ${emailButton(p.url, 'View my subscription')}
    ${SIGN_OFF_EN}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>
      <strong>${escapeHtml(p.businessName)}</strong> est vérifiée. Votre essai
      gratuit de la formule <strong>${escapeHtml(p.planName)}</strong> commence
      aujourd'hui et dure jusqu'au <strong>${frDate(p.endsAt)}</strong>.
    </p>

    <p>
      Vous pouvez publier vos offres. Pour continuer après l'essai, choisissez
      une formule dans la rubrique « Abonnement ».
    </p>

    ${emailButton(p.url, 'Voir mon abonnement')}
    ${SIGN_OFF}
  `;
}

export function businessSubscriptionActiveEmail(
  name: string,
  p: {
    planName: string;
    periodLabel: string;
    startsAt: Date;
    endsAt: Date;
    url: string;
    /** The reader's language; French unless said. */
    language?: MailLanguage;
  },
): string {
  const later = p.startsAt.getTime() > Date.now() + 60_000;
  if (p.language === 'en') {
    return `
    <p>Hello ${escapeHtml(name)},</p>

    <p>
      Thank you, we have received your payment. Your
      <strong>${escapeHtml(p.planName)}</strong> subscription
      (${escapeHtml(p.periodLabel)})
      ${
        later
          ? `will start on <strong>${enDate(p.startsAt)}</strong>, when the current period ends, and run`
          : 'is active'
      }
      until <strong>${enDate(p.endsAt)}</strong>.
    </p>

    <p>Your invoice is in your workspace.</p>

    ${emailButton(p.url, 'View my subscription')}
    ${SIGN_OFF_EN}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>
      Merci, nous avons bien reçu votre paiement. Votre abonnement
      <strong>${escapeHtml(p.planName)}</strong> (${escapeHtml(p.periodLabel)})
      ${
        later
          ? `commencera le <strong>${frDate(p.startsAt)}</strong>, à la fin de la période en cours, et durera`
          : 'est actif'
      }
      jusqu'au <strong>${frDate(p.endsAt)}</strong>.
    </p>

    <p>Votre facture est dans votre espace.</p>

    ${emailButton(p.url, 'Voir mon abonnement')}
    ${SIGN_OFF}
  `;
}

export function businessCreditsAddedEmail(
  name: string,
  p: {
    what: string;
    expiresAt: Date;
    url: string;
    /** The reader's language; French unless said. */
    language?: MailLanguage;
  },
): string {
  if (p.language === 'en') {
    return `
    <p>Hello ${escapeHtml(name)},</p>

    <p>
      Thank you, we have received your payment. Your pack adds
      <strong>${escapeHtml(p.what)}</strong> to your plan, to be used until <strong>${enDate(p.expiresAt)}</strong>.
    </p>

    <p>
      The pack is used after what your plan includes. Your invoice is in your
      workspace.
    </p>

    ${emailButton(p.url, 'View my subscription')}
    ${SIGN_OFF_EN}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>
      Merci, nous avons bien reçu votre paiement. Votre pack ajoute
      <strong>${escapeHtml(p.what)}</strong> à votre formule, à utiliser jusqu'au <strong>${frDate(p.expiresAt)}</strong>.
    </p>

    <p>
      Le pack est utilisé après ce que votre formule comprend. Votre facture est
      dans votre espace.
    </p>

    ${emailButton(p.url, 'Voir mon abonnement')}
    ${SIGN_OFF}
  `;
}

/** Few of the period's CVs to analyse are left (`left` > 0), or none. */
export function businessCvQuotaEmail(
  name: string,
  p: {
    left: number;
    /** Candidates whose CV waits for an analysis, once none are left. */
    waiting: number;
    /** When the plan's CVs start again, or the period ends. */
    until: Date;
    /** `until` brings new CVs; otherwise it only ends the subscription. */
    renews?: boolean;
    /** A pack of CVs is on sale for this business. */
    pack: boolean;
    url: string;
    /** The reader's language; French unless said. */
    language?: MailLanguage;
  },
): string {
  if (p.language === 'en') {
    const wait =
      p.waiting > 0
        ? `<strong>${p.waiting} candidate${p.waiting > 1 ? 's' : ''}</strong> ${p.waiting > 1 ? 'are' : 'is'} waiting for an analysis. `
        : '';
    return `
    <p>Hello ${escapeHtml(name)},</p>

    <p>
      ${
        p.left > 0
          ? `You have <strong>${p.left} CV ${p.left > 1 ? 'analyses' : 'analysis'}</strong> left until <strong>${enDate(p.until)}</strong>.`
          : `You have used all your CV analyses. ${p.renews ? 'The next ones arrive on' : 'Your current period ends on'} <strong>${enDate(p.until)}</strong>.`
      }
    </p>

    <p>
      ${p.left > 0 ? 'After that, new CVs will no longer be analysed.' : `${wait}New CVs are no longer analysed, but candidates can still apply.`}
      To continue${p.left > 0 ? '' : ' now'}, ${p.pack ? 'buy a pack of CVs or change plan' : 'choose a higher plan'}.
    </p>

    ${emailButton(p.url, p.pack ? 'Buy a pack of CVs' : 'See the plans')}
    ${SIGN_OFF_EN}
  `;
  }
  const wait =
    p.waiting > 0
      ? `<strong>${p.waiting} candidat${p.waiting > 1 ? 's' : ''}</strong> ${p.waiting > 1 ? 'attendent' : 'attend'} une analyse. `
      : '';
  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>
      ${
        p.left > 0
          ? `Il vous reste <strong>${p.left} analyse${p.left > 1 ? 's' : ''} de CV</strong> jusqu'au <strong>${frDate(p.until)}</strong>.`
          : `Vous avez utilisé toutes vos analyses de CV. ${p.renews ? 'Les prochaines arrivent le' : 'Votre période en cours se termine le'} <strong>${frDate(p.until)}</strong>.`
      }
    </p>

    <p>
      ${p.left > 0 ? 'Ensuite, les nouveaux CV ne seront plus analysés.' : `${wait}Les nouveaux CV ne sont plus analysés, mais les candidats peuvent toujours postuler.`}
      Pour continuer${p.left > 0 ? '' : ' dès maintenant'}, ${p.pack ? 'achetez un pack de CV ou changez de formule' : 'choisissez une formule supérieure'}.
    </p>

    ${emailButton(p.url, p.pack ? 'Acheter un pack de CV' : 'Voir les formules')}
    ${SIGN_OFF}
  `;
}

export function businessSubscriptionExpiringEmail(
  name: string,
  p: {
    planName: string;
    endsAt: Date;
    trial: boolean;
    url: string;
    /** The reader's language; French unless said. */
    language?: MailLanguage;
  },
): string {
  if (p.language === 'en') {
    return `
    <p>Hello ${escapeHtml(name)},</p>

    <p>
      ${p.trial ? 'Your free trial' : `Your <strong>${escapeHtml(p.planName)}</strong> subscription`}
      ends on <strong>${enDate(p.endsAt)}</strong>.
    </p>

    <p>
      ${p.trial ? 'Choose a plan' : 'Renew it'} to keep publishing jobs and to keep your
      included contacts. If you do it before then, you keep the remaining days.
    </p>

    ${emailButton(p.url, p.trial ? 'Choose my plan' : 'Renew')}
    ${SIGN_OFF_EN}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>
      ${p.trial ? 'Votre essai gratuit' : `Votre abonnement <strong>${escapeHtml(p.planName)}</strong>`}
      se termine le <strong>${frDate(p.endsAt)}</strong>.
    </p>

    <p>
      ${p.trial ? 'Choisissez une formule' : 'Renouvelez-le'} pour continuer à publier
      des offres et garder vos contacts inclus. Si vous le faites avant, les
      jours restants sont conservés.
    </p>

    ${emailButton(p.url, p.trial ? 'Choisir ma formule' : 'Renouveler')}
    ${SIGN_OFF}
  `;
}

export function businessSubscriptionExpiredEmail(
  name: string,
  p: {
    planName: string;
    trial: boolean;
    url: string;
    withdrawn?: boolean;
    /** The reader's language; French unless said. */
    language?: MailLanguage;
  },
): string {
  if (p.language === 'en') {
    return `
    <p>Hello ${escapeHtml(name)},</p>

    <p>
      ${p.trial ? 'Your free trial' : `Your <strong>${escapeHtml(p.planName)}</strong> subscription`}
      has ended.${p.withdrawn ? ' This plan is no longer offered.' : ''}
    </p>

    <p>
      Your published jobs stay visible, but you can no longer publish new
      ones and every contact is now paid. To continue, choose a plan.
    </p>

    ${emailButton(p.url, 'Choose my plan')}
    ${SIGN_OFF_EN}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>
      ${p.trial ? 'Votre essai gratuit' : `Votre abonnement <strong>${escapeHtml(p.planName)}</strong>`}
      est terminé.${p.withdrawn ? ' Cette formule n’est plus proposée.' : ''}
    </p>

    <p>
      Vos offres publiées restent visibles, mais vous ne pouvez plus en publier
      de nouvelles et chaque contact devient payant. Pour continuer,
      choisissez une formule.
    </p>

    ${emailButton(p.url, 'Choisir ma formule')}
    ${SIGN_OFF}
  `;
}

/** An admin assigned a plan by hand: nothing was paid, so no invoice line. */
export function businessSubscriptionGrantedEmail(
  name: string,
  p: {
    planName: string;
    periodLabel: string;
    startsAt: Date;
    endsAt: Date;
    url: string;
    /** The reader's language; French unless said. */
    language?: MailLanguage;
  },
): string {
  const later = p.startsAt.getTime() > Date.now() + 60_000;
  if (p.language === 'en') {
    return `
    <p>Hello ${escapeHtml(name)},</p>

    <p>
      We are offering you the
      <strong>${escapeHtml(p.planName)}</strong> plan (${escapeHtml(p.periodLabel)})
      free of charge. It
      ${
        later
          ? `will start on <strong>${enDate(p.startsAt)}</strong>, when the current period ends, and run`
          : 'is active'
      }
      until <strong>${enDate(p.endsAt)}</strong>.
    </p>

    

    ${emailButton(p.url, 'View my subscription')}
    ${SIGN_OFF_EN}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>
      Nous vous offrons la formule
      <strong>${escapeHtml(p.planName)}</strong> (${escapeHtml(p.periodLabel)}). Elle
      ${
        later
          ? `commencera le <strong>${frDate(p.startsAt)}</strong>, à la fin de la période en cours, et durera`
          : 'est active'
      }
      jusqu'au <strong>${frDate(p.endsAt)}</strong>.
    </p>

    

    ${emailButton(p.url, 'Voir mon abonnement')}
    ${SIGN_OFF}
  `;
}

/** An admin ended a period (or dropped one not yet started). */
export function businessSubscriptionCancelledEmail(
  name: string,
  p: {
    planName: string;
    reason: string | null;
    url: string;
    /** The reader's language; French unless said. */
    language?: MailLanguage;
  },
): string {
  const reason = p.reason?.trim();
  if (p.language === 'en') {
    return `
    <p>Hello ${escapeHtml(name)},</p>

    <p>
      We have stopped your <strong>${escapeHtml(p.planName)}</strong>
      subscription.
    </p>

    ${reason ? `<p><strong>Reason:</strong> ${escapeHtml(reason)}</p>` : ''}

    <p>
      Your published jobs stay visible, but you can no longer publish new
      ones and every contact is now paid. To continue, choose a plan. If you
      have a question, write to us at the address below.
    </p>

    ${emailButton(p.url, 'Choose a plan')}
    ${SIGN_OFF_EN}
  `;
  }
  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>
      Nous avons arrêté votre abonnement
      <strong>${escapeHtml(p.planName)}</strong>.
    </p>

    ${reason ? `<p><strong>Motif :</strong> ${escapeHtml(reason)}</p>` : ''}

    <p>
      Vos offres publiées restent visibles, mais vous ne pouvez plus en publier
      de nouvelles et chaque contact devient payant. Pour continuer, choisissez
      une formule. Si vous avez une question, écrivez-nous à
      l'adresse ci-dessous.
    </p>

    ${emailButton(p.url, 'Choisir une formule')}
    ${SIGN_OFF}
  `;
}

/** The subjects of the subscription emails, in the reader's language. */
export const businessSubscriptionSubject = {
  trialStarted: (language: MailLanguage = 'fr') =>
    language === 'en'
      ? 'Your free Rabotka Business trial starts'
      : 'Votre essai gratuit Rabotka Business commence',
  active: (planName: string, language: MailLanguage = 'fr') =>
    language === 'en'
      ? `Your ${planName} subscription is confirmed`
      : `Votre abonnement ${planName} est confirmé`,
  creditsAdded: (what: string, language: MailLanguage = 'fr') =>
    language === 'en' ? `Pack added: ${what}` : `Pack ajouté : ${what}`,
  cvQuota: (left: number, language: MailLanguage = 'fr') => {
    if (language === 'en') {
      return left > 0
        ? `${left} CV ${left > 1 ? 'analyses' : 'analysis'} left`
        : 'You have used all your CV analyses';
    }
    return left > 0
      ? `Il vous reste ${left} analyse${left > 1 ? 's' : ''} de CV`
      : 'Vous avez utilisé toutes vos analyses de CV';
  },
  granted: (planName: string, language: MailLanguage = 'fr') =>
    language === 'en'
      ? `We are offering you the ${planName} plan`
      : `Nous vous offrons la formule ${planName}`,
  cancelled: (planName: string, language: MailLanguage = 'fr') =>
    language === 'en'
      ? `Your ${planName} subscription has been stopped`
      : `Votre abonnement ${planName} a été arrêté`,
  ended: (language: MailLanguage = 'fr') =>
    language === 'en'
      ? 'Your Rabotka Business subscription has ended'
      : 'Votre abonnement Rabotka Business est terminé',
  trialEnded: (language: MailLanguage = 'fr') =>
    language === 'en'
      ? 'Your Rabotka Business trial has ended'
      : 'Votre essai Rabotka Business est terminé',
  trialExpiring: (language: MailLanguage = 'fr') =>
    language === 'en'
      ? 'Your Rabotka Business trial ends soon'
      : 'Votre essai Rabotka Business se termine bientôt',
  expiring: (language: MailLanguage = 'fr') =>
    language === 'en'
      ? 'Your Rabotka Business subscription ends soon'
      : 'Votre abonnement Rabotka Business se termine bientôt',
};
