import {
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  Logger,
  Optional,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { SkipThrottle } from '@nestjs/throttler';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../../auth/decorators/public.decorator.js';
import { WHATSAPP_PROVIDER, type WhatsappProvider } from '../contracts';
import { CloudProvider } from '../providers/cloud/cloud.provider';
import type { CloudWebhookBody } from '../providers/cloud/cloud.types';
import { InboundIngestService } from './inbound-ingest.service';
import { normalizeCloudWebhook } from './inbound-normalizer';
import {
  FOREIGN_CLOUD_CHANGES,
  splitCloudWebhook,
  type ForeignCloudChange,
} from './cloud-webhook-routing';
import { MetaWebhookAuth, type MetaWebhookVerifier } from './meta-webhook-auth';

/**
 * Meta Cloud webhook.
 *
 * Mounted whichever provider is active. Two kinds of numbers post here: Rabotka's
 * own, whose messages go to the bot only while Cloud is the provider, and the
 * WhatsApp Business numbers businesses link for the CV import, which are
 * handed over whichever provider is active (Meta signs both with the app
 * secret). When Cloud is NOT active, Rabotka's own messages are answered 200
 * and dropped with a warning: Meta retries aggressively and disables a
 * subscription that keeps failing, so a stale registration must not be
 * answered with an error.
 *
 * Three things about this route are easy to get wrong in this codebase:
 *
 * 1. CSRF. The origin check runs on every request; without an entry for this
 *    path in csrf-exempt.ts a POST carrying a foreign Origin would get a JSON
 *    403 from middleware and signature verification would never run.
 * 2. Throttling. ThrottlerGuard and the Arcjet fixed window are both global and
 *    both allow 100 req/min per IP. Meta batches statuses and retries hard, so
 *    a bulk send could exhaust that budget and turn into a retry storm.
 *    `@SkipThrottle()` — the real limit is per-phone, inside the ingest service.
 * 3. The raw body. The HMAC covers the exact bytes, so `rawBody: true` is set
 *    on the app and the buffer is read from `req.rawBody`.
 */
@ApiExcludeController()
@Controller('webhooks/whatsapp/cloud')
@Public()
@SkipThrottle()
export class CloudWebhookController {
  private readonly logger = new Logger(CloudWebhookController.name);
  /** The app's own checks, used while another provider than Cloud is active. */
  private readonly standalone: MetaWebhookAuth | null;
  private readonly ownNumberFallback: string;

  constructor(
    @Inject(WHATSAPP_PROVIDER) private readonly provider: WhatsappProvider,
    private readonly ingest: InboundIngestService,
    // Optional: the webhook works without anyone listening for other numbers.
    @Optional() private readonly events?: EventEmitter2,
    @Optional() config?: ConfigService,
  ) {
    this.standalone = MetaWebhookAuth.fromConfig(config);
    this.ownNumberFallback =
      config?.get<string>('WHATSAPP_CLOUD_PHONE_NUMBER_ID')?.trim() ?? '';
  }

  private get cloud(): CloudProvider | null {
    return this.provider instanceof CloudProvider ? this.provider : null;
  }

  /** Who checks Meta's signature: the Cloud provider, else the app's settings. */
  private get verifier(): MetaWebhookVerifier | null {
    return this.cloud ?? this.standalone;
  }

  /**
   * Subscription handshake. Meta calls this once when the URL is saved in the
   * app dashboard, and expects the challenge echoed back as plain text — a JSON
   * string (`"12345"` with quotes) is rejected.
   */
  @Get()
  @Header('Content-Type', 'text/plain')
  verify(
    @Query('hub.mode') mode?: string,
    @Query('hub.verify_token') token?: string,
    @Query('hub.challenge') challenge?: string,
  ): string {
    // Also while Twilio is the provider: Meta checks the callback of a
    // business's account linked for the CV import with this handshake.
    const verifier = this.verifier;
    if (!verifier) {
      this.logger.warn(
        'Cloud webhook handshake received without Cloud nor a Meta app secret',
      );
      throw new ForbiddenException('Cloud provider is not active');
    }
    if (
      mode !== 'subscribe' ||
      !token ||
      !verifier.verifyChallengeToken(token)
    ) {
      this.logger.warn('Cloud webhook handshake rejected: bad verify token');
      throw new ForbiddenException('Invalid verify token');
    }
    this.logger.log('Cloud webhook handshake accepted');
    return challenge ?? '';
  }

  @Post()
  @HttpCode(200)
  async receive(@Req() req: RawBodyRequest<Request>): Promise<void> {
    const cloud = this.cloud;
    const verifier = this.verifier;
    if (!verifier) {
      // 200, not 403: an inactive provider is our configuration state, not
      // Meta's fault, and a non-2xx here would have them retry for days.
      this.logger.warn(
        `Cloud webhook received while provider is "${this.provider.name}" — dropped`,
      );
      return;
    }

    const rawBody = req.rawBody;
    if (!rawBody) {
      // Only reachable if `rawBody: true` was removed from the bootstrap. Loud,
      // because every webhook silently 403s from here on.
      this.logger.error(
        'Cloud webhook has no raw body — NestFactory.create needs { rawBody: true }',
      );
      throw new ForbiddenException('Signature could not be verified');
    }

    if (
      !verifier.verifyWebhookSignature(rawBody, normalizeHeaders(req.headers))
    ) {
      // "validation failed" on its own is useless: it cannot distinguish a
      // wrong app secret from a body altered in transit, and those need
      // opposite fixes. The three facts below separate them.
      //
      // A body that survived intact has rawBody.length === content-length; a
      // proxy that rewrote or re-encoded it will not. A duplicated
      // X-Hub-Signature-256 (Express joins repeats with ", ") means something
      // ahead of us is signing too. Both are HMAC output or byte counts, so
      // none of this leaks the secret.
      const declared = req.headers['content-length'] ?? 'absent';
      const rawHeader = req.headers['x-hub-signature-256'];
      const count = Array.isArray(rawHeader) ? rawHeader.length : 1;
      const received = normalizeHeaders(req.headers)['x-hub-signature-256'];

      this.logger.warn(
        `Cloud webhook signature validation failed — ` +
          `rawBody=${rawBody.length}B, content-length=${String(declared)}, ` +
          `sigHeaders=${rawHeader ? count : 0}, ` +
          `received=${received ? received.slice(0, 20) : 'none'}…, ` +
          `computed=${verifier.expectedSignaturePreview(rawBody)}…, ` +
          `secret=${verifier.appSecretFingerprint()}`,
      );
      throw new ForbiddenException('Invalid signature');
    }

    // Past this point NOTHING may throw. The signature is verified, so the
    // payload is genuinely Meta's; a 5xx from here would only make Meta replay
    // a message we have already accepted — and Meta retries with backoff for up
    // to seven days, then disables the subscription. Replays are the problem
    // this pipeline exists to stop, so the handler must not manufacture them.
    //
    // Deliberately AFTER signature verification, not around it: an invalid
    // signature must still be a 403.
    //
    // `ingest()` already swallows per-event failures; this covers `readBody`
    // and `normalizeCloudWebhook`, which can throw on a payload shape Meta has
    // not sent us before.
    try {
      // Only Rabotka's own number reaches the bot. A business's WhatsApp
      // number linked for CV import arrives here too, and must never be
      // answered or marked read from here: it goes to its own handler.
      const { own, foreign } = splitCloudWebhook(
        readBody(req),
        cloud?.phoneNumberId ?? this.ownNumberFallback,
      );
      if (foreign.length > 0) await this.handOver(foreign);

      const events = normalizeCloudWebhook(own);
      if (events.length === 0) return;
      if (!cloud) {
        // Rabotka's own number while another provider answers it: dropped,
        // as before.
        this.logger.warn(
          `Cloud webhook received while provider is "${this.provider.name}" — dropped`,
        );
        return;
      }

      await this.ingest.ingest(events, req.requestId);
    } catch (err) {
      this.logger.error(
        `Cloud webhook processing failed after a valid signature — ` +
          `acknowledged anyway to prevent a replay: ${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }

  /**
   * Changes for another number or account than Rabotka's: handed to their
   * listeners (the WhatsApp CV import), or dropped when nobody listens. A
   * listener's failure is logged, never turned into a retry from Meta.
   */
  private async handOver(changes: ForeignCloudChange[]): Promise<void> {
    if (!this.events) return;
    try {
      await this.events.emitAsync(FOREIGN_CLOUD_CHANGES, changes);
    } catch (err) {
      this.logger.error(
        `Cloud webhook: handling ${changes.length} change(s) for other numbers failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}

/**
 * Express lowercases header names but types them as
 * `string | string[] | undefined`; the provider wants a flat map.
 */
function normalizeHeaders(headers: Request['headers']): Record<string, string> {
  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === 'string') flat[key] = value;
    else if (Array.isArray(value) && value.length > 0) flat[key] = value[0];
  }
  return flat;
}

/**
 * The parsed body, or an empty envelope.
 *
 * Meta occasionally posts a shape we do not model (a new field, a webhook for
 * another product on the same app). Normalizing an empty envelope yields no
 * events and a 200, which is the correct answer — a 500 would have them retry
 * something that will never succeed.
 */
function readBody(req: Request): CloudWebhookBody {
  const body: unknown = req.body;
  if (typeof body !== 'object' || body === null) return {};
  return body as CloudWebhookBody;
}
