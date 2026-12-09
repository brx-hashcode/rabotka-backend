import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type Redis from 'ioredis';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import {
  REDIS_CONNECTION,
  REDIS_KEY_PREFIX,
} from '../../../common/services/redis/redis.constants';
import {
  businessApplicationUrl,
  businessDashboardUrl,
} from '../../mail/audience';
import { LayoutService } from '../../mail/layout.service';
import { MailService } from '../../mail/mail.service';
import type { MailLanguage } from '../../mail/templates/layout';
import {
  businessNewApplicationEmail,
  businessNewApplicationSubject,
  businessNewMessageEmail,
  businessNewMessageSubject,
  businessOfferLetterEmail,
  businessOfferLetterSubject,
  businessReferenceEmail,
  businessReferenceSubject,
  businessTestEmail,
  businessTestSubject,
  businessWaitingEmail,
  businessWaitingSubject,
} from '../../mail/templates/business-activity';
import {
  PROFILE_NOTIFICATION_EVENT,
  type ProfileNotificationEventPayload,
} from '../../profile-notification/profile-notification.events';
import { businessEmailRecipientsOfProfile } from './business-recipients';

/** One e-mail per offer for this long, however many apply. */
export const APPLICATION_MAIL_PACE_S = 30 * 60;
/** One e-mail per conversation for this long, however many messages. */
export const MESSAGE_MAIL_PACE_S = 2 * 60 * 60;
/** A proposition's outcome is told once: the key outlives its retries. */
export const LETTER_MAIL_PACE_S = 30 * 24 * 60 * 60;
/** « Rappel hebdomadaire »: at most one a week (a little less, for the clock). */
export const WAITING_MAIL_PACE_S = 6 * 24 * 60 * 60;

/**
 * A new Rabotka applicant, a new message: told to a business by e-mail too.
 *
 * Their in-app notification was all a business got — the nudge that goes
 * with it is WhatsApp, which a business never receives — so a recruiter not
 * looking at the space heard of neither. Careers-page applicants already had
 * their e-mail. Sent to the team as its other recruiting e-mails are
 * (`businessEmailRecipientsOfProfile`: the holder and every member who left
 * them on), and paced, so fifty applicants are not fifty e-mails.
 */
@Injectable()
export class BusinessActivityMailListener {
  private readonly logger = new Logger(BusinessActivityMailListener.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly layout: LayoutService,
    @Inject(REDIS_CONNECTION) private readonly redis: Redis,
  ) {}

