import {
  interviewAnsweredEmail,
  interviewCancelledEmail,
  interviewChosenEmail,
  interviewGuestEmail,
  interviewInviteEmail,
  interviewReminderEmail,
  interviewSubject,
  type InterviewMail,
} from '../../../business/interview/interview-emails';
import {
  interviewReportEmail,
  interviewReportReadyEmail,
  interviewReportSubject,
  type InterviewReportBody,
} from '../../../business/interview/interview-report';
import {
  practiceReceiptEmail,
  practiceReceiptSubject,
} from '../../../business/interview-practice/practice-emails';
import {
  talentInviteEmail,
  talentInviteSubject,
  type TalentInviteMail,
} from '../../../business/talent-invite-email';
import { accountSuspendedEmail } from '../account-suspended';
import { adminCreatedEmail } from '../admin-created';
import { adminUpdatedEmail } from '../admin-updated';
import { advertisementCompletedEmail } from '../advertisement-completed';
import { advertisementCreatedEmail } from '../advertisement-created';
import { agentCreatedEmail } from '../agent-created';
import {
  agentWithdrawalPaidEmail,
  agentWithdrawalRejectedEmail,
} from '../agent-withdrawal';
import { broadcastEmail } from '../broadcast';
import * as activity from '../business-activity';
import * as review from '../business-review';
import * as subscription from '../business-subscription';
import {
  businessTeamInviteEmail,
  businessTeamInviteSubject,
} from '../business-team-invite';
import * as alert from '../careers-alert';
import { claimAssignedEmail } from '../claim-assigned';
import { claimCompletedEmail } from '../claim-completed';
import { claimCreatedEmail } from '../claim-created';
import { claimInProgressEmail } from '../claim-in-progress';
import { claimRejectedEmail } from '../claim-rejected';
import { claimUnassignedEmail } from '../claim-unassigned';
import {
  DEMO_REQUEST_RECEIVED_SUBJECT,
  demoRequestReceivedEmail,
} from '../demo-request';
import { eventCreatedEmail } from '../event-created';
import { eventUpdatedEmail } from '../event-updated';
import * as candidate from '../external-application';
import {
  jobOfferExpiredEmail,
  jobOfferExpiringEmail,
} from '../job-offer-expiry';
import { kycApprovedEmail } from '../kyc-approved';
import { kycRejectedEmail } from '../kyc-rejected';
import {
  kycReviewRequestedEmail,
  kycReviewSubject,
} from '../kyc-review-requested';
import type { MailLanguage } from '../layout';
import { otpEmailSubject, sendOtpEmail, type OtpPurpose } from '../otp';
import { paymentRejectedEmail } from '../payment-rejected';
import { paymentReceiptEmail, paymentReceiptSubject } from '../payment-success';
import { referralRewardedEmail } from '../referral-rewarded';
import { businessWelcomeEmail, sendWelcomeEmail } from '../welcome';

export type RenderedEmail = {
  group: 'Candidats' | 'Entretiens' | 'Entreprises' | 'Travailleurs' | 'Équipe';
  name: string;
  language: MailLanguage;
  /** Null when the subject is written in the service that sends it. */
  subject: string | null;
  html: string;
  business: boolean;
  /** The template draws its own page (the campaign report). */
  raw?: boolean;
};

const url = 'https://business.rabotka.work/exemple';
const day = new Date('2026-12-23T12:00:00Z');
const later = new Date('2027-01-05T12:00:00Z');
const firm = 'THE GREEN WORLD';
const job = 'Contrôleur financier';

