import {
  Injectable,
  Inject,
  Logger,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { localMoney } from '../payment-request/local-money.token';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import {
  AccountStatus,
  BotPlatform,
  MessageDirection,
  VerificationStatus,
} from '@prisma/client';
import {
  REDIS_CONNECTION,
  REDIS_KEY_PREFIX,
} from '../../common/services/redis/redis.constants';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { WalletService } from '../wallet/wallet.service';
import {
  WHATSAPP_PROVIDER,
  WhatsappError,
  type Capability,
  type SendResult,
  type TemplateKey,
  type TemplateParams,
  type WhatsappProvider,
} from './contracts';
import {
  welcomeActivationMessage,
  formatAdminMessage,
  flattenForTemplateVariable,
  ADMIN_MESSAGE_VAR_MAX,
} from './templates';
import {
  IdempotencyService,
  OUTBOUND_TTL_SECONDS,
  outboundKey,
} from '../../common/services/idempotency/idempotency.service';
import { outboundDuplicateBlockedCounter } from './telemetry/metrics';
import {
  WhatsappMessageLogService,
  type SendLogContext,
} from './logging/whatsapp-message-log.service';
import { profileIdForPhone, samePerson } from '../person/person';
import { SystemConfigService } from '../system-config/system-config.service';
import { canWork } from '../auth/work-access/work-access';

const VERIFICATION_TOKEN_KEY_PREFIX = `${REDIS_KEY_PREFIX}wa:verify:`;

/**
 * How long the same template+params to the same number is treated as a repeat.
 *
 * The provider-agnostic safety net: whatever the upstream cause — a Meta
 * replay the worker missed, a BullMQ re-run, a bot flow that fires twice — this
 * is the last thing between it and the reader.
 *
 * Short on purpose. It is not a business rule about how often a person may be
 * messaged; it only has to span the window a duplicate realistically arrives
 * in. Anything longer starts suppressing legitimate sends.
 */
/**
 * Template parameters that must never reach the message log.
 *
 * A presigned URL is a bearer credential: for as long as it lives, anyone who
 * can read `whatsapp_messages.variables` — which the back office renders — can
 * fetch a document carrying someone's identity data. Both spellings are listed
 * because the two send paths carry different shapes: `sendTemplateMessage`
 * passes the registry's named params, `sendTemplateMessageWithVariables` the
 * already-numbered map.
 *
 * The filename is deliberately NOT redacted — it is what makes the row
 * identifiable, and it gives away nothing.
 */
const REDACTED_LOG_PARAMS = new Set(['documentUrl', 'document_url']);

/** Replace credential-bearing params so the row still records what went out. */
function redactForLog(
  params: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!params) return params;
  let touched = false;
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    if (REDACTED_LOG_PARAMS.has(key)) {
      safe[key] = '[redacted]';
      touched = true;
    } else {
      safe[key] = value;
    }
  }
  return touched ? safe : params;
}

const OUTBOUND_GUARD_WINDOW_SECONDS: Partial<Record<TemplateKey, number>> = {
  // Nothing here yet. Add a template only with a reason: a longer window turns
  // a second legitimate send into silence, and the caller is told it failed.
};

/** WhatsApp's customer-service window: free-form is only allowed inside it. */
const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;
/**
 * Safety margin on the window.
 *
 * Not cosmetic. Our clock and Meta's differ, and there is real latency between
 * the admin's composer rendering, the POST landing and Twilio dispatching. Being
 * wrong towards "sent a template unnecessarily" still delivers the message;
 * being wrong the other way is the bug this whole feature exists to fix.
 */
const SERVICE_WINDOW_MARGIN_MS = 5 * 60 * 1000;

export type AdminMessageMode = 'FREE_FORM' | 'TEMPLATE';

export type AdminMessageDelivery = {
  mode: AdminMessageMode;
  sent: boolean;
  error?: string;
};

/**
 * Who the duplicate guard counts a send for: the number, and the account when
 * known. One person may hold a worker and an employer account on one number,
 * and an identical template sent to each is two messages, not a duplicate.
 */
function outboundRecipient(phone: string, profileId?: string): string {
  return profileId ? `${phone}#${profileId}` : phone;
}

@Injectable()
export class WhatsAppService {
  private readonly logger = new Logger(WhatsAppService.name);

