import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PartnerService } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import {
  REDIS_CONNECTION,
  REDIS_KEY_PREFIX,
} from '../../common/services/redis/redis.constants';
import { mayLogSecretsLocally } from '../auth/local-dev-secrets';
import {
  OTP_DAILY_MISS_LIMIT,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_SECONDS,
  assertCanSendOtp,
  consumeOtp,
  generateOtp,
  recordMiss,
  storeOtp,
} from '../auth/otp-store';
import { candidatePhone } from '../identity-check/identity-check.service';
import { partnerError } from '../identity-check/partner-error';
import type { OAuthAppRow } from '../oauth/services/oauth-app.service';
import {
  SANDBOX_OTP,
  OAuthSandboxService,
} from '../oauth/services/oauth-sandbox.service';
import { maskPhone } from '../oauth/utils/claims.util';
import {
  InsufficientBalanceError,
  PartnerWalletService,
} from '../partner-wallet/partner-wallet.service';
import { whatsappSimulatorEnabled } from '../whatsapp/simulator/simulator-flag';
import { WhatsAppService } from '../whatsapp/whatsapp.service';

/** Codes one app may send per minute, all numbers together. */
export const PARTNER_OTP_PER_MINUTE = 60;

/**
 * Partner codes one number may receive in a day, every app together. The
 * per-app cap (5 per 15 minutes) alone would let one app send about 480 a
 * day to the same person, and several apps more: every one of them leaves
 * from Rabotka's own WhatsApp number, whose quality rating Meta tracks.
 */
export const PARTNER_OTP_NUMBER_DAILY_LIMIT = 10;
const DAY_SECONDS = 24 * 60 * 60;

const PREFIX = `${REDIS_KEY_PREFIX}partner-otp:`;

/**
 * Every key carries the app id: an app can only ever check the codes it sent,
 * and one app's sends never count against another's limits.
 */
export const PARTNER_OTP_KEYS = {
  code: (appId: string, otpId: string) => `${PREFIX}code:${appId}:${otpId}`,
  misses: (appId: string, otpId: string) => `${PREFIX}misses:${appId}:${otpId}`,
  sends: (appId: string, phone: string) => `${PREFIX}sends:${appId}:${phone}`,
  appRate: (appId: string, minute: number) =>
    `${PREFIX}rate:${appId}:${minute}`,
  idempotency: (appId: string, key: string) => `${PREFIX}idem:${appId}:${key}`,
  /** The number a code went to, so a wrong guess counts against it. */
  phone: (appId: string, otpId: string) => `${PREFIX}phone:${appId}:${otpId}`,
  /** Wrong codes for one number through one app, over a day. */
  dayMisses: (appId: string, phone: string) =>
    `${PREFIX}day-misses:${appId}:${phone}`,
  /** Codes one number received in a day, all apps together. */
  numberDay: (phone: string) => `${PREFIX}number-day:${phone}`,
};

export type PartnerOtpSent = {
  otp_id: string;
  /** Masked: the partner already knows the number, the log should not. */
  phone: string;
  expires_in: number;
};

export type PartnerOtpVerdict =
  | { valid: true }
  | {
      valid: false;
      /** `invalid_code`: try again. `expired`: send a new code. */
      reason: 'invalid_code' | 'expired';
      attempts_left: number;
    };

/**
 * One-time codes for a partner's own users, sent from Rabotka's WhatsApp
 * number with its approved OTP template.
 *
 * Rabotka makes the code and keeps it; the partner never sees it. It only
 * learns whether the code its user typed is the right one. A partner choosing
 * the text would turn this into "send any message to any number", which no
 * WhatsApp template allows and Rabotka must not offer either.
 *
 * Charged per code sent (the template is paid); checking is free.
 */
@Injectable()
export class PartnerOtpService {
  private readonly logger = new Logger(PartnerOtpService.name);

  constructor(
    @Inject(REDIS_CONNECTION) private readonly redis: Redis,
    private readonly whatsApp: WhatsAppService,
    private readonly sandbox: OAuthSandboxService,
    private readonly wallet: PartnerWalletService,
    private readonly config: ConfigService,
  ) {}

