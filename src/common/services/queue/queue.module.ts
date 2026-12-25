import { DynamicModule, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { QueueService } from './queue.service';

export const EMAIL_QUEUE = 'email-queue';
export const WHATSAPP_REMINDERS_QUEUE = 'whatsapp-reminders-queue';
export const PAYMENT_QUEUE = 'payment-queue';
export const WHATSAPP_OUTBOUND_QUEUE = 'whatsapp-outbound-queue';
export const WHATSAPP_OUTBOUND_DLQ = 'whatsapp-outbound-dlq';
export const PENALTY_NOTIFICATIONS_QUEUE = 'penalty-notifications-queue';
export const VECTOR_INDEX_QUEUE = 'vector-index-queue';
export const CONTACT_UNLOCK_QUEUE = 'contact-unlock-queue';
export const POLL_PAYMENT_STATUS_QUEUE = 'poll-payment-status-queue';
export const WHATSAPP_INBOUND_QUEUE = 'whatsapp-inbound-queue';
export const USER_FEATURE_QUEUE = 'user-feature-queue';
export const JOB_NOTIFICATION_QUEUE = 'job-notification-queue';
export const WHATSAPP_LOG_RETENTION_QUEUE = 'whatsapp-log-retention-queue';
export const IDENTITY_CHECK_QUEUE = 'identity-check-queue';
export const PARTNER_ACTIVITY_QUEUE = 'partner-activity-queue';
/** Admin broadcasts: one job per page of frozen recipient rows. */
export const BROADCAST_QUEUE = 'broadcast-queue';
/**
 * "You have an unread message" — one DELAYED job per conversation and
 * recipient, not one per message.
 *
 * The delay is the whole mechanism: a back-and-forth produces one nudge rather
 * than a dozen, and the job re-checks at fire time whether anything is still
 * unread. There is no cancel API on QueueService, and re-checking is the
 * sturdier answer anyway — it survives the race where somebody reads while the
 * job is already running.
 */
export const MESSAGING_NUDGE_QUEUE = 'messaging-nudge-queue';
/** Field agents' commissions: one repeatable sweep that decides and releases them. */
export const AGENT_COMMISSION_QUEUE = 'agent-commission-queue';
export const BUSINESS_SUBSCRIPTION_QUEUE = 'business-subscription-queue';
/** The day's exchange rates against XAF: one repeatable refresh. */
export const FX_RATES_QUEUE = 'fx-rates-queue';
/** Business CV screening: one job per CV, plus the repeatable stuck/retention sweep. */
export const CV_SCREENING_QUEUE = 'cv-screening-queue';
export const CV_SCREENING_SWEEP_QUEUE = 'cv-screening-sweep-queue';
/**
 * The CV analysis of one application to a business offer (Rabotka or careers
 * page), as it arrives or once its plan has « CV inclus » again.
 */
export const CV_ANALYSIS_QUEUE = 'cv-analysis-queue';
/** Applicants to business offers, scored against the offer: one repeatable sweep. */
export const APPLICANT_SCORE_QUEUE = 'applicant-score-queue';
/** Interview reminders, the day before. */
export const INTERVIEW_QUEUE = 'interview-queue';
/** An interview's « Compte rendu », written in the background from its notes and transcript. */
export const INTERVIEW_REPORT_QUEUE = 'interview-report-queue';
/** An offer posted on a team member's LinkedIn (linkedin.service.ts). */
export const LINKEDIN_POST_QUEUE = 'linkedin-post-queue';
/** « Recevoir les nouvelles offres »: the daily digest of a careers page's new offers. */
export const CAREERS_ALERT_QUEUE = 'careers-alert-queue';
/** « Vérifier l'identité »: closes the requests no candidate answered in time. */
export const CANDIDATE_IDENTITY_QUEUE = 'candidate-identity-queue';
/** « Proposition d'emploi »: closes the ones no candidate answered in time. */
export const OFFER_LETTER_QUEUE = 'offer-letter-queue';
/** The business's automations: « Refus automatique », « Rappel hebdomadaire ». */
export const BUSINESS_AUTOMATION_QUEUE = 'business-automation-queue';
/** « Références »: referees' reminder and lapse, hourly. */
export const REFERENCE_QUEUE = 'reference-queue';
/** « Test pratique »: tests that lapsed, ran out of time, or whose application ended. */
export const PRACTICAL_TEST_QUEUE = 'practical-test-queue';
/** « Rédaction à vérifier »: careers-page applications read for signs of AI writing. */
export const AI_SIGNALS_QUEUE = 'ai-signals-queue';
/** Careers-page CVs scored without a model (basic-cv.service.ts). */
export const BASIC_CV_QUEUE = 'basic-cv-queue';
/** « Mes profils » search: CVs into the business_candidates vectors, and out again once forgotten. */
export const CANDIDATE_SEARCH_QUEUE = 'candidate-search-queue';
/** « Trouver des profils »: workers into the Typesense index, and out again once gone. */
export const WORKER_SEARCH_QUEUE = 'worker-search-queue';
/** « Réponse vocale »: recordings written out by speech-to-text, a few a minute. */
export const ANSWER_TRANSCRIBE_QUEUE = 'answer-transcribe-queue';
/** « S'entraîner à l'entretien »: debriefs written, failed ones tried again, old sessions deleted. */
export const INTERVIEW_PRACTICE_QUEUE = 'interview-practice-queue';

@Module({})
export class QueueModule {
  static forRoot(): DynamicModule {
    return {
      module: QueueModule,
      global: true,
      imports: [ConfigModule],
      providers: [QueueService],
      exports: [QueueService],
    };
  }
}
