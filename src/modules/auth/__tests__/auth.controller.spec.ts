import { AuthController } from '../auth.controller';

function makeAuthService() {
  return {
    sendOtp: jest.fn().mockResolvedValue({ success: true }),
    resendOtp: jest.fn().mockResolvedValue({ success: true }),
    verifyOtp: jest.fn().mockResolvedValue({ token: 'jwt-token' }),
    loginWithWhatsAppCode: jest
      .fn()
      .mockResolvedValue({ token: 'wa-jwt', profileId: 'p-1' }),
    sendAdminOtp: jest.fn().mockResolvedValue({ success: true }),
    resendAdminOtp: jest.fn().mockResolvedValue({ success: true }),
    verifyAdminOtp: jest.fn().mockResolvedValue({ token: 'admin-jwt' }),
    getAdminById: jest.fn().mockResolvedValue({
      id: 'u-1',
      email: 'admin@example.com',
      name: 'Admin',
    }),
    revokeToken: jest.fn().mockResolvedValue(undefined),
    updateAdminById: jest.fn().mockResolvedValue({
      id: 'u-1',
      firstName: 'John',
      lastName: 'Doe',
      role: 'ADMIN',
    }),
    initQrSession: jest.fn().mockResolvedValue({
      sessionId: 's-1',
      consumeNonce: 'n-1',
      qrUrl: 'http://qr',
      expiresIn: 300,
    }),
    pollQrSession: jest.fn().mockResolvedValue({ status: 'pending' }),
    refuseQrSession: jest.fn().mockResolvedValue({ success: true }),
    generateTotp: jest
      .fn()
      .mockResolvedValue({ secret: 'sec', otpAuthUrl: 'otpauth://...' }),
    verifyTotp: jest.fn().mockResolvedValue({ success: true }),
    disableTotp: jest.fn().mockResolvedValue({ success: true }),
    consumeQrSession: jest.fn().mockResolvedValue({ token: 'qr-tok' }),
    confirmQrSession: jest.fn().mockResolvedValue({ success: true }),
    setupTotp: jest
      .fn()
      .mockResolvedValue({ secret: 'sec', otpAuthUrl: 'otpauth://...' }),
    enableTotp: jest.fn().mockResolvedValue({ success: true }),
    verifyTotpLogin: jest.fn().mockResolvedValue({ token: 'totp-tok' }),
  };
}

function makeConfigService(env: Record<string, string> = {}) {
  return {
    get: jest
      .fn()
      .mockImplementation((key: string) => env[key] ?? 'test-cookie'),
  };
}

function makeQrGateway() {
  return { emitConfirmed: jest.fn(), emitRefused: jest.fn() };
}

function makeWsGateway() {
  return { emitToAdmin: jest.fn() };
}

function makeLogService() {
  return { create: jest.fn().mockResolvedValue(undefined) };
}

function makeRes() {
  return {
    cookie: jest.fn(),
    clearCookie: jest.fn(),
  } as any;
}