  async send(
    app: OAuthAppRow,
    rawPhone: string,
    idempotencyKey?: string,
  ): Promise<PartnerOtpSent> {
    await this.enforceAppRate(app.id);

    const phone = candidatePhone(rawPhone);
    if (!phone) {
      throw partnerError(
        400,
        'invalid_phone',
        'phone must be an international number with its country code, e.g. +242061234567.',
      );
    }

    // A retry with the same key gets the same code back, unsent and unbilled.
    const idemKey = idempotencyKey
      ? PARTNER_OTP_KEYS.idempotency(app.id, idempotencyKey)
      : null;
    if (idemKey) {
      const replay = await this.redis.get(idemKey);
      if (replay) {
        const earlier = JSON.parse(replay) as { otpId: string; phone: string };
        if (earlier.phone !== phone) {
          throw partnerError(
            409,
            'idempotency_conflict',
            'This Idempotency-Key was already used for another phone number.',
          );
        }
        return this.view(earlier.otpId, phone);
      }
    }

    // Sandbox apps reach the sandbox numbers only, and live apps never do: the
    // same fence as the sign-in screen's send-otp.
    const sandboxNumber = this.sandbox.findUserByPhone(phone) !== null;
    const isSandbox = this.sandbox.isSandboxApp(app);
    if (isSandbox !== sandboxNumber) {
      throw partnerError(
        400,
        'invalid_phone',
        isSandbox
          ? 'A test application can only send codes to the sandbox numbers (+242061111111, +242061111112). Their code is always 111111.'
          : 'This number is reserved for test applications.',
      );
    }

    if (!isSandbox) await this.assertNotLockedOut(app.id, phone);

    try {
      await assertCanSendOtp(this.redis, PARTNER_OTP_KEYS.sends(app.id, phone));
    } catch (err) {
      if (err instanceof HttpException && err.getStatus() === 429) {
        throw partnerError(
          429,
          'rate_limited',
          'Too many codes sent to this number. Try again in 15 minutes.',
        );
      }
      throw err;
    }

    // Counted before the charge so two apps racing cannot both slip past the
    // cap; handed back below when nothing ends up sent.
    if (!isSandbox) await this.takeNumberDaySlot(phone);
    const releaseSlot = async () => {
      if (!isSandbox) await this.redis.decr(PARTNER_OTP_KEYS.numberDay(phone));
    };

    const otpId = randomUUID();
    const chargeKey = `otp:${otpId}`;
    try {
      await this.wallet.charge(app, PartnerService.OTP, chargeKey, {
        type: 'partner_otp',
        id: otpId,
      });
    } catch (err) {
      await releaseSlot();
      if (err instanceof InsufficientBalanceError) {
        throw partnerError(
          402,
          'insufficient_balance',
          `Insufficient balance: sending a code costs ${err.price} FCFA. Top the balance up (POST /api/v1/partner/top-ups), then try again.`,
        );
      }
      throw err;
    }

    const code = isSandbox ? SANDBOX_OTP : generateOtp();
    await storeOtp(
      this.redis,
      PARTNER_OTP_KEYS.code(app.id, otpId),
      PARTNER_OTP_KEYS.misses(app.id, otpId),
      code,
    );
    await this.redis.set(
      PARTNER_OTP_KEYS.phone(app.id, otpId),
      phone,
      'EX',
      OTP_TTL_SECONDS,
    );

    if (!isSandbox) {
      const sent = await this.deliver(phone, code);
      if (!sent) {
        // Nothing reached the person: the code goes, and so does the charge.
        await this.redis.del(PARTNER_OTP_KEYS.code(app.id, otpId));
        await releaseSlot();
        await this.wallet.refund(chargeKey, 'Code non envoyé');
        throw partnerError(
          503,
          'otp_send_failed',
          'WhatsApp did not accept the message. Nothing was charged; try again in a moment.',
        );
      }
    }

    if (idemKey) {
      await this.redis.set(
        idemKey,
        JSON.stringify({ otpId, phone }),
        'EX',
        OTP_TTL_SECONDS,
      );
    }
    return this.view(otpId, phone);
  }

