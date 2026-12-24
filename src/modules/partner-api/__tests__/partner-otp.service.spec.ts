import type { ConfigService } from '@nestjs/config';
import { HttpException } from '@nestjs/common';
import { PartnerService } from '@prisma/client';
import type Redis from 'ioredis';
import { OTP_DAILY_MISS_LIMIT, OTP_MAX_ATTEMPTS } from '../../auth/otp-store';
import {
  OAuthSandboxService,
  SANDBOX_OTP,
} from '../../oauth/services/oauth-sandbox.service';
import type { OAuthAppRow } from '../../oauth/services/oauth-app.service';
import {
  InsufficientBalanceError,
  type PartnerWalletService,
} from '../../partner-wallet/partner-wallet.service';
import type { WhatsAppService } from '../../whatsapp/whatsapp.service';
import {
  PARTNER_OTP_KEYS,
  PARTNER_OTP_NUMBER_DAILY_LIMIT,
  PartnerOtpService,
} from '../partner-otp.service';

/**
 * Enough of Redis for the OTP store: strings, counters, and the one Lua
 * script (`consumeOtp`), replayed in JS with the same rules.
 */
function fakeRedis() {
  const data = new Map<string, string>();
  const redis = {
    data,
    get: jest.fn((k: string) => data.get(k) ?? null),
    set: jest.fn((k: string, v: string) => {
      data.set(k, v);
      return 'OK';
    }),
    del: jest.fn((...keys: string[]) => {
      let n = 0;
      for (const k of keys) if (data.delete(k)) n++;
      return n;
    }),
    exists: jest.fn((k: string) => (data.has(k) ? 1 : 0)),
    incr: jest.fn((k: string) => {
      const next = Number(data.get(k) ?? 0) + 1;
      data.set(k, String(next));
      return next;
    }),
    decr: jest.fn((k: string) => {
      const next = Number(data.get(k) ?? 0) - 1;
      data.set(k, String(next));
      return next;
    }),
    expire: jest.fn(() => 1),
    eval: jest.fn(
      (
        _script: string,
        _n: number,
        codeKey: string,
        missesKey: string,
        guess: string,
        limit: number,
      ) => {
        const code = data.get(codeKey);
        if (code === undefined) return 0;
        if (code === guess) {
          data.delete(codeKey);
          data.delete(missesKey);
          return 1;
        }
        const misses = Number(data.get(missesKey) ?? 0) + 1;
        data.set(missesKey, String(misses));
        if (misses >= Number(limit)) {
          data.delete(codeKey);
          data.delete(missesKey);
        }
        return 0;
      },
    ),
  };
  return redis;
}

const liveApp = { id: 'app-1', is_sandbox: false } as unknown as OAuthAppRow;
const sandboxApp = { id: 'app-2', is_sandbox: true } as unknown as OAuthAppRow;

function setup({ local = false, sent = true } = {}) {
  const redis = fakeRedis();
  const whatsApp = { sendTemplateMessage: jest.fn().mockResolvedValue(sent) };
  const wallet = {
    charge: jest.fn().mockResolvedValue(25),
    refund: jest.fn().mockResolvedValue(true),
  };
  const config = {
    get: jest.fn((key: string) =>
      key === 'NODE_ENV' ? (local ? 'development' : 'production') : undefined,
    ),
  };
  const service = new PartnerOtpService(
    redis as unknown as Redis,
    whatsApp as unknown as WhatsAppService,
    new OAuthSandboxService({ get: () => undefined } as never),
    wallet as unknown as PartnerWalletService,
    config as unknown as ConfigService,
  );
  return { service, redis, whatsApp, wallet };
}

/** The code the service stored, read back as the person's phone would show it. */
function storedCode(
  redis: ReturnType<typeof fakeRedis>,
  appId: string,
  otpId: string,
) {
  return redis.data.get(PARTNER_OTP_KEYS.code(appId, otpId));
}

async function errorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (err) {
    if (err instanceof HttpException) {
      return {
        status: err.getStatus(),
        body: err.getResponse() as { error: string },
      };
    }
    throw err;
  }
  throw new Error('expected a rejection');
}