describe('AuthController', () => {
  let controller: AuthController;
  let authService: ReturnType<typeof makeAuthService>;
  let configService: ReturnType<typeof makeConfigService>;

  beforeEach(() => {
    authService = makeAuthService();
    configService = makeConfigService({ AUTH_COOKIE_NAME: 'auth_token' });
    controller = new AuthController(
      authService as any,
      configService as any,
      makeQrGateway() as any,
      makeWsGateway() as any,
      makeLogService() as any,
      { resolve: jest.fn().mockResolvedValue(null) } as any,
    );
  });

  describe('sendOtp()', () => {
    it('delegates to authService.sendOtp and returns success message', async () => {
      const result = await controller.sendOtp({
        emailOrPhone: 'alice@example.com',
      });
      expect(authService.sendOtp).toHaveBeenCalledWith('alice@example.com');
      expect(result.success).toBe(true);
      expect(result.message).toBeDefined();
    });
  });

  describe('resendOtp()', () => {
    it('delegates to authService.resendOtp', async () => {
      const result = await controller.resendOtp({
        emailOrPhone: '+242000001',
      });
      expect(authService.resendOtp).toHaveBeenCalledWith('+242000001');
      expect(result.success).toBe(true);
    });
  });

  describe('verifyOtp()', () => {
    it('sets cookie and returns success', async () => {
      const res = makeRes();
      const result = await controller.verifyOtp(
        { emailOrPhone: 'alice@example.com', otp: '123456' },
        res,
      );
      expect(authService.verifyOtp).toHaveBeenCalledWith(
        'alice@example.com',
        '123456',
      );
      expect(res.cookie).toHaveBeenCalledWith(
        'auth_token',
        'jwt-token',
        expect.objectContaining({ httpOnly: true }),
      );
      expect(result.success).toBe(true);
    });

    it('throws when AUTH_COOKIE_NAME not set', async () => {
      configService.get.mockReturnValue(undefined);
      const res = makeRes();
      await expect(
        controller.verifyOtp(
          { emailOrPhone: 'a@b.com', otp: '000000' } as any,
          res,
        ),
      ).rejects.toThrow('AUTH_COOKIE_NAME');
    });
  });

  describe('logout()', () => {
    it('clears cookie and returns success', async () => {
      const res = makeRes();
      const req = { cookies: { auth_token: 'jwt-token' } } as any;
      const result = await controller.logout(req, res);
      expect(res.clearCookie).toHaveBeenCalledWith('auth_token', { path: '/' });
      expect(result.success).toBe(true);
    });
  });

  describe('sendAdminOtp()', () => {
    it('delegates to authService.sendAdminOtp', async () => {
      const result = await controller.sendAdminOtp({
        email: 'admin@example.com',
      });
      expect(authService.sendAdminOtp).toHaveBeenCalledWith(
        'admin@example.com',
      );
      expect(result.success).toBe(true);
    });
  });

  describe('resendAdminOtp()', () => {
    it('delegates to authService.resendAdminOtp', async () => {
      const result = await controller.resendAdminOtp({
        email: 'admin@example.com',
      });
      expect(authService.resendAdminOtp).toHaveBeenCalledWith(
        'admin@example.com',
      );
      expect(result.success).toBe(true);
    });
  });

  describe('verifyAdminOtp()', () => {
    it('sets admin cookie and returns success', async () => {
      const res = makeRes();
      const result = await controller.verifyAdminOtp(
        { email: 'admin@example.com', otp: '654321' },
        res,
      );
      expect(res.cookie).toHaveBeenCalledWith(
        'auth_token',
        'admin-jwt',
        expect.objectContaining({ httpOnly: true }),
      );
      expect(result.success).toBe(true);
    });
  });

  describe('getAdminMe()', () => {
    it('returns admin user info', async () => {
      const req = { user: { userId: 'u-1' } } as any;
      const result = await controller.getAdminMe(req);
      expect(result.email).toBe('admin@example.com');
    });
  });

  describe('adminLogout()', () => {
    it('clears cookie', async () => {
      const res = makeRes();
      const req = { cookies: {} } as any;
      const result = await controller.adminLogout(req, res);
      expect(res.clearCookie).toHaveBeenCalled();
      expect(result.success).toBe(true);
    });

    it('revokes token when cookie present', async () => {
      const res = makeRes();
      const req = { cookies: { auth_token: 'some-jwt' } } as any;
      await controller.adminLogout(req, res);
      expect(authService.revokeToken).toHaveBeenCalledWith('some-jwt');
    });
  });

  describe('verifyAdminOtp() with totpRequired', () => {
    it('returns totpRequired without setting cookie', async () => {
      authService.verifyAdminOtp = jest.fn().mockResolvedValue({
        success: true,
        token: 'pending-tok',
        totpRequired: true,
      });
      const res = makeRes();
      const result = await controller.verifyAdminOtp(
        { email: 'admin@example.com', otp: '123456' },
        res,
      );
      expect(result.totpRequired).toBe(true);
      expect(res.cookie).not.toHaveBeenCalled();
    });
  });

  describe('updateAdminMe()', () => {
    it('updates admin profile', async () => {
      authService.updateAdminById = jest.fn().mockResolvedValue({
        id: 'u-1',
        email: 'admin@example.com',
        firstName: 'John',
        lastName: 'Doe',
        role: 'ADMIN',
      });
      const req = { user: { userId: 'u-1' } } as any;
      const result = await controller.updateAdminMe(req, {
        firstName: 'John',
        lastName: 'Doe',
      });
      expect(result.firstName).toBe('John');
    });
  });

  describe('initQrSession()', () => {
    it('returns session data', async () => {
      authService.initQrSession = jest.fn().mockResolvedValue({
        sessionId: 's-1',
        consumeNonce: 'n-1',
        qrUrl: 'http://qr',
        expiresIn: 300,
      });
      const req = {
        headers: {
          'cf-connecting-ip': '41.202.1.9',
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/159.0',
          'cf-ipcountry': 'CG',
        },
      } as any;
      const result = await controller.initQrSession(req);
      expect(result.sessionId).toBe('s-1');
      expect(authService.initQrSession).toHaveBeenCalledWith({
        ip: '41.202.1.9',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/159.0',
        country: 'CG',
        city: undefined,
      });
    });
  });

  describe('pollQrSession()', () => {
    it('returns session status', async () => {
      authService.pollQrSession = jest
        .fn()
        .mockResolvedValue({ status: 'pending' });
      const result = await controller.pollQrSession('session-1');
      expect(result.status).toBe('pending');
    });
  });

  describe('consumeQrSession()', () => {
    it('returns totpRequired when TOTP needed', async () => {
      authService.consumeQrSession = jest
        .fn()
        .mockResolvedValue({ totpRequired: true, pendingToken: 'pending-tok' });
      const res = makeRes();
      const result = await controller.consumeQrSession('s-1', 'n-1', res);
      expect(result.totpRequired).toBe(true);
      expect(result.pendingToken).toBe('pending-tok');
      expect(res.cookie).not.toHaveBeenCalled();
    });

    it('sets session cookie when no TOTP needed', async () => {
      authService.consumeQrSession = jest
        .fn()
        .mockResolvedValue({ token: 'session-tok', totpRequired: false });
      const res = makeRes();
      const result = await controller.consumeQrSession('s-1', 'n-1', res);
      expect(res.cookie).toHaveBeenCalledWith(
        'auth_token',
        'session-tok',
        expect.objectContaining({ httpOnly: true }),
      );
      expect(result.success).toBe(true);
    });

    it('throws when AUTH_COOKIE_NAME not set', async () => {
      authService.consumeQrSession = jest
        .fn()
        .mockResolvedValue({ token: 'tok', totpRequired: false });
      configService.get.mockReturnValue(undefined);
      const res = makeRes();
      await expect(
        controller.consumeQrSession('s-1', 'n-1', res),
      ).rejects.toThrow('AUTH_COOKIE_NAME');
    });
  });

  describe('totpSetup()', () => {
    it('delegates to authService.setupTotp', async () => {
      authService.setupTotp = jest.fn().mockResolvedValue({
        secret: 'SECRET',
        qrDataUrl: 'data:image/png;base64,...',
      });
      const req = { user: { userId: 'u-1' } } as any;
      const result = await controller.totpSetup(req);
      expect(result.secret).toBe('SECRET');
    });
  });

  describe('totpEnable()', () => {
    it('enables TOTP', async () => {
      authService.enableTotp = jest.fn().mockResolvedValue({ success: true });
      const req = { user: { userId: 'u-1' } } as any;
      const result = await controller.totpEnable(req, '123456');
      expect(result.success).toBe(true);
    });
  });

  describe('totpDisable()', () => {
    it('disables TOTP', async () => {
      authService.disableTotp = jest.fn().mockResolvedValue({ success: true });
      const req = { user: { userId: 'u-1' } } as any;
      const result = await controller.totpDisable(req, '123456');
      expect(result.success).toBe(true);
    });
  });

  describe('totpLogin()', () => {
    it('verifies TOTP and sets session cookie', async () => {
      authService.verifyTotpLogin = jest
        .fn()
        .mockResolvedValue({ token: 'session-tok' });
      const res = makeRes();
      const result = await controller.totpLogin('pending-tok', '123456', res);
      expect(res.cookie).toHaveBeenCalledWith(
        'auth_token',
        'session-tok',
        expect.objectContaining({ httpOnly: true }),
      );
      expect(result.success).toBe(true);
    });

    it('throws when AUTH_COOKIE_NAME not set', async () => {
      authService.verifyTotpLogin = jest
        .fn()
        .mockResolvedValue({ token: 'tok' });
      configService.get.mockReturnValue(undefined);
      const res = makeRes();
      await expect(
        controller.totpLogin('pending', '123456', res),
      ).rejects.toThrow('AUTH_COOKIE_NAME');
    });
  });

  describe('QR approval from a linked phone', () => {
    const linked = { phoneId: 'p-1', userId: 'u-1' };
    const phoneReq = { cookies: { admin_phone_link: 'secret' } } as any;

    function setup(resolved: typeof linked | null) {
      const qrGateway = makeQrGateway();
      const wsGateway = makeWsGateway();
      const linkedPhones = {
        resolve: jest.fn().mockResolvedValue(resolved),
        touch: jest.fn().mockResolvedValue(undefined),
        list: jest.fn().mockResolvedValue([]),
        link: jest.fn(),
        remove: jest.fn(),
      };
      controller = new AuthController(
        authService as any,
        configService as any,
        qrGateway as any,
        wsGateway as any,
        makeLogService() as any,
        linkedPhones as any,
      );
      return { qrGateway, wsGateway, linkedPhones };
    }

    it("approves for the phone's admin, stamps the phone, tells the computer", async () => {
      authService.confirmQrSession = jest
        .fn()
        .mockResolvedValue({ success: true });
      const { qrGateway, linkedPhones } = setup(linked);
      const result = await controller.confirmQrSession('session-1', phoneReq);
      expect(result.success).toBe(true);
      expect(linkedPhones.resolve).toHaveBeenCalledWith('secret');
      expect(authService.confirmQrSession).toHaveBeenCalledWith(
        'session-1',
        'u-1',
      );
      expect(linkedPhones.touch).toHaveBeenCalledWith('p-1');
      expect(qrGateway.emitConfirmed).toHaveBeenCalledWith('session-1');
    });

    it('refuses a phone that is not linked, before touching the session', async () => {
      authService.confirmQrSession = jest.fn();
      const { qrGateway } = setup(null);
      await expect(
        controller.confirmQrSession('session-1', { cookies: {} } as any),
      ).rejects.toMatchObject({
        status: 403,
        response: expect.objectContaining({ code: 'phone_not_linked' }),
      });
      await expect(
        controller.describeQrSession('session-1', { cookies: {} } as any),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        controller.refuseQrSession('session-1', { cookies: {} } as any),
      ).rejects.toMatchObject({ status: 403 });
      expect(authService.confirmQrSession).not.toHaveBeenCalled();
      expect(authService.refuseQrSession).not.toHaveBeenCalled();
      expect(qrGateway.emitConfirmed).not.toHaveBeenCalled();
      expect(qrGateway.emitRefused).not.toHaveBeenCalled();
    });

    it('does not tell the computer when approval fails', async () => {
      authService.confirmQrSession = jest
        .fn()
        .mockRejectedValue(new Error('QR session expired'));
      const { qrGateway } = setup(linked);
      await expect(
        controller.confirmQrSession('session-1', phoneReq),
      ).rejects.toThrow();
      expect(qrGateway.emitConfirmed).not.toHaveBeenCalled();
    });

    it('refuses from a linked phone and tells the computer', async () => {
      const { qrGateway, linkedPhones } = setup(linked);
      await controller.refuseQrSession('session-1', phoneReq);
      expect(authService.refuseQrSession).toHaveBeenCalledWith('session-1');
      expect(linkedPhones.touch).toHaveBeenCalledWith('p-1');
      expect(qrGateway.emitRefused).toHaveBeenCalledWith('session-1');
    });

    it('links this phone: sets the 90-day cookie and refreshes open profiles', async () => {
      const { wsGateway, linkedPhones } = setup(null);
      linkedPhones.link.mockResolvedValue({ token: 'new-secret', phones: [] });
      const res = makeRes();
      const req = {
        user: { userId: 'u-1' },
        cookies: {},
        headers: { 'user-agent': 'Mozilla/5.0 (iPhone)' },
        ip: '1.2.3.4',
      } as any;
      await controller.linkPhone(req, res);
      expect(linkedPhones.link).toHaveBeenCalledWith(
        'u-1',
        expect.objectContaining({ userAgent: 'Mozilla/5.0 (iPhone)' }),
        undefined,
      );
      expect(res.cookie).toHaveBeenCalledWith(
        'admin_phone_link',
        'new-secret',
        expect.objectContaining({
          httpOnly: true,
          maxAge: 90 * 24 * 60 * 60 * 1000,
        }),
      );
      expect(wsGateway.emitToAdmin).toHaveBeenCalledWith(
        'u-1',
        'phones:changed',
      );
    });

    it('removing this phone also drops its cookie', async () => {
      const { linkedPhones } = setup(null);
      linkedPhones.remove.mockResolvedValue({
        phones: [],
        removedCurrent: true,
      });
      const res = makeRes();
      await controller.removeLinkedPhone(
        'p-1',
        {
          user: { userId: 'u-1' },
          cookies: { admin_phone_link: 'secret' },
        } as any,
        res,
      );
      expect(linkedPhones.remove).toHaveBeenCalledWith('u-1', 'p-1', 'secret');
      expect(res.clearCookie).toHaveBeenCalledWith(
        'admin_phone_link',
        expect.objectContaining({ httpOnly: true }),
      );
    });
  });

  describe('whatsappSession()', () => {
    it('exchanges the code for the standard session cookie', async () => {
      const res = makeRes();
      const req = { headers: {}, ip: '10.0.0.1' } as any;

      await controller.whatsappSession({ code: 'code-1' }, res, req);

      expect(authService.loginWithWhatsAppCode).toHaveBeenCalledWith('code-1');
      expect(res.cookie).toHaveBeenCalledWith(
        'auth_token',
        'wa-jwt',
        expect.objectContaining({
          httpOnly: true,
          path: '/',
          maxAge: 30 * 24 * 60 * 60 * 1000,
        }),
      );
    });

    it('sets no cookie when the code is rejected', async () => {
      authService.loginWithWhatsAppCode = jest
        .fn()
        .mockRejectedValue(new Error('Lien de connexion invalide ou expiré'));
      const res = makeRes();
      const req = { headers: {}, ip: '10.0.0.1' } as any;

      await expect(
        controller.whatsappSession({ code: 'stale' } as any, res, req),
      ).rejects.toThrow();
      expect(res.cookie).not.toHaveBeenCalled();
    });
  });
});