  /**
   * Whether `code` is the one sent under `otpId`. A right code is used up; so
   * is a code after its last wrong attempt, or once it expires.
   */
  async verify(
    app: OAuthAppRow,
    otpId: string,
    code: string,
  ): Promise<PartnerOtpVerdict> {
    const codeKey = PARTNER_OTP_KEYS.code(app.id, otpId);
    const missesKey = PARTNER_OTP_KEYS.misses(app.id, otpId);

    if (!(await this.redis.exists(codeKey))) {
      return { valid: false, reason: 'expired', attempts_left: 0 };
    }
    // A wrong guess also counts against the number for the day, so sending
    // fresh codes cannot buy an endless run of guesses (5 per code, 5 codes
    // per 15 minutes would be some 2 400 a day against a 6-digit code).
    const phone = this.sandbox.isSandboxApp(app)
      ? null
      : await this.redis.get(PARTNER_OTP_KEYS.phone(app.id, otpId));
    if (phone) await this.assertNotLockedOut(app.id, phone);

    if (await consumeOtp(this.redis, codeKey, missesKey, code.trim())) {
      return { valid: true };
    }
    if (phone) {
      await recordMiss(this.redis, PARTNER_OTP_KEYS.dayMisses(app.id, phone));
    }
    const misses = Number((await this.redis.get(missesKey)) ?? 0);
    const stillThere = (await this.redis.exists(codeKey)) === 1;
    const left = stillThere ? Math.max(0, OTP_MAX_ATTEMPTS - misses) : 0;
    return left > 0
      ? { valid: false, reason: 'invalid_code', attempts_left: left }
      : { valid: false, reason: 'expired', attempts_left: 0 };
  }

  /**
   * On a developer's machine the code goes to the terminal, as for Rabotka's
   * own sign-in: every send is a paid template. The simulator, when on, costs
   * nothing and takes it.
   */
  private async deliver(phone: string, code: string): Promise<boolean> {
    if (mayLogSecretsLocally(this.config)) {
      this.logger.warn(`[OTP][partner] ${phone} → ${code}`);
      if (!whatsappSimulatorEnabled()) return true;
    }
    const sent = await this.whatsApp.sendTemplateMessage(
      phone,
      'otp',
      code,
      undefined,
      undefined,
      { solicited: true },
    );
    if (!sent) this.logger.error(`Partner OTP not sent to ${maskPhone(phone)}`);
    return sent;
  }

  private async assertNotLockedOut(appId: string, phone: string) {
    const misses = Number(
      (await this.redis.get(PARTNER_OTP_KEYS.dayMisses(appId, phone))) ?? 0,
    );
    if (misses >= OTP_DAILY_MISS_LIMIT) {
      throw partnerError(
        429,
        'rate_limited',
        `Too many wrong codes for this number today (${OTP_DAILY_MISS_LIMIT}). Try again tomorrow.`,
      );
    }
  }

  private async takeNumberDaySlot(phone: string): Promise<void> {
    const key = PARTNER_OTP_KEYS.numberDay(phone);
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, DAY_SECONDS);
    if (count > PARTNER_OTP_NUMBER_DAILY_LIMIT) {
      await this.redis.decr(key);
      throw partnerError(
        429,
        'rate_limited',
        `This number has received too many codes today (${PARTNER_OTP_NUMBER_DAILY_LIMIT}). Try again tomorrow.`,
      );
    }
  }

  private async enforceAppRate(appId: string): Promise<void> {
    const minute = Math.floor(Date.now() / 60_000);
    const key = PARTNER_OTP_KEYS.appRate(appId, minute);
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, 120);
    if (count > PARTNER_OTP_PER_MINUTE) {
      throw partnerError(
        429,
        'rate_limited',
        `At most ${PARTNER_OTP_PER_MINUTE} codes a minute per application.`,
      );
    }
  }

  private view(otpId: string, phone: string): PartnerOtpSent {
    return {
      otp_id: otpId,
      phone: maskPhone(phone.replace(/\D/g, '')),
      expires_in: OTP_TTL_SECONDS,
    };
  }
}
