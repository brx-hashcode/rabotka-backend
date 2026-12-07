import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { MessageDirection, BotPlatform } from '@prisma/client';
import { WhatsAppService } from '../whatsapp.service';
import { samePerson } from '../../person/person';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import {
  WHATSAPP_PROVIDER,
  WhatsappError,
  type WhatsappProvider,
} from '../contracts';

/** What the provider throws when it has no client at all. */
const notConfigured = () =>
  new WhatsappError({
    code: 'NOT_CONFIGURED',
    provider: 'twilio',
    message: 'Twilio is not configured',
  });
import { REDIS_CONNECTION } from '../../../common/services/redis/redis.constants';
import { ConfigService } from '@nestjs/config';
import { WalletService } from '../../wallet/wallet.service';
import {
  IdempotencyService,
  outboundKey,
} from '../../../common/services/idempotency/idempotency.service';
import { WhatsappMessageLogService } from '../logging/whatsapp-message-log.service';

// Prevent the real Twilio SDK from being loaded in this test suite
jest.mock('twilio', () => {
  const factory = jest
    .fn()
    .mockReturnValue({ messages: { create: jest.fn() } });
  (factory as unknown as Record<string, unknown>).validateRequest = jest
    .fn()
    .mockReturnValue(true);
  return factory;
});

const PROFILE_ID = 'profile-uuid-1';
const PHONE = '+24200000001';

