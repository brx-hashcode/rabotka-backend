import { Public } from './decorators/public.decorator';
import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  ForbiddenException,
  Body,
  Res,
  Req,
  Param,
  HttpCode,
  HttpStatus,
  UseGuards,
  UnauthorizedException,
  BadRequestException,
  Headers,
  ParseUUIDPipe,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBody,
  ApiCookieAuth,
  ApiBearerAuth,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';
import { extractRequestMeta } from '../../common/utils/request-meta.util';
import { qrRequesterFrom } from './qr-requester';
import { AdminAuthGuard } from './guards/admin-auth.guard';
import { ProfileAuthGuard } from './guards/profile-auth.guard';
import type {
  AdminAuthenticatedRequest,
  ProfileAuthenticatedRequest,
} from './guards/jwt-auth.guard';
import type { ProfileType } from '@prisma/client';
import { Throttle } from '@nestjs/throttler';
import {
  clearPhoneLinkCookie,
  readPhoneLinkCookie,
  setAuthCookie,
  setPhoneLinkCookie,
} from './auth-cookie.util';
import {
  AdminLinkedPhonesService,
  type LinkedPhoneView,
  type ResolvedPhone,
} from './admin-linked-phones.service';
import { LogService } from '../log/log.service';
import {
  SendOtpDto,
  VerifyOtpDto,
  RefreshTokenDto,
  SwitchProfileDto,
  MobileSwitchProfileDto,
  MobileLogoutDto,
  SendAdminOtpDto,
  VerifyAdminOtpDto,
  UpdateAdminMeDto,
  WhatsAppSessionDto,
  SignupSendOtpDto,
  SignupVerifyOtpDto,
  BusinessSignupPhoneDto,
  BusinessSignupPhoneVerifyDto,
  SignupProgressDto,
  BusinessSendOtpDto,
  BusinessVerifyOtpDto,
} from './dto';
import { SIGNUP_TOKEN_HEADER } from './guards/signup-upload.guard';
import { QrGateway } from '../ws-notifications/qr.gateway';
import { WsNotificationsGateway } from '../ws-notifications/ws-notifications.gateway';

/**
 * The one identity a sign-up proves: the phone, or a business's email. Both at
 * once is refused rather than picked from — which was proven decides whether
 * the account is a business.
 */
