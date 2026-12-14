import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';

/**
 * What the Cloud webhook needs to trust a request: Meta's signature and the
 * handshake token. `CloudProvider` does both while Cloud is the provider.
 */
export interface MetaWebhookVerifier {
  verifyWebhookSignature(
    rawBody: Buffer,
    headers: Record<string, string>,
  ): boolean;
  expectedSignaturePreview(rawBody: Buffer): string;
  appSecretFingerprint(): string;
  verifyChallengeToken(token: string): boolean;
}

/**
 * The same checks from the app's settings alone, for when Twilio is the
 * provider: a business's WhatsApp number linked for the CV import still posts
 * here, signed with the same app secret, whichever provider sends Rabotka's
 * own messages.
 */
export class MetaWebhookAuth implements MetaWebhookVerifier {
  constructor(
    private readonly appSecret: string,
    private readonly verifyToken: string | null,
  ) {}

  /** Null without an app secret: nothing can be verified. */
  static fromConfig(config: ConfigService | undefined): MetaWebhookAuth | null {
    const value = (key: string) => config?.get<string>(key)?.trim() || null;
    const secret = value('WHATSAPP_CLOUD_APP_SECRET');
    return secret
      ? new MetaWebhookAuth(secret, value('WHATSAPP_CLOUD_VERIFY_TOKEN'))
      : null;
  }

  private hmac(rawBody: Buffer): string {
    return createHmac('sha256', this.appSecret).update(rawBody).digest('hex');
  }

  /** `X-Hub-Signature-256` = `sha256=` + HMAC-SHA256 of the raw body. */
  verifyWebhookSignature(
    rawBody: Buffer,
    headers: Record<string, string>,
  ): boolean {
    const header = headers['x-hub-signature-256'];
    if (!header?.startsWith('sha256=')) return false;
    const expected = Buffer.from(this.hmac(rawBody), 'utf8');
    const received = Buffer.from(header.slice('sha256='.length), 'utf8');
    // timingSafeEqual throws on a length mismatch.
    if (expected.length !== received.length) return false;
    return timingSafeEqual(expected, received);
  }

  expectedSignaturePreview(rawBody: Buffer): string {
    return this.hmac(rawBody).slice(0, 20);
  }

  appSecretFingerprint(): string {
    const fp = createHash('sha256')
      .update(this.appSecret)
      .digest('hex')
      .slice(0, 8);
    return `${fp}/${this.appSecret.length}ch`;
  }

  verifyChallengeToken(token: string): boolean {
    if (!this.verifyToken) return false;
    const expected = Buffer.from(this.verifyToken, 'utf8');
    const received = Buffer.from(token, 'utf8');
    if (expected.length !== received.length) return false;
    return timingSafeEqual(expected, received);
  }
}