  constructor(
    @Inject(REDIS_CONNECTION)
    private readonly redis: Redis,
    private readonly prisma: PrismaService,
    @Inject(WHATSAPP_PROVIDER)
    private readonly provider: WhatsappProvider,
    private readonly config: ConfigService,
    private readonly walletService: WalletService,
    private readonly idempotency: IdempotencyService,
    private readonly messageLog: WhatsappMessageLogService,
    // Appended and optional: the specs build this service positionally.
    // Resolves PaymentRequestService lazily — its module imports this one.
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() private readonly systemConfig?: SystemConfigService,
  ) {}

  isConfigured(): boolean {
    return this.provider.isConfigured();
  }

  /**
   * Says XAF amounts in the profile's currency, or undefined (FCFA) when it
   * cannot: PaymentRequestService is resolved lazily (its module and its file
   * import this one) and may not be registered in every process — `get`
   * throws then.
   */
  private moneyFor(
    profileId: string,
    xafs: number[],
  ): Promise<((xaf: number) => string) | undefined> {
    return localMoney(this.moduleRef, profileId, xafs);
  }

  /** Which provider is actually sending. For logs and the admin status endpoint. */
  get providerName(): WhatsappProvider['name'] {
    return this.provider.name;
  }

  /**
   * Whether the active provider can express something.
   *
   * Callers that can degrade gracefully should ask before calling rather than
   * catching `WhatsappCapabilityError` — the two providers differ most on the
   * interactive message types.
   */
  supports(capability: Capability): boolean {
    return this.provider.capabilities[capability];
  }

