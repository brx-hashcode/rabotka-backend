import { PaymentRequestType } from '@prisma/client';
import { formatOfferMoney } from '../../common/services/fx/offer-currency';
import { joinFrench } from '../job-offer/utils/job-offer-changes.util';

/**
 * What each notification says and where it opens — the one place the copy
 * lives. Trigger sites pass facts; this turns them into a sentence and an
 * rabotka-client path, so wording and routing can change without touching the
 * services that decide when to notify.
 *
 * Paths are rabotka-client routes (`src/app/routes/index.tsx`). They differ by
 * role: a worker's mission is `/applications/:id`, the employer's view of the
 * same application is `/candidatures/:id`.
 */

export type PaymentKind =
  | 'WALLET_TOP_UP'
  | 'PENALTY'
  | 'CONTACT_UNLOCK'
  | 'RECOMMENDATION_CONTACT'
  | 'BUSINESS_SUBSCRIPTION'
  | 'INTERVIEW_PRACTICE';

export function paymentKindOf(
  requestType: PaymentRequestType | null | undefined,
): PaymentKind {
  switch (requestType) {
    case PaymentRequestType.WALLET_TOP_UP:
    case PaymentRequestType.PARTNER_WALLET_TOP_UP:
      return 'WALLET_TOP_UP';
    case PaymentRequestType.CONTACT_UNLOCK:
      return 'CONTACT_UNLOCK';
    case PaymentRequestType.RECOMMENDATION_CONTACT:
      return 'RECOMMENDATION_CONTACT';
    case PaymentRequestType.BUSINESS_SUBSCRIPTION:
    case PaymentRequestType.BUSINESS_CREDIT_PACK:
      return 'BUSINESS_SUBSCRIPTION';
    case PaymentRequestType.INTERVIEW_PRACTICE:
      return 'INTERVIEW_PRACTICE';
    default:
      // Null predates the column and was always a penalty — same fallback as
      // `resolvePaymentType`.
      return 'PENALTY';
  }
}

export type ClaimStatusValue =
  'CREATED' | 'IN_PROGRESS' | 'COMPLETED' | 'REJECTED';

/** What a nudged worker is asked to do, most useful first. */
export type SimilarHireStep = 'PHOTO' | 'DESCRIPTION' | 'PORTFOLIO';

const SIMILAR_HIRE_STEP: Record<
  SimilarHireStep,
  { sentence: string; link: string }
> = {
  PHOTO: {
    sentence: 'Ajoutez une photo pour être proposé(e) en priorité.',
    link: '/profile',
  },
  DESCRIPTION: {
    sentence: 'Complétez votre description pour être proposé(e) en priorité.',
    link: '/profile',
  },
  PORTFOLIO: {
    sentence:
      'Ajoutez une réalisation à votre portfolio pour être proposé(e) en priorité.',
    link: '/profile/portfolio',
  },
};

