import { OnboardingStage, ProfileType } from '@prisma/client';
import { OnboardingAttemptService } from '../../onboarding-attempt/onboarding-attempt.service';
import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../auth.service';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { MailService } from '../../mail/mail.service';
import { LayoutService } from '../../mail/layout.service';
import { WhatsAppService } from '../../whatsapp/whatsapp.service';
import { LogService } from '../../log/log.service';
import { WhatsAppLoginLinkService } from '../whatsapp-login-link.service';
import { REDIS_CONNECTION } from '../../../common/services/redis/redis.constants';
import { ConfigService } from '@nestjs/config';

jest.mock('otplib', () => ({
  generateSecret: jest.fn().mockReturnValue('MYSECRET'),
  generateURI: jest.fn().mockReturnValue('otpauth://totp/...'),
  verify: jest.fn().mockResolvedValue({ valid: true }),
  generateToken: jest.fn().mockReturnValue('123456'),
}));

const PROFILE_ID = 'profile-uuid-1';
const USER_ID = 'user-uuid-1';

const mockProfile = {
  id: PROFILE_ID,
  email: 'user@example.com',
  phone: '+24200000001',
  whatsapp_connected: true,
};

/** The person row profileIdForPhone reads: one number, its live profiles. */
const personOf = (id: string) => ({
  active_profile_id: id,
  profiles: [
    { id, deleted_at: null, last_login_at: null, created_at: new Date(0) },
  ],
});

const mockUser = {
  id: USER_ID,
  email: 'admin@example.com',
  is_active: true,
};