describe('WhatsAppService', () => {
  let service: WhatsAppService;
  let prisma: jest.Mocked<PrismaService>;
  let provider: jest.Mocked<WhatsappProvider>;
  let messageLog: jest.Mocked<WhatsappMessageLogService>;
  let redis: { get: jest.Mock; set: jest.Mock; del: jest.Mock };
  let module: TestingModule;

  beforeEach(async () => {
    redis = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue('OK'),
      del: jest.fn().mockResolvedValue(1),
    };

    const mockPrismaService = {
      message: {
        create: jest.fn().mockResolvedValue({}),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      profile: {
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      // Who owns a WhatsApp number (people.phone); none by default.
      person: { findUnique: jest.fn().mockResolvedValue(null) },
    };

    const ok = (id: string) => ({ providerMessageId: id, provider: 'twilio' });
    const mockProvider = {
      name: 'twilio',
      capabilities: { typingIndicator: false, readReceipts: false },
      sendText: jest.fn().mockResolvedValue(ok('SM-sid')),
      sendMedia: jest.fn().mockResolvedValue(ok('SM-media-sid')),
      sendTemplate: jest.fn().mockResolvedValue(ok('SM-template-sid')),
      sendTemplateWithVariables: jest
        .fn()
        .mockResolvedValue(ok('SM-template-sid')),
      isConfigured: jest.fn().mockReturnValue(true),
    };

    module = await Test.createTestingModule({
      providers: [
        WhatsAppService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: WHATSAPP_PROVIDER, useValue: mockProvider },
        { provide: REDIS_CONNECTION, useValue: redis },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue('test') },
        },
        {
          provide: WalletService,
          useValue: {
            getProfileWalletBalance: jest.fn().mockResolvedValue(0),
            grantWelcomeCredit: jest.fn().mockResolvedValue(0),
            getOrCreateProfileWallet: jest
              .fn()
              .mockResolvedValue({ balance: 0 }),
          },
        },
        {
          // Claims granted by default, so these tests keep exercising the send
          // path rather than the duplicate guard. The guard has its own tests.
          provide: IdempotencyService,
          useValue: {
            claim: jest.fn().mockResolvedValue(true),
            release: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          // Best-effort bookkeeping around most sends, so `begin` returns an id
          // and the `internalMessageId` plumbing stays exercised. The admin
          // path asserts against it directly: that one is composed by hand and
          // is the one support gets asked to trace.
          provide: WhatsappMessageLogService,
          useValue: {
            begin: jest.fn().mockResolvedValue('log-row-id'),
            markSent: jest.fn().mockResolvedValue(undefined),
            markFailed: jest.fn().mockResolvedValue(undefined),
            applyStatus: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    service = module.get<WhatsAppService>(WhatsAppService);
    prisma = module.get(PrismaService);
    provider = module.get(WHATSAPP_PROVIDER);
    messageLog = module.get(WhatsappMessageLogService);
  });

  describe('business accounts', () => {
    // Product rule: business accounts get email and in-app only, never WhatsApp.
    beforeEach(() => {
      // A number resolves to its person's profile, which is the business one.
      (prisma.person.findUnique as jest.Mock).mockResolvedValue({
        active_profile_id: 'p-business',
        profiles: [
          {
            id: 'p-business',
            deleted_at: null,
            last_login_at: null,
            created_at: new Date(0),
          },
        ],
      });
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        is_business: true,
      });
    });

    it('sends no template to a business profile, and reports it delivered', async () => {
      await expect(
        service.sendTemplateMessage(PHONE, 'kyc', 'Awa', 'p-business'),
      ).resolves.toBe(true);
      expect(provider.sendTemplate).not.toHaveBeenCalled();
    });

    it('sends no automated text to a business phone', async () => {
      await expect(service.sendTextMessage(PHONE, 'Rappel')).resolves.toBe(
        true,
      );
      expect(provider.sendText).not.toHaveBeenCalled();
      expect(prisma.profile.findUnique).toHaveBeenCalledWith({
        where: { id: 'p-business' },
        select: { is_business: true },
      });
    });

    it('still lets an admin write by hand', async () => {
      await service.sendTextMessage(PHONE, 'Bonjour', 'p-business', 'admin-1');
      expect(provider.sendText).toHaveBeenCalled();
    });

    it('sends to everyone else', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        is_business: false,
      });
      await service.sendTemplateMessage(PHONE, 'kyc', 'Awa', 'p-worker');
      expect(provider.sendTemplate).toHaveBeenCalled();
    });
  });

  describe('isConfigured()', () => {
    it('delegates to the provider', () => {
      expect(service.isConfigured()).toBe(true);
    });
  });

  describe('sendTextMessage()', () => {
    it('sends text and returns true when SID is returned', async () => {
      const result = await service.sendTextMessage(PHONE, 'Hello');
      expect(result).toBe(true);
      // The third argument is the delivery-log row id, forwarded so Meta can
      // echo it back on the status webhook as `biz_opaque_callback_data`.
      expect(provider.sendText).toHaveBeenCalledWith(PHONE, 'Hello', {
        internalMessageId: 'log-row-id',
      });
    });

    it('saves outbound message when profileId is provided', async () => {
      await service.sendTextMessage(PHONE, 'Hello', PROFILE_ID);
      expect(prisma.message.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          profile_id: PROFILE_ID,
          direction: MessageDirection.OUTBOUND,
          body: 'Hello',
          platform: BotPlatform.WHATSAPP,
        }),
      });
    });

    it('does not save message when no profileId', async () => {
      await service.sendTextMessage(PHONE, 'Hello');
      expect(prisma.message.create).not.toHaveBeenCalled();
    });

    it('returns false when the provider is not configured', async () => {
      (provider.sendText as jest.Mock).mockRejectedValue(notConfigured());

      const result = await service.sendTextMessage(PHONE, 'Hello');
      expect(result).toBe(false);
    });
  });

  describe('sendMediaMessage()', () => {
    it('sends media message and returns true', async () => {
      const result = await service.sendMediaMessage(
        PHONE,
        'https://x.com/img.jpg',
        'caption',
      );
      expect(result).toBe(true);
      expect(provider.sendMedia).toHaveBeenCalledWith(
        PHONE,
        {
          kind: 'image',
          url: 'https://x.com/img.jpg',
          caption: 'caption',
        },
        { internalMessageId: 'log-row-id' },
      );
    });

    it('returns false when the provider is not configured', async () => {
      (provider.sendMedia as jest.Mock).mockRejectedValue(notConfigured());

      const result = await service.sendMediaMessage(
        PHONE,
        'https://x.com/img.jpg',
      );
      expect(result).toBe(false);
    });
  });

  // TwilioService rethrows the SDK error; every send here must absorb it into a
  // false so the ~40 bare-awaiting call sites can't turn a Twilio outage into an
  // unhandled 500.
  describe('twilio failures never escape', () => {
    it.each([
      [
        'sendTextMessage',
        'sendText' as const,
        () => service.sendTextMessage(PHONE, 'Hello'),
      ],
      [
        'sendTemplateMessage',
        'sendTemplate' as const,
        () => service.sendTemplateMessage(PHONE, 'otp', '000000'),
      ],
      [
        'sendMediaMessage',
        'sendMedia' as const,
        () => service.sendMediaMessage(PHONE, 'https://x.com/img.jpg'),
      ],
    ])('%s returns false when twilio throws', async (_name, method, call) => {
      (provider[method] as jest.Mock).mockRejectedValue(
        new Error('[Twilio 20003] Authentication Error - invalid username'),
      );

      await expect(call()).resolves.toBe(false);
      expect(prisma.message.create).not.toHaveBeenCalled();
    });
  });

  describe('saveMessage()', () => {
    it('creates message in DB', async () => {
      await service.saveMessage(
        PROFILE_ID,
        MessageDirection.INBOUND,
        'Hi there',
      );

      expect(prisma.message.create).toHaveBeenCalledWith({
        data: {
          profile_id: PROFILE_ID,
          direction: MessageDirection.INBOUND,
          platform: BotPlatform.WHATSAPP,
          body: 'Hi there',
        },
      });
    });

    it('includes sentById when provided', async () => {
      await service.saveMessage(
        PROFILE_ID,
        MessageDirection.OUTBOUND,
        'Hello',
        'admin-1',
      );

      expect(prisma.message.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ sent_by_id: 'admin-1' }),
      });
    });
  });

  describe('verifyWhatsAppToken()', () => {
    it('verifies token and marks profile as WhatsApp connected', async () => {
      redis.get.mockResolvedValue(PROFILE_ID);
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        phone: PHONE,
        first_name: 'Alice',
      });

      await service.verifyWhatsAppToken('valid-token');

      expect(prisma.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: PROFILE_ID },
          data: expect.objectContaining({ whatsapp_connected: true }),
        }),
      );
      expect(redis.del).toHaveBeenCalled();
    });

    it('throws BadRequestException for empty token', async () => {
      await expect(service.verifyWhatsAppToken('')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws BadRequestException when token not found in redis', async () => {
      redis.get.mockResolvedValue(null);

      await expect(
        service.verifyWhatsAppToken('unknown-token'),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when profile not found', async () => {
      redis.get.mockResolvedValue(PROFILE_ID);
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(service.verifyWhatsAppToken('token')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('sends success message via WhatsApp when configured', async () => {
      redis.get.mockResolvedValue(PROFILE_ID);
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        phone: PHONE,
        first_name: 'Alice',
        status: 'PENDING_ACTIVATION',
        verification_status: 'VERIFIED',
      });
      (provider.isConfigured as jest.Mock).mockReturnValue(true);

      await service.verifyWhatsAppToken('valid-token');

      expect(provider.sendText).toHaveBeenCalled();
    });

    it('activates a pending account whose KYC has passed', async () => {
      redis.get.mockResolvedValue(PROFILE_ID);
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        phone: PHONE,
        first_name: 'Alice',
        status: 'PENDING_ACTIVATION',
        verification_status: 'VERIFIED',
        activated_at: null,
      });

      await service.verifyWhatsAppToken('valid-token');

      expect(prisma.profile.update).toHaveBeenCalledWith({
        where: { id: PROFILE_ID },
        data: {
          whatsapp_connected: true,
          status: 'ACTIVE',
          activated_at: expect.any(Date),
          // Back in the suggestions on the next index scan.
          vector_indexed_at: null,
        },
      });
    });

    // Phase 3: while unverified profiles may work, the link opens the account
    // whatever the review says — refused included.
    it.each(['PENDING', 'REJECTED', 'NOT_SUBMITTED'])(
      'activates a pending %s account while unverified profiles may work',
      async (verification_status) => {
        (service as any).systemConfig = {
          unverifiedCanWork: jest.fn().mockResolvedValue(true),
        };
        redis.get.mockResolvedValue(PROFILE_ID);
        (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
          phone: PHONE,
          first_name: 'Alice',
          status: 'PENDING_ACTIVATION',
          verification_status,
          is_business: false,
          activated_at: null,
        });

        await service.verifyWhatsAppToken('valid-token');

        expect(prisma.profile.update).toHaveBeenCalledWith({
          where: { id: PROFILE_ID },
          data: expect.objectContaining({ status: 'ACTIVE' }),
        });
      },
    );

    // Any signed-in profile can ask for this link, so whatever it sets, a
    // suspended user can set for themselves.
    it.each(['SUSPENDED', 'BANNED'])(
      'does not lift a %s account',
      async (status) => {
        redis.get.mockResolvedValue(PROFILE_ID);
        (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
          phone: PHONE,
          first_name: 'Alice',
          status,
          verification_status: 'VERIFIED',
        });
        (provider.isConfigured as jest.Mock).mockReturnValue(true);

        await service.verifyWhatsAppToken('valid-token');

        expect(prisma.profile.update).toHaveBeenCalledWith({
          where: { id: PROFILE_ID },
          data: { whatsapp_connected: true },
        });
        expect(provider.sendText).not.toHaveBeenCalled();
        // The link is still spent: it proved the phone, which is all it can do.
        expect(redis.del).toHaveBeenCalled();
      },
    );

    it.each(['PENDING', 'REJECTED'])(
      'does not activate an account whose KYC is %s once the switch is off',
      async (verification_status) => {
        (service as any).systemConfig = {
          unverifiedCanWork: jest.fn().mockResolvedValue(false),
        };
        redis.get.mockResolvedValue(PROFILE_ID);
        (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
          phone: PHONE,
          first_name: 'Alice',
          status: 'PENDING_ACTIVATION',
          verification_status,
        });

        await service.verifyWhatsAppToken('valid-token');

        expect(prisma.profile.update).toHaveBeenCalledWith({
          where: { id: PROFILE_ID },
          data: { whatsapp_connected: true },
        });
      },
    );

    it('does not send message when Twilio is not configured', async () => {
      redis.get.mockResolvedValue(PROFILE_ID);
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        phone: PHONE,
        first_name: 'Alice',
      });
      (provider.isConfigured as jest.Mock).mockReturnValue(false);

      await service.verifyWhatsAppToken('valid-token');

      expect(provider.sendText).not.toHaveBeenCalled();
    });
  });

  describe('isServiceWindowOpen', () => {
    const inboundAt = (msAgo: number) => ({
      last_inbound_at: new Date(Date.now() - msAgo),
    });
    const HOUR = 60 * 60 * 1000;

    it('is closed when the profile has never messaged us', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        last_inbound_at: null,
      });

      // The dominant real case: profiles sign up on the web and never message
      // the bot, so free-form would be rejected on the very first admin message.
      await expect(service.isServiceWindowOpen(PROFILE_ID)).resolves.toEqual({
        open: false,
        lastInboundAt: null,
      });
    });

    it('is closed when the profile does not exist', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(null);

      const result = await service.isServiceWindowOpen(PROFILE_ID);

      expect(result.open).toBe(false);
    });

    it('is open just inside the window', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(
        inboundAt(23 * HOUR),
      );

      const result = await service.isServiceWindowOpen(PROFILE_ID);

      expect(result.open).toBe(true);
      expect(result.lastInboundAt).toBeInstanceOf(Date);
    });

    it('is closed inside the safety margin, before the 24h mark', async () => {
      // 23h58m — technically still inside WhatsApp's window, but close enough
      // that clock skew and dispatch latency could push the send past it.
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(
        inboundAt(23 * HOUR + 58 * 60 * 1000),
      );

      const result = await service.isServiceWindowOpen(PROFILE_ID);

      expect(result.open).toBe(false);
    });

    it('is closed well past the window', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(
        inboundAt(25 * HOUR),
      );

      const result = await service.isServiceWindowOpen(PROFILE_ID);

      expect(result.open).toBe(false);
    });
  });

  describe('openServiceWindows', () => {
    it('asks for one batch rather than one query per profile', async () => {
      (prisma.profile.findMany as jest.Mock).mockResolvedValue([
        { id: 'a' },
        { id: 'c' },
      ]);

      const open = await service.openServiceWindows(['a', 'b', 'c']);

      // The reason the column exists: a fan-out deciding free-vs-billed per
      // recipient cannot pay a round trip each.
      expect(prisma.profile.findMany).toHaveBeenCalledTimes(1);
      expect(open.has('a')).toBe(true);
      expect(open.has('b')).toBe(false);
      expect(open.has('c')).toBe(true);
    });

    it('does not query at all for an empty batch', async () => {
      await expect(service.openServiceWindows([])).resolves.toEqual(new Set());

      expect(prisma.profile.findMany).not.toHaveBeenCalled();
    });
  });

  describe('saveMessage', () => {
    it('stamps last_inbound_at for an INBOUND message', async () => {
      await service.saveMessage(PROFILE_ID, MessageDirection.INBOUND, 'salut');

      // This stamp IS the 24h window. Losing it does not break a reply, it
      // silently makes every later notification pay for a template.
      // The window is the number's: it opens for every account of the person.
      expect(prisma.profile.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: samePerson(PROFILE_ID),
          data: { last_inbound_at: expect.any(Date) },
        }),
      );
      expect(prisma.message.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            direction: MessageDirection.INBOUND,
            platform: BotPlatform.WHATSAPP,
          }),
        }),
      );
    });

    it('does not stamp for an OUTBOUND message', async () => {
      await service.saveMessage(PROFILE_ID, MessageDirection.OUTBOUND, 'ok');

      // Our own message proves nothing about whether they will write back.
      expect(prisma.profile.updateMany).not.toHaveBeenCalled();
    });

    it('keeps the message when the stamp fails', async () => {
      (prisma.profile.updateMany as jest.Mock).mockRejectedValue(
        new Error('deadlock'),
      );

      await expect(
        service.saveMessage(PROFILE_ID, MessageDirection.INBOUND, 'salut'),
      ).resolves.toBeUndefined();

      expect(prisma.message.create).toHaveBeenCalled();
    });
  });

  describe('sendAdminMessage', () => {
    const HOUR = 60 * 60 * 1000;
    const openWindow = () =>
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        last_inbound_at: new Date(Date.now() - HOUR),
      });
    const closedWindow = () =>
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        last_inbound_at: null,
      });

    const base = {
      phone: PHONE,
      profileId: PROFILE_ID,
      adminUserId: 'admin-uuid-1',
    };

    it("sends the admin's text as typed while the window is open", async () => {
      openWindow();

      const result = await service.sendAdminMessage({
        ...base,
        message: 'Bonjour,\n\nVotre compte est actif.',
      });

      expect(result).toEqual({ mode: 'FREE_FORM', sent: true });
      expect(provider.sendTemplate).not.toHaveBeenCalled();

      const [, body] = (provider.sendText as jest.Mock).mock.calls[0];
      // Rien d'autre que ce qui a été écrit : l'en-tête et la signature
      // n'existent que pour satisfaire le modèle approuvé, hors fenêtre.
      expect(body).toBe('Bonjour,\n\nVotre compte est actif.');
      expect(body).not.toContain('*Rabotka*');
      expect(body).not.toContain('_L’équipe Rabotka_');
    });

    it('writes the same unwrapped text to the conversation', async () => {
      // Le fil de discussion doit montrer ce que la personne a reçu, pas une
      // version enjolivée.
      openWindow();

      await service.sendAdminMessage({ ...base, message: 'Compte actif.' });

      expect(prisma.message.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ body: 'Compte actif.' }),
        }),
      );
    });

    it('still wraps the approved template, which cannot start with a variable', async () => {
      closedWindow();

      await service.sendAdminMessage({ ...base, message: 'Compte actif.' });

      expect(prisma.message.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            body: expect.stringContaining('_L’équipe Rabotka_'),
          }),
        }),
      );
    });

    it('sends the approved template, flattened, once the window has closed', async () => {
      closedWindow();

      const result = await service.sendAdminMessage({
        ...base,
        message: 'Bonjour,\n\nVotre compte est actif.',
      });

      expect(result).toEqual({ mode: 'TEMPLATE', sent: true });
      expect(provider.sendText).not.toHaveBeenCalled();

      const [, key, params] = (provider.sendTemplate as jest.Mock).mock
        .calls[0];
      expect(key).toBe('adminMessage');
      // Meta rejects newlines inside a variable, so the flattening has to
      // happen before the params leave this service.
      expect(params.message).toBe('Bonjour, · Votre compte est actif.');
      // v3 has a single variable; a stray second one is a 132000 on send.
      expect(Object.keys(params)).toEqual(['message']);
    });

    it('opens a delivery-log row in both modes, with the admin who sent it', async () => {
      // This send used to call the provider directly, so the one message a
      // human composed by hand was the one that could not be traced afterwards
      // — and it carried no callback id for the status webhook to attach a
      // receipt to either.
      openWindow();
      await service.sendAdminMessage({ ...base, message: 'Compte actif.' });

      expect(messageLog.begin).toHaveBeenCalledWith(
        PHONE,
        expect.objectContaining({
          kind: 'text',
          profileId: PROFILE_ID,
          sentById: 'admin-uuid-1',
        }),
      );
      expect((provider.sendText as jest.Mock).mock.calls[0][2]).toEqual({
        internalMessageId: 'log-row-id',
      });

      (messageLog.begin as jest.Mock).mockClear();
      closedWindow();
      await service.sendAdminMessage({ ...base, message: 'Compte actif.' });

      expect(messageLog.begin).toHaveBeenCalledWith(
        PHONE,
        expect.objectContaining({
          kind: 'template',
          templateKey: 'adminMessage',
          profileId: PROFILE_ID,
          sentById: 'admin-uuid-1',
        }),
      );
    });

    it('never writes a presigned document URL into the delivery log', async () => {
      // `whatsapp_messages.variables` is rendered in the back office, and a
      // presigned URL is a bearer credential: for as long as it lives, anyone
      // who can read that column can fetch a document carrying someone's
      // identity data. The filename stays — it is what makes the row
      // identifiable and it gives nothing away.
      const signed =
        'https://r2/whatsapp-documents/agreement/p1.pdf?X-Amz-Signature=deadbeef';

      await service.sendTemplateMessage(
        PHONE,
        'kycAgreementDocument',
        {
          documentUrl: signed,
          documentFilename: 'accord_Okemba.pdf',
        },
        PROFILE_ID,
      );

      const logged = (messageLog.begin as jest.Mock).mock.calls.at(-1)?.[1] as {
        variables: Record<string, unknown>;
      };

      expect(logged.variables.documentUrl).toBe('[redacted]');
      expect(logged.variables.documentFilename).toBe('accord_Okemba.pdf');
      expect(JSON.stringify(logged.variables)).not.toContain('X-Amz-Signature');
    });

    it('marks the log row failed and still hands the error back', async () => {
      // The controller turns this into the 503 that tells the admin the
      // message never left; swallowing it here would report success.
      openWindow();
      (provider.sendText as jest.Mock).mockRejectedValueOnce(
        new Error('Meta said no'),
      );

      const result = await service.sendAdminMessage({
        ...base,
        message: 'Compte actif.',
      });

      expect(result.sent).toBe(false);
      expect(result.error).toContain('Meta said no');
      expect(messageLog.markFailed).toHaveBeenCalled();
    });

    it('persists the delivered body with the sending admin, exactly once', async () => {
      closedWindow();

      await service.sendAdminMessage({ ...base, message: 'Compte actif.' });

      expect(prisma.message.create).toHaveBeenCalledTimes(1);
      expect(prisma.message.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          profile_id: PROFILE_ID,
          direction: MessageDirection.OUTBOUND,
          platform: BotPlatform.WHATSAPP,
          sent_by_id: 'admin-uuid-1',
          // What the profile actually received, not a "[TPL:…]" marker.
          body: expect.stringContaining('Compte actif.'),
        }),
      });
    });

    it('reports a Twilio failure instead of swallowing it, and persists nothing', async () => {
      closedWindow();
      (provider.sendTemplate as jest.Mock).mockRejectedValue(
        new Error('[Twilio 63016] outside the 24h window — message failed'),
      );

      const result = await service.sendAdminMessage({
        ...base,
        message: 'Compte actif.',
      });

      expect(result.sent).toBe(false);
      expect(result.mode).toBe('TEMPLATE');
      expect(result.error).toContain('63016');
      // A bubble in the thread for a message that never arrived would be the
      // same lie as the endpoint returning success.
      expect(prisma.message.create).not.toHaveBeenCalled();
    });

    it('reports failure when Twilio is unconfigured and returns no sid', async () => {
      openWindow();
      (provider.sendText as jest.Mock).mockRejectedValue(notConfigured());

      const result = await service.sendAdminMessage({
        ...base,
        message: 'Compte actif.',
      });

      expect(result.sent).toBe(false);
      expect(prisma.message.create).not.toHaveBeenCalled();
    });

    it('rejects an over-length template message before calling Twilio', async () => {
      closedWindow();

      await expect(
        service.sendAdminMessage({ ...base, message: 'x'.repeat(701) }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(provider.sendTemplate).not.toHaveBeenCalled();
    });

    it('does not apply the template limit while the window is open', async () => {
      openWindow();

      const result = await service.sendAdminMessage({
        ...base,
        message: 'x'.repeat(701),
      });

      expect(result).toEqual({ mode: 'FREE_FORM', sent: true });
    });

    it('rejects a message that is only whitespace', async () => {
      closedWindow();

      await expect(
        service.sendAdminMessage({ ...base, message: '  \n\n \t ' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('outbound duplicate guard', () => {
    // The provider-agnostic safety net: whatever the upstream cause, this is
    // the last thing between a duplicate and the reader.
    function guard() {
      // The cast is load-bearing: the container is typed with the real service,
      // but the provider registered above is a mock, and these tests reach for
      // `.mockResolvedValue`. (An eslint --fix once removed this as an
      // "unnecessary assertion" and broke the whole block.)
      // eslint's type info disagrees with `tsc` here, which fails without this
      // assertion. `--fix` has stripped it twice; the disable stops a third.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
      return module.get(IdempotencyService) as unknown as {
        claim: jest.Mock;
        release: jest.Mock;
      };
    }

    it('sends when the claim is granted', async () => {
      guard().claim.mockResolvedValue(true);
      await expect(
        service.sendTemplateMessage(PHONE, 'otp', '000000'),
      ).resolves.toBe(true);
      expect(provider.sendTemplate).toHaveBeenCalled();
    });

    it('does not send again when the claim is refused', async () => {
      guard().claim.mockResolvedValue(false);
      await service.sendTemplateMessage(PHONE, 'otp', '000000');
      expect(provider.sendTemplate).not.toHaveBeenCalled();
    });

    it('reports a blocked duplicate as SENT, not failed', async () => {
      // The message was delivered — seconds ago. Returning false made the
      // outbound processor throw, and the job dead-lettered for the crime of
      // correctly preventing a duplicate.
      guard().claim.mockResolvedValue(false);
      await expect(
        service.sendTemplateMessage(PHONE, 'otp', '000000'),
      ).resolves.toBe(true);
    });

    it('hands the claim back when the send fails, so the retry can send', async () => {
      // Without this the three BullMQ attempts (immediate, +2s, +4s) all land
      // inside the 60s window, attempts two and three never reach the provider,
      // and one transient failure becomes permanent.
      guard().claim.mockResolvedValue(true);
      (provider.sendTemplate as jest.Mock).mockRejectedValue(
        new Error('gateway timeout'),
      );

      await expect(
        service.sendTemplateMessage(PHONE, 'otp', '000000'),
      ).resolves.toBe(false);

      expect(guard().release).toHaveBeenCalledWith(
        expect.stringContaining('wa:out:'),
      );
    });

    it('keeps the claim when the send succeeds', async () => {
      guard().claim.mockResolvedValue(true);
      await service.sendTemplateMessage(PHONE, 'otp', '000000');
      expect(guard().release).not.toHaveBeenCalled();
    });

    it('keys on recipient, template and params together', async () => {
      guard().claim.mockResolvedValue(true);
      await service.sendTemplateMessage(PHONE, 'otp', '000000');

      const [key, ttl] = guard().claim.mock.calls[0] as [string, number];
      expect(key).toContain('wa:out:');
      expect(key).toContain(PHONE);
      expect(key).toContain('otp');
      expect(ttl).toBe(60);
    });

    it('keys on the number and the account when the account is known', async () => {
      // A worker and an employer account on one number each get the template.
      guard().claim.mockResolvedValue(true);
      await service.sendTemplateMessage(PHONE, 'otp', '000000', PROFILE_ID);
      await service.sendTemplateMessage(PHONE, 'otp', '000000', 'profile-2');

      const keys = guard().claim.mock.calls.map((c) => c[0] as string);
      expect(keys[0]).toBe(
        outboundKey(`${PHONE}#${PROFILE_ID}`, 'otp', '000000'),
      );
      expect(keys[1]).not.toBe(keys[0]);
    });

    it('gives a different key to different params, so a resend is not eaten', async () => {
      // An OTP resend the reader asked for is not a duplicate. Keying on the
      // template alone would silently swallow the second code.
      guard().claim.mockResolvedValue(true);
      await service.sendTemplateMessage(PHONE, 'otp', '111111');
      await service.sendTemplateMessage(PHONE, 'otp', '222222');

      const keys = guard().claim.mock.calls.map((c) => c[0] as string);
      expect(keys[0]).not.toBe(keys[1]);
      expect(provider.sendTemplate).toHaveBeenCalledTimes(2);
    });

    it('gives the same key to an identical repeat', async () => {
      guard().claim.mockResolvedValue(true);
      await service.sendTemplateMessage(PHONE, 'otp', '000000');
      await service.sendTemplateMessage(PHONE, 'otp', '000000');

      const keys = guard().claim.mock.calls.map((c) => c[0] as string);
      expect(keys[0]).toBe(keys[1]);
    });

    it('sends anyway when Redis is unreachable', async () => {
      // Fails OPEN. A duplicate is an annoyance; silence is a broken product.
      guard().claim.mockRejectedValue(new Error('redis down'));
      await expect(
        service.sendTemplateMessage(PHONE, 'otp', '000000'),
      ).resolves.toBe(true);
      expect(provider.sendTemplate).toHaveBeenCalled();
    });

    it('guards the legacy variables path too', async () => {
      guard().claim.mockResolvedValue(false);
      await expect(
        service.sendTemplateMessageWithVariables(PHONE, 'otp', { '1': 'x' }),
      ).resolves.toBe(true);
      expect(provider.sendTemplateWithVariables).not.toHaveBeenCalled();
    });

    it('releases on the legacy path too when the send fails', async () => {
      guard().claim.mockResolvedValue(true);
      (provider.sendTemplateWithVariables as jest.Mock).mockRejectedValue(
        new Error('gateway timeout'),
      );

      await expect(
        service.sendTemplateMessageWithVariables(PHONE, 'otp', { '1': 'x' }),
      ).resolves.toBe(false);

      expect(guard().release).toHaveBeenCalled();
    });
  });
});