export type NotificationInput =
  | { type: 'PROFILE_VIEW'; sector: string | null; city: string | null }
  | { type: 'JOB_RECOMMENDATION'; jobOfferId: string; jobTitle: string }
  | {
      type: 'APPLICATION_ACCEPTED';
      applicationId: string;
      jobTitle: string;
      /** A contact-unlock fee is still owed before the mission can start. */
      paymentPending: boolean;
    }
  | {
      type: 'APPLICATION_REJECTED';
      jobTitle: string | null;
      /** Closed because the offer filled or ended, not by the employer. */
      automatic: boolean;
      /** The employer's words with the refusal, if any. */
      message?: string | null;
    }
  | { type: 'HIRE_CANCELLED'; jobTitle: string }
  | {
      type: 'JOB_OFFER_UPDATED';
      applicationId: string;
      jobTitle: string;
      /** What changed, as labels from `describeJobOfferChanges`. */
      changes: string[];
    }
  | {
      type: 'MISSION_RATED';
      score: number;
      jobTitle: string | null;
      rateeRole: 'WORKER' | 'EMPLOYER';
      applicationId: string | null;
      jobOfferId: string | null;
    }
  | {
      type: 'NEW_APPLICATION';
      applicationId: string;
      /** Lets the business space open the offer, on this application. */
      jobOfferId?: string;
      jobTitle: string;
      workerName: string;
    }
  | {
      /** An outside candidate withdrew their application (status page). */
      type: 'APPLICATION_WITHDRAWN';
      applicationId: string;
      jobOfferId: string;
      jobTitle: string;
      workerName: string;
    }
  | {
      /**
       * « Vérifier l'identité » answered (or never answered) by an outside
       * candidate. Only the outcome: never the profile's data nor the reason.
       */
      type: 'CANDIDATE_IDENTITY_RESULT';
      applicationId: string;
      jobOfferId: string;
      jobTitle: string;
      workerName: string;
      result: 'VERIFIED' | 'TO_REVIEW' | 'NOT_VERIFIED';
    }
  | {
      /** « Rappel hebdomadaire »: candidates of live offers waiting for an answer. */
      type: 'APPLICATIONS_WAITING';
      count: number;
      days: number;
    }
  | {
      type: 'REFERENCE_ANSWERED';
      referenceId: string;
      applicationId: string;
      jobOfferId: string;
      jobTitle: string;
      workerName: string;
      refereeName: string;
      /** DECLINED: they would rather not answer, or don't know the candidate. */
      result: 'ANSWERED' | 'DECLINED';
    }
  | {
      /** A Recruteur's offer waits for an Administrateur (ATS plan, item 13). */
      type: 'OFFER_APPROVAL_REQUESTED';
      jobOfferId: string;
      jobTitle: string;
      /** The Recruteur who wrote it; null when unknown. */
      memberName: string | null;
    }
  | {
      /** An Administrateur approved the offer, or sent it back with a reason. */
      type: 'OFFER_APPROVAL_DECIDED';
      jobOfferId: string;
      jobTitle: string;
      approved: boolean;
      reason: string | null;
    }
  | {
      type: 'TEST_SUBMITTED';
      attemptId: string;
      /** When this test was sent: a test sent again is the same attempt, handed in afresh. */
      sentAt: string;
      applicationId: string;
      jobOfferId: string;
      jobTitle: string;
      workerName: string;
      /** Out of 100. */
      score: number;
      /**
       * TIME_UP: graded on the answers saved when the time ran out.
       * LEFT_PAGE: the candidate left the page once too often.
       */
      result: 'SUBMITTED' | 'TIME_UP' | 'LEFT_PAGE';
    }
  | {
      type: 'OFFER_LETTER_ANSWERED';
      letterId: string;
      applicationId: string;
      jobOfferId: string;
      jobTitle: string;
      workerName: string;
      /** NO_SEAT: they accepted, but every post was already taken. */
      result: 'ACCEPTED' | 'DECLINED' | 'EXPIRED' | 'NO_SEAT';
    }
  | {
      type: 'APPLICATION_CANCELLED';
      jobOfferId: string;
      /** Lets the business space open the candidature itself. */
      applicationId?: string;
      jobTitle: string;
      workerName: string;
    }
  | {
      type: 'MISSION_COMPLETED';
      jobOfferId: string;
      /** Lets the business space open the candidature itself. */
      applicationId?: string;
      jobTitle: string;
      workerName: string;
    }
  | {
      type: 'CONTACT_UNLOCKED';
      /** BUSINESS: an employer that is a business account — no WhatsApp, its own space. */
      recipientRole: 'WORKER' | 'EMPLOYER' | 'BUSINESS';
      applicationId: string | null;
      counterpartName: string;
      jobTitle: string | null;
    }
  | {
      type: 'PAYMENT_SUCCEEDED' | 'PAYMENT_FAILED';
      /** In `currency`; XAF (the books) when there is none. */
      amount: number;
      kind: PaymentKind;
      /** What the payer's network was charged in, when known. */
      currency?: string | null;
      /** `amount` as the recipient reads it (ProfileNotificationService). */
      money?: string;
      /** INTERVIEW_PRACTICE: the invitation, whose practice page it opens. */
      interviewId?: string | null;
    }
  | { type: 'CLAIM_COMMENTED'; claimId: string; claimTitle: string }
  /** A partner app took this worker's contact through the partner API. */
  | { type: 'PARTNER_CONTACT_SHARED'; appName: string }
  | {
      /**
       * Somebody wrote in the in-app messaging.
       *
       * Carries NO message text, not even the redacted form. The bell is
       * rendered at write time and stored, so a body copied in here would
       * outlive any later correction to what should have been withheld — and
       * the feed is one place further for a phone number to leak out of.
       */
      type: 'NEW_MESSAGE';
      conversationId: string;
      senderName: string;
      jobTitle: string | null;
    }
  | {
      type: 'CLAIM_STATUS_CHANGED';
      claimId: string;
      claimTitle: string;
      status: ClaimStatusValue;
    }
  | {
      /**
       * A worker similar to this one was just hired. Anonymous on purpose — a
       * hire is private — and actionable: `step` is the one missing thing that
       * would raise this profile, worked out per recipient.
       */
      type: 'SIMILAR_PROFILE_HIRED';
      categoryName: string;
      city: string | null;
      step: SimilarHireStep;
    }
  | {
      /**
       * An admin's announcement. The only type whose copy is WRITTEN BY THE
       * SENDER rather than by this catalog — everything else here turns facts
       * into a sentence, but a broadcast already has its sentence.
       *
       * `link` is an app path without the leading slash, as the admin form
       * collects it; it is normalised below so the client sees the same shape
       * as every other notification.
       */
      type: 'ANNOUNCEMENT';
      title: string;
      body: string;
      link: string | null;
      /**
       * Which broadcast produced it.
       *
       * Rides in `metadata` — the recipient never sees it — and is the only
       * way a read can be attributed back: the feed knows nothing about
       * broadcasts, and without this the read counter could never move.
       */
      broadcastId: string;
    }
  | {
      type: 'MISSION_REMINDER';
      /** The day before, or the hour it starts. */
      when: 'TOMORROW' | 'NOW';
      applicationId: string;
      jobTitle: string;
      schedule: string;
      address: string | null;
    }
  | { type: 'MISSION_STARTED'; jobOfferId: string; jobTitle: string }
  | { type: 'MISSION_STATUS_CHECK'; jobOfferId: string; jobTitle: string }
  | {
      type: 'JOB_OFFER_EXPIRED';
      recipientRole: 'WORKER' | 'EMPLOYER';
      jobOfferId: string;
      jobTitle: string;
    }
  | {
      type: 'JOB_OFFER_EXPIRING';
      jobOfferId: string;
      jobTitle: string;
      endsAt: string;
      /**
       * A CDI/CDD/stage's application deadline rather than a mission's day:
       * it stops new applications, it does not end the offer.
       */
      deadline?: boolean;
    }
  | { type: 'KYC_REJECTED'; reason: string | null }
  | { type: 'ACCOUNT_SUSPENDED'; reason: string | null }
  | {
      type: 'UNLOCK_CONVERTED_TO_CREDIT';
      /** XAF, credited to the wallet. */
      amount: number;
      /** `amount` in the recipient's currency (ProfileNotificationService). */
      money?: string;
    }
  | { type: 'BUSINESS_VERIFIED'; businessName: string }
  | { type: 'BUSINESS_REJECTED'; businessName: string; reason: string | null }
  | {
      type: 'BUSINESS_DOCUMENT_REJECTED';
      documentLabel: string;
      reason: string | null;
    }
  | { type: 'BUSINESS_TRIAL_STARTED'; planName: string; endsAt: string }
  | { type: 'BUSINESS_SUBSCRIPTION_ACTIVE'; planName: string; endsAt: string }
  | {
      type: 'BUSINESS_CREDITS_ADDED';
      /** « 50 CV à analyser », « 5 offres »… */
      what: string;
      expiresAt: string;
    }
  | {
      type: 'BUSINESS_SUBSCRIPTION_EXPIRING';
      planName: string;
      endsAt: string;
      trial: boolean;
    }
  | { type: 'BUSINESS_SUBSCRIPTION_EXPIRED'; planName: string; trial: boolean }
  | {
      /** Few of the period's CVs to analyse are left, or none (`left` 0). */
      type: 'BUSINESS_CV_QUOTA';
      left: number;
      /** Candidates without analysis, once none are left. */
      waiting: number;
      until: string;
      /** A pack of CVs is on sale for this business. */
      pack: boolean;
    }
  | {
      type: 'BUSINESS_SUBSCRIPTION_GRANTED';
      /** The period granted, brought into view on « Abonnement ». */
      subscriptionId?: string;
      planName: string;
      startsAt: string;
      endsAt: string;
    }
  | {
      type: 'BUSINESS_SUBSCRIPTION_CANCELLED';
      planName: string;
      reason: string | null;
    }
  | {
      /** To a Rabotka applicant: a business sent them a « Test pratique ». */
      type: 'TEST_RECEIVED';
      applicationId: string;
      businessName: string;
      jobTitle: string;
      /** The last day to take it, already written out (« 17 décembre »). */
      until: string;
      /** The app path that opens the test (`/practical-test/<token>`). */
      path: string;
    }
  | {
      /** To a Rabotka applicant: a business asks them for referees. */
      type: 'REFERENCES_ASKED';
      applicationId: string;
      businessName: string;
      jobTitle: string;
      /** How many more referees to name. */
      count: number;
      /** The app path where they name them (`/references/<token>`). */
      path: string;
    }
  | {
      type: 'JOB_INVITATION';
      jobOfferId: string;
      jobTitle: string;
      businessName: string;
    }
  | {
      type: 'INTERVIEW_INVITED';
      applicationId: string;
      /** Opens the interview screen in the app (/entretiens/:id). */
      interviewId: string;
      businessName: string;
      jobTitle: string;
      when: string;
      changed: boolean;
    }
  | {
      type: 'INTERVIEW_CANCELLED';
      applicationId: string;
      interviewId: string;
      businessName: string;
      jobTitle: string;
      when: string;
    }
  | {
      type: 'INTERVIEW_ANSWERED';
      /** The candidature the interview is for; null for an imported CV. */
      applicationId?: string | null;
      /** The interview, brought into view on « Entretiens » when there is no candidature. */
      interviewId?: string;
      candidateName: string;
      jobTitle: string;
      when: string;
      answer: 'CONFIRMED' | 'DECLINED' | 'RESCHEDULE_REQUESTED';
    }
  | {
      /** The « Compte rendu » written in the background: ready, or not written. */
      type: 'INTERVIEW_REPORT_READY';
      interviewId: string;
      candidateName: string;
      jobTitle: string;
      ok: boolean;
    }
  | {
      /** CVs that go within a month, the offer or analysis they go from first. */
      type: 'CV_EXPIRING';
      jobTitle: string;
      /** How many more offers or analyses. */
      others: number;
      until: string;
      /** « offres/… » or « analyse-cv/… », in the business's space. */
      path: string;
    }
  | {
      type: 'CV_SCREENING_DONE';
      screeningId: string;
      jobTitle: string;
      scored: number;
      best: number | null;
    }
  | {
      /** An offer posted on LinkedIn from Rabotka, or the post that failed. */
      type: 'LINKEDIN_POST';
      jobOfferId: string;
      jobTitle: string;
      /** Who it was posted as. */
      authorName: string;
      /** The post on LinkedIn; null when it failed. */
      postUrl: string | null;
      /** Why it failed, in the space's words. */
      error?: string | null;
    };