describe('PartnerOtpService.send', () => {
  it('charges once, sends the code by WhatsApp and never returns it', async () => {
    const { service, redis, whatsApp, wallet } = setup();
    const sent = await service.send(liveApp, '+242 06 123 45 67');

    expect(sent).toEqual({
      otp_id: expect.any(String),
      phone: '••67',
      expires_in: 300,
    });
    expect(JSON.stringify(sent)).not.toContain(
      storedCode(redis, liveApp.id, sent.otp_id),
    );
    expect(wallet.charge).toHaveBeenCalledWith(
      liveApp,
      PartnerService.OTP,
      `otp:${sent.otp_id}`,
      { type: 'partner_otp', id: sent.otp_id },
    );
    expect(whatsApp.sendTemplateMessage).toHaveBeenCalledWith(
      '+242061234567',
      'otp',
      storedCode(redis, liveApp.id, sent.otp_id),
      undefined,
      undefined,
      { solicited: true },
    );
  });

  it('refuses a number without its country code', async () => {
    const { service, wallet } = setup();
    const err = await errorOf(service.send(liveApp, '06'));
    expect(err.status).toBe(400);
    expect(err.body.error).toBe('invalid_phone');
    expect(wallet.charge).not.toHaveBeenCalled();
  });

  it('answers 402 with the price when the balance is short, and sends nothing', async () => {
    const { service, wallet, whatsApp } = setup();
    wallet.charge.mockRejectedValue(
      new InsufficientBalanceError(PartnerService.OTP, 25),
    );
    const err = await errorOf(service.send(liveApp, '+242061234567'));
    expect(err.status).toBe(402);
    expect(err.body).toMatchObject({
      error: 'insufficient_balance',
      error_description: expect.stringMatching(
        /^Insufficient balance: .*25 FCFA/,
      ),
    });
    expect(whatsApp.sendTemplateMessage).not.toHaveBeenCalled();
  });

  it('refunds and drops the code when WhatsApp refuses the message', async () => {
    const { service, wallet, redis } = setup({ sent: false });
    const err = await errorOf(service.send(liveApp, '+242061234567'));
    expect(err.status).toBe(503);
    expect(err.body.error).toBe('otp_send_failed');
    const chargeKey = wallet.charge.mock.calls[0][2] as string;
    expect(wallet.refund).toHaveBeenCalledWith(chargeKey, expect.any(String));
    const otpId = chargeKey.slice('otp:'.length);
    expect(storedCode(redis, liveApp.id, otpId)).toBeUndefined();
  });

  it('does not send or charge twice for one Idempotency-Key', async () => {
    const { service, wallet, whatsApp } = setup();
    const first = await service.send(liveApp, '+242061234567', 'k-1');
    const again = await service.send(liveApp, '+242061234567', 'k-1');
    expect(again.otp_id).toBe(first.otp_id);
    expect(wallet.charge).toHaveBeenCalledTimes(1);
    expect(whatsApp.sendTemplateMessage).toHaveBeenCalledTimes(1);
  });

  it('refuses an Idempotency-Key reused for another number', async () => {
    const { service } = setup();
    await service.send(liveApp, '+242061234567', 'k-1');
    const err = await errorOf(service.send(liveApp, '+242069999999', 'k-1'));
    expect(err.status).toBe(409);
  });

  it('caps the codes sent to one number', async () => {
    const { service } = setup();
    for (let i = 0; i < 5; i++) await service.send(liveApp, '+242061234567');
    const err = await errorOf(service.send(liveApp, '+242061234567'));
    expect(err.status).toBe(429);
    expect(err.body.error).toBe('rate_limited');
  });

  it('keeps a sandbox app on the sandbox numbers, with the fixed code and no send', async () => {
    const { service, whatsApp, redis } = setup();
    const sent = await service.send(sandboxApp, '+242061111111');
    expect(storedCode(redis, sandboxApp.id, sent.otp_id)).toBe(SANDBOX_OTP);
    expect(whatsApp.sendTemplateMessage).not.toHaveBeenCalled();

    const err = await errorOf(service.send(sandboxApp, '+242061234567'));
    expect(err.status).toBe(400);
  });

  it('refuses the sandbox numbers to a live app', async () => {
    const { service } = setup();
    const err = await errorOf(service.send(liveApp, '+242061111111'));
    expect(err.status).toBe(400);
  });

  it('writes the code to the terminal on a developer machine instead of sending it', async () => {
    const { service, whatsApp } = setup({ local: true });
    await service.send(liveApp, '+242061234567');
    expect(whatsApp.sendTemplateMessage).not.toHaveBeenCalled();
  });
});