  @OnEvent(PROFILE_NOTIFICATION_EVENT, { async: true })
  async handle(payload: ProfileNotificationEventPayload): Promise<void> {
    const { input, recipientId } = payload;
    if (
      input.type !== 'NEW_APPLICATION' &&
      input.type !== 'NEW_MESSAGE' &&
      input.type !== 'OFFER_LETTER_ANSWERED' &&
      input.type !== 'APPLICATIONS_WAITING' &&
      input.type !== 'REFERENCE_ANSWERED' &&
      input.type !== 'TEST_SUBMITTED'
    ) {
      return;
    }
    try {
      const profile = await this.prisma.profile.findUnique({
        where: { id: recipientId },
        select: { is_business: true },
      });
      if (!profile?.is_business) return;

      const mail =
        input.type === 'TEST_SUBMITTED'
          ? {
              // Once per hand-in: a test sent again is told again.
              pace: `test:${input.attemptId}:${input.sentAt}`,
              seconds: LETTER_MAIL_PACE_S,
              subject: (language: MailLanguage) =>
                businessTestSubject(input.workerName, input.score, language),
              html: (name: string, language: MailLanguage) =>
                businessTestEmail(
                  name,
                  input.workerName,
                  input.jobTitle,
                  input.score,
                  input.result === 'TIME_UP',
                  businessApplicationUrl(input.jobOfferId, input.applicationId),
                  language,
                ),
            }
          : input.type === 'REFERENCE_ANSWERED'
            ? {
                // Once per reference: an answer is final.
                pace: `ref:${input.referenceId}`,
                seconds: LETTER_MAIL_PACE_S,
                subject: (language: MailLanguage) =>
                  businessReferenceSubject(
                    input.refereeName,
                    input.workerName,
                    input.result === 'ANSWERED',
                    language,
                  ),
                html: (name: string, language: MailLanguage) =>
                  businessReferenceEmail(
                    name,
                    input.refereeName,
                    input.workerName,
                    input.jobTitle,
                    input.result === 'ANSWERED',
                    businessApplicationUrl(
                      input.jobOfferId,
                      input.applicationId,
                    ),
                    language,
                  ),
              }
            : input.type === 'APPLICATIONS_WAITING'
              ? {
                  // One a week, whatever runs twice.
                  pace: 'waiting',
                  seconds: WAITING_MAIL_PACE_S,
                  subject: (language: MailLanguage) =>
                    businessWaitingSubject(input.count, language),
                  html: (name: string, language: MailLanguage) =>
                    businessWaitingEmail(
                      name,
                      input.count,
                      input.days,
                      `${businessDashboardUrl()}/candidatures`,
                      language,
                    ),
                }
              : input.type === 'OFFER_LETTER_ANSWERED'
                ? {
                    // Each outcome once per proposition; a retried « J'accepte »
                    // on a full offer is one e-mail.
                    pace: `letter:${input.letterId}:${input.result}`,
                    seconds: LETTER_MAIL_PACE_S,
                    subject: (language: MailLanguage) =>
                      businessOfferLetterSubject(
                        input.workerName,
                        input.result,
                        language,
                      ),
                    html: (name: string, language: MailLanguage) =>
                      businessOfferLetterEmail(
                        name,
                        input.workerName,
                        input.jobTitle,
                        input.result,
                        businessApplicationUrl(
                          input.jobOfferId,
                          input.applicationId,
                        ),
                        language,
                      ),
                  }
                : input.type === 'NEW_APPLICATION'
                  ? {
                      pace: `app:${input.jobOfferId ?? input.applicationId}`,
                      seconds: APPLICATION_MAIL_PACE_S,
                      subject: (language: MailLanguage) =>
                        businessNewApplicationSubject(input.jobTitle, language),
                      html: (name: string, language: MailLanguage) =>
                        businessNewApplicationEmail(
                          name,
                          input.workerName,
                          input.jobTitle,
                          input.jobOfferId
                            ? `${businessDashboardUrl()}/offres/${input.jobOfferId}`
                            : `${businessDashboardUrl()}/candidatures`,
                          language,
                        ),
                    }
                  : {
                      pace: `msg:${input.conversationId}`,
                      seconds: MESSAGE_MAIL_PACE_S,
                      subject: (language: MailLanguage) =>
                        businessNewMessageSubject(input.senderName, language),
                      html: (name: string, language: MailLanguage) =>
                        businessNewMessageEmail(
                          name,
                          input.senderName,
                          input.jobTitle,
                          `${businessDashboardUrl()}/discussions/${input.conversationId}`,
                          language,
                        ),
                    };

      // The first of a burst wins the key; the others are in the same e-mail's
      // « tous ses candidats » or the conversation it opens.
      const first = await this.redis.set(
        `${REDIS_KEY_PREFIX}business-mail:${recipientId}:${mail.pace}`,
        '1',
        'EX',
        mail.seconds,
        'NX',
      );
      if (first !== 'OK') return;

      // An offer with a « responsable du recrutement »: them and the administrators.
      const recipients = await businessEmailRecipientsOfProfile(
        this.prisma,
        recipientId,
        'recruiting',
        'jobOfferId' in input ? input.jobOfferId : null,
      );
      for (const r of recipients) {
        await this.mail.sendMail({
          to: r.email,
          subject: mail.subject(r.language),
          html: await this.layout.wrap(mail.html(r.name, r.language), {
            previewText: mail.subject(r.language),
            product: 'business',
            language: r.language,
          }),
        });
      }
    } catch (err) {
      // Never fails what raised the notification: it is already saved.
      this.logger.warn(
        `Business ${input.type} e-mail to ${recipientId} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