export type NotificationType = NotificationInput['type'];

/** "Awa K." — enough to recognise someone the recipient already deals with. */
export function personName(
  firstName: string | null | undefined,
  lastName: string | null | undefined,
  fallback: string,
): string {
  const first = firstName?.trim();
  const initial = lastName?.trim()?.charAt(0);
  if (!first) return fallback;
  return initial ? `${first} ${initial.toUpperCase()}.` : first;
}

export type RenderedNotification = {
  title: string;
  body: string;
  link: string | null;
};

/** « 23 octobre » — a business period end, read in Congo's time. */
function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString('fr-FR', {
    day: 'numeric',
    month: 'long',
    timeZone: 'Africa/Brazzaville',
  });
}

function fcfa(amount: number): string {
  // Plain spaces: `toLocaleString('fr-FR')` uses U+202F, which some Android
  // WebView fonts render as a box.
  return `${Math.round(amount)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} FCFA`;
}

/**
 * An amount in its own currency (« 1,5 $ », « 2 500 FCFA »), with plain
 * spaces for the same reason as `fcfa`.
 */
export function notificationMoney(amount: number, currency: string): string {
  return formatOfferMoney(amount, currency).replace(/\u202f|\u00a0/g, ' ');
}

/** The business space's candidatures, opened on one of them when known. */
function candidatureLink(applicationId: string | null | undefined): string {
  return applicationId
    ? `/app/applications?application=${applicationId}`
    : '/app/applications';
}