/** Every e-mail Rabotka sends, in each language and variant it has. */
export function everyEmail(): RenderedEmail[] {
  const out: RenderedEmail[] = [];
  const add =
    (
      group: RenderedEmail['group'],
      business: boolean,
      language: MailLanguage = 'fr',
    ) =>
    (name: string, subject: string | null, html: string, raw = false) =>
      out.push({ group, business, language, name, subject, html, raw });

  for (const l of ['fr', 'en'] as const) {
    const s = candidate.externalApplicationSubject;
    const c = add('Candidats', true, l);
    const base = {
      firstName: 'Niche',
      businessName: firm,
      jobTitle: job,
      url,
      expiresAt: day,
      language: l,
    };
    c(
      'Candidature reçue',
      s.received(firm, l),
      candidate.applicationReceivedEmail('Niche', firm, job, null, l, url),
    );
    c(
      'Candidature reçue, gardée pour d’autres postes',
      s.received(firm, l),
      candidate.applicationReceivedEmail(
        'Niche',
        firm,
        job,
        { until: later, withdrawUrl: url },
        l,
        url,
      ),
    );
    c(
      'Candidature non retenue',
      s.update(firm, l),
      candidate.applicationRefusedEmail('Niche', firm, job, null, l, url),
    );
    c(
      'Offre fermée',
      s.update(firm, l),
      candidate.applicationClosedEmail('Niche', firm, job, l, url),
    );
    c(
      'Candidature retenue',
      s.update(firm, l),
      candidate.applicationRetainedEmail('Niche', firm, job, l, url),
    );
    c(
      'Décision annulée',
      s.update(firm, l),
      candidate.applicationRetainCancelledEmail('Niche', firm, job, l, url),
    );
    c(
      'Message du recruteur',
      null,
      candidate.businessMessageEmail({
        ...base,
        body: 'Pouvez-vous nous envoyer votre diplôme ?',
        replyTo: 'recruteur@example.com',
      }),
    );
    c(
      'Invitation à postuler',
      s.poolInvite(firm, job, l),
      candidate.poolInviteEmail(base),
    );
    c(
      'Identité à confirmer',
      s.identity(firm, l),
      candidate.identityRequestEmail(base),
    );
    c(
      'Proposition d’emploi',
      s.offerLetter(firm, l),
      candidate.offerLetterEmail({
        ...base,
        position: job,
        contract: 'CDI',
        pay: '500 000 FCFA / mois',
      }),
    );
    for (const count of [1, 2]) {
      c(
        `Références demandées (${count})`,
        s.referencesAsked(firm, l),
        candidate.referencesAskedEmail({ ...base, count }),
      );
    }
    for (const reminder of [false, true]) {
      c(
        reminder ? 'Référence, rappel' : 'Référence',
        s.referee('Awa Mboko', reminder, l),
        candidate.refereeEmail({
          ...base,
          refereeName: 'Paul',
          candidateName: 'Awa Mboko',
          reminder,
        }),
      );
    }
    c(
      'Test pratique',
      s.practicalTest(firm, l),
      candidate.practicalTestEmail({
        ...base,
        questions: 10,
        timeLimitMinutes: 20,
      }),
    );
    c(
      'Test pratique, une question sans limite de temps',
      s.practicalTest(firm, l),
      candidate.practicalTestEmail({
        ...base,
        questions: 1,
        timeLimitMinutes: null,
      }),
    );
    c(
      'Alerte à confirmer',
      alert.alertConfirmSubject(firm, l),
      alert.alertConfirmEmail({
        businessName: firm,
        categoryName: 'Comptabilité',
        confirmUrl: url,
        language: l,
      }),
    );
    const offers = [
      {
        title: job,
        url,
        employmentType: 'CDI' as const,
        isRemote: false,
        city: 'Brazzaville',
        countryName: 'Congo',
      },
    ];
    c(
      'Nouvelles offres',
      alert.alertDigestSubject(firm, offers, l),
      alert.alertDigestEmail({
        businessName: firm,
        offers,
        careersUrl: url,
        stopUrl: url,
        language: l,
      }),
    );
    const invite: TalentInviteMail = {
      firstName: 'Moussa',
      businessName: firm,
      businessSlug: 'the-green-world',
      jobTitle: 'Serveur',
      reference: 'RBT-YWK78',
      employmentType: 'MISSION',
      city: 'Brazzaville',
      countryName: 'Congo',
      isRemote: false,
      scheduledAt: new Date(day.getTime() + 5 * 3_600_000),
      language: l,
    };
    c(
      'Profil invité à postuler (mission urgente)',
      talentInviteSubject(invite, day),
      talentInviteEmail(invite, day),
    );

    const i = add('Entretiens', true, l);
    const mail: InterviewMail = {
      businessName: firm,
      jobTitle: job,
      candidateName: 'Niche',
      startsAt: day,
      durationMinutes: 30,
      mode: 'VIDEO',
      location: 'https://business.rabotka.work/video/abc',
      message: null,
      language: l,
    };
    const is = interviewSubject;
    i(
      'Entretien proposé',
      is.invite(job, false, l),
      interviewInviteEmail(mail, url),
    );
    i(
      'Entretien par téléphone, modifié',
      is.invite(job, true, l),
      interviewInviteEmail(
        { ...mail, mode: 'PHONE', location: null },
        url,
        true,
      ),
    );
    i(
      'Entretien, plusieurs créneaux',
      is.invite(job, false, l),
      interviewInviteEmail(mail, url, false, [day, later]),
    );
    i('Entretien annulé', is.cancelled(job, l), interviewCancelledEmail(mail));
    i('Entretien confirmé', is.chosen(job, l), interviewChosenEmail(mail));
    i(
      'Rappel au candidat',
      is.reminder(job, l),
      interviewReminderEmail(mail, 'candidate'),
    );
    i('Rappel à l’entreprise', null, interviewReminderEmail(mail, 'business'));
    i(
      'Invité à la visio',
      is.guest(job, l),
      interviewGuestEmail(mail, 'Paul', url, 'Awa Mboko'),
    );
    for (const answer of [
      'CONFIRMED',
      'DECLINED',
      'RESCHEDULE_REQUESTED',
    ] as const) {
      i(
        `Réponse du candidat (${answer})`,
        null,
        interviewAnsweredEmail(mail, answer, 'Je suis disponible jeudi.'),
      );
    }
    const report: InterviewReportBody = {
      resume: 'Bon échange sur la clôture mensuelle.',
      pointsForts: ['Maîtrise du reporting'],
      pointsDeVigilance: [],
      reponsesCles: [],
      infosPratiques: { disponibilite: '', pretentions: '', mobilite: '' },
      avisRecruteur: '',
      prochainesEtapes: [],
    };
    const info = {
      candidateName: 'Niche',
      jobTitle: job,
      when: '23/12',
      url,
      language: l,
    };
    i(
      'Compte rendu',
      interviewReportSubject.report('Niche', job, l),
      interviewReportEmail(report, info),
    );
    i(
      'Compte rendu prêt',
      interviewReportSubject.ready('Niche', job, l),
      interviewReportReadyEmail(report, info),
    );
    i(
      'Entraînement payé',
      practiceReceiptSubject(l),
      practiceReceiptEmail(
        {
          name: 'Niche',
          jobTitle: job,
          businessName: firm,
          amount: 1000,
          currency: 'XAF',
          paidAt: day,
          reference: 'PAY-7F3K2Q',
        },
        l,
      ),
    );

    const b = add('Entreprises', true, l);
    b(
      'Nouvelle candidature (page carrières)',
      activity.businessNewApplicationSubject(job, l),
      candidate.newExternalApplicationEmail('Niche Prefinale', job, url, l),
    );
    b(
      'Nouvelle candidature (Rabotka)',
      activity.businessNewApplicationSubject(job, l),
      activity.businessNewApplicationEmail('Fariol', 'Moussa', job, url, l),
    );
    b(
      'Nouveau message',
      activity.businessNewMessageSubject('Moussa', l),
      activity.businessNewMessageEmail('Fariol', 'Moussa', job, url, l),
    );
    b(
      'CV bientôt supprimés',
      activity.businessCvExpiringSubject(l),
      activity.businessCvExpiringEmail(
        'Fariol',
        [{ title: job, until: later, url }],
        l,
      ),
    );
    for (const o of ['ACCEPTED', 'DECLINED', 'EXPIRED', 'NO_SEAT'] as const) {
      b(
        `Proposition d’emploi (${o})`,
        activity.businessOfferLetterSubject('Niche', o, l),
        activity.businessOfferLetterEmail('Fariol', 'Niche', job, o, url, l),
      );
    }
    b(
      'Rappel hebdomadaire',
      activity.businessWaitingSubject(3, l),
      activity.businessWaitingEmail('Fariol', 3, 7, url, l),
    );
    for (const answered of [true, false]) {
      b(
        `Référence (${answered ? 'a répondu' : 'ne répond pas'})`,
        activity.businessReferenceSubject('Paul', 'Niche', answered, l),
        activity.businessReferenceEmail(
          'Fariol',
          'Paul',
          'Niche',
          job,
          answered,
          url,
          l,
        ),
      );
    }
    for (const ended of ['SUBMITTED', 'TIME_UP', 'LEFT_PAGE'] as const) {
      b(
        `Test passé (${ended})`,
        activity.businessTestSubject('Niche', 80, l),
        activity.businessTestEmail('Fariol', 'Niche', job, 80, ended, url, l),
      );
    }
    b(
      'Offre à valider',
      activity.offerApprovalRequestedSubject(job, l),
      activity.offerApprovalRequestedEmail('Fariol', 'Awa', job, url, l),
    );
    for (const approved of [true, false]) {
      b(
        `Offre ${approved ? 'validée' : 'à revoir'}`,
        activity.offerApprovalDecidedSubject(job, approved, l),
        activity.offerApprovalDecidedEmail(
          'Fariol',
          job,
          approved,
          approved ? null : 'Salaire manquant',
          url,
          l,
        ),
      );
    }
    b(
      'Organisation vérifiée',
      review.businessApprovedSubject(firm, l),
      review.businessApprovedEmail('Fariol', firm, url, l),
    );
    b(
      'Organisation à corriger',
      review.businessRejectedSubject(firm, l),
      review.businessRejectedEmail('Fariol', firm, 'RCCM illisible', url, l),
    );
    b(
      'Document à remplacer',
      review.businessDocumentRejectedSubject('RCCM', l),
      review.businessDocumentRejectedEmail(
        'Fariol',
        firm,
        'RCCM',
        'Illisible',
        url,
        l,
      ),
    );
    b(
      'Invitation dans l’équipe',
      businessTeamInviteSubject(firm, l),
      businessTeamInviteEmail({
        name: 'Awa',
        invitedBy: 'Fariol',
        businessName: firm,
        role: 'RECRUITER',
        signInUrl: url,
        language: l,
      }),
    );
    const sub = subscription.businessSubscriptionSubject;
    const plan = {
      planName: 'Pro',
      periodLabel: l === 'en' ? 'monthly' : 'mensuel',
      startsAt: new Date(0),
      endsAt: later,
      url,
      language: l,
    };
    const future = {
      ...plan,
      startsAt: new Date('2099-01-01'),
      endsAt: new Date('2099-02-01'),
    };
    b(
      'Essai commencé',
      sub.trialStarted(l),
      subscription.businessTrialStartedEmail('Fariol', {
        ...plan,
        businessName: firm,
      }),
    );
    b(
      'Abonnement payé',
      sub.active('Pro', l),
      subscription.businessSubscriptionActiveEmail('Fariol', plan),
    );
    b(
      'Abonnement payé d’avance',
      sub.active('Pro', l),
      subscription.businessSubscriptionActiveEmail('Fariol', future),
    );
    b(
      'Pack ajouté',
      sub.creditsAdded('50 CV', l),
      subscription.businessCreditsAddedEmail('Fariol', {
        what: '50 CV',
        expiresAt: later,
        url,
        language: l,
      }),
    );
    const quota = {
      waiting: 3,
      until: later,
      renews: true,
      pack: true,
      url,
      language: l,
    };
    b(
      'Analyses de CV bientôt utilisées',
      sub.cvQuota(5, l),
      subscription.businessCvQuotaEmail('Fariol', {
        ...quota,
        left: 5,
        waiting: 0,
      }),
    );
    b(
      'Analyses de CV utilisées',
      sub.cvQuota(0, l),
      subscription.businessCvQuotaEmail('Fariol', { ...quota, left: 0 }),
    );
    b(
      'Analyses de CV utilisées, fin de période',
      sub.cvQuota(0, l),
      subscription.businessCvQuotaEmail('Fariol', {
        ...quota,
        left: 0,
        renews: false,
        pack: false,
        waiting: 1,
      }),
    );
    for (const trial of [true, false]) {
      b(
        trial ? 'Essai bientôt fini' : 'Abonnement bientôt fini',
        trial ? sub.trialExpiring(l) : sub.expiring(l),
        subscription.businessSubscriptionExpiringEmail('Fariol', {
          ...plan,
          trial,
        }),
      );
      b(
        trial ? 'Essai fini' : 'Abonnement fini, formule retirée',
        trial ? sub.trialEnded(l) : sub.ended(l),
        subscription.businessSubscriptionExpiredEmail('Fariol', {
          ...plan,
          trial,
          withdrawn: !trial,
        }),
      );
    }
    b(
      'Formule offerte',
      sub.granted('Pro', l),
      subscription.businessSubscriptionGrantedEmail('Fariol', plan),
    );
    b(
      'Formule offerte, plus tard',
      sub.granted('Pro', l),
      subscription.businessSubscriptionGrantedEmail('Fariol', future),
    );
    b(
      'Abonnement arrêté',
      sub.cancelled('Pro', l),
      subscription.businessSubscriptionCancelledEmail('Fariol', {
        ...plan,
        reason: 'Paiement annulé',
      }),
    );

    for (const purpose of [
      'business-signup',
      'business-login',
      'login',
      'admin',
      'agent',
    ] as OtpPurpose[]) {
      add(
        purpose.startsWith('business') ? 'Entreprises' : 'Équipe',
        purpose.startsWith('business'),
        l,
      )(
        `Code (${purpose})`,
        otpEmailSubject(purpose, l),
        sendOtpEmail('482913', 'Awa', purpose, l),
      );
    }
  }

  const b = add('Entreprises', true);
  b(
    'Bienvenue',
    'Bienvenue sur Rabotka Business',
    businessWelcomeEmail('Fariol', {
      businessName: firm,
      organisationUrl: url,
    }),
  );
  b(
    'Offre bientôt terminée',
    null,
    jobOfferExpiringEmail('Fariol', job, '5 janvier 2027', url),
  );
  b(
    'Candidatures bientôt fermées',
    null,
    jobOfferExpiringEmail('Fariol', job, '5 janvier 2027', url, true),
  );
  b('Offre terminée', null, jobOfferExpiredEmail('Fariol', job, url));
  b(
    'Demande de démo',
    DEMO_REQUEST_RECEIVED_SUBJECT,
    demoRequestReceivedEmail({
      email: 'awa@example.com',
      country: 'Congo',
      companySize: '11-50',
      interests: ['Analyse de CV'],
      siteUrl: 'https://business.rabotka.work',
    }),
  );
  b(
    'Compte suspendu (entreprise)',
    null,
    accountSuspendedEmail('Fariol', 'Documents falsifiés', 'business'),
  );
  b(
    'Annonce de Rabotka (entreprise)',
    null,
    broadcastEmail({
      firstName: 'Fariol',
      body: 'Texte écrit par l’équipe.',
      link: '/x',
      audience: 'business',
    }),
  );

  const w = add('Travailleurs', false);
  for (const active of [true, false]) {
    for (const documentsSent of [true, false]) {
      w(
        `Bienvenue (${active ? 'compte actif' : 'à activer'}, ${documentsSent ? 'documents envoyés' : 'sans documents'})`,
        'Bienvenue sur Rabotka',
        sendWelcomeEmail('Moussa', {
          creditedBalance: 500,
          active,
          documentsSent,
        }),
      );
    }
  }
  w('Identité vérifiée', null, kycApprovedEmail('Moussa'));
  w('Identité non vérifiée', null, kycRejectedEmail('Moussa', 'Photo floue'));
  w('Identité non vérifiée, sans motif', null, kycRejectedEmail('Moussa'));
  w(
    'Compte suspendu',
    null,
    accountSuspendedEmail('Moussa', 'Pénalités impayées'),
  );
  const receipt = {
    description: 'Déblocage — Saisie',
    amount: 1500,
    paidAt: day,
    method: 'MTN Mobile Money',
    reference: 'PAY-7F3K2Q',
  };
  for (const invoiceAttached of [true, false]) {
    w(
      `Paiement reçu${invoiceAttached ? '' : ', facture à venir'}`,
      paymentReceiptSubject(receipt.description),
      paymentReceiptEmail('Moussa', { ...receipt, invoiceAttached }),
    );
  }
  w('Paiement refusé', null, paymentRejectedEmail('Montant incorrect'));
  w(
    'Parrainage',
    null,
    referralRewardedEmail('Moussa', {
      refereeName: 'Awa',
      creditedAmount: 500,
      appUrl: url,
    }),
  );
  w(
    'Réclamation reçue',
    null,
    claimCreatedEmail('Moussa', 'Mission non payée'),
  );
  w(
    'Réclamation en cours',
    null,
    claimInProgressEmail('Moussa', 'Mission non payée'),
  );
  w(
    'Réclamation résolue',
    null,
    claimCompletedEmail('Moussa', 'Mission non payée'),
  );
  w(
    'Réclamation refusée',
    null,
    claimRejectedEmail('Moussa', 'Mission non payée'),
  );
  w(
    'Annonce',
    null,
    advertisementCreatedEmail({
      name: 'Moussa',
      title: 'Formation gratuite',
      startDate: '',
      endDate: '',
      description: 'Texte écrit par l’équipe.',
      callToAction: 'S’inscrire',
      ctaUrl: url,
    }),
  );

  const t = add('Équipe', false);
  const event = {
    name: 'Awa',
    title: 'Réunion',
    startDate: '2026-12-23T10:00:00Z',
    endDate: '2026-12-23T11:00:00Z',
    location: 'Bureau',
    visioUrl: url,
    googleCalendarUrl: url,
  };
  t('Événement', null, eventCreatedEmail(event));
  t('Événement modifié', null, eventUpdatedEmail(event));
  t('Compte administrateur', null, adminCreatedEmail('Awa'));
  t('Compte administrateur modifié', null, adminUpdatedEmail('Awa'));
  t(
    'Réclamation assignée',
    null,
    claimAssignedEmail('Awa', 'Mission non payée'),
  );
  t(
    'Réclamation retirée',
    null,
    claimUnassignedEmail('Awa', 'Mission non payée'),
  );
  for (const kind of ['documents', 'resubmitted', 'organisation'] as const) {
    t(
      `Vérification à faire (${kind})`,
      kycReviewSubject(kind, 'Moussa'),
      kycReviewRequestedEmail({
        reviewerFirstName: 'Awa',
        profileName: 'Moussa',
        profileType: 'WORKER',
        city: 'Brazzaville',
        reviewUrl: url,
        kind,
      }),
    );
  }
  t('Agent créé', null, agentCreatedEmail('Awa'));
  t(
    'Retrait envoyé',
    null,
    agentWithdrawalPaidEmail({
      firstName: 'Awa',
      amount: 10000,
      momoPhone: '+242 06 000 00 00',
      reference: 'MM-1',
    }),
  );
  t(
    'Retrait refusé',
    null,
    agentWithdrawalRejectedEmail({
      firstName: 'Awa',
      amount: 10000,
      reason: 'Numéro incorrect',
    }),
  );
  t(
    'Rapport de campagne',
    null,
    advertisementCompletedEmail({
      adTitle: 'Formation',
      startDate: '2026-12-01T00:00:00Z',
      endDate: '2026-12-03T00:00:00Z',
      stats: {
        totalSent: 11,
        totalOpened: 1,
        totalClicks: 2,
        totalFailed: 0,
        openRate: 0.1,
        clickRate: 0.1,
        clickedDeliveries: 1,
        clickThroughRate: 0.1,
        remainingDays: 0,
        links: [],
      },
    }),
    true,
  );
  return out;
}