describe('AuthService', () => {
  let service: AuthService;
  let prisma: jest.Mocked<PrismaService>;
  let logService: { create: jest.Mock };
  let jwtService: jest.Mocked<JwtService>;
  let mailService: jest.Mocked<MailService>;
  let whatsAppService: jest.Mocked<WhatsAppService>;
  let whatsAppLoginLink: { consume: jest.Mock; mint: jest.Mock; appendTo: jest.Mock };
  let attempts: { codeSent: jest.Mock; phoneVerified: jest.Mock; reached: jest.Mock };
  let redis: {
    get: jest.Mock;
    set: jest.Mock;
    del: jest.Mock;
    eval: jest.Mock;
    incr: jest.Mock;
    expire: jest.Mock;
    ttl: jest.Mock;
  };

  beforeEach(async () => {
    redis = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue('OK'),
      del: jest.fn().mockResolvedValue(1),
      eval: jest.fn().mockResolvedValue(1),
      incr: jest.fn().mockResolvedValue(1),
      expire: jest.fn().mockResolvedValue(1),
      ttl: jest.fn().mockResolvedValue(30),
    } as any;

    const mockPrismaService = {
      // `update` is the last_login_at stamp, fired and not awaited by every
      // profile sign-in path.
      profile: {
        findUnique: jest.fn(),
        // The fallback of profileIdForPhone: no profile under the number.
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
      },
      // Who owns a WhatsApp number (people.phone); none by default.
      person: {
        // An address resolves through its person (profileIdForEmail); the
        // profile it then loads is each test's `profile.findUnique` mock.
        findUnique: jest.fn(({ where }: { where: { email?: string } }) =>
          Promise.resolve(where?.email ? personOf(PROFILE_ID) : null),
        ),
      },
      user: { findUnique: jest.fn(), update: jest.fn() },
      businessMember: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(null),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ joined_at: null }),
        update: jest.fn().mockResolvedValue({}),
      },
    };

    const mockJwtService = {
      sign: jest.fn().mockReturnValue('jwt-token-abc'),
      verify: jest.fn(),
      decode: jest.fn(),
    };

    const mockMailService = {
      sendMail: jest.fn().mockResolvedValue({ jobId: 'job-1' }),
    };

    const mockWhatsAppService = {
      sendTextMessage: jest.fn().mockResolvedValue(true),
      sendTemplateMessage: jest.fn().mockResolvedValue(true),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: JwtService, useValue: mockJwtService },
        { provide: MailService, useValue: mockMailService },
        {
          provide: LayoutService,
          useValue: { wrap: jest.fn().mockImplementation((html: string) => Promise.resolve(html)) },
        },
        { provide: WhatsAppService, useValue: mockWhatsAppService },
        { provide: REDIS_CONNECTION, useValue: redis },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue(undefined) },
        },
        {
          provide: LogService,
          useValue: { create: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: OnboardingAttemptService,
          useValue: {
            codeSent: jest.fn().mockResolvedValue(undefined),
            phoneVerified: jest.fn().mockResolvedValue(undefined),
            reached: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: WhatsAppLoginLinkService,
          useValue: {
            mint: jest.fn().mockResolvedValue('code-1'),
            consume: jest.fn().mockResolvedValue(null),
            appendTo: jest
              .fn()
              .mockImplementation((_id: string, target: string) => target),
          },
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
    prisma = module.get(PrismaService);
    logService = module.get(LogService);
    jwtService = module.get(JwtService);
    mailService = module.get(MailService);
    whatsAppService = module.get(WhatsAppService);
    whatsAppLoginLink = module.get(WhatsAppLoginLinkService);
    attempts = module.get(OnboardingAttemptService);
  });

  describe('signup verification', () => {
    it('sends a WhatsApp code to a number with no account', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(null);

      const result = await service.sendSignupOtp(' +24200000009 ');

      expect(result.success).toBe(true);
      expect(redis.set).toHaveBeenCalledWith(
        expect.stringContaining('signup:otp:+24200000009'),
        expect.any(String),
        'EX',
        300,
      );
      expect(whatsAppService.sendTemplateMessage).toHaveBeenCalled();
    });

    it('records the attempt, with who is signing up, once the code is sent', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(null);

      await service.sendSignupOtp('+24200000009', {
        firstName: 'Awa',
        profileType: ProfileType.WORKER,
      });

      expect(attempts.codeSent).toHaveBeenCalledWith('+24200000009', {
        firstName: 'Awa',
        profileType: ProfileType.WORKER,
      });
    });

    it('records no attempt for a number that already has an account', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);
      (prisma.person.findUnique as jest.Mock).mockResolvedValue(
        personOf(PROFILE_ID),
      );

      await expect(service.sendSignupOtp('+24200000001')).rejects.toThrow(
        ConflictException,
      );
      expect(attempts.codeSent).not.toHaveBeenCalled();
    });

    it('ignores a progress report without a live signup token', async () => {
      redis.get.mockResolvedValue(null);

      await service.recordSignupProgress(null, OnboardingStage.DOCUMENTS);
      await service.recordSignupProgress('spent', OnboardingStage.DOCUMENTS);

      expect(attempts.reached).not.toHaveBeenCalled();
    });

    it('refuses a number that already has an account', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);
      (prisma.person.findUnique as jest.Mock).mockResolvedValue(
        personOf(PROFILE_ID),
      );

      await expect(service.sendSignupOtp('+24200000001')).rejects.toThrow(
        ConflictException,
      );
      expect(whatsAppService.sendTemplateMessage).not.toHaveBeenCalled();
    });

    it('refuses something that is not a phone number', async () => {
      await expect(service.sendSignupOtp('hello')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('hands back a signup token for the right code', async () => {
      redis.eval.mockResolvedValue(1);

      const result = await service.verifySignupOtp('+24200000009', '123456');

      expect(result.signupToken).toMatch(/^[A-Za-z0-9_-]{40,}$/);
      expect(result.expiresIn).toBe(3600);
      // Stored hashed, never the token itself, bound to the number.
      const [key, record] = redis.set.mock.calls.at(-1)!;
      expect(key).toContain('signup:token:');
      expect(key).not.toContain(result.signupToken);
      expect(JSON.parse(record)).toEqual({
        entry: 'whatsapp',
        phone: '+24200000009',
      });
    });

    it('sends a business its code by email, never on WhatsApp', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(null);

      await service.sendSignupOtp(' Contact@Ecole.cg ', { firstName: 'Awa' });

      expect(redis.set).toHaveBeenCalledWith(
        expect.stringContaining('signup:otp:contact@ecole.cg'),
        expect.any(String),
        'EX',
        300,
      );
      expect(mailService.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'contact@ecole.cg' }),
      );
      expect(whatsAppService.sendTemplateMessage).not.toHaveBeenCalled();
      // A business is an employer, whatever the form said.
      expect(attempts.codeSent).toHaveBeenCalledWith('contact@ecole.cg', {
        firstName: 'Awa',
        profileType: ProfileType.EMPLOYER,
      });
    });

    it('refuses an email that already has an account', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);

      await expect(
        service.sendSignupOtp('contact@ecole.cg'),
      ).rejects.toThrow(ConflictException);
      expect(mailService.sendMail).not.toHaveBeenCalled();
    });

    it('marks a token verified by email as a business sign-up', async () => {
      redis.eval.mockResolvedValue(1);

      await service.verifySignupOtp('contact@ecole.cg', '123456');

      const [, record] = redis.set.mock.calls.at(-1)!;
      expect(JSON.parse(record)).toEqual({
        entry: 'business',
        email: 'contact@ecole.cg',
      });
    });

    it('refuses a wrong or expired code', async () => {
      redis.eval.mockResolvedValue(0);

      await expect(
        service.verifySignupOtp('+24200000009', '000000'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('sendOtp()', () => {
    it('sends OTP email when email is provided and profile exists', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);

      const result = await service.sendOtp('user@example.com');

      expect(result.success).toBe(true);
      expect(mailService.sendMail).toHaveBeenCalled();
      expect(redis.set).toHaveBeenCalledWith(
        expect.stringContaining('otp:'),
        expect.any(String),
        'EX',
        300,
      );
    });

    it('sends OTP via WhatsApp when phone is provided and WhatsApp is connected', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);
      (prisma.person.findUnique as jest.Mock).mockResolvedValue(
        personOf(PROFILE_ID),
      );

      const result = await service.sendOtp('+24200000001');

      expect(result.success).toBe(true);
      expect(whatsAppService.sendTemplateMessage).toHaveBeenCalled();
    });

    describe('on a developer machine', () => {
      const withEnv = (env: Record<string, string>) => {
        const configSvc = (service as any).configService;
        (configSvc.get as jest.Mock).mockImplementation(
          (key: string) => env[key],
        );
      };

      it('logs the code and skips the paid WhatsApp in NODE_ENV=development', async () => {
        withEnv({ NODE_ENV: 'development' });
        (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);
        (prisma.person.findUnique as jest.Mock).mockResolvedValue(
          personOf(PROFILE_ID),
        );

        const result = await service.sendOtp('+24200000001');

        expect(result.success).toBe(true);
        expect(whatsAppService.sendTemplateMessage).not.toHaveBeenCalled();
      });

      it('still sends on the develop server (NODE_ENV=production, IS_PROD=false)', async () => {
        withEnv({ NODE_ENV: 'production', IS_PROD: 'false' });
        (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);
        (prisma.person.findUnique as jest.Mock).mockResolvedValue(
          personOf(PROFILE_ID),
        );

        await service.sendOtp('+24200000001');
        expect(whatsAppService.sendTemplateMessage).toHaveBeenCalled();
      });

      it('never skips in production, whatever NODE_ENV says', async () => {
        withEnv({ NODE_ENV: 'development', IS_PROD: 'true' });
        (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);
        (prisma.person.findUnique as jest.Mock).mockResolvedValue(
          personOf(PROFILE_ID),
        );

        await service.sendOtp('+24200000001');
        expect(whatsAppService.sendTemplateMessage).toHaveBeenCalled();
      });
    });

    it('throws BadRequestException for invalid email/phone', async () => {
      await expect(service.sendOtp('not-valid')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws NotFoundException when profile not found', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(service.sendOtp('user@example.com')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('sends the OTP via WhatsApp even when the phone is not WhatsApp-connected', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        ...mockProfile,
        whatsapp_connected: false,
      });
      (prisma.person.findUnique as jest.Mock).mockResolvedValue(
        personOf(PROFILE_ID),
      );

      const result = await service.sendOtp('+24200000001');

      expect(result.success).toBe(true);
      expect(whatsAppService.sendTemplateMessage).toHaveBeenCalled();
    });
  });

  describe('resendOtp()', () => {
    it('resends OTP and sets cooldown', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);
      redis.get.mockResolvedValue(null); // no cooldown

      const result = await service.resendOtp('user@example.com');

      expect(result.success).toBe(true);
      expect(redis.set).toHaveBeenCalledTimes(2); // OTP + cooldown
    });

    it('throws 429 when cooldown is active', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);
      redis.get.mockResolvedValue('1'); // cooldown active

      await expect(service.resendOtp('user@example.com')).rejects.toThrow(
        HttpException,
      );
    });

    it('throws NotFoundException when profile not found', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(service.resendOtp('user@example.com')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws BadRequestException for invalid email/phone format', async () => {
      await expect(service.resendOtp('not-valid')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('resends OTP via WhatsApp for phone', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);
      (prisma.person.findUnique as jest.Mock).mockResolvedValue(
        personOf(PROFILE_ID),
      );
      redis.get.mockResolvedValue(null);
      const result = await service.resendOtp('+24200000001');
      expect(result.success).toBe(true);
      expect(whatsAppService.sendTemplateMessage).toHaveBeenCalled();
    });

    it('resends the OTP via WhatsApp even when the phone is not WhatsApp-connected', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        ...mockProfile,
        whatsapp_connected: false,
      });
      (prisma.person.findUnique as jest.Mock).mockResolvedValue(
        personOf(PROFILE_ID),
      );
      redis.get.mockResolvedValue(null);
      const result = await service.resendOtp('+24200000001');
      expect(result.success).toBe(true);
      expect(whatsAppService.sendTemplateMessage).toHaveBeenCalled();
    });
  });

  describe('business sign-up phone', () => {
    const businessToken = JSON.stringify({
      entry: 'business',
      email: 'contact@ecole.cg',
    });

    it('sends a WhatsApp code to a free number of a business sign-up', async () => {
      redis.get.mockImplementation((key: string) =>
        Promise.resolve(key.includes('signup:token:') ? businessToken : null),
      );
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(
        service.sendBusinessSignupPhoneOtp('tok', '+242 06 123 45 67'),
      ).resolves.toEqual({ success: true });
      expect(whatsAppService.sendTemplateMessage).toHaveBeenCalledWith(
        '+242061234567',
        'otp',
        expect.any(String),
        undefined,
      );
    });

    it('refuses without a business sign-up token', async () => {
      for (const stored of [
        null,
        JSON.stringify({ entry: 'whatsapp', phone: '+242061234567' }),
      ]) {
        redis.get.mockResolvedValue(stored);
        await expect(
          service.sendBusinessSignupPhoneOtp('tok', '+242061234567'),
        ).rejects.toThrow('avant de créer votre compte');
      }
      expect(whatsAppService.sendTemplateMessage).not.toHaveBeenCalled();
    });

    it('refuses a number in use, and one that is not international', async () => {
      redis.get.mockImplementation((key: string) =>
        Promise.resolve(key.includes('signup:token:') ? businessToken : null),
      );
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({ id: 'w-1' });
      (prisma.person.findUnique as jest.Mock).mockResolvedValue(
        personOf('w-1'),
      );
      await expect(
        service.sendBusinessSignupPhoneOtp('tok', '+242061234567'),
      ).rejects.toThrow('utilise déjà ce numéro');
      await expect(
        service.sendBusinessSignupPhoneOtp('tok', '06 123 45 67'),
      ).rejects.toThrow('Numéro de téléphone invalide');
      expect(whatsAppService.sendTemplateMessage).not.toHaveBeenCalled();
    });

    it('records the number on the token once the code checks out', async () => {
      redis.get.mockImplementation((key: string) =>
        Promise.resolve(key.includes('signup:token:') ? businessToken : null),
      );
      redis.eval.mockResolvedValue(1);

      await expect(
        service.verifyBusinessSignupPhoneOtp('tok', '+242061234567', '123456'),
      ).resolves.toEqual({ success: true });
      expect(redis.set).toHaveBeenCalledWith(
        expect.stringContaining('signup:token:'),
        JSON.stringify({
          entry: 'business',
          email: 'contact@ecole.cg',
          phone: '+242061234567',
        }),
        'KEEPTTL',
      );
    });

    it('records nothing on a wrong code', async () => {
      redis.get.mockImplementation((key: string) =>
        Promise.resolve(key.includes('signup:token:') ? businessToken : null),
      );
      redis.eval.mockResolvedValue(0);

      await expect(
        service.verifyBusinessSignupPhoneOtp('tok', '+242061234567', '000000'),
      ).rejects.toThrow('Code incorrect');
      expect(redis.set).not.toHaveBeenCalledWith(
        expect.stringContaining('signup:token:'),
        expect.anything(),
        'KEEPTTL',
      );
    });
  });

  describe('switching to the other account on the same number', () => {
    const employer = { id: 'e-1', status: 'ACTIVE', profile_type: 'EMPLOYER' };

    beforeEach(() => {
      (prisma.profile as Record<string, jest.Mock>).findFirst = jest
        .fn()
        .mockResolvedValue(employer);
      (prisma.person as Record<string, jest.Mock>).updateMany = jest
        .fn()
        .mockResolvedValue({ count: 1 });
    });

    it("opens the person's other live account and records it for the bot", async () => {
      jwtService.verify.mockReturnValue({
        jti: '11111111-1111-4111-8111-111111111111',
        exp: Math.floor(Date.now() / 1000) + 600,
        sub: 'w-1',
        type: 'profile',
      });
      const switched = await service.switchProfileSession(
        { profileId: 'w-1' },
        'old-token',
        'e-1',
      );
      expect(switched).toEqual({
        token: 'jwt-token-abc',
        profileId: 'e-1',
        profileType: 'EMPLOYER',
      });
      expect(prisma.profile.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'e-1',
            deleted_at: null,
            person: { profiles: { some: { id: 'w-1' } } },
            NOT: { id: 'w-1' },
          },
        }),
      );
      expect(prisma.person.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { active_profile_id: 'e-1' } }),
      );
      // The old token stops; the person's other devices keep their sockets.
      expect(redis.set).toHaveBeenCalledWith(
        expect.stringContaining(
          'jwtblocklist:11111111-1111-4111-8111-111111111111',
        ),
        '1',
        'EX',
        expect.any(Number),
      );
    });

    it("refuses someone else's account, or one that may not sign in", async () => {
      (prisma.profile.findFirst as jest.Mock).mockResolvedValueOnce(null);
      await expect(
        service.switchProfileSession({ profileId: 'w-1' }, undefined, 'x-9'),
      ).rejects.toThrow('pas disponible');
      (prisma.profile.findFirst as jest.Mock).mockResolvedValueOnce({
        ...employer,
        status: 'BANNED',
      });
      await expect(
        service.switchProfileSession({ profileId: 'w-1' }, undefined, 'e-1'),
      ).rejects.toThrow('pas disponible');
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it("refuses a business team member's session", async () => {
      await expect(
        service.switchProfileSession(
          { profileId: 'biz-1', memberId: 'm-1' },
          undefined,
          'e-1',
        ),
      ).rejects.toThrow("membre d'équipe");
      expect(prisma.profile.findFirst).not.toHaveBeenCalled();
    });

    it('swaps the mobile token pair, deleting the old refresh token', async () => {
      jwtService.decode.mockReturnValue({ jti: 'refresh-jti', sub: 'w-1' });
      // The session user the new pair carries.
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        ...mockProfile,
        id: 'e-1',
        categories: [],
      });
      await service.switchMobileProfile(
        { profileId: 'w-1' },
        undefined,
        'old-refresh',
        'e-1',
      );
      expect(redis.del).toHaveBeenCalledWith(
        expect.stringContaining('refresh-jti'),
      );
      expect(jwtService.sign).toHaveBeenCalledWith(
        expect.objectContaining({ sub: 'e-1', type: 'profile' }),
        expect.anything(),
      );
    });
  });

  describe('resolveSessionProfile()', () => {
    // Answers "is this visitor already signed in?" on public routes, where a
    // missing or dead token is an ordinary outcome rather than an error.
    it('returns the profile behind a live session token', async () => {
      (jwtService.verify as jest.Mock).mockReturnValue({
        sub: 'p-1',
        type: 'profile',
        jti: 'j-1',
      });

      await expect(service.resolveSessionProfile('live-jwt')).resolves.toBe(
        'p-1',
      );
    });

    it('treats a missing token as signed out', async () => {
      await expect(
        service.resolveSessionProfile(undefined),
      ).resolves.toBeNull();
      expect(jwtService.verify).not.toHaveBeenCalled();
    });

    it('returns null instead of throwing when the token is dead', async () => {
      (jwtService.verify as jest.Mock).mockImplementation(() => {
        throw new Error('jwt expired');
      });

      await expect(
        service.resolveSessionProfile('expired'),
      ).resolves.toBeNull();
    });

    it('honours the revocation blocklist', async () => {
      (jwtService.verify as jest.Mock).mockReturnValue({
        sub: 'p-1',
        type: 'profile',
        jti: 'j-1',
      });
      redis.get.mockResolvedValue('1');

      await expect(
        service.resolveSessionProfile('logged-out'),
      ).resolves.toBeNull();
    });

    it('refuses tokens that are not profile sessions', async () => {
      // Admin and mobile-refresh tokens are signed with the same secret; only a
      // profile session may stand in for a WhatsApp login link.
      for (const type of ['admin', 'refresh']) {
        (jwtService.verify as jest.Mock).mockReturnValue({ sub: 'x', type });
        await expect(
          service.resolveSessionProfile('other'),
        ).resolves.toBeNull();
      }
    });

    it('accepts a legacy token with no type, as the guard does', async () => {
      (jwtService.verify as jest.Mock).mockReturnValue({ sub: 'p-1' });

      await expect(service.resolveSessionProfile('legacy')).resolves.toBe(
        'p-1',
      );
    });

    it("never takes a team member's token for the account holder", async () => {
      // A member token carries the business's id; at a partner app it would
      // sign the member in as the holder.
      (jwtService.verify as jest.Mock).mockReturnValue({
        sub: 'biz-1',
        type: 'profile',
        jti: 'j-1',
        mid: 'member-1',
      });

      await expect(
        service.resolveSessionProfile('member-jwt'),
      ).resolves.toBeNull();
    });

    it('refuses the session of an archived profile, as the guard does', async () => {
      (jwtService.verify as jest.Mock).mockReturnValue({
        sub: 'p-1',
        type: 'profile',
        jti: 'j-1',
      });
      redis.get.mockImplementation((key: string) =>
        Promise.resolve(key.includes('profile-archived:p-1') ? '1' : null),
      );

      await expect(
        service.resolveSessionProfile('archived-jwt'),
      ).resolves.toBeNull();
    });
  });

  describe('verifyOtp()', () => {
    it('returns token when OTP matches', async () => {
      redis.eval.mockResolvedValue(1);
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);

      const result = await service.verifyOtp('user@example.com', '123456');

      expect(result.success).toBe(true);
      expect(result.token).toBe('jwt-token-abc');
      expect(redis.eval).toHaveBeenCalled();
      expect(jwtService.sign).toHaveBeenCalledWith(
        expect.objectContaining({ sub: PROFILE_ID, type: 'profile' }),
      );
      expect(prisma.profile.update).toHaveBeenCalledWith({
        where: { id: PROFILE_ID },
        data: { last_login_at: expect.any(Date) },
      });
    });

    it('throws UnauthorizedException when OTP does not match', async () => {
      redis.eval.mockResolvedValue(0);

      await expect(
        service.verifyOtp('user@example.com', '999999'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('throws UnauthorizedException when OTP expired (null in redis)', async () => {
      redis.eval.mockResolvedValue(0);

      await expect(
        service.verifyOtp('user@example.com', '123456'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('counts the guess against the code, with a limit', async () => {
      redis.eval.mockResolvedValue(0);

      await expect(
        service.verifyOtp('user@example.com', '999999'),
      ).rejects.toThrow(UnauthorizedException);

      // Two keys — the code and its miss counter — then the guess, the limit
      // and the counter's TTL. The script is what destroys the code on the
      // fifth miss; a guess that is not counted is a guess that is free.
      const [, keyCount, otpKey, attemptsKey, guess, limit, ttl] = redis.eval
        .mock.calls[0] as [
        string,
        number,
        string,
        string,
        string,
        number,
        number,
      ];
      expect(keyCount).toBe(2);
      expect(otpKey).toContain('otp:user@example.com');
      expect(attemptsKey).toContain('otp-attempts:user@example.com');
      expect(guess).toBe('999999');
      expect(limit).toBe(5);
      expect(ttl).toBe(300);
    });
  });

  describe('OTP send limit', () => {
    it('refuses a sixth code for the same identifier in the window', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);
      redis.incr.mockResolvedValue(6);

      await expect(service.sendOtp('user@example.com')).rejects.toMatchObject({
        status: 429,
      });
      expect(redis.set).not.toHaveBeenCalled();
    });

    it('starts the window on the first send', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);
      redis.incr.mockResolvedValue(1);

      await service.sendOtp('user@example.com');

      expect(redis.expire).toHaveBeenCalledWith(
        expect.stringContaining('otp-sends:user@example.com'),
        900,
      );
    });

    it('gives a fresh code a clean slate of guesses', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockProfile);

      await service.sendOtp('user@example.com');

      expect(redis.del).toHaveBeenCalledWith(
        expect.stringContaining('otp-attempts:user@example.com'),
      );
    });

    it('limits admin codes separately, per admin email', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id: 'u-1',
        email: 'admin@example.com',
        is_active: true,
        first_name: 'Ada',
      });
      redis.incr.mockResolvedValue(6);

      await expect(
        service.sendAdminOtp('admin@example.com'),
      ).rejects.toMatchObject({ status: 429 });
      expect(redis.incr).toHaveBeenCalledWith(
        expect.stringContaining('admin:otp-sends:admin@example.com'),
      );
    });
  });

  describe('mobile token flow', () => {
    // Raw Prisma row shape returned by getMobileSessionUser's findUnique.
    const mobileProfile = {
      id: PROFILE_ID,
      first_name: 'Jane',
      last_name: 'Doe',
      email: 'user@example.com',
      phone: '+24200000001',
      avatar_url: null,
      profile_type: 'WORKER',
      description: 'Plombière expérimentée',
      categories: [
        { category: { id: 'cat-1', name: 'Plomberie' } },
        { category: { id: 'cat-2', name: 'Électricité' } },
      ],
    };
    // Expected client-facing user object (categories flattened → domains).
    const mobileUser = {
      id: PROFILE_ID,
      first_name: 'Jane',
      last_name: 'Doe',
      email: 'user@example.com',
      phone: '+24200000001',
      avatar_url: null,
      profile_type: 'WORKER',
      description: 'Plombière expérimentée',
      domains: [
        { id: 'cat-1', name: 'Plomberie' },
        { id: 'cat-2', name: 'Électricité' },
      ],
    };

    describe('verifyOtpMobile()', () => {
      it('issues access + refresh tokens and returns the user on valid OTP', async () => {
        redis.eval.mockResolvedValue(1);
        // 1st findUnique: verifyOtpAndGetProfile; 2nd: getMobileSessionUser
        (prisma.profile.findUnique as jest.Mock)
          .mockResolvedValueOnce(mockProfile)
          .mockResolvedValueOnce(mobileProfile);
        jwtService.sign
          .mockReturnValueOnce('access-token')
          .mockReturnValueOnce('refresh-token');
        (jwtService.decode as jest.Mock).mockReturnValue({
          exp: Math.floor(Date.now() / 1000) + 86400,
        });

        const result = await service.verifyOtpMobile('user@example.com', '123456');

        expect(result.token).toBe('access-token');
        expect(result.refreshToken).toBe('refresh-token');
        expect(result.user).toEqual(mobileUser);
        expect(result.user.domains).toEqual([
          { id: 'cat-1', name: 'Plomberie' },
          { id: 'cat-2', name: 'Électricité' },
        ]);
        // access token is a profile token; refresh token carries type 'refresh'
        // Second arg is the sign options { expiresIn } — value resolves via
        // ConfigService at runtime (mocked to undefined here), so match shape only.
        expect(jwtService.sign).toHaveBeenCalledWith(
          expect.objectContaining({ sub: PROFILE_ID, type: 'profile' }),
          expect.any(Object),
        );
        expect(jwtService.sign).toHaveBeenCalledWith(
          expect.objectContaining({ sub: PROFILE_ID, type: 'refresh' }),
          expect.any(Object),
        );
        // refresh jti is whitelisted in redis
        expect(redis.set).toHaveBeenCalledWith(
          expect.stringContaining('mobile:refresh:'),
          PROFILE_ID,
          'EX',
          expect.any(Number),
        );
        expect(prisma.profile.update).toHaveBeenCalledWith({
          where: { id: PROFILE_ID },
          data: { last_login_at: expect.any(Date) },
        });
      });

      it('throws UnauthorizedException when OTP is invalid', async () => {
        redis.eval.mockResolvedValue(0);

        await expect(
          service.verifyOtpMobile('user@example.com', '000000'),
        ).rejects.toThrow(UnauthorizedException);
      });
    });

    describe('refreshMobileTokens()', () => {
      it('rotates tokens on a valid, whitelisted refresh token', async () => {
        jwtService.verify.mockReturnValue({
          sub: PROFILE_ID,
          type: 'refresh',
          jti: 'refresh-jti-1',
        });
        redis.get.mockResolvedValue(PROFILE_ID); // whitelist hit
        (prisma.profile.findUnique as jest.Mock)
          .mockResolvedValueOnce({ id: PROFILE_ID }) // existence check
          .mockResolvedValueOnce(mobileProfile); // getMobileSessionUser
        jwtService.sign
          .mockReturnValueOnce('new-access')
          .mockReturnValueOnce('new-refresh');
        (jwtService.decode as jest.Mock).mockReturnValue({
          exp: Math.floor(Date.now() / 1000) + 86400,
        });

        const result = await service.refreshMobileTokens('old-refresh');

        expect(result.token).toBe('new-access');
        expect(result.refreshToken).toBe('new-refresh');
        // old refresh jti must be deleted (rotation)
        expect(redis.del).toHaveBeenCalledWith(
          expect.stringContaining('mobile:refresh:refresh-jti-1'),
        );
        // A rotation is not a fresh login. Stamping here would pin
        // last_login_at to now for any client that keeps its session alive,
        // making the field useless for spotting a dormant account.
        expect(prisma.profile.update).not.toHaveBeenCalled();
      });

      it('rejects a refresh token whose jti is not whitelisted (reuse/revoked)', async () => {
        jwtService.verify.mockReturnValue({
          sub: PROFILE_ID,
          type: 'refresh',
          jti: 'refresh-jti-1',
        });
        redis.get.mockResolvedValue(null); // no whitelist entry

        await expect(
          service.refreshMobileTokens('reused-refresh'),
        ).rejects.toThrow(UnauthorizedException);
        expect(jwtService.sign).not.toHaveBeenCalled();
      });

      it('rejects a token that is not of type refresh', async () => {
        jwtService.verify.mockReturnValue({
          sub: PROFILE_ID,
          type: 'profile',
          jti: 'access-jti',
        });

        await expect(
          service.refreshMobileTokens('an-access-token'),
        ).rejects.toThrow(UnauthorizedException);
      });

      it('rejects an invalid/expired refresh token (verify throws)', async () => {
        jwtService.verify.mockImplementation(() => {
          throw new Error('jwt expired');
        });

        await expect(
          service.refreshMobileTokens('expired'),
        ).rejects.toThrow(UnauthorizedException);
      });
    });

    describe('business space sign-in', () => {
      const MEMBER_ID = 'member-1';
      const BUSINESS_PROFILE = 'business-profile-1';
      const member = {
        id: MEMBER_ID,
        name: 'Awa Mbemba',
        business: { profile_id: BUSINESS_PROFILE },
      };
      const tokens = () => {
        jwtService.sign
          .mockReturnValueOnce('access-token')
          .mockReturnValueOnce('refresh-token');
        (jwtService.decode as jest.Mock).mockReturnValue({
          exp: Math.floor(Date.now() / 1000) + 86400,
        });
      };

      it('sends a team member a business sign-in code, greeted by name', async () => {
        (prisma.profile.findUnique as jest.Mock).mockResolvedValue(null);
        (prisma.businessMember.findFirst as jest.Mock).mockResolvedValue(member);

        await service.sendBusinessOtp(' Awa@Entreprise.cg ');

        expect(prisma.businessMember.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              email: 'awa@entreprise.cg',
              is_owner: false,
              status: { in: ['INVITED', 'ACTIVE'] },
            }),
          }),
        );
        expect(mailService.sendMail).toHaveBeenCalledWith(
          expect.objectContaining({ to: 'awa@entreprise.cg' }),
        );
      });

      it('answers an unknown e-mail as today: no such account', async () => {
        (prisma.profile.findUnique as jest.Mock).mockResolvedValue(null);
        await expect(service.sendBusinessOtp('x@y.cg')).rejects.toThrow(
          NotFoundException,
        );
        expect(mailService.sendMail).not.toHaveBeenCalled();
      });

      it("opens a member's session as the business, with the member in both tokens", async () => {
        redis.eval.mockResolvedValue(1);
        (prisma.profile.findUnique as jest.Mock)
          .mockResolvedValueOnce(null) // the e-mail is no profile
          .mockResolvedValueOnce(mobileProfile); // the business's session user
        (prisma.businessMember.findFirst as jest.Mock).mockResolvedValue(member);
        tokens();

        const result = await service.verifyBusinessOtp('awa@entreprise.cg', '123456');

        expect(result.token).toBe('access-token');
        expect(jwtService.sign).toHaveBeenCalledWith(
          expect.objectContaining({ sub: BUSINESS_PROFILE, type: 'profile', mid: MEMBER_ID }),
          expect.any(Object),
        );
        expect(jwtService.sign).toHaveBeenCalledWith(
          expect.objectContaining({ sub: BUSINESS_PROFILE, type: 'refresh', mid: MEMBER_ID }),
          expect.any(Object),
        );
        expect(redis.set).toHaveBeenCalledWith(
          expect.stringContaining('mobile:refresh:'),
          `${BUSINESS_PROFILE}|${MEMBER_ID}`,
          'EX',
          expect.any(Number),
        );
        // The first sign-in accepts the invitation.
        expect(prisma.businessMember.update).toHaveBeenCalledWith({
          where: { id: MEMBER_ID },
          data: expect.objectContaining({ status: 'ACTIVE', joined_at: expect.any(Date) }),
        });
      });

      it('signs the account holder in as before, without a member', async () => {
        redis.eval.mockResolvedValue(1);
        (prisma.profile.findUnique as jest.Mock)
          .mockResolvedValueOnce({ ...mockProfile, is_business: true, deleted_at: null })
          .mockResolvedValueOnce(mobileProfile);
        tokens();

        await service.verifyBusinessOtp('user@example.com', '123456');

        expect(jwtService.sign).toHaveBeenCalledWith(
          expect.not.objectContaining({ mid: expect.anything() }),
          expect.any(Object),
        );
        expect(prisma.businessMember.findFirst).not.toHaveBeenCalled();
      });

      it('keeps the member through a refresh', async () => {
        jwtService.verify.mockReturnValue({
          sub: BUSINESS_PROFILE,
          type: 'refresh',
          jti: 'r-1',
          mid: MEMBER_ID,
        });
        redis.get.mockResolvedValue(`${BUSINESS_PROFILE}|${MEMBER_ID}`);
        (prisma.profile.findUnique as jest.Mock)
          .mockResolvedValueOnce({ id: BUSINESS_PROFILE })
          .mockResolvedValueOnce(mobileProfile);
        (prisma.businessMember.findUnique as jest.Mock).mockResolvedValue({
          status: 'ACTIVE',
          business: { profile_id: BUSINESS_PROFILE, deleted_at: null },
        });
        tokens();

        await service.refreshMobileTokens('old-refresh');

        expect(jwtService.sign).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'profile', mid: MEMBER_ID }),
          expect.any(Object),
        );
      });

      it('refuses to refresh a member removed since', async () => {
        jwtService.verify.mockReturnValue({
          sub: BUSINESS_PROFILE,
          type: 'refresh',
          jti: 'r-1',
          mid: MEMBER_ID,
        });
        redis.get.mockResolvedValue(`${BUSINESS_PROFILE}|${MEMBER_ID}`);
        (prisma.profile.findUnique as jest.Mock).mockResolvedValueOnce({
          id: BUSINESS_PROFILE,
        });
        (prisma.businessMember.findUnique as jest.Mock).mockResolvedValue({
          status: 'REMOVED',
          business: { profile_id: BUSINESS_PROFILE, deleted_at: null },
        });

        await expect(service.refreshMobileTokens('old-refresh')).rejects.toThrow(
          UnauthorizedException,
        );
        expect(jwtService.sign).not.toHaveBeenCalled();
      });
    });

    describe('logoutMobile()', () => {
      it('blocklists the access token and deletes the refresh jti', async () => {
        // revokeToken VERIFIES the access token (#886)
        (jwtService as any).verify = jest.fn().mockReturnValueOnce({
          jti: '11111111-2222-4333-8444-555555555555',
          exp: Math.floor(Date.now() / 1000) + 900,
        });
        (jwtService.decode as jest.Mock).mockReturnValueOnce({
          jti: 'refresh-jti-1',
        }); // refresh token decode

        await service.logoutMobile('access-token', 'refresh-token');

        // access token jti blocklisted
        expect(redis.set).toHaveBeenCalledWith(
          expect.stringContaining(
            'jwtblocklist:11111111-2222-4333-8444-555555555555',
          ),
          '1',
          'EX',
          expect.any(Number),
        );
        // refresh jti deleted
        expect(redis.del).toHaveBeenCalledWith(
          expect.stringContaining('mobile:refresh:refresh-jti-1'),
        );
      });
    });
  });

  describe('sendAdminOtp()', () => {
    it('sends OTP email to admin', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(mockUser);

      const result = await service.sendAdminOtp('admin@example.com');

      expect(result.success).toBe(true);
      expect(mailService.sendMail).toHaveBeenCalled();
    });

    it('throws BadRequestException for non-email input', async () => {
      await expect(service.sendAdminOtp('not-an-email')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws NotFoundException when admin not found', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(service.sendAdminOtp('admin@example.com')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws UnauthorizedException when admin is inactive', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        ...mockUser,
        is_active: false,
      });

      await expect(service.sendAdminOtp('admin@example.com')).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('verifyAdminOtp()', () => {
    it('returns token and updates last_login_at when OTP matches', async () => {
      redis.eval.mockResolvedValue(1);
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(mockUser);
      (prisma.user.update as jest.Mock).mockResolvedValue(mockUser);

      const result = await service.verifyAdminOtp(
        'admin@example.com',
        '654321',
      );

      expect(result.success).toBe(true);
      expect(result.token).toBe('jwt-token-abc');
      expect(jwtService.sign).toHaveBeenCalledWith(
        expect.objectContaining({ sub: USER_ID, type: 'admin' }),
        // An admin session is a working day, not the profile's 30 days.
        { expiresIn: '12h' },
      );
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { last_login_at: expect.any(Date) },
        }),
      );
    });

    it('records an admin.login audit log on successful OTP login', async () => {
      redis.eval.mockResolvedValue(1);
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(mockUser);
      (prisma.user.update as jest.Mock).mockResolvedValue(mockUser);

      await service.verifyAdminOtp('admin@example.com', '654321', {
        ipAddress: '1.2.3.4',
        userAgent: 'jest',
      });

      expect(logService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin.login',
          userId: USER_ID,
          ipAddress: '1.2.3.4',
          userAgent: 'jest',
          metadata: { method: 'otp' },
        }),
      );
    });

    it('throws UnauthorizedException when admin OTP does not match', async () => {
      redis.eval.mockResolvedValue(0);

      await expect(
        service.verifyAdminOtp('admin@example.com', '999999'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('throws UnauthorizedException when admin is inactive', async () => {
      redis.eval.mockResolvedValue(1);
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        ...mockUser,
        is_active: false,
      });

      await expect(
        service.verifyAdminOtp('admin@example.com', '654321'),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('getAdminById()', () => {
    it('returns admin info', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id: USER_ID,
        email: 'admin@example.com',
        first_name: 'John',
        last_name: 'Doe',
      });

      const result = await service.getAdminById(USER_ID);

      expect(result.id).toBe(USER_ID);
      expect(result.firstName).toBe('John');
      expect(result.lastName).toBe('Doe');
      expect(result.email).toBe('admin@example.com');
    });

    it('throws NotFoundException when admin not found', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(service.getAdminById(USER_ID)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('resendAdminOtp()', () => {
    it('resends admin OTP', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(mockUser);
      redis.get.mockResolvedValue(null);

      const result = await service.resendAdminOtp('admin@example.com');

      expect(result.success).toBe(true);
    });

    it('throws 429 when cooldown is active', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(mockUser);
      redis.get.mockResolvedValue('1');

      await expect(service.resendAdminOtp('admin@example.com')).rejects.toThrow(
        HttpException,
      );
    });

    it('throws BadRequestException for invalid email', async () => {
      await expect(service.resendAdminOtp('notanemail')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws NotFoundException when admin not found', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
      await expect(service.resendAdminOtp('admin@example.com')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws UnauthorizedException when admin is inactive', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        ...mockUser,
        is_active: false,
      });
      await expect(service.resendAdminOtp('admin@example.com')).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('updateAdminById()', () => {
    it('updates and returns admin info', async () => {
      (prisma.user.update as jest.Mock).mockResolvedValue({
        id: USER_ID,
        email: 'admin@example.com',
        first_name: 'John',
        last_name: 'Doe',
        role: 'ADMIN',
      });
      const result = await service.updateAdminById(USER_ID, 'John', 'Doe');
      expect(result.firstName).toBe('John');
    });
  });

  describe('revokeToken()', () => {
    const JTI = '11111111-2222-4333-8444-555555555555';

    beforeEach(() => {
      (service as any).jwtService = {
        decode: jest.fn(),
        sign: jest.fn(),
        verify: jest.fn(),
      };
    });

    it('stores JTI in blocklist', async () => {
      (service as any).jwtService.verify = jest.fn().mockReturnValue({
        jti: JTI,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      await service.revokeToken('some-token');
      expect(redis.set).toHaveBeenCalledWith(
        expect.stringContaining(JTI),
        '1',
        'EX',
        expect.any(Number),
      );
    });

    // Pentest A2-NV10 (#886): logout is public, and a decoded-only token let
    // anyone write blocklist keys of their choosing into Redis.
    // Pentest A2-F08 (#864): logging out left the person's sockets open.
    it('closes the signed-out person’s open sockets', async () => {
      const emit = jest.fn();
      (service as any).events = { emit };
      (service as any).jwtService.verify = jest.fn().mockReturnValue({
        jti: JTI,
        exp: Math.floor(Date.now() / 1000) + 3600,
        sub: 'p-1',
        type: 'profile',
      });

      await service.revokeToken('some-token');

      expect(emit).toHaveBeenCalledWith('session.ended', {
        kind: 'profile',
        id: 'p-1',
      });
    });

    it('writes nothing for a token we did not sign', async () => {
      (service as any).jwtService.verify = jest.fn().mockImplementation(() => {
        throw new Error('invalid signature');
      });
      await service.revokeToken('forged');
      expect(redis.set).not.toHaveBeenCalled();
    });

    it('writes nothing for a jti we would never mint', async () => {
      (service as any).jwtService.verify = jest.fn().mockReturnValue({
        jti: 'x'.repeat(4000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      await service.revokeToken('odd');
      expect(redis.set).not.toHaveBeenCalled();
    });

    it('never keeps a key longer than our longest session', async () => {
      (service as any).jwtService.verify = jest.fn().mockReturnValue({
        jti: JTI,
        exp: Math.floor(Date.now() / 1000) + 50 * 365 * 24 * 3600,
      });
      await service.revokeToken('far-future');
      const ttl = redis.set.mock.calls[0][3] as number;
      expect(ttl).toBeLessThanOrEqual(90 * 24 * 3600);
    });

    it('does nothing when token has no JTI', async () => {
      (service as any).jwtService.verify = jest
        .fn()
        .mockReturnValue({ exp: 9999 });
      await expect(service.revokeToken('some-token')).resolves.not.toThrow();
    });

    it('swallows decode errors', async () => {
      (service as any).jwtService.verify = jest.fn().mockImplementation(() => {
        throw new Error('bad');
      });
      await expect(service.revokeToken('bad-token')).resolves.not.toThrow();
    });
  });

  describe('pollQrSession()', () => {
    it('returns expired when no session found', async () => {
      redis.get.mockResolvedValueOnce(null);
      const result = await service.pollQrSession('session-1');
      expect(result.status).toBe('expired');
    });

    it('returns status from redis', async () => {
      redis.get.mockResolvedValueOnce(JSON.stringify({ status: 'pending' }));
      const result = await service.pollQrSession('session-1');
      expect(result.status).toBe('pending');
    });
  });

  describe('initQrSession()', () => {
    it('returns session data', async () => {
      // Ensure configService.get returns a string
      const configSvc = (service as any).configService;
      configSvc.get = jest.fn().mockReturnValue('http://localhost:3000');
      const result = await service.initQrSession();
      expect(result).toMatchObject({
        sessionId: expect.any(String),
        consumeNonce: expect.any(String),
        qrUrl: expect.any(String),
        expiresIn: 300,
      });
    });
  });

  describe('unpairPhone()', () => {
    it('unpairs phone and cleans redis', async () => {
      (prisma.user.update as jest.Mock).mockResolvedValue({});
      await service.unpairPhone(USER_ID);
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { phone_paired_at: null, phone_name: null },
        }),
      );
    });
  });

  describe('verifyAdminOtp() with TOTP enabled', () => {
    it('returns totpRequired when TOTP is enabled', async () => {
      redis.eval.mockResolvedValueOnce(1);
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        ...mockUser,
        totp_enabled: true,
      });
      const result = await service.verifyAdminOtp(
        'admin@example.com',
        '123456',
      );
      expect(result.totpRequired).toBe(true);
      expect(result.token).toBeDefined();
    });

    it('throws NotFoundException when user not found after OTP match', async () => {
      redis.eval.mockResolvedValueOnce(1);
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
      await expect(
        service.verifyAdminOtp('admin@example.com', '123456'),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException for invalid email format', async () => {
      await expect(
        service.verifyAdminOtp('notanemail', '123456'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('confirmQrSession()', () => {
    const pairedAt = new Date();
    const validUser = {
      id: USER_ID,
      is_active: true,
      phone_paired_at: pairedAt,
      totp_enabled: false,
    };

    beforeEach(() => {
      redis.incr.mockResolvedValue(1);
      // Bound to the current pairing (#868).
      (jwtService as any).verify = jest.fn().mockReturnValue({
        sub: USER_ID,
        type: 'admin-phone',
        pairedAt: pairedAt.getTime(),
      });
    });

    it('throws when too many attempts', async () => {
      redis.incr.mockResolvedValue(6);
      let error: any;
      try {
        await service.confirmQrSession('s-1', 'phone-tok');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(429);
    });

    it('throws UnauthorizedException when session expired', async () => {
      redis.get.mockResolvedValueOnce(null);
      let error: any;
      try {
        await service.confirmQrSession('s-1', 'phone-tok');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(401);
    });

    it('throws UnauthorizedException when session already used', async () => {
      redis.get.mockResolvedValueOnce(JSON.stringify({ status: 'confirmed' }));
      let error: any;
      try {
        await service.confirmQrSession('s-1', 'phone-tok');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(401);
    });

    it('throws when phone token is invalid', async () => {
      redis.get.mockResolvedValueOnce(JSON.stringify({ status: 'pending' }));
      (jwtService as any).verify = jest.fn().mockImplementation(() => {
        throw new Error('invalid');
      });
      let error: any;
      try {
        await service.confirmQrSession('s-1', 'bad-token');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(401);
    });

    it('throws when token type is wrong', async () => {
      redis.get.mockResolvedValueOnce(JSON.stringify({ status: 'pending' }));
      (jwtService as any).verify = jest
        .fn()
        .mockReturnValue({ sub: USER_ID, type: 'wrong-type' });
      let error: any;
      try {
        await service.confirmQrSession('s-1', 'phone-tok');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(401);
    });

    it('throws when user not found or inactive', async () => {
      redis.get.mockResolvedValueOnce(JSON.stringify({ status: 'pending' }));
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
      let error: any;
      try {
        await service.confirmQrSession('s-1', 'phone-tok');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(401);
    });

    it('throws when phone not paired', async () => {
      redis.get.mockResolvedValueOnce(JSON.stringify({ status: 'pending' }));
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        ...validUser,
        phone_paired_at: null,
      });
      let error: any;
      try {
        await service.confirmQrSession('s-1', 'phone-tok');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(401);
    });

    it('returns success when all valid (no TOTP)', async () => {
      redis.get.mockResolvedValueOnce(
        JSON.stringify({ status: 'pending', consumeNonce: 'n-1' }),
      );
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(validUser);
      (prisma.user.update as jest.Mock).mockResolvedValue(validUser);
      const result = await service.confirmQrSession('s-1', 'phone-tok');
      expect(result.success).toBe(true);
    });

    it('returns success with totp pending when TOTP enabled', async () => {
      redis.get.mockResolvedValueOnce(
        JSON.stringify({ status: 'pending', consumeNonce: 'n-1' }),
      );
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        ...validUser,
        totp_enabled: true,
      });
      const result = await service.confirmQrSession('s-1', 'phone-tok');
      expect(result.success).toBe(true);
    });
  });

  describe('generatePhonePairingOtp()', () => {
    it('throws when user not found', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
      let error: any;
      try {
        await service.generatePhonePairingOtp(USER_ID, 'MyPhone');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(401);
    });

    it('throws when TOTP not enabled', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id: USER_ID,
        is_active: true,
        totp_enabled: false,
      });
      let error: any;
      try {
        await service.generatePhonePairingOtp(USER_ID, 'MyPhone');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(400);
    });

    it('throws when in cooldown', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id: USER_ID,
        is_active: true,
        totp_enabled: true,
      });
      redis.get.mockResolvedValueOnce('1'); // cooldown set
      let error: any;
      try {
        await service.generatePhonePairingOtp(USER_ID, 'MyPhone');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(429);
    });

    it('returns otp when all valid', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id: USER_ID,
        is_active: true,
        totp_enabled: true,
      });
      redis.get.mockResolvedValueOnce(null); // no cooldown
      (prisma.user.update as jest.Mock).mockResolvedValue({});
      const result = await service.generatePhonePairingOtp(USER_ID, 'MyPhone');
      expect(result.otp).toBeDefined();
      expect(result.userId).toBe(USER_ID);
    });
  });

  describe('verifyPhonePairingOtp()', () => {
    it('throws when too many attempts', async () => {
      redis.incr.mockResolvedValue(11);
      let error: any;
      try {
        await service.verifyPhonePairingOtp(USER_ID, '123456');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(429);
    });

    it('throws when otp not found in redis', async () => {
      redis.get.mockResolvedValueOnce(null);
      let error: any;
      try {
        await service.verifyPhonePairingOtp(USER_ID, '123456');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(401);
    });

    it('throws when otp incorrect', async () => {
      redis.get.mockResolvedValueOnce(
        JSON.stringify({ otp: '654321', phoneName: 'Phone' }),
      );
      let error: any;
      try {
        await service.verifyPhonePairingOtp(USER_ID, '123456');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(401);
    });

    it('returns token when otp correct', async () => {
      redis.get.mockResolvedValueOnce(
        JSON.stringify({ otp: '123456', phoneName: 'Phone' }),
      );
      (prisma.user.update as jest.Mock).mockResolvedValue({});
      const result = await service.verifyPhonePairingOtp(USER_ID, '123456');
      expect(result.token).toBeDefined();
    });
  });

  describe('setupTotp()', () => {
    it('throws when user not found', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
      let error: any;
      try {
        await service.setupTotp(USER_ID);
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(404);
    });

    it('throws when TOTP already enabled', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        email: 'admin@test.com',
        totp_enabled: true,
      });
      let error: any;
      try {
        await service.setupTotp(USER_ID);
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(400);
    });

    it('returns secret and qrDataUrl', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        email: 'admin@test.com',
        totp_enabled: false,
      });
      const result = await service.setupTotp(USER_ID);
      expect(result.secret).toBeDefined();
      expect(result.qrDataUrl).toBeDefined();
    });
  });

  describe('enableTotp()', () => {
    it('throws when no pending setup found', async () => {
      redis.get.mockResolvedValueOnce(null);
      let error: any;
      try {
        await service.enableTotp(USER_ID, '123456');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(400);
    });

    it('throws when TOTP code is invalid', async () => {
      redis.get.mockResolvedValueOnce('MYSECRET');
      const otplib = require('otplib');
      otplib.verify.mockResolvedValueOnce({ valid: false });
      let error: any;
      try {
        await service.enableTotp(USER_ID, 'wrong');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(401);
    });

    it('enables TOTP when code is valid', async () => {
      redis.get.mockResolvedValueOnce('MYSECRET');
      const otplib = require('otplib');
      otplib.verify.mockResolvedValueOnce({ valid: true });
      (prisma.user.update as jest.Mock).mockResolvedValue({});
      const result = await service.enableTotp(USER_ID, '123456');
      expect(result.success).toBe(true);
    });
  });

  describe('disableTotp()', () => {
    it('throws when TOTP not enabled', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        totp_secret: null,
        totp_enabled: false,
      });
      let error: any;
      try {
        await service.disableTotp(USER_ID, '123456');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(400);
    });

    it('throws when TOTP code is invalid', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        totp_secret: 'SEC',
        totp_enabled: true,
      });
      const otplib = require('otplib');
      otplib.verify.mockResolvedValueOnce({ valid: false });
      let error: any;
      try {
        await service.disableTotp(USER_ID, 'wrong');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(401);
    });

    it('disables TOTP when code is valid', async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        totp_secret: 'SEC',
        totp_enabled: true,
      });
      const otplib = require('otplib');
      otplib.verify.mockResolvedValueOnce({ valid: true });
      (prisma.user.update as jest.Mock).mockResolvedValue({});
      const result = await service.disableTotp(USER_ID, '123456');
      expect(result.success).toBe(true);
    });
  });

  describe('verifyTotpLogin()', () => {
    it('throws when session expired', async () => {
      redis.get.mockResolvedValueOnce(null);
      let error: any;
      try {
        await service.verifyTotpLogin('pending-tok', '123456');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(401);
    });

    it('throws when TOTP not configured', async () => {
      redis.get.mockResolvedValueOnce(USER_ID);
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        totp_secret: null,
        totp_enabled: false,
        is_active: true,
      });
      let error: any;
      try {
        await service.verifyTotpLogin('pending-tok', '123456');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(401);
    });

    it('throws when user inactive', async () => {
      redis.get.mockResolvedValueOnce(USER_ID);
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        totp_secret: 'SEC',
        totp_enabled: true,
        is_active: false,
      });
      let error: any;
      try {
        await service.verifyTotpLogin('pending-tok', '123456');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(401);
    });

    it('throws when TOTP code invalid', async () => {
      redis.get.mockResolvedValueOnce(USER_ID);
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        totp_secret: 'SEC',
        totp_enabled: true,
        is_active: true,
      });
      const otplib = require('otplib');
      otplib.verify.mockResolvedValueOnce({ valid: false });
      let error: any;
      try {
        await service.verifyTotpLogin('pending-tok', 'bad-code');
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(401);
    });

    it('uses up the pending login after five wrong codes', async () => {
      redis.get.mockResolvedValueOnce(USER_ID);
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        totp_secret: 'SEC',
        totp_enabled: true,
        is_active: true,
      });
      const otplib = require('otplib');
      otplib.verify.mockResolvedValueOnce({ valid: false });
      redis.incr.mockResolvedValue(5);

      await expect(
        service.verifyTotpLogin('pending-tok', 'bad-code'),
      ).rejects.toMatchObject({ status: 401 });

      // Without this the six digits could simply be tried until one matched.
      expect(redis.del).toHaveBeenCalledWith(
        expect.stringContaining('admin:totp:pending:pending-tok'),
        expect.stringContaining('admin:totp:attempts:pending-tok'),
      );
    });

    it('keeps the pending login alive below the limit', async () => {
      redis.get.mockResolvedValueOnce(USER_ID);
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        totp_secret: 'SEC',
        totp_enabled: true,
        is_active: true,
      });
      const otplib = require('otplib');
      otplib.verify.mockResolvedValueOnce({ valid: false });
      redis.incr.mockResolvedValue(2);

      await expect(
        service.verifyTotpLogin('pending-tok', 'bad-code'),
      ).rejects.toMatchObject({ status: 401 });

      expect(redis.del).not.toHaveBeenCalled();
    });

    it('returns token when TOTP code is valid', async () => {
      redis.get.mockResolvedValueOnce(USER_ID);
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        totp_secret: 'SEC',
        totp_enabled: true,
        is_active: true,
      });
      const otplib = require('otplib');
      otplib.verify.mockResolvedValueOnce({ valid: true });
      (prisma.user.update as jest.Mock).mockResolvedValue({});
      const result = await service.verifyTotpLogin('pending-tok', '123456');
      expect(result.token).toBeDefined();
    });
  });

  describe('consumeQrSession()', () => {
    it('throws UnauthorizedException when session expired', async () => {
      redis.get.mockResolvedValueOnce(null);
      await expect(service.consumeQrSession('s-1', 'nonce-1')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('throws UnauthorizedException when nonce mismatch', async () => {
      redis.get.mockResolvedValueOnce(
        JSON.stringify({
          status: 'confirmed',
          consumeNonce: 'other',
          token: 'tok',
        }),
      );
      await expect(service.consumeQrSession('s-1', 'nonce-1')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('throws UnauthorizedException when not confirmed', async () => {
      redis.get.mockResolvedValueOnce(
        JSON.stringify({ status: 'pending', consumeNonce: 'nonce-1' }),
      );
      await expect(service.consumeQrSession('s-1', 'nonce-1')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('returns token on confirmed session', async () => {
      redis.get.mockResolvedValueOnce(
        JSON.stringify({
          status: 'confirmed',
          consumeNonce: 'nonce-1',
          token: 'my-token',
        }),
      );
      const result = await service.consumeQrSession('s-1', 'nonce-1');
      expect(result.token).toBe('my-token');
    });

    it('returns totpRequired when confirmed with totp', async () => {
      redis.get.mockResolvedValueOnce(
        JSON.stringify({
          status: 'confirmed',
          consumeNonce: 'nonce-1',
          totpRequired: true,
          pendingToken: 'pt-1',
        }),
      );
      const result = await service.consumeQrSession('s-1', 'nonce-1');
      expect(result.totpRequired).toBe(true);
      expect(result.pendingToken).toBe('pt-1');
    });
  });

  describe('loginWithWhatsAppCode()', () => {
    it('consumes the code and issues the same session as OTP login', async () => {
      whatsAppLoginLink.consume.mockResolvedValue(PROFILE_ID);
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        id: PROFILE_ID,
        status: 'ACTIVE',
      });

      const result = await service.loginWithWhatsAppCode('code-1');

      expect(whatsAppLoginLink.consume).toHaveBeenCalledWith('code-1');
      expect(result).toEqual({ token: 'jwt-token-abc', profileId: PROFILE_ID });
      expect(jwtService.sign).toHaveBeenCalledWith(
        expect.objectContaining({ sub: PROFILE_ID, type: 'profile' }),
      );
      expect(prisma.profile.update).toHaveBeenCalledWith({
        where: { id: PROFILE_ID },
        data: { last_login_at: expect.any(Date) },
      });
    });

    it('rejects a code that was already used or expired', async () => {
      whatsAppLoginLink.consume.mockResolvedValue(null);

      await expect(service.loginWithWhatsAppCode('stale')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('rejects when the account was banned after the link was sent', async () => {
      whatsAppLoginLink.consume.mockResolvedValue(PROFILE_ID);
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        id: PROFILE_ID,
        status: 'BANNED',
      });

      await expect(service.loginWithWhatsAppCode('code-1')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('lets a suspended account in, read-only', async () => {
      // Was refused here while the mint side allowed it — two checks that
      // disagreed, which is why the KYC-pending card's button dead-ended.
      // Both now defer to canMintLoginCode, and ActiveProfileGuard is what
      // stops a suspended session from doing anything.
      whatsAppLoginLink.consume.mockResolvedValue(PROFILE_ID);
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        id: PROFILE_ID,
        status: 'SUSPENDED',
      });

      await expect(
        service.loginWithWhatsAppCode('code-1'),
      ).resolves.toMatchObject({ profileId: PROFILE_ID });
      expect(jwtService.sign).toHaveBeenCalled();
    });
  });
});