/**
 * The client app's mission page. The `candidature` query is ignored there;
 * the business space reads it to open that candidature.
 */
function missionLink(jobOfferId: string, applicationId?: string): string {
  return applicationId
    ? `/missions/${jobOfferId}?candidature=${applicationId}`
    : `/missions/${jobOfferId}`;
}

function quoted(title: string | null | undefined): string {
  const t = title?.trim();
  return t ? ` « ${t} »` : '';
}

const PAYMENT_LABEL: Record<PaymentKind, string> = {
  WALLET_TOP_UP: 'la recharge de votre portefeuille',
  PENALTY: 'le règlement de votre pénalité',
  CONTACT_UNLOCK: 'le déblocage du contact',
  RECOMMENDATION_CONTACT: 'le déblocage du contact',
  BUSINESS_SUBSCRIPTION: 'votre abonnement Rabotka Business',
  INTERVIEW_PRACTICE: 'votre entraînement à l’entretien',
};

function paymentLink(
  kind: PaymentKind,
  failed: boolean,
  interviewId?: string | null,
): string {
  if (kind === 'PENALTY' && failed) return '/penalites/paiement';
  if (kind === 'INTERVIEW_PRACTICE' && interviewId)
    return `/entretiens/${interviewId}/entrainement`;
  // The business dashboard's page, not the client app's wallet.
  if (kind === 'BUSINESS_SUBSCRIPTION') return '/app/subscription';
  return '/portefeuille';
}

const CLAIM_STATUS_SENTENCE: Record<ClaimStatusValue, string> = {
  CREATED: 'a été rouverte',
  IN_PROGRESS: 'est en cours de traitement',
  COMPLETED: 'a été résolue',
  REJECTED: 'a été rejetée',
};

/**
 * The sentence a worker reads when an employer opened their profile.
 *
 * Sector and city only. Naming the employer would hand the worker the one thing
 * the paid contact unlock sells, so the copy is built from fields that describe
 * a crowd, and each part is dropped when the employer never filled it in.
 */
export function profileViewBody(
  sector: string | null,
  city: string | null,
): string {
  let who = 'Un employeur';
  if (sector) who += ` du secteur ${sector}`;
  if (city) who += ` à ${city}`;
  return `${who} a consulté votre profil.`;
}