function signupTarget(dto: { phone?: string; email?: string }): string {
  if (dto.phone !== undefined && dto.email !== undefined) {
    throw new BadRequestException(
      'Donnez un numéro de téléphone ou une adresse e-mail, pas les deux.',
    );
  }
  return (dto.email ?? dto.phone) as string;
}

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
    private readonly qrGateway: QrGateway,
    private readonly wsGateway: WsNotificationsGateway,
    private readonly logService: LogService,
    private readonly linkedPhones: AdminLinkedPhonesService,
  ) {}

  /**
   * The admin whose linked phone sent this request. QR approval runs on the
   * phone's link, not on a session: the link outlives the 12-hour session.
   */
  private async linkedPhoneOf(req: Request): Promise<ResolvedPhone> {
    const phone = await this.linkedPhones.resolve(readPhoneLinkCookie(req));
    if (!phone) {
      throw new ForbiddenException({
        statusCode: HttpStatus.FORBIDDEN,
        code: 'phone_not_linked',
        message:
          'Link this phone in the admin before approving sign-ins with it.',
      });
    }
    return phone;
  }

  /** Delegates to the shared definition so every login path matches. */
  private setAuthCookie(res: Response, token: string): void {
    setAuthCookie(res, this.configService, token);
  }

  /** The admin session cookie: same attributes, the admin lifetime. */
  private setAdminAuthCookie(res: Response, token: string): void {
    setAuthCookie(res, this.configService, token, { kind: 'admin' });
  }

  @Public()
  @Post('signup/send-otp')
  @HttpCode(HttpStatus.OK)
  // Each call sends a paid WhatsApp template to the number given; the
  // per-number cap lives in otp-store, this one is per caller.
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Signup step 1: send a WhatsApp code to the number being registered, or an email code to a business address',
    description:
      'Refused (409) when an account already exists for the number or address. The code proves it belongs to whoever signs up; see signup/verify-otp. A sign-up proven by email is a business sign-up.',
  })
  @ApiBody({ type: SignupSendOtpDto })
  @ApiResponse({ status: 200, description: 'Code sent' })
  @ApiResponse({
    status: 409,
    description: 'An account already uses this number',
  })
  @ApiResponse({ status: 429, description: 'Too many codes for this number' })
  async sendSignupOtp(@Body() dto: SignupSendOtpDto) {
    return this.authService.sendSignupOtp(signupTarget(dto), {
      firstName: dto.firstName,
      lastName: dto.lastName,
      profileType: dto.profileType,
    });
  }

  @Public()
  @Post('signup/verify-otp')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Signup step 2: verify the code, get a signup token',
    description:
      'Returns a single-use `signupToken`, valid one hour, required by POST /profile/kyc-upload (header `X-Signup-Token`) and POST /profile (`signupToken`).',
  })
  @ApiBody({ type: SignupVerifyOtpDto })
  @ApiResponse({ status: 200, description: '{ signupToken, expiresIn }' })
  @ApiResponse({ status: 400, description: 'Wrong or expired code' })
  async verifySignupOtp(@Body() dto: SignupVerifyOtpDto) {
    return this.authService.verifySignupOtp(signupTarget(dto), dto.code);
  }

  @Public()
  @Post('signup/phone/send-otp')
  @HttpCode(HttpStatus.OK)
  // A paid WhatsApp template per call, like signup/send-otp.
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Business sign-up: send a WhatsApp code to the organisation number',
    description:
      'Needs the `X-Signup-Token` header from the e-mail code (signup/verify-otp). Refused (409) when a Rabotka account already uses the number. The account is created only with a number proven here.',
  })
  @ApiBody({ type: BusinessSignupPhoneDto })
  @ApiResponse({ status: 200, description: 'Code sent' })
  @ApiResponse({ status: 403, description: 'No business sign-up token' })
  @ApiResponse({ status: 409, description: 'An account already uses it' })
  async sendBusinessSignupPhoneOtp(
    @Body() dto: BusinessSignupPhoneDto,
    @Headers(SIGNUP_TOKEN_HEADER) token?: string,
  ) {
    return this.authService.sendBusinessSignupPhoneOtp(token, dto.phone);
  }

  @Public()
  @Post('signup/phone/verify-otp')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Business sign-up: confirm the organisation number',
    description:
      'Needs the `X-Signup-Token` header; on success the token carries the number, and POST /profile accepts it as the account phone.',
  })
  @ApiBody({ type: BusinessSignupPhoneVerifyDto })
  @ApiResponse({ status: 200, description: 'Number proven' })
  @ApiResponse({ status: 400, description: 'Wrong or expired code' })
  async verifyBusinessSignupPhoneOtp(
    @Body() dto: BusinessSignupPhoneVerifyDto,
    @Headers(SIGNUP_TOKEN_HEADER) token?: string,
  ) {
    return this.authService.verifyBusinessSignupPhoneOtp(
      token,
      dto.phone,
      dto.code,
    );
  }

  @Public()
  @Post('signup/progress')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Signup: the app reached a later screen (drop-off tracking)',
    description:
      'Authenticated by the `X-Signup-Token` header from signup/verify-otp. Always answers `{ success: true }` — a missing or spent token is not the caller’s problem, and the answer must not say which numbers are signing up.',
  })
  @ApiBody({ type: SignupProgressDto })
  async signupProgress(
    @Body() dto: SignupProgressDto,
    @Headers(SIGNUP_TOKEN_HEADER) token?: string,
  ) {
    await this.authService.recordSignupProgress(token ?? null, dto.stage, {
      profileType: dto.profileType,
    });
    return { success: true };
  }

  @Public()
  @Post('send-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send OTP to email or phone',
    description:
      'Sends a 6-digit OTP to the provided email or phone number. Email sends via SMTP, phone logs OTP (mock).',
  })
  @ApiBody({ type: SendOtpDto })
  @ApiResponse({
    status: 200,
    description: 'OTP sent successfully',
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean', example: true },
        message: { type: 'string', example: 'OTP sent successfully' },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid email or phone, or WhatsApp not verified',
  })
  @ApiResponse({ status: 404, description: 'Profile not found' })
  async sendOtp(
    @Body() sendOtpDto: SendOtpDto,
  ): Promise<{ success: boolean; message: string }> {
    const result = await this.authService.sendOtp(sendOtpDto.emailOrPhone);
    return {
      success: result.success,
      message: 'Code de vérification envoyé avec succès',
    };
  }

  @Public()
  @Post('resend-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Resend OTP to email or phone',
    description:
      'Resends a 6-digit OTP for the same email or phone. Rate-limited with a short cooldown (e.g. 60s).',
  })
  @ApiBody({ type: SendOtpDto })
  @ApiResponse({
    status: 200,
    description: 'OTP resent successfully',
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean', example: true },
        message: { type: 'string', example: 'OTP sent successfully' },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid email or phone, or WhatsApp not verified',
  })
  @ApiResponse({ status: 404, description: 'Profile not found' })
  @ApiResponse({
    status: 429,
    description: 'Resend cooldown active; wait before requesting again',
  })
  async resendOtp(
    @Body() sendOtpDto: SendOtpDto,
  ): Promise<{ success: boolean; message: string }> {
    const result = await this.authService.resendOtp(sendOtpDto.emailOrPhone);
    return {
      success: result.success,
      message: 'Code de vérification envoyé avec succès',
    };
  }

  @Public()
  @Post('verify-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify OTP and authenticate',
    description:
      'Verifies the OTP and sets an httpOnly session cookie. Returns only { success: true } for security.',
  })
  @ApiBody({ type: VerifyOtpDto })
  @ApiResponse({
    status: 200,
    description: 'OTP verified, session cookie set',
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean', example: true },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Invalid or expired OTP' })
  @ApiResponse({ status: 404, description: 'Profile not found' })
  async verifyOtp(
    @Body() verifyOtpDto: VerifyOtpDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ success: boolean }> {
    const result = await this.authService.verifyOtp(
      verifyOtpDto.emailOrPhone,
      verifyOtpDto.otp,
    );

    this.setAuthCookie(res, result.token);

    return { success: true };
  }

  @Public()
  @Post('whatsapp/session')
  @HttpCode(HttpStatus.NO_CONTENT)
  // Tighter than the global 100/min: this endpoint turns a guessable-in-theory
  // string into a session, so brute-force room matters more than convenience.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Exchange a WhatsApp link code for a session',
    description:
      'Consumes the one-time code carried by a bot link (`?s=`) and sets the ' +
      'ordinary session cookie, so the WhatsApp WebView lands signed in. The ' +
      'code is single-use and expires after 24h.',
  })
  @ApiBody({ type: WhatsAppSessionDto })
  @ApiResponse({ status: 204, description: 'Session cookie set' })
  @ApiResponse({ status: 401, description: 'Code invalid, expired or used' })
  async whatsappSession(
    @Body() dto: WhatsAppSessionDto,
    @Res({ passthrough: true }) res: Response,
    @Req() req: Request,
  ): Promise<void> {
    const meta = extractRequestMeta(req);

    let result: { token: string; profileId: string };
    try {
      result = await this.authService.loginWithWhatsAppCode(dto.code);
    } catch (err) {
      // Authentication path: a rejected code is worth a log line, since a burst
      // of them is the signal that someone is fishing with stolen links.
      await this.logService
        .create({
          action: 'auth.whatsapp_link.rejected',
          entityType: 'Profile',
          ...meta,
        })
        .catch(() => undefined);
      throw err;
    }

    this.setAuthCookie(res, result.token);

    await this.logService
      .create({
        action: 'auth.whatsapp_link.consumed',
        entityType: 'Profile',
        entityId: result.profileId,
        ...meta,
      })
      .catch(() => undefined);
  }

  // --- Mobile bearer-token endpoints -------------------------------------
  // Cookie-less: tokens are returned in the response body. These paths are
  // CSRF-exempt (see csrf-exempt.ts).

  @Public()
  @Post('mobile/send-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '[Mobile] Send OTP to email or phone',
    description:
      'Same delivery rules as the web flow (account must exist; phone requires a verified WhatsApp).',
  })
  @ApiBody({ type: SendOtpDto })
  @ApiResponse({ status: 200, description: 'OTP sent successfully' })
  @ApiResponse({ status: 400, description: 'Invalid email or phone' })
  @ApiResponse({ status: 404, description: 'Profile not found' })
  async mobileSendOtp(
    @Body() sendOtpDto: SendOtpDto,
  ): Promise<{ success: boolean; message: string }> {
    // Delivery is identical to the web flow; only the route (CSRF-exempt) differs.
    return this.sendOtp(sendOtpDto);
  }

  @Public()
  @Post('mobile/resend-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '[Mobile] Resend OTP',
    description: 'Resends the OTP with the same 60s cooldown as the web flow.',
  })
  @ApiBody({ type: SendOtpDto })
  @ApiResponse({ status: 200, description: 'OTP resent successfully' })
  @ApiResponse({ status: 429, description: 'Resend cooldown active' })
  async mobileResendOtp(
    @Body() sendOtpDto: SendOtpDto,
  ): Promise<{ success: boolean; message: string }> {
    return this.resendOtp(sendOtpDto);
  }

  // --- Business space: the account holder or a team member ---------------

  @Public()
  @Post('business/send-otp')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: '[Business] Send the sign-in code',
    description:
      'To the business account holder, or to a team member invited or active in a business. Tokens as auth/mobile.',
  })
  @ApiBody({ type: BusinessSendOtpDto })
  @ApiResponse({ status: 200, description: 'Code sent' })
  @ApiResponse({ status: 404, description: 'No such account' })
  businessSendOtp(@Body() dto: BusinessSendOtpDto) {
    return this.authService.sendBusinessOtp(dto.email);
  }

  @Public()
  @Post('business/resend-otp')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: '[Business] Resend the sign-in code (60s cooldown)',
  })
  @ApiBody({ type: BusinessSendOtpDto })
  @ApiResponse({ status: 200, description: 'Code sent again' })
  @ApiResponse({ status: 429, description: 'Resend cooldown active' })
  businessResendOtp(@Body() dto: BusinessSendOtpDto) {
    return this.authService.sendBusinessOtp(dto.email, true);
  }

  @Public()
  @Post('business/verify-otp')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: '[Business] Verify the code and issue tokens',
    description:
      "A member's tokens are the business's profile with the member in them (`mid`); its first sign-in accepts the invitation. Refresh and logout: auth/mobile.",
  })
  @ApiBody({ type: BusinessVerifyOtpDto })
  @ApiResponse({ status: 200, description: 'Tokens issued' })
  @ApiResponse({ status: 401, description: 'Invalid or expired code' })
  businessVerifyOtp(@Body() dto: BusinessVerifyOtpDto) {
    return this.authService.verifyBusinessOtp(dto.email, dto.otp);
  }

  @Public()
  @Post('mobile/verify-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '[Mobile] Verify OTP and issue tokens',
    description:
      'Verifies the OTP and returns an access token (15m) + refresh token (24h) and the user profile in the body.',
  })
  @ApiBody({ type: VerifyOtpDto })
  @ApiResponse({
    status: 200,
    description: 'OTP verified, tokens issued',
    schema: {
      type: 'object',
      properties: {
        token: { type: 'string' },
        refreshToken: { type: 'string' },
        user: { type: 'object' },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Invalid or expired OTP' })
  @ApiResponse({ status: 404, description: 'Profile not found' })
  async mobileVerifyOtp(@Body() verifyOtpDto: VerifyOtpDto) {
    return this.authService.verifyOtpMobile(
      verifyOtpDto.emailOrPhone,
      verifyOtpDto.otp,
    );
  }

  @Public()
  @Post('mobile/refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '[Mobile] Refresh tokens',
    description:
      'Exchanges a valid refresh token for a new access + refresh pair (rotating). The old refresh token is invalidated.',
  })
  @ApiBody({ type: RefreshTokenDto })
  @ApiResponse({ status: 200, description: 'New token pair issued' })
  @ApiResponse({
    status: 401,
    description: 'Invalid, expired, revoked or already-used refresh token',
  })
  async mobileRefresh(@Body() refreshTokenDto: RefreshTokenDto) {
    return this.authService.refreshMobileTokens(refreshTokenDto.refreshToken);
  }

  @Post('mobile/logout')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ProfileAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: '[Mobile] Logout',
    description:
      'Revokes the current access token and deletes the refresh token so the session cannot be resumed.',
  })
  @ApiBody({ type: MobileLogoutDto, required: false })
  @ApiResponse({ status: 200, description: 'Session revoked' })
  @ApiResponse({ status: 401, description: 'Missing or invalid access token' })
  async mobileLogout(
    @Req() req: Request,
    @Body() logoutDto: MobileLogoutDto,
  ): Promise<{ success: boolean }> {
    const authHeader = req.headers.authorization;
    const accessToken = authHeader?.startsWith('Bearer ')
      ? authHeader.slice(7)
      : undefined;

    await this.authService.logoutMobile(accessToken, logoutDto.refreshToken);
    return { success: true };
  }

  @Post('switch-profile')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ProfileAuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: "Switch to the person's other account (cookie session)",
    description:
      'One WhatsApp number holds at most a worker and an employer account. The session moves to the other one: a new cookie for it, the current token revoked. Refused for a business team member and for an account that may not sign in.',
  })
  @ApiBody({ type: SwitchProfileDto })
  @ApiResponse({ status: 200, description: '{ profileId, profileType }' })
  @ApiResponse({
    status: 403,
    description: 'Not this person’s, or unavailable',
  })
  async switchProfile(
    @Req() req: ProfileAuthenticatedRequest,
    @Body() dto: SwitchProfileDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ profileId: string; profileType: ProfileType }> {
    const cookieName = this.configService.get<string>('AUTH_COOKIE_NAME');
    const current = cookieName
      ? (req.cookies?.[cookieName] as string | undefined)
      : undefined;
    const switched = await this.authService.switchProfileSession(
      { profileId: req.user.profileId, memberId: req.user.memberId },
      current,
      dto.profileId,
    );
    this.setAuthCookie(res, switched.token);
    return { profileId: switched.profileId, profileType: switched.profileType };
  }

  @Post('mobile/switch-profile')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ProfileAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: "[Mobile] Switch to the person's other account",
    description:
      'Bearer twin of auth/switch-profile: a new access + refresh pair for the other account, the current pair revoked.',
  })
  @ApiBody({ type: MobileSwitchProfileDto })
  @ApiResponse({ status: 200, description: '{ accessToken, refreshToken, … }' })
  async mobileSwitchProfile(
    @Req() req: ProfileAuthenticatedRequest,
    @Body() dto: MobileSwitchProfileDto,
  ) {
    const authHeader = req.headers.authorization;
    const accessToken = authHeader?.startsWith('Bearer ')
      ? authHeader.slice(7)
      : undefined;
    return this.authService.switchMobileProfile(
      { profileId: req.user.profileId, memberId: req.user.memberId },
      accessToken,
      dto.refreshToken,
      dto.profileId,
    );
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Logout user',
    description: 'Clears the authentication cookie to log out the user.',
  })
  @ApiResponse({
    status: 200,
    description: 'Logged out successfully',
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean', example: true },
      },
    },
  })
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ success: boolean }> {
    const cookieName = this.configService.get<string>('AUTH_COOKIE_NAME');
    const token = cookieName ? req.cookies?.[cookieName] : undefined;
    if (token) await this.authService.revokeToken(token);
    this.clearAuthCookie(res);
    return { success: true };
  }

  private clearAuthCookie(res: Response): void {
    const cookieName = this.configService.get<string>('AUTH_COOKIE_NAME');
    if (!cookieName) {
      throw new Error('AUTH_COOKIE_NAME is not set');
    }
    res.clearCookie(cookieName, { path: '/' });
  }

  @Public()
  @Post('admin/send-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send OTP to admin email',
    description:
      'Sends a 6-digit OTP to the provided admin email address. Email-only authentication for admin users.',
  })
  @ApiBody({ type: SendAdminOtpDto })
  @ApiResponse({
    status: 200,
    description: 'OTP sent successfully',
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean', example: true },
        message: { type: 'string', example: 'OTP sent successfully' },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Invalid email' })
  @ApiResponse({ status: 404, description: 'User not found' })
  @ApiResponse({ status: 401, description: 'User is inactive' })
  async sendAdminOtp(
    @Body() sendAdminOtpDto: SendAdminOtpDto,
  ): Promise<{ success: boolean; message: string }> {
    const result = await this.authService.sendAdminOtp(sendAdminOtpDto.email);
    return {
      success: result.success,
      message: 'Code de vérification envoyé avec succès',
    };
  }

  @Public()
  @Post('admin/resend-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Resend OTP to admin email',
    description:
      'Resends a 6-digit OTP for the same admin email. Rate-limited with a short cooldown (e.g. 60s).',
  })
  @ApiBody({ type: SendAdminOtpDto })
  @ApiResponse({
    status: 200,
    description: 'OTP resent successfully',
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean', example: true },
        message: { type: 'string', example: 'OTP sent successfully' },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Invalid email' })
  @ApiResponse({ status: 404, description: 'User not found' })
  @ApiResponse({ status: 401, description: 'User is inactive' })
  @ApiResponse({
    status: 429,
    description: 'Resend cooldown active; wait before requesting again',
  })
  async resendAdminOtp(
    @Body() sendAdminOtpDto: SendAdminOtpDto,
  ): Promise<{ success: boolean; message: string }> {
    const result = await this.authService.resendAdminOtp(sendAdminOtpDto.email);
    return {
      success: result.success,
      message: 'Code de vérification envoyé avec succès',
    };
  }

  @Public()
  @Post('admin/verify-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify admin OTP and authenticate',
    description:
      'Verifies the admin OTP and sets an httpOnly session cookie. Returns only { success: true } for security.',
  })
  @ApiBody({ type: VerifyAdminOtpDto })
  @ApiResponse({
    status: 200,
    description: 'OTP verified, session cookie set',
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean', example: true },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Invalid or expired OTP' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async verifyAdminOtp(
    @Body() verifyAdminOtpDto: VerifyAdminOtpDto,
    @Res({ passthrough: true }) res: Response,
    @Req() req: Request,
  ): Promise<{
    success: boolean;
    totpRequired?: boolean;
    pendingToken?: string;
  }> {
    const result = await this.authService.verifyAdminOtp(
      verifyAdminOtpDto.email,
      verifyAdminOtpDto.otp,
      extractRequestMeta(req),
    );

    if (result.totpRequired) {
      return { success: true, totpRequired: true, pendingToken: result.token };
    }

    this.setAdminAuthCookie(res, result.token);

    return { success: true };
  }

  @Get('admin/me')
  @UseGuards(AdminAuthGuard)
  @ApiOperation({
    summary: 'Get current admin user',
    description:
      'Returns the authenticated admin user. Requires admin session cookie.',
  })
  @ApiCookieAuth()
  @ApiResponse({
    status: 200,
    description: 'Current admin user',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        email: { type: 'string', format: 'email' },
        firstName: { type: 'string' },
        lastName: { type: 'string' },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async getAdminMe(@Req() req: AdminAuthenticatedRequest): Promise<{
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    role: string;
  }> {
    return this.authService.getAdminById(req.user.userId);
  }

  @Patch('admin/me')
  @UseGuards(AdminAuthGuard)
  @ApiOperation({ summary: 'Update current admin profile' })
  @ApiCookieAuth()
  @ApiBody({ type: UpdateAdminMeDto })
  @ApiResponse({ status: 200, description: 'Updated admin user' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async updateAdminMe(
    @Req() req: AdminAuthenticatedRequest,
    @Body() body: UpdateAdminMeDto,
  ): Promise<{
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    role: string;
  }> {
    return this.authService.updateAdminById(
      req.user.userId,
      body.firstName,
      body.lastName,
    );
  }

  @Public()
  @Post('admin/logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Logout admin',
    description: 'Clears the authentication cookie to log out the admin.',
  })
  @ApiResponse({
    status: 200,
    description: 'Logged out successfully',
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean', example: true },
      },
    },
  })
  async adminLogout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ success: boolean }> {
    const cookieName = this.configService.get<string>('AUTH_COOKIE_NAME');
    const token = cookieName ? req.cookies?.[cookieName] : undefined;
    if (token) await this.authService.revokeToken(token);
    this.clearAuthCookie(res);
    return { success: true };
  }

  @Public()
  @Post('admin/qr/init')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Initialize a QR login session' })
  async initQrSession(@Req() req: Request): Promise<{
    sessionId: string;
    consumeNonce: string;
    qrUrl: string;
    expiresIn: number;
  }> {
    return this.authService.initQrSession(qrRequesterFrom(req));
  }

  @Public()
  @Get('admin/qr/poll/:sessionId')
  @ApiOperation({ summary: 'Poll QR session status' })
  async pollQrSession(
    @Param('sessionId') sessionId: string,
  ): Promise<{ status: 'pending' | 'confirmed' | 'refused' | 'expired' }> {
    return this.authService.pollQrSession(sessionId);
  }

  @Public()
  @Get('admin/qr/request/:sessionId')
  @ApiOperation({
    summary:
      'What the approving phone shows: who opened this QR sign-in (linked-phone cookie; 403 phone_not_linked otherwise)',
  })
  async describeQrSession(
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Req() req: Request,
  ): ReturnType<AuthService['describeQrSession']> {
    await this.linkedPhoneOf(req);
    return this.authService.describeQrSession(sessionId);
  }

  @Public()
  @Post('admin/qr/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Approve a QR sign-in from a linked phone (linked-phone cookie)',
  })
  async confirmQrSession(
    @Body('sessionId', ParseUUIDPipe) sessionId: string,
    @Req() req: Request,
  ): Promise<{ success: boolean }> {
    const phone = await this.linkedPhoneOf(req);
    const result = await this.authService.confirmQrSession(
      sessionId,
      phone.userId,
    );
    await this.linkedPhones.touch(phone.phoneId);
    this.qrGateway.emitConfirmed(sessionId);
    return result;
  }

  @Public()
  @Post('admin/qr/refuse')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Refuse a QR sign-in from a linked phone (linked-phone cookie)',
  })
  async refuseQrSession(
    @Body('sessionId', ParseUUIDPipe) sessionId: string,
    @Req() req: Request,
  ): Promise<{ success: boolean }> {
    const phone = await this.linkedPhoneOf(req);
    const result = await this.authService.refuseQrSession(sessionId);
    await this.linkedPhones.touch(phone.phoneId);
    this.qrGateway.emitRefused(sessionId);
    return result;
  }

  @Get('admin/phones')
  @UseGuards(AdminAuthGuard)
  @ApiCookieAuth()
  @ApiOperation({ summary: 'Phones linked to approve QR sign-ins' })
  async listLinkedPhones(
    @Req() req: AdminAuthenticatedRequest,
  ): Promise<{ phones: LinkedPhoneView[] }> {
    return {
      phones: await this.linkedPhones.list(
        req.user.userId,
        readPhoneLinkCookie(req),
      ),
    };
  }

  @Post('admin/phones/link')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AdminAuthGuard)
  @ApiCookieAuth()
  @ApiOperation({
    summary:
      'Link the phone making this request (90 days); needs two-step sign-in',
  })
  async linkPhone(
    @Req() req: AdminAuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ phones: LinkedPhoneView[] }> {
    const userId = req.user.userId;
    const { token, phones } = await this.linkedPhones.link(
      userId,
      qrRequesterFrom(req),
      readPhoneLinkCookie(req),
    );
    setPhoneLinkCookie(res, this.configService, token);
    this.wsGateway.emitToAdmin(userId, 'phones:changed');
    return { phones };
  }

  @Delete('admin/phones/:phoneId')
  @UseGuards(AdminAuthGuard)
  @ApiCookieAuth()
  @ApiOperation({ summary: 'Unlink a phone; it can no longer approve' })
  async removeLinkedPhone(
    @Param('phoneId', ParseUUIDPipe) phoneId: string,
    @Req() req: AdminAuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ phones: LinkedPhoneView[] }> {
    const userId = req.user.userId;
    const { phones, removedCurrent } = await this.linkedPhones.remove(
      userId,
      phoneId,
      readPhoneLinkCookie(req),
    );
    if (removedCurrent) clearPhoneLinkCookie(res, this.configService);
    this.wsGateway.emitToAdmin(userId, 'phones:changed');
    return { phones };
  }

  @Public()
  @Post('admin/qr/consume')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Consume confirmed QR session and set cookie (or return TOTP gate)',
  })
  async consumeQrSession(
    @Body('sessionId') sessionId: string,
    @Body('consumeNonce') consumeNonce: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{
    success: boolean;
    totpRequired?: boolean;
    pendingToken?: string;
  }> {
    const result = await this.authService.consumeQrSession(
      sessionId,
      consumeNonce,
    );

    if (result.totpRequired && result.pendingToken) {
      return {
        success: true,
        totpRequired: true,
        pendingToken: result.pendingToken,
      };
    }

    this.setAdminAuthCookie(res, result.token!);

    return { success: true };
  }

  // ── TOTP endpoints ────────────────────────────────────────────────────────

  @Post('admin/totp/setup')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AdminAuthGuard)
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Generate a TOTP secret and QR code for enrollment',
  })
  async totpSetup(
    @Req() req: AdminAuthenticatedRequest,
  ): Promise<{ secret: string; qrDataUrl: string }> {
    return this.authService.setupTotp(req.user.userId);
  }

  @Post('admin/totp/enable')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AdminAuthGuard)
  @ApiCookieAuth()
  @ApiOperation({ summary: 'Confirm TOTP enrollment by verifying first code' })
  async totpEnable(
    @Req() req: AdminAuthenticatedRequest,
    @Body('code') code: string,
  ): Promise<{ success: boolean }> {
    return this.authService.enableTotp(req.user.userId, code);
  }

  @Post('admin/totp/disable')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AdminAuthGuard)
  @ApiCookieAuth()
  @ApiOperation({ summary: 'Disable TOTP after verifying current code' })
  async totpDisable(
    @Req() req: AdminAuthenticatedRequest,
    @Body('code') code: string,
  ): Promise<{ success: boolean }> {
    return this.authService.disableTotp(req.user.userId, code);
  }

  @Public()
  @Post('admin/totp/login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Complete login by verifying TOTP code (sets session cookie)',
  })
  async totpLogin(
    @Body('pendingToken') pendingToken: string,
    @Body('code') code: string,
    @Res({ passthrough: true }) res: Response,
    @Req() req: Request,
  ): Promise<{ success: boolean }> {
    const result = await this.authService.verifyTotpLogin(
      pendingToken,
      code,
      extractRequestMeta(req),
    );

    this.setAdminAuthCookie(res, result.token);

    return { success: true };
  }
}