describe('PartnerOtpService.verify', () => {
  it('accepts the right code once', async () => {
    const { service, redis } = setup();
    const { otp_id } = await service.send(liveApp, '+242061234567');
    const code = storedCode(redis, liveApp.id, otp_id)!;

    await expect(service.verify(liveApp, otp_id, code)).resolves.toEqual({
      valid: true,
    });
    await expect(service.verify(liveApp, otp_id, code)).resolves.toMatchObject({
      valid: false,
      reason: 'expired',
    });
  });

  it('counts down wrong codes, then gives up on the code', async () => {
    const { service, redis } = setup();
    const { otp_id } = await service.send(liveApp, '+242061234567');
    const code = storedCode(redis, liveApp.id, otp_id)!;
    const wrong = code === '000000' ? '000001' : '000000';

    await expect(service.verify(liveApp, otp_id, wrong)).resolves.toEqual({
      valid: false,
      reason: 'invalid_code',
      attempts_left: OTP_MAX_ATTEMPTS - 1,
    });
    for (let i = 1; i < OTP_MAX_ATTEMPTS; i++) {
      await service.verify(liveApp, otp_id, wrong);
    }
    await expect(service.verify(liveApp, otp_id, code)).resolves.toEqual({
      valid: false,
      reason: 'expired',
      attempts_left: 0,
    });
  });

  it("cannot check another app's code", async () => {
    const { service, redis } = setup();
    const { otp_id } = await service.send(liveApp, '+242061234567');
    const code = storedCode(redis, liveApp.id, otp_id)!;
    const other = { id: 'app-3', is_sandbox: false } as unknown as OAuthAppRow;
    await expect(service.verify(other, otp_id, code)).resolves.toMatchObject({
      valid: false,
    });
    await expect(service.verify(liveApp, otp_id, code)).resolves.toEqual({
      valid: true,
    });
  });
});

describe('PartnerOtpService abuse limits', () => {
  const phone = '+242061234567';

  it('caps the codes one number receives in a day, across every app', async () => {
    const { service, redis, whatsApp } = setup();
    redis.data.set(
      PARTNER_OTP_KEYS.numberDay(phone),
      String(PARTNER_OTP_NUMBER_DAILY_LIMIT),
    );
    const otherApp = {
      id: 'app-9',
      is_sandbox: false,
    } as unknown as OAuthAppRow;

    const { status, body } = await errorOf(service.send(otherApp, phone));

    expect(status).toBe(429);
    expect(body.error).toBe('rate_limited');
    expect(whatsApp.sendTemplateMessage).not.toHaveBeenCalled();
    // The refused send does not use up a slot.
    expect(redis.data.get(PARTNER_OTP_KEYS.numberDay(phone))).toBe(
      String(PARTNER_OTP_NUMBER_DAILY_LIMIT),
    );
  });

  it('hands the daily slot back when the code could not be sent', async () => {
    const { service, redis } = setup({ sent: false });
    await errorOf(service.send(liveApp, phone));
    expect(redis.data.get(PARTNER_OTP_KEYS.numberDay(phone))).toBe('0');
  });

  it('counts wrong codes per number for the day, and then refuses', async () => {
    const { service, redis } = setup();
    const { otp_id } = await service.send(liveApp, phone);

    await service.verify(liveApp, otp_id, '000000');
    expect(redis.data.get(PARTNER_OTP_KEYS.dayMisses(liveApp.id, phone))).toBe(
      '1',
    );

    redis.data.set(
      PARTNER_OTP_KEYS.dayMisses(liveApp.id, phone),
      String(OTP_DAILY_MISS_LIMIT),
    );
    const code = storedCode(redis, liveApp.id, otp_id) as string;
    const verifying = await errorOf(service.verify(liveApp, otp_id, code));
    expect(verifying.status).toBe(429);

    // Nor can a fresh code be sent to that number today.
    const sending = await errorOf(service.send(liveApp, phone));
    expect(sending.status).toBe(429);
  });

  it('leaves sandbox apps out of the daily limits', async () => {
    const { service, redis } = setup();
    const { otp_id } = await service.send(sandboxApp, '+242061111111');
    await service.verify(sandboxApp, otp_id, '000000');
    expect(redis.data.get(PARTNER_OTP_KEYS.numberDay('+242061111111'))).toBe(
      undefined,
    );
    expect(
      redis.data.get(
        PARTNER_OTP_KEYS.dayMisses(sandboxApp.id, '+242061111111'),
      ),
    ).toBe(undefined);
  });
});