export function renderNotification(
  input: NotificationInput,
): RenderedNotification {
  switch (input.type) {
    case 'PROFILE_VIEW':
      return {
        title: 'Votre profil a été consulté',
        body: profileViewBody(input.sector, input.city),
        link: '/profile',
      };

    case 'JOB_RECOMMENDATION':
      return {
        title: 'Une offre pour vous',
        body: `Nouvelle offre${quoted(input.jobTitle)} qui correspond à votre profil.`,
        link: `/offres/${input.jobOfferId}`,
      };

    case 'APPLICATION_ACCEPTED':
      return input.paymentPending
        ? {
            title: 'Candidature acceptée',
            body: `Votre candidature${quoted(input.jobTitle)} a été acceptée. Réglez les frais de mise en relation pour obtenir le contact.`,
            link: `/applications/${input.applicationId}/paiement`,
          }
        : {
            title: 'Candidature acceptée',
            body: `Votre candidature${quoted(input.jobTitle)} a été acceptée.`,
            link: `/applications/${input.applicationId}`,
          };

    case 'APPLICATION_REJECTED':
      return {
        title: 'Candidature non retenue',
        body: input.automatic
          ? `L’offre${quoted(input.jobTitle)} est pourvue ou fermée. Votre candidature n’a pas été retenue.`
          : `Votre candidature${quoted(input.jobTitle)} n’a pas été retenue.${input.message ? ` Le mot de l’employeur : « ${input.message} »` : ''}`,
        link: '/recherche-offres',
      };

    case 'HIRE_CANCELLED':
      return {
        title: 'Mission annulée',
        body: `L’employeur a annulé la mission${quoted(input.jobTitle)}.`,
        link: '/mes-candidatures',
      };

    case 'JOB_OFFER_UPDATED':
      return {
        title: 'Offre modifiée',
        body: `L’employeur a modifié ${joinFrench(input.changes)} de l’offre${quoted(input.jobTitle)}. Vérifiez qu’elle vous convient toujours.`,
        link: `/applications/${input.applicationId}`,
      };

    case 'MISSION_RATED': {
      const link =
        input.rateeRole === 'WORKER'
          ? input.applicationId
            ? `/applications/${input.applicationId}`
            : '/mes-candidatures'
          : input.jobOfferId
            ? `/missions/${input.jobOfferId}`
            : '/missions';
      return {
        title: 'Nouvelle évaluation',
        body: `Vous avez reçu une note de ${input.score}/5${
          input.jobTitle ? ` pour${quoted(input.jobTitle)}` : ''
        }.`,
        link,
      };
    }

    case 'NEW_APPLICATION':
      return {
        title: 'Nouvelle candidature',
        body: `${input.workerName} a postulé à votre offre${quoted(input.jobTitle)}.`,
        // The client app reads the path; the business space reads `offre` and
        // opens that offer on this application.
        link: input.jobOfferId
          ? `/candidatures/${input.applicationId}?offre=${input.jobOfferId}`
          : `/candidatures/${input.applicationId}`,
      };

    case 'APPLICATION_WITHDRAWN':
      return {
        title: 'Candidature retirée',
        body: `${input.workerName} a retiré sa candidature à votre offre${quoted(input.jobTitle)}.`,
        // The business space reads `offre` and opens that offer on it.
        link: `/candidatures/${input.applicationId}?offre=${input.jobOfferId}`,
      };

    case 'CANDIDATE_IDENTITY_RESULT':
      return {
        title:
          input.result === 'VERIFIED'
            ? 'Identité vérifiée'
            : input.result === 'TO_REVIEW'
              ? 'Identité à vérifier'
              : 'Identité non vérifiée',
        body:
          input.result === 'VERIFIED'
            ? `L’identité de ${input.workerName} est vérifiée par Rabotka, pour votre offre${quoted(input.jobTitle)}.`
            : input.result === 'TO_REVIEW'
              ? `L’identité de ${input.workerName} n’a pas pu être confirmée entièrement : vérifiez-la lors de l’entretien (offre${quoted(input.jobTitle)}).`
              : `Rabotka n’a pas pu vérifier l’identité de ${input.workerName} (offre${quoted(input.jobTitle)}).`,
        link: `/candidatures/${input.applicationId}?offre=${input.jobOfferId}`,
      };

    case 'APPLICATIONS_WAITING':
      return {
        title:
          input.count === 1
            ? 'Une candidature attend votre réponse'
            : `${input.count} candidatures attendent votre réponse`,
        body:
          input.count === 1
            ? `Un candidat attend depuis plus de ${input.days} jours. Répondez-lui, même pour dire non.`
            : `${input.count} candidats attendent depuis plus de ${input.days} jours. Répondez-leur, même pour dire non.`,
        link: '/candidatures',
      };

    case 'REFERENCE_ANSWERED':
      return {
        title:
          input.result === 'ANSWERED'
            ? 'Référence reçue'
            : 'Référence sans réponse',
        body:
          input.result === 'ANSWERED'
            ? `${input.refereeName} a répondu à propos de ${input.workerName}${quoted(input.jobTitle)}.`
            : `${input.refereeName} a préféré ne pas répondre à propos de ${input.workerName}${quoted(input.jobTitle)}.`,
        link: `/candidatures/${input.applicationId}?offre=${input.jobOfferId}`,
      };

    case 'OFFER_APPROVAL_REQUESTED':
      return {
        title: 'Offre à valider',
        body: `${input.memberName ?? 'Un recruteur'} a écrit l'offre${quoted(input.jobTitle)} : elle sera en ligne dès que vous la validez.`,
        link: `/offres/${input.jobOfferId}`,
      };

    case 'OFFER_APPROVAL_DECIDED':
      return input.approved
        ? {
            title: 'Offre validée',
            body: `L'offre${quoted(input.jobTitle)} est en ligne.`,
            link: `/offres/${input.jobOfferId}`,
          }
        : {
            title: 'Offre à revoir',
            body: `L'offre${quoted(input.jobTitle)} n'a pas été validée${input.reason ? ` : ${input.reason}` : '.'}`,
            link: `/offres/${input.jobOfferId}`,
          };

    case 'TEST_SUBMITTED':
      return {
        title: `Test pratique : ${input.score}/100`,
        body: testSubmittedBody(input.result, input.workerName, input.jobTitle),
        link: `/candidatures/${input.applicationId}?offre=${input.jobOfferId}`,
      };

    case 'OFFER_LETTER_ANSWERED':
      return {
        title: {
          ACCEPTED: 'Proposition acceptée',
          DECLINED: 'Proposition refusée',
          EXPIRED: 'Proposition sans réponse',
          NO_SEAT: 'Proposition acceptée, poste pourvu',
        }[input.result],
        body: {
          ACCEPTED: `${input.workerName} a accepté votre proposition d’emploi${quoted(input.jobTitle)} : sa candidature est retenue.`,
          DECLINED: `${input.workerName} a refusé votre proposition d’emploi${quoted(input.jobTitle)}.`,
          EXPIRED: `${input.workerName} n’a pas répondu à temps à votre proposition d’emploi${quoted(input.jobTitle)}.`,
          NO_SEAT: `${input.workerName} veut accepter votre proposition${quoted(input.jobTitle)}, mais tous les postes sont pourvus. Libérez un poste ou annulez la proposition.`,
        }[input.result],
        link: `/candidatures/${input.applicationId}?offre=${input.jobOfferId}`,
      };

    case 'APPLICATION_CANCELLED':
      return {
        title: 'Candidature annulée',
        body: `${input.workerName} a annulé sa participation à${quoted(input.jobTitle) || ' votre offre'}.`,
        link: missionLink(input.jobOfferId, input.applicationId),
      };

    case 'MISSION_COMPLETED':
      return {
        title: 'Mission terminée',
        body: `${input.workerName} a indiqué avoir terminé la mission${quoted(input.jobTitle)}. Vous pouvez maintenant l’évaluer.`,
        link: missionLink(input.jobOfferId, input.applicationId),
      };

    case 'CONTACT_UNLOCKED':
      // A business never gets WhatsApp: the details are in its space.
      if (input.recipientRole === 'BUSINESS') {
        return {
          title: 'Contact disponible',
          body: `${input.counterpartName} a confirmé${
            input.jobTitle ? ` pour${quoted(input.jobTitle)}` : ''
          } : son contact s’affiche avec « Contact » sur sa candidature.`,
          link: candidatureLink(input.applicationId),
        };
      }
      // Informational only: the details are delivered on WhatsApp, and the
      // in-app contacts list is hidden, so there is nowhere useful to open.
      // Worded so a name ending in an initial ("Awa K.") never doubles the
      // full stop.
      return {
        title: 'Contact débloqué',
        body: `Les coordonnées de ${input.counterpartName}${
          input.jobTitle ? ` pour${quoted(input.jobTitle)}` : ''
        } vous ont été envoyées sur WhatsApp.`,
        link: null,
      };

    case 'PAYMENT_SUCCEEDED':
      return {
        title: 'Paiement confirmé',
        body: `Votre paiement de ${input.money ?? fcfa(input.amount)} pour ${PAYMENT_LABEL[input.kind]} a été confirmé.`,
        link: paymentLink(input.kind, false, input.interviewId),
      };

    case 'PAYMENT_FAILED':
      return {
        title: 'Paiement échoué',
        body: `Votre paiement de ${input.money ?? fcfa(input.amount)} pour ${PAYMENT_LABEL[input.kind]} n’a pas abouti. Vous pouvez réessayer.`,
        link: paymentLink(input.kind, true, input.interviewId),
      };

    case 'NEW_MESSAGE':
      return {
        title: 'Nouveau message',
        body: `${input.senderName} vous a écrit${quoted(input.jobTitle)}.`,
        link: `/discussions/${input.conversationId}`,
      };

    case 'PARTNER_CONTACT_SHARED':
      return {
        title: 'Votre contact a été partagé',
        body: `${input.appName}, partenaire de Rabotka, a reçu votre numéro pour vous proposer du travail dans votre métier. Il peut vous appeler ou vous écrire.`,
        link: null,
      };

    case 'CLAIM_COMMENTED':
      return {
        title: 'Réponse à votre réclamation',
        body: `Notre équipe a répondu à votre réclamation${quoted(input.claimTitle)}.`,
        link: `/claims/${input.claimId}`,
      };

    case 'CLAIM_STATUS_CHANGED':
      return {
        title: 'Réclamation mise à jour',
        body: `Votre réclamation${quoted(input.claimTitle)} ${CLAIM_STATUS_SENTENCE[input.status]}.`,
        link: `/claims/${input.claimId}`,
      };

    case 'SIMILAR_PROFILE_HIRED': {
      const step = SIMILAR_HIRE_STEP[input.step];
      // The step first: the title already gives the news, and the bell clips
      // the body to two lines.
      return {
        title: 'Des profils comme le vôtre sont recrutés',
        body: `${step.sentence} Un profil comme le vôtre vient d’être recruté en ${input.categoryName}${
          input.city ? ` à ${input.city}` : ''
        }.`,
        link: step.link,
      };
    }

    case 'ANNOUNCEMENT':
      return {
        title: input.title,
        body: input.body,
        link: input.link ? `/${input.link.replace(/^\/+/, '')}` : null,
      };

    case 'MISSION_REMINDER': {
      const where = input.address?.trim() ? ` · ${input.address.trim()}` : '';
      return input.when === 'TOMORROW'
        ? {
            title: 'Votre mission commence demain',
            body: `${quoted(input.jobTitle).trim()} — ${input.schedule}${where}. Prévenez l’employeur au plus tôt si vous ne pouvez plus venir.`,
            link: `/applications/${input.applicationId}`,
          }
        : {
            title: 'Votre mission commence',
            body: `${quoted(input.jobTitle).trim()} — ${input.schedule}${where}. Prévenez l’employeur si vous avez du retard.`,
            link: `/applications/${input.applicationId}`,
          };
    }

    case 'MISSION_STARTED':
      return {
        title: 'Mission démarrée',
        body: `${quoted(input.jobTitle).trim()} a démarré à l’heure prévue. Vous pourrez la clôturer et noter le travailleur une fois terminée.`,
        link: `/missions/${input.jobOfferId}`,
      };

    case 'MISSION_STATUS_CHECK':
      return {
        title: 'Votre mission est-elle terminée ?',
        body: `Confirmez la fin de${quoted(input.jobTitle)} pour débloquer la notation.`,
        link: `/missions/${input.jobOfferId}`,
      };

    case 'JOB_OFFER_EXPIRED':
      return input.recipientRole === 'EMPLOYER'
        ? {
            title: 'Votre offre a expiré',
            body: `${quoted(input.jobTitle).trim()} est arrivée à échéance sans recrutement. Vous pouvez la republier avec une nouvelle date.`,
            link: `/job-offers/${input.jobOfferId}`,
          }
        : {
            title: 'Offre expirée',
            body: `${quoted(input.jobTitle).trim()} est arrivée à échéance et votre candidature est close. D’autres missions sont disponibles.`,
            link: '/recherche-offres',
          };

    case 'JOB_OFFER_EXPIRING':
      return input.deadline
        ? {
            title: 'Les candidatures se ferment bientôt',
            body: `Les candidatures à${quoted(input.jobTitle)} se ferment le ${shortDate(input.endsAt)}. Vous gardez celles reçues et clôturez l’offre vous-même.`,
            link: `/job-offers/${input.jobOfferId}`,
          }
        : {
            title: 'Votre offre se termine bientôt',
            body: `${quoted(input.jobTitle).trim()} se termine le ${shortDate(input.endsAt)} et aucun candidat n’est encore retenu.`,
            link: `/job-offers/${input.jobOfferId}`,
          };

    case 'KYC_REJECTED': {
      // The reviewer's words usually end with their own full stop; adding
      // ours made « validité.. Envoyez ».
      const reason =
        input.reason?.trim().replace(/[.!…\s]+$/u, '') || 'non précisé';
      return {
        title: 'Vérification refusée',
        body: `Vos documents n’ont pas pu être validés. Motif : ${reason}. Envoyez de nouveaux documents depuis Vérification d’identité.`,
        // The page where new ones are sent, with the reason shown.
        link: '/profile/verification',
      };
    }

    case 'ACCOUNT_SUSPENDED':
      return {
        title: 'Compte suspendu',
        body: `Votre compte a été suspendu. Motif : ${input.reason?.trim() || 'non précisé'}. Contactez-nous si vous pensez qu’il s’agit d’une erreur.`,
        link: '/claims/new',
      };

    case 'BUSINESS_VERIFIED':
      return {
        title: 'Organisation vérifiée',
        body: `${input.businessName} est vérifiée : votre compte entreprise est actif. Vous pouvez publier vos offres.`,
        link: '/app',
      };

    case 'BUSINESS_REJECTED':
      return {
        title: 'Vérification de l’organisation refusée',
        body: `Les documents de ${input.businessName} n’ont pas pu être validés. Motif : ${input.reason?.trim() || 'non précisé'}. Corrigez-les depuis votre espace.`,
        link: '/app/organization',
      };

    case 'BUSINESS_TRIAL_STARTED':
      return {
        title: 'Essai gratuit activé',
        body: `Votre essai de la formule ${input.planName} est actif jusqu’au ${shortDate(input.endsAt)}.`,
        link: subscriptionLink('current'),
      };

    case 'BUSINESS_SUBSCRIPTION_ACTIVE':
      return {
        title: 'Abonnement confirmé',
        body: `Votre abonnement ${input.planName} est actif jusqu’au ${shortDate(input.endsAt)}.`,
        link: subscriptionLink('current'),
      };

    case 'BUSINESS_CREDITS_ADDED':
      return {
        title: 'Pack ajouté',
        body: `+${input.what}, à utiliser jusqu’au ${shortDate(input.expiresAt)}.`,
        link: '/app/subscription',
      };

    case 'BUSINESS_SUBSCRIPTION_EXPIRING':
      return {
        title: input.trial
          ? 'Votre essai se termine bientôt'
          : 'Abonnement bientôt échu',
        body: input.trial
          ? `Votre essai gratuit se termine le ${shortDate(input.endsAt)}. Choisissez une formule pour continuer.`
          : `Votre abonnement ${input.planName} se termine le ${shortDate(input.endsAt)}. Renouvelez-le pour garder vos avantages.`,
        link: subscriptionLink('current'),
      };

    case 'BUSINESS_SUBSCRIPTION_GRANTED': {
      // Granted while another period runs, it only takes over at its end.
      const later = new Date(input.startsAt).getTime() > Date.now() + 60_000;
      return {
        title: 'Formule attribuée',
        body: later
          ? `L’équipe Rabotka vous a attribué la formule ${input.planName}, qui prendra le relais le ${shortDate(input.startsAt)}, jusqu’au ${shortDate(input.endsAt)}.`
          : `L’équipe Rabotka vous a attribué la formule ${input.planName}, active jusqu’au ${shortDate(input.endsAt)}.`,
        link: subscriptionLink(input.subscriptionId ?? 'current'),
      };
    }

    case 'BUSINESS_SUBSCRIPTION_CANCELLED': {
      const reason = input.reason?.trim();
      // The admin often ends the reason with its own full stop.
      const motif = reason
        ? ` Motif : ${reason}${/[.!?…]$/.test(reason) ? '' : '.'}`
        : '';
      return {
        title: 'Abonnement arrêté',
        body: `Votre abonnement ${input.planName} a été arrêté par l’équipe Rabotka.${motif}`,
        link: '/app/subscription',
      };
    }

    case 'BUSINESS_SUBSCRIPTION_EXPIRED':
      return {
        title: input.trial ? 'Essai terminé' : 'Abonnement terminé',
        body: input.trial
          ? 'Votre essai gratuit est terminé. Choisissez une formule pour continuer à publier.'
          : `Votre abonnement ${input.planName} est terminé. Renouvelez-le pour retrouver vos avantages.`,
        link: subscriptionLink('plans'),
      };

    case 'BUSINESS_CV_QUOTA': {
      const more = input.pack
        ? 'Achetez un pack ou changez de formule pour continuer.'
        : 'Changez de formule pour continuer.';
      const waiting =
        input.waiting > 0
          ? ` ${input.waiting} candidat${input.waiting > 1 ? 's attendent' : ' attend'} la leur.`
          : '';
      return {
        title:
          input.left > 0
            ? 'Analyses de CV bientôt épuisées'
            : 'Analyses de CV épuisées',
        body:
          input.left > 0
            ? `Il vous reste ${input.left} analyse${input.left > 1 ? 's' : ''} de CV jusqu’au ${shortDate(input.until)}. ${more}`
            : `Vous avez utilisé toutes vos analyses de CV jusqu’au ${shortDate(input.until)}.${waiting} ${more}`,
        link: input.pack
          ? '/app/subscription?tab=packs'
          : subscriptionLink('plans'),
      };
    }

    case 'TEST_RECEIVED':
      return {
        title: 'Test pratique',
        body: `${input.businessName} vous envoie un test pratique pour${quoted(input.jobTitle)}. Passez-le avant le ${input.until}, sans quitter la page pendant le test.`,
        link: input.path,
      };

    case 'REFERENCES_ASKED':
      return {
        title: 'Références demandées',
        body: `${input.businessName} vous demande ${input.count === 1 ? 'une référence' : `${input.count} références`} pour${quoted(input.jobTitle)}. Indiquez les personnes qui peuvent parler de votre travail.`,
        link: input.path,
      };

    case 'JOB_INVITATION':
      // To the worker, from a business that kept them: the same page as a
      // recommended offer, where applying is one tap.
      return {
        title: 'Invitation à postuler',
        body: `${input.businessName} vous invite à postuler à${quoted(input.jobTitle)}.`,
        link: `/offres/${input.jobOfferId}`,
      };

    case 'INTERVIEW_INVITED':
      return {
        title: input.changed ? 'Entretien modifié' : 'Entretien proposé',
        body: `${input.businessName} ${input.changed ? 'a déplacé votre entretien pour' : 'vous propose un entretien pour'}${quoted(input.jobTitle)} : ${input.when}. Touchez pour voir les détails et répondre.`,
        // The interview screen: details, answer, and the call to join.
        link: `/entretiens/${input.interviewId}`,
      };

    case 'INTERVIEW_CANCELLED':
      return {
        title: 'Entretien annulé',
        body: `${input.businessName} a annulé l’entretien du ${input.when} pour${quoted(input.jobTitle)}.`,
        link: `/entretiens/${input.interviewId}`,
      };

    case 'INTERVIEW_ANSWERED':
      return {
        title:
          input.answer === 'CONFIRMED'
            ? 'Entretien confirmé'
            : input.answer === 'DECLINED'
              ? 'Entretien décliné'
              : 'Autre moment demandé',
        body:
          input.answer === 'CONFIRMED'
            ? `${input.candidateName} confirme l’entretien du ${input.when} pour${quoted(input.jobTitle)}.`
            : input.answer === 'DECLINED'
              ? `${input.candidateName} a décliné l’entretien du ${input.when}.`
              : `${input.candidateName} propose un autre moment que le ${input.when}.`,
        link: input.applicationId
          ? candidatureLink(input.applicationId)
          : interviewLink(input.interviewId),
      };

    case 'INTERVIEW_REPORT_READY':
      return input.ok
        ? {
            title: 'Votre compte rendu est prêt',
            body: `Le compte rendu de l’entretien avec ${input.candidateName} pour${quoted(input.jobTitle)} est rédigé : relisez-le avant de l’envoyer.`,
            link: `/app/interviews?report=${encodeURIComponent(input.interviewId)}`,
          }
        : {
            title: 'Compte rendu non rédigé',
            body: `Le compte rendu de l’entretien avec ${input.candidateName} n’a pas pu être rédigé : réessayez depuis l’entretien.`,
            link: interviewLink(input.interviewId),
          };

    case 'CV_EXPIRING':
      return {
        title: 'Des CV vont être supprimés',
        body: `Les CV reçus pour${quoted(input.jobTitle)} seront supprimés à partir du ${shortDate(input.until)}${input.others > 0 ? `, et ceux de ${input.others} autre${input.others > 1 ? 's' : ''}` : ''}. Les notes restent.`,
        link: `/app/${input.path}`,
      };

    case 'CV_SCREENING_DONE':
      return {
        title: 'Analyse de CV terminée',
        body:
          input.scored === 0
            ? `Aucun CV n’a pu être lu pour${quoted(input.jobTitle)}. Ils ne sont pas décomptés.`
            : `${input.scored} CV classé${input.scored > 1 ? 's' : ''} pour${quoted(input.jobTitle)}${input.best !== null ? ` : le meilleur obtient ${input.best}/100` : ''}.`,
        link: `/app/cv-screening/${input.screeningId}`,
      };

    case 'LINKEDIN_POST':
      return input.postUrl
        ? {
            title: 'Offre publiée sur LinkedIn',
            body: `${quoted(input.jobTitle).trim()} est en ligne sur le LinkedIn de ${input.authorName} : les candidats postulent sur votre page carrières.`,
            link: `/app/jobs/${input.jobOfferId}`,
          }
        : {
            title: 'Publication LinkedIn non aboutie',
            body: `${quoted(input.jobTitle).trim()} n’a pas pu être publiée sur LinkedIn${input.error ? ` : ${input.error}` : '.'}`,
            link: `/app/jobs/${input.jobOfferId}`,
          };

    case 'BUSINESS_DOCUMENT_REJECTED':
      return {
        title: 'Document à remplacer',
        body: `${input.documentLabel} n’a pas été accepté. Motif : ${input.reason?.trim() || 'non précisé'}. Envoyez une nouvelle version depuis votre espace.`,
        link: '/app/organization',
      };

    case 'UNLOCK_CONVERTED_TO_CREDIT':
      return {
        title: 'Paiement converti en crédit',
        body: `La mission n’a pas abouti dans les délais. ${input.money ?? fcfa(input.amount)} ont été crédités sur votre portefeuille.`,
        link: '/portefeuille',
      };
  }
}

/** « Entretiens », with that interview brought into view and highlighted. */
function interviewLink(interviewId?: string): string {
  return interviewId
    ? `/app/interviews?interview=${encodeURIComponent(interviewId)}`
    : '/app/interviews';
}

/**
 * « Abonnement », with what the notice is about brought into view: a period
 * (its id), the running plan (`current`) or the plans to choose (`plans`).
 */
function subscriptionLink(focus: string): string {
  return `/app/subscription?period=${encodeURIComponent(focus)}`;
}

/** How a « Test pratique » ended, in the team's notification. */
function testSubmittedBody(
  result: 'SUBMITTED' | 'TIME_UP' | 'LEFT_PAGE',
  workerName: string,
  jobTitle: string,
): string {
  if (result === 'LEFT_PAGE') {
    return `${workerName} a quitté la page du test${quoted(jobTitle)} : le test est terminé et ses réponses enregistrées sont notées.`;
  }
  if (result === 'TIME_UP') {
    return `Le temps du test de ${workerName}${quoted(jobTitle)} est écoulé : ses réponses enregistrées sont notées.`;
  }
  return `${workerName} a terminé le test${quoted(jobTitle)}.`;
}
