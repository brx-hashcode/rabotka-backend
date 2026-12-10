import { Injectable, Logger } from '@nestjs/common';
import { QueueService } from '../../common/services/queue/queue.service';
import {
  SOCIAL_NETWORKS,
  socialIconBuffer,
  socialIconCid,
  socialIconFilename,
} from './templates/social-icons-asset';
import { escapeHtml, RECIPIENT_TOKEN } from './templates/layout';

export type MailAttachment = {
  filename: string;
  content: Buffer | string;
  contentType?: string;
  /** `base64` when `content` is a base64 string (nodemailer decodes it). */
  encoding?: 'base64';
  /** An inline image the HTML shows as `cid:<cid>`. */
  cid?: string;
  contentDisposition?: 'inline' | 'attachment';
};

/**
 * The footer's network icons this HTML shows, as inline attachments. Queued
 * with the job rather than added by the worker, so a worker running an older
 * build (a deploy in progress, a long-running dev worker) still sends them:
 * it forwards whatever attachments the job carries. Base64 strings, ~3 KB
 * each: a Buffer would be JSON-serialised into Redis as an array of numbers.
 */
export function socialIconAttachments(html?: string): MailAttachment[] {
  if (!html) return [];
  return SOCIAL_NETWORKS.filter((n) =>
    html.includes(`cid:${socialIconCid(n)}`),
  ).map((n) => ({
    filename: socialIconFilename(n),
    content: socialIconBuffer(n).toString('base64'),
    encoding: 'base64' as const,
    contentType: 'image/png',
    cid: socialIconCid(n),
    contentDisposition: 'inline' as const,
  }));
}

/**
 * Rabotka's e-mails use a plain « - », never the long dash « — », in the
 * subject, the text and the calendar invitation alike. Done here, where every
 * e-mail passes, so a business's own words (a job title) follow too.
 */
export function withPlainDashes(text: string): string {
  return text.replace(/\u2014|&mdash;|&#8212;/g, '-');
}

/** An invitation (.ics) is text the recipient's calendar shows: the same dashes. */
function plainAttachment(a: MailAttachment): MailAttachment {
  const calendar =
    a.contentType?.startsWith('text/calendar') || a.filename.endsWith('.ics');
  return calendar && typeof a.content === 'string' && a.encoding !== 'base64'
    ? { ...a, content: withPlainDashes(a.content) }
    : a;
}

export type SendMailOptions = {
  /**
   * Nullable because `Profile.email` is: most workers in the informal sector
   * have a phone and no email address. Callers pass whatever the profile holds
   * and `sendMail` drops it — see the note there.
   */
  to: string | null | undefined;
  subject: string;
  text?: string;
  html?: string;
  from?: string;
  fromName?: string;
  attachments?: MailAttachment[];
  /** Extra headers, e.g. List-Unsubscribe on a digest. */
  headers?: Record<string, string>;
};

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(private readonly queueService: QueueService) {}

  /**
   * Queues an email, or silently does nothing when there is no address.
   *
   * `Profile.email` is optional — onboarding is WhatsApp-first and most workers
   * never have one — so "send this profile an email" is routinely a no-op. The
   * check lives here rather than at the twenty-odd call sites because the
   * twenty-first would forget it and queue a job that fails deep in the mail
   * processor, long after the request that caused it returned.
   *
   * Silent is deliberate for automated mail: a missing address is the normal
   * state of a valid account, not an error. The one place that must NOT be
   * silent is an admin explicitly sending a message to a profile — that throws
   * at the call site (`admin-profile.controller.ts`), because a human who
   * pressed send needs to know nothing was sent.
   */
  async sendMail(options: SendMailOptions): Promise<{ jobId: string }> {
    if (!options.to?.trim()) {
      this.logger.debug(
        `Mail "${options.subject}" skipped: recipient has no email address`,
      );
      return { jobId: '' };
    }

    // The footer's « Cet e-mail était destiné à … » (layout.ts).
    const html =
      options.html === undefined
        ? undefined
        : withPlainDashes(
            options.html.replaceAll(
              RECIPIENT_TOKEN,
              escapeHtml(options.to.trim()),
            ),
          );
    const attachments = [
      ...(options.attachments ?? []).map(plainAttachment),
      ...socialIconAttachments(html),
    ];
    const jobId = await this.queueService.addEmailJob({
      to: options.to,
      subject: withPlainDashes(options.subject),
      ...(options.text !== undefined && {
        text: withPlainDashes(options.text),
      }),
      ...(html !== undefined && { html }),
      ...(options.from !== undefined && { from: options.from }),
      ...(options.fromName !== undefined && { fromName: options.fromName }),
      ...(attachments.length && { attachments }),
      ...(options.headers && { headers: options.headers }),
    });

    return { jobId: jobId ?? '' };
  }
}