  /**
   * Every send here is `Promise<boolean>`: a Twilio failure is a `false`, never
   * a throw. TwilioService rethrows the SDK error (it needs the code to tell
   * 63038/63031 apart), but the ~40 call sites above this one are HTTP handlers
   * and processors that mostly `await` bare — an escaping error there turns a
   * dead sender number or a stale credential into an unhandled 500 on an
   * otherwise fine request. Callers that genuinely need the failure to surface
   * — the outbound queue processor, which relies on it for retries and the DLQ
   * — turn `false` back into a throw themselves.
   */
  private async attempt(
    what: string,
    phone: string,
    ctx: SendLogContext,
    send: (internalMessageId: string) => Promise<SendResult>,
  ): Promise<string | null> {
    try {
      return await this.logged(phone, ctx, send);
    } catch (err) {
      // An unconfigured provider is the expected state in dev and is already
      // reported by `isConfigured()`; logging it at error level on every send
      // would bury the failures that matter.
      if (err instanceof WhatsappError && err.code === 'NOT_CONFIGURED') {
        this.logger.warn(
          `WhatsApp ${what} to ${phone} skipped: ${err.message}`,
        );
        return null;
      }
      this.logger.error(
        `WhatsApp ${what} to ${phone} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * The logging half of `attempt`, with the failure left to propagate.
   *
   * Split out for `sendAdminMessage`, which must hand its error back to the
   * controller (that is what becomes the 503 telling the admin the message
   * never left). Before this existed it called the provider directly and so
   * wrote no log row at all — an admin-composed message was the one kind of
   * send that could not be traced afterwards, which is exactly the kind most
   * likely to be asked about.
   */
  private async logged(
    phone: string,
    ctx: SendLogContext,
    send: (internalMessageId: string) => Promise<SendResult>,
  ): Promise<string | null> {
    // Opened BEFORE the send, so its id can ride along as
    // `biz_opaque_callback_data` and come back on the status webhook. That is
    // the whole correlation mechanism — writing the row afterwards would leave
    // a window in which a delivery receipt arrives with nothing to attach to.
    const logId = await this.messageLog.begin(phone, ctx);

    try {
      const result = await send(logId ?? '');
      await this.messageLog.markSent(
        logId,
        result.providerMessageId,
        result.provider,
      );
      return result.providerMessageId;
    } catch (err) {
      await this.messageLog.markFailed(logId, this.provider.name, err);
      throw err;
    }
  }

  /**
   * `SendOptions` for a send, or nothing when the log row could not be opened.
   *
   * An empty id must not be forwarded: Meta echoes
   * `biz_opaque_callback_data` back verbatim, and an empty string would
   * correlate to nothing while still occupying the field.
   */
  private sendOpts(internalMessageId: string): { internalMessageId?: string } {
    return internalMessageId ? { internalMessageId } : {};
  }

  /**
   * Last line of defence against a duplicate reaching the reader.
   *
   * Sits here rather than in either provider because it must hold whichever one
   * is active, and because every send in the codebase already routes through
   * this class — so it costs no call-site changes.
   *
   * Keyed on recipient AND a hash of the parameters. Keying on the template
   * alone would block a second, genuinely different message that happens to
   * reuse it inside the window: two job recommendations a minute apart, or an
   * OTP resend the reader just asked for. Silently swallowing an authentication
   * code is a worse bug than the duplicate this prevents.
   *
   * Returns false to mean "not sent", matching what the callers already do with
   * a failed send. It does not throw: a duplicate is not an error condition,
   * and throwing here would fail a BullMQ job that has nothing left to do.
   *
   * Fails OPEN. If Redis is unreachable the message goes out — a duplicate is
   * an annoyance, silence is a broken product.
   */
  private async claimOutbound(
    phone: string,
    template: TemplateKey,
    params: unknown,
  ): Promise<boolean> {
    const ttl = OUTBOUND_GUARD_WINDOW_SECONDS[template] ?? OUTBOUND_TTL_SECONDS;
    try {
      const claimed = await this.idempotency.claim(
        outboundKey(phone, template, params),
        ttl,
      );
      if (claimed) return true;
    } catch (err) {
      this.logger.warn(
        `Outbound duplicate guard unavailable for ${template}, sending anyway: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
      return true;
    }

    outboundDuplicateBlockedCounter.inc({ provider: this.provider.name });
    this.logger.warn(
      `Blocked duplicate ${template} to ${maskPhone(phone)}: an identical ` +
        `send was made within the last ${ttl}s`,
    );
    return false;
  }

  /**
   * Undo the guard when the send did not happen.
   *
   * The claim is taken before the send so two concurrent callers cannot both
   * dispatch, which means a failure has to hand it back — otherwise the guard
   * blocks the very retry that would have delivered the message.
   *
   * Swallows its own errors: this runs on a path that has already failed, and a
   * Redis blip here must not replace the real send error with a confusing one.
   * The key expires on its own within the window anyway.
   */
  private async releaseOutbound(
    phone: string,
    template: TemplateKey,
    params: unknown,
  ): Promise<void> {
    try {
      await this.idempotency.release(outboundKey(phone, template, params));
    } catch (err) {
      this.logger.debug(
        `Could not release the outbound guard for ${template}: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Business accounts get no WhatsApp at all — email and in-app only (product
   * rule). Their phone is required at sign-up but never verified, so it is
   * not a line we write to. Checked here, at the one place every automated
   * send passes, so no sender has to remember it.
   *
   * A skipped send reports success to its caller, like the duplicate guard:
   * the queue must not retry a message that is not supposed to exist.
   * Fails open on a lookup error (a Redis-free DB read; it does not fail in
   * practice), so a DB blip never silences everyone else.
   */
  private async isBusinessRecipient(
    phone: string,
    profileId?: string,
  ): Promise<boolean> {
    try {
      // By number: its person's profile (a business person holds only one).
      const id = profileId ?? (await profileIdForPhone(this.prisma, phone));
      const profile = id
        ? await this.prisma.profile.findUnique({
            where: { id },
            select: { is_business: true },
          })
        : null;
      if (profile?.is_business) {
        this.logger.log(
          `WhatsApp skipped for business profile (${profileId ?? 'by phone'})`,
        );
        return true;
      }
    } catch (err) {
      this.logger.warn(
        `Business-recipient check failed, sending anyway: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return false;
  }

  async sendTextMessage(
    phone: string,
    text: string,
    profileId?: string,
    sentById?: string,
  ): Promise<boolean> {
    // An admin writing by hand (`sentById`) is not a notification.
    if (!sentById && (await this.isBusinessRecipient(phone, profileId)))
      return true;
    const sid = await this.attempt(
      'text',
      phone,
      {
        kind: 'text',
        bodyPreview: text,
        profileId,
        sentById,
      },
      (logId) => this.provider.sendText(phone, text, this.sendOpts(logId)),
    );
    const sent = sid != null;

    if (sent && profileId) {
      await this.saveMessage(
        profileId,
        MessageDirection.OUTBOUND,
        text,
        sentById,
      ).catch((err) =>
        this.logger.warn(
          `Failed to save outbound message for ${profileId}:`,
          err,
        ),
      );
    }

    return sent;
  }

  async sendTemplateMessage<K extends TemplateKey>(
    phone: string,
    template: K,
    params: TemplateParams<K>,
    profileId?: string,
    body?: string,
    opts: { solicited?: boolean } = {},
  ): Promise<boolean> {
    // `solicited`: the person typed this number into a partner's form a
    // second ago to receive this very code (the partner OTP API). That is not
    // a notification, and skipping it would charge the partner for nothing.
    // Honoured for the `otp` template only.
    const solicited = opts.solicited === true && template === 'otp';
    if (!solicited && (await this.isBusinessRecipient(phone, profileId)))
      return true;
    // `true`, not `false`, when the guard blocks: from the caller's point of
    // view the message WAS delivered, seconds ago. The outbound processor turns
    // a false into a throw so BullMQ retries, so returning false here
    // dead-lettered jobs for the crime of correctly preventing a duplicate.
    if (
      !(await this.claimOutbound(
        outboundRecipient(phone, profileId),
        template,
        params,
      ))
    )
      return true;

    const sid = await this.attempt(
      `template ${template}`,
      phone,
      {
        kind: 'template',
        templateKey: template,
        // `body` is the human-readable rendering, and few callers pass one.
        // When they do not, the key plus the variables column still identifies
        // the message — and `saveMessage` below now writes the same marker, so
        // the delivery log and the conversation agree.
        bodyPreview: body ?? `[TPL:${template}]`,
        profileId,
        variables: redactForLog(params as Record<string, unknown> | undefined),
      },
      (logId) =>
        this.provider.sendTemplate(
          phone,
          template,
          params,
          this.sendOpts(logId),
        ),
    );
    const sent = sid != null;

    // Nothing went out, so the guard must not keep blocking. Without this the
    // three BullMQ attempts (immediate, +2s, +4s) all land inside the 60s
    // window, attempts two and three never reach the provider at all, and one
    // transient failure becomes a permanent one.
    if (!sent)
      await this.releaseOutbound(
        outboundRecipient(phone, profileId),
        template,
        params,
      );

    // `body` is OPTIONAL, and requiring it here is what emptied the admin's
    // conversation view: 27 of the 29 template call sites pass no rendering,
    // because the approved copy lives at Meta and the caller does not have it.
    // So a moderator saw the customer's messages and almost none of ours.
    //
    // Falls back to the same `[TPL:key]` marker the delivery log already
    // writes, which the comment above `bodyPreview` claimed this did all along.
    // A row naming the template beats no row at all — the reader can see that
    // an answer went out, and which one.
    if (sent && profileId) {
      await this.saveMessage(
        profileId,
        MessageDirection.OUTBOUND,
        body ?? `[TPL:${template}]`,
      ).catch((err) =>
        this.logger.warn(
          `Failed to save outbound message for ${profileId}:`,
          err,
        ),
      );
    }

    return sent;
  }

  /**
   * MIGRATION ONLY — see `WhatsappProvider.sendTemplateWithVariables`.
   *
   * Used by the outbound processor to drain jobs enqueued before template sends
   * carried a key. New code passes typed params to `sendTemplateMessage`.
   */
  async sendTemplateMessageWithVariables(
    phone: string,
    template: TemplateKey,
    variables: Record<string, string>,
    profileId?: string,
    body?: string,
  ): Promise<boolean> {
    if (await this.isBusinessRecipient(phone, profileId)) return true;
    // See sendTemplateMessage: blocked means already delivered, not failed.
    if (
      !(await this.claimOutbound(
        outboundRecipient(phone, profileId),
        template,
        variables,
      ))
    )
      return true;

    const sid = await this.attempt(
      `template ${template}`,
      phone,
      {
        kind: 'template',
        templateKey: template,
        bodyPreview: body ?? `[TPL:${template}]`,
        profileId,
        variables: redactForLog(variables),
      },
      (logId) =>
        this.provider.sendTemplateWithVariables(
          phone,
          template,
          variables,
          this.sendOpts(logId),
        ),
    );
    const sent = sid != null;

    if (!sent)
      await this.releaseOutbound(
        outboundRecipient(phone, profileId),
        template,
        variables,
      );

    // `body` is OPTIONAL, and requiring it here is what emptied the admin's
    // conversation view: 27 of the 29 template call sites pass no rendering,
    // because the approved copy lives at Meta and the caller does not have it.
    // So a moderator saw the customer's messages and almost none of ours.
    //
    // Falls back to the same `[TPL:key]` marker the delivery log already
    // writes, which the comment above `bodyPreview` claimed this did all along.
    // A row naming the template beats no row at all — the reader can see that
    // an answer went out, and which one.
    if (sent && profileId) {
      await this.saveMessage(
        profileId,
        MessageDirection.OUTBOUND,
        body ?? `[TPL:${template}]`,
      ).catch((err) =>
        this.logger.warn(
          `Failed to save outbound message for ${profileId}:`,
          err,
        ),
      );
    }

    return sent;
  }

  /**
   * Send a WhatsApp Flow — a native in-chat form.
   *
   * `flowToken` is echoed back verbatim on submission and is the only thing
   * correlating an answer to the person who was asked, so callers must make it
   * meaningful rather than random.
   */
  async sendFeedbackFlow(
    phone: string,
    params: {
      flowId: string;
      flowToken: string;
      body: string;
      cta: string;
      profileId?: string;
    },
  ): Promise<boolean> {
    if (await this.isBusinessRecipient(phone, params.profileId)) return true;
    const sid = await this.attempt(
      'flow',
      phone,
      {
        kind: 'flow',
        bodyPreview: params.body,
        profileId: params.profileId,
        variables: { flowId: params.flowId, flowToken: params.flowToken },
      },
      (logId) =>
        this.provider.sendFlow(
          phone,
          {
            body: params.body,
            flowId: params.flowId,
            flowCta: params.cta,
            flowToken: params.flowToken,
            screen: 'FEEDBACK',
          },
          this.sendOpts(logId),
        ),
    );
    const sent = sid != null;

    if (sent && params.profileId) {
      await this.saveMessage(
        params.profileId,
        MessageDirection.OUTBOUND,
        params.body,
      ).catch((err) =>
        this.logger.warn(
          `Failed to save outbound flow message for ${params.profileId}:`,
          err,
        ),
      );
    }

    return sent;
  }

  /**
   * A free-form message carrying one URL button.
   *
   * The cheap half of what an approved template did for the bot's replies. A
   * bare link does not open WhatsApp's in-app browser, only a button does —
   * which is the entire reason those replies were templates, even though the
   * bot only ever answers, and therefore only ever sends inside the 24h service
   * window. A MARKETING template is billed wherever it lands; this is not
   * billed at all.
   *
   * Callers must be sure the window is open. Nothing here checks it: this is
   * reached from reply paths where an inbound message is what triggered the
   * send, and a check would be a database round trip to confirm something the
   * call site already knows. Outside the window Meta answers 131047/63016 and
   * the caller falls back to its template.
   */
  async sendInteractiveCta(
    phone: string,
    params: {
      body: string;
      buttonText: string;
      url: string;
      imageUrl?: string;
      profileId?: string;
    },
  ): Promise<boolean> {
    if (await this.isBusinessRecipient(phone, params.profileId)) return true;
    const sid = await this.attempt(
      'interactive_cta',
      phone,
      {
        kind: 'interactive_cta',
        bodyPreview: params.body,
        profileId: params.profileId,
        variables: { url: params.url, buttonText: params.buttonText },
      },
      (logId) =>
        this.provider.sendInteractiveCta(
          phone,
          {
            body: params.body,
            buttonText: params.buttonText,
            url: params.url,
            ...(params.imageUrl ? { imageUrl: params.imageUrl } : {}),
          },
          this.sendOpts(logId),
        ),
    );
    const sent = sid != null;

    if (sent && params.profileId) {
      await this.saveMessage(
        params.profileId,
        MessageDirection.OUTBOUND,
        params.body,
      ).catch((err) =>
        this.logger.warn(
          `Failed to save outbound CTA message for ${params.profileId}:`,
          err,
        ),
      );
    }

    return sent;
  }

  async sendMediaMessage(
    phone: string,
    mediaUrl: string,
    caption?: string,
  ): Promise<boolean> {
    if (await this.isBusinessRecipient(phone)) return true;
    const sid = await this.attempt(
      'media',
      phone,
      {
        kind: 'media',
        // Mirrors the `[IMG:url] caption` form the outbound processor writes to
        // the chat transcript, so the two tables read the same way.
        bodyPreview: caption
          ? `[IMG:${mediaUrl}] ${caption}`
          : `[IMG:${mediaUrl}]`,
      },
      (logId) =>
        this.provider.sendMedia(
          phone,
          {
            kind: 'image',
            url: mediaUrl,
            caption,
          },
          this.sendOpts(logId),
        ),
    );
    return sid != null;
  }

  /**
   * A document (PDF) as a free-form message. Only deliverable inside the 24h
   * customer-service window — see `isServiceWindowOpen`; outside it, send a
   * document template instead.
   *
   * The transcript row names the file and omits the URL, which is a signed
   * credential and must not land in the messages table.
   */
  async sendDocumentMessage(
    phone: string,
    documentUrl: string,
    filename: string,
    caption?: string,
  ): Promise<boolean> {
    if (await this.isBusinessRecipient(phone)) return true;
    const sid = await this.attempt(
      'media',
      phone,
      {
        kind: 'media',
        bodyPreview: caption
          ? `[DOC:${filename}] ${caption}`
          : `[DOC:${filename}]`,
      },
      (logId) =>
        this.provider.sendMedia(
          phone,
          { kind: 'document', url: documentUrl, filename, caption },
          this.sendOpts(logId),
        ),
    );
    return sid != null;
  }

  /**
   * Show the composer bubble against an inbound message.
   *
   * Best-effort and never throws: it is a courtesy, and a failure here must not
   * cost the reader the message it was announcing. No-ops on a provider without
   * typing support, so callers need not branch.
   */
  async showTyping(providerMessageId: string): Promise<void> {
    if (!providerMessageId || !this.provider.capabilities.typingIndicator) {
      return;
    }
    try {
      await this.provider.sendTypingIndicator(providerMessageId);
    } catch (err) {
      this.logger.debug(
        `Typing indicator for ${providerMessageId} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Is the profile inside WhatsApp's 24h customer-service window?
   *
   * Free-form text is only accepted while the profile has messaged us in the
   * last 24 hours; outside it Twilio rejects with 63016. The answer comes from
   * `Profile.last_inbound_at`, which `saveMessage` below keeps in step with the
   * newest INBOUND WhatsApp message.
   *
   * Reads a column rather than scanning `messages` because the window is now a
   * per-recipient decision on paths that serve many recipients at once — see
   * `isWindowOpenFor`, and the note on the column in schema.prisma.
   *
   * NO INBOUND MESSAGE AT ALL MEANS CLOSED, and that is the common case, not an
   * edge case — most profiles sign up on the web and never message the bot.
   */
  async isServiceWindowOpen(
    profileId: string,
  ): Promise<{ open: boolean; lastInboundAt: Date | null }> {
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { last_inbound_at: true },
    });

    return windowFrom(profile?.last_inbound_at ?? null);
  }

  /**
   * The same question for many profiles, in one query.
   *
   * The whole reason `last_inbound_at` exists: `NotificationDispatcher` asks
   * this before a fan-out so each recipient can be sent the free message or the
   * billed template, and doing that with one query per person is what made
   * every fan-out skip the check entirely.
   *
   * Profiles missing from the result are absent or have never written, which
   * both mean the same thing here — closed.
   */
  async openServiceWindows(profileIds: string[]): Promise<Set<string>> {
    if (profileIds.length === 0) return new Set();

    const since = new Date(
      Date.now() - (SERVICE_WINDOW_MS - SERVICE_WINDOW_MARGIN_MS),
    );
    const rows = await this.prisma.profile.findMany({
      where: { id: { in: profileIds }, last_inbound_at: { gt: since } },
      select: { id: true },
    });

    return new Set(rows.map((r) => r.id));
  }

  /**
   * Send an admin-authored message, picking the delivery mode from the window.
   *
   * Unlike every other sender on this service, this one REPORTS ITS FAILURE
   * instead of swallowing it — see the note on `attempt` above. It has exactly
   * one caller, an admin-facing HTTP handler, and the whole point of the feature
   * is that the admin learns whether their message actually went out. So it
   * calls TwilioService directly and catches for itself.
   */
  async sendAdminMessage(params: {
    phone: string;
    profileId: string;
    message: string;
    adminUserId?: string;
  }): Promise<AdminMessageDelivery> {
    const { phone, profileId, message, adminUserId } = params;

    const { open } = await this.isServiceWindowOpen(profileId);
    const mode: AdminMessageMode = open ? 'FREE_FORM' : 'TEMPLATE';

    // Free-form keeps the admin's line breaks; the template cannot (Meta rejects
    // newlines inside a variable), so its text is flattened first.
    const text = open ? message.trim() : flattenForTemplateVariable(message);

    if (!text) {
      throw new BadRequestException('Le message ne peut pas être vide');
    }
    if (!open && text.length > ADMIN_MESSAGE_VAR_MAX) {
      throw new BadRequestException(
        `Hors de la fenêtre de 24h, le message est envoyé via un modèle approuvé ` +
          `et ne peut pas dépasser ${ADMIN_MESSAGE_VAR_MAX} caractères ` +
          `(actuellement ${text.length}). Découpez-le en plusieurs envois.`,
      );
    }

    // Dans la fenêtre de 24 h, le message part TEL QUEL. L'en-tête « *Rabotka*
    // — Message de notre équipe support » et la signature n'existent que pour
    // satisfaire le modèle approuvé, qui ne peut ni commencer ni finir par une
    // variable ; les imposer à une réponse libre ajoutait quatre lignes de
    // formulaire à un message écrit à la main, souvent au milieu d'une
    // conversation où la personne sait déjà à qui elle parle.
    const body = open ? text : formatAdminMessage({ message: text });

    try {
      // Through `logged` rather than straight at the provider: this is the one
      // send an admin composes by hand, so it is the one most likely to be
      // asked about later — and it was the only one leaving no trace in the
      // delivery log, nor any `biz_opaque_callback_data` for the status webhook
      // to correlate a receipt against.
      await this.logged(
        phone,
        open
          ? {
              kind: 'text',
              bodyPreview: body,
              profileId,
              sentById: adminUserId,
            }
          : {
              kind: 'template',
              bodyPreview: body,
              templateKey: 'adminMessage',
              profileId,
              sentById: adminUserId,
              variables: { message: text },
            },
        (logId) =>
          open
            ? this.provider.sendText(phone, body, this.sendOpts(logId))
            : this.provider.sendTemplate(
                phone,
                'adminMessage',
                { message: text },
                this.sendOpts(logId),
              ),
      );
    } catch (err) {
      // An absent client is reported as "not configured" rather than as a
      // provider error — it is the one failure the admin can act on themselves.
      if (err instanceof WhatsappError && err.code === 'NOT_CONFIGURED') {
        this.logger.error(
          `Admin ${mode} message to ${phone} not sent: WhatsApp is not configured`,
        );
        return { mode, sent: false, error: 'WhatsApp n’est pas configuré' };
      }
      // The provider formats these as "[Twilio 63016] … — message to … failed",
      // which is what the admin sees in the toast.
      const error = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Admin ${mode} message to ${phone} (profile ${profileId}) failed: ${error}`,
      );
      return { mode, sent: false, error };
    }

    // Persist what was really delivered, exactly once, and only on success — a
    // bubble in the thread for a message that never arrived is the same lie as
    // returning success from the endpoint.
    await this.saveMessage(
      profileId,
      MessageDirection.OUTBOUND,
      body,
      adminUserId,
    ).catch((err) =>
      this.logger.warn(`Failed to save admin message for ${profileId}:`, err),
    );

    return { mode, sent: true };
  }

  async saveMessage(
    profileId: string,
    direction: MessageDirection,
    body: string,
    sentById?: string,
  ): Promise<void> {
    // The row's own `created_at` is the database default; this is the stamp
    // below, and the microseconds between them do not matter to a 24h window.
    const now = new Date();
    await this.prisma.message.create({
      data: {
        profile_id: profileId,
        direction,
        platform: BotPlatform.WHATSAPP,
        body,
        ...(sentById ? { sent_by_id: sentById } : {}),
      },
    });

    // The one place an INBOUND WhatsApp message is persisted, and therefore the
    // one place the 24h window can open. Kept here rather than at the call site
    // (`ConversationService`) so a future inbound writer cannot forget it and
    // leave the window silently shut — which would cost templates, not
    // correctness, and so would never show up as a bug.
    //
    // Best-effort: the message is already written, and losing the stamp costs
    // one billed template. Failing the whole save over it would cost the reply.
    if (direction === MessageDirection.INBOUND) {
      // The window is the number's: both of a person's accounts may reply.
      await this.prisma.profile
        .updateMany({
          where: samePerson(profileId),
          data: { last_inbound_at: now },
        })
        .catch((err) =>
          this.logger.warn(
            `Could not stamp last_inbound_at for ${profileId}: ` +
              `${err instanceof Error ? err.message : String(err)}`,
          ),
        );
    }
  }

  async verifyWhatsAppToken(token: string): Promise<void> {
    if (!token || token.trim().length === 0) {
      throw new BadRequestException('Token de vérification invalide');
    }

    const redisKey = `${VERIFICATION_TOKEN_KEY_PREFIX}${token}`;
    const profileId = await this.redis.get(redisKey);

    if (!profileId) {
      throw new BadRequestException('Token de vérification invalide ou expiré');
    }

    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: {
        phone: true,
        first_name: true,
        profile_type: true,
        activated_at: true,
        status: true,
        verification_status: true,
        is_business: true,
      },
    });

    if (!profile) {
      throw new BadRequestException('Profil introuvable');
    }

    // This link proves one thing: the person holds the phone. It used to set
    // `status: ACTIVE` on that proof alone, whatever the account's state — and
    // any signed-in profile can ask for the link. So a SUSPENDED or BANNED user
    // lifted their own suspension by tapping it, and one still waiting on KYC
    // walked past the review.
    //
    // It may only finish an activation that is otherwise earned: an account
    // that is merely pending, and who may work: KYC passed, or unverified
    // profiles allowed (admin switch) — the same rule `verifyProfileKyc` and
    // the bot's Menu command apply.
    const activates =
      profile.status === AccountStatus.PENDING_ACTIVATION &&
      (profile.verification_status === VerificationStatus.VERIFIED ||
        (!!this.systemConfig && (await canWork(this.systemConfig, profile))));

    await this.prisma.profile.update({
      where: { id: profileId },
      data: {
        whatsapp_connected: true,
        ...(activates
          ? {
              status: AccountStatus.ACTIVE,
              // Preserved if already set: this is when the account opened, and
              // a user who re-verifies later has not opened a second account.
              // This path issues no session, so `last_login_at` would be a lie.
              activated_at: profile.activated_at ?? new Date(),
              // Back in the suggestions on the next index scan (the sweep
              // drops a point that is not ACTIVE).
              vector_indexed_at: null,
            }
          : {}),
      },
    });

    await this.redis.del(redisKey);

    if (!activates) {
      this.logger.log(
        `WhatsApp verified for profile ${profileId} (status ${profile.status} unchanged)`,
      );
      return;
    }

    // Grant welcome credit (idempotent)
    const creditAmount = await this.walletService.grantWelcomeCredit(
      profileId,
      profile.profile_type,
    );

    if (this.isConfigured()) {
      const wallet = await this.walletService
        .getOrCreateProfileWallet(profileId)
        .catch(() => ({ balance: creditAmount }));

      const balance = Number(wallet.balance);
      const money = await this.moneyFor(profileId, [creditAmount, balance]);
      const message = welcomeActivationMessage(
        profile.first_name,
        creditAmount,
        profile.profile_type,
        balance,
        money,
      );
      await this.sendTextMessage(profile.phone, message, profileId);
    }

    this.logger.log(
      `WhatsApp verified and account activated for profile ${profileId}`,
    );
  }
}

/**
 * The window verdict for one `last_inbound_at`.
 *
 * Exported so the dispatcher can decide from a profile it has already loaded,
 * without a second read of the same column.
 */
export function windowFrom(lastInboundAt: Date | null): {
  open: boolean;
  lastInboundAt: Date | null;
} {
  if (!lastInboundAt) return { open: false, lastInboundAt: null };

  const age = Date.now() - lastInboundAt.getTime();
  return {
    open: age < SERVICE_WINDOW_MS - SERVICE_WINDOW_MARGIN_MS,
    lastInboundAt,
  };
}

/**
 * `+242069917686` -> `+2420***686`.
 *
 * Enough to correlate a blocked send with a support report, not enough to make
 * the log a directory of user phone numbers. Keeps the country code and the
 * last three digits, which is what someone reading the line actually needs.
 */
function maskPhone(phone: string): string {
  const trimmed = phone.trim();
  if (trimmed.length <= 8) return '***';
  return `${trimmed.slice(0, 5)}***${trimmed.slice(-3)}`;
}
