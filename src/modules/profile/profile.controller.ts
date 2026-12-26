import { Public } from '../auth/decorators/public.decorator';
import {
  Controller,
  Post,
  Get,
  Patch,
  UseInterceptors,
  UseGuards,
  UploadedFile,
  Body,
  Req,
  Res,
  Query,
  BadRequestException,
  ForbiddenException,
  Inject,
  Param,
  ParseUUIDPipe,
  Logger,
  Headers,
  Optional,
} from '@nestjs/common';
import type Redis from 'ioredis';
import { Throttle } from '@nestjs/throttler';
import { REDIS_CONNECTION } from '../../common/services/redis/redis.constants';
import { sniffFileType } from '../../common/utils/file-signature.util';
import { consumeSignupToken, readSignupToken } from '../auth/signup-token';
import { signupEntryFor } from '../business/business-signup';
import { SignupUploadGuard } from '../auth/guards/signup-upload.guard';
import { AuthService } from '../auth/auth.service';

/** `bearer` on POST /profile: return the session tokens instead of a cookie. */
const SESSION_MODE_HEADER = 'x-session';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiOperation,
  ApiConsumes,
  ApiBody,
  ApiResponse,
  ApiBearerAuth,
  ApiCookieAuth,
  ApiHeader,
} from '@nestjs/swagger';
import {
  ProfileService,
  ProfileMeResponse,
  ProfilePenaltyItem,
  ProfileApplicationsResponse,
} from './profile.service';
import { CreateProfileDto, sendsKycDocuments } from './dto/create-profile.dto';
import { SubmitKycDocumentsDto } from './dto/submit-kyc-documents.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import {
  RequestPhoneChangeDto,
  ConfirmPhoneChangeDto,
} from './dto/change-phone.dto';
import {
  BUSINESS_WELCOME_EMAIL_PREVIEW,
  businessWelcomeEmail,
  sendWelcomeEmail,
  WELCOME_EMAIL_PREVIEW,
  WELCOME_EMAIL_PREVIEW_ACTIVE,
  WELCOME_EMAIL_PREVIEW_NO_DOCUMENTS,
} from '../mail/templates';
import { businessOrganisationUrl } from '../mail/audience';
import { holderOnlyRefusal } from '../business/team/team-access';
import { setAuthCookie } from '../auth/auth-cookie.util';
import { MailService } from '../mail/mail.service';
import { LayoutService } from '../mail/layout.service';
import { ProfileAuthGuard } from '../auth/guards/profile-auth.guard';
import { UnblockedProfileGuard } from '../auth/guards/unblocked-profile.guard';
import { ContactedProfilesService } from '../recommendation/contacted-profiles.service';
import type { ProfileAuthenticatedRequest } from '../auth/guards/jwt-auth.guard';
import { WalletService } from '../wallet/wallet.service';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { WhatsAppService } from '../whatsapp/whatsapp.service';
import { ProfileType } from '@prisma/client';
import { WHATSAPP_TEMPLATES } from '../../common/constants/whatsapp-templates';
import { QueueService } from '../../common/services/queue/queue.service';
import {
  WHATSAPP_OUTBOUND_QUEUE,
  WHATSAPP_REMINDERS_QUEUE,
} from '../../common/services/queue/queue.module';
import type { ReminderJobData } from '../bot/reminder/reminder.processor';
import type { WhatsAppOutboundJobData } from '../whatsapp/whatsapp-outbound.processor';
import { kycDocumentsMissingCta } from '../bot/messages/menu.messages';
import { PayPenaltyDto } from '../wallet/dto/pay-penalty.dto';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  isAllowedImageMimeType,
} from '../../common/constants/image-upload';
import { AddAccountDto } from './dto/add-account.dto';
import { PaymentRequestService } from '../payment-request/payment-request.service';

const INSTALL_MESSAGE_DELAY_MS = 10 * 60 * 1000;

/**
 * One KYC file: 10 MB at most, an image or a scanned PDF. Shared by the
 * sign-up upload and the signed-in one, so the two cannot drift apart.
 */
const KYC_FILE_OPTIONS = {
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (
    _req: unknown,
    file: Express.Multer.File,
    cb: (error: Error | null, accept: boolean) => void,
  ) => {
    const allowed: string[] = [...ALLOWED_IMAGE_MIME_TYPES, 'application/pdf'];
    cb(null, allowed.includes(file.mimetype));
  },
};

/** The bytes must agree with the declared type: a renamed page stops here. */
function assertKycFile(
  file: Express.Multer.File | undefined,
): Express.Multer.File {
  if (!file) {
    throw new BadRequestException('Le fichier KYC est requis');
  }
  if (sniffFileType(file.buffer) !== file.mimetype) {
    throw new BadRequestException(
      'Fichier non reconnu : envoyez une photo (JPG, PNG, WEBP) ou un PDF.',
    );
  }
  return file;
}

import { IllustratedAvatarDto } from './dto/illustrated-avatar.dto';
@ApiTags('Profile')
@Controller('profile')
export class ProfileController {
  private readonly logger = new Logger(ProfileController.name);

  constructor(
    private readonly profileService: ProfileService,
    private readonly mailService: MailService,
    private readonly layoutService: LayoutService,
    private readonly walletService: WalletService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly whatsApp: WhatsAppService,
    private readonly contactedProfiles: ContactedProfilesService,
    @Inject(REDIS_CONNECTION) private readonly redis: Redis,
    // Appended and @Optional(): the specs build this controller positionally.
    // Only the bearer-session answer of createProfile uses it.
    @Optional() private readonly authService?: AuthService,
    // Same reason: only the « Plus tard » WhatsApp card uses it.
    @Optional() private readonly queue?: QueueService,
    // Same reason: says the welcome credit in the person's currency.
    @Optional() private readonly paymentRequests?: PaymentRequestService,
  ) {}

  @Get('contacts')
  @UseGuards(ProfileAuthGuard)
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Profiles this employer has paid to contact',
    description:
      'Every worker the employer unlocked, through a recommendation or a ' +
      'mission, with the phone and email they paid for. Employers only.',
  })
  @ApiResponse({ status: 200, description: 'Contacted profiles returned' })
  @ApiResponse({ status: 403, description: 'Not an employer' })
  listContacts(@Req() req: ProfileAuthenticatedRequest) {
    return this.contactedProfiles.listContacts(req.user.profileId);
  }

  @Public()
  @Post()
  @ApiOperation({
    summary: 'Create a new profile with pre-uploaded KYC documents',
    description:
      'Creates a new profile with personal information and KYC document descriptors. The KYC files must already be uploaded via POST /profile/kyc-upload; only their descriptors (url + storage metadata) are sent here as JSON.',
  })
  @ApiConsumes('application/json')
  @ApiBody({ type: CreateProfileDto })
  @ApiResponse({
    status: 201,
    description: 'Profile created successfully',
    schema: {
      type: 'object',
      properties: {
        message: {
          type: 'string',
          example: 'Profile created successfully',
        },
        creditedBalance: {
          type: 'number',
          example: 1000,
          description:
            'Welcome credit amount granted to the new profile in FCFA',
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Bad request - validation error',
  })
  @ApiResponse({
    status: 409,
    description: 'Conflict - email or phone already exists',
  })
  @ApiHeader({
    name: SESSION_MODE_HEADER,
    required: false,
    description:
      '`bearer`: answer with `token` + `refreshToken` (as auth/mobile/verify-otp does) instead of setting the session cookie. For clients that keep the session themselves.',
  })
  async createProfile(
    @Body() createProfileDto: CreateProfileDto,
    @Res({ passthrough: true }) res: Response,
    @Headers(SESSION_MODE_HEADER) sessionMode?: string,
  ) {
    // The number must have been verified by WhatsApp code, by this caller,
    // within the hour — or anyone could register someone else's number. A
    // business proves its email instead, and that is what makes it a business
    // (signupEntryFor).
    const entry = signupEntryFor(
      await readSignupToken(this.redis, createProfileDto.signupToken),
      createProfileDto,
    );

    const result = await this.profileService.createProfile(
      createProfileDto,
      entry,
    );
    // « Plus tard »: signed up without identity documents (NOT_SUBMITTED).
    const documentsSent = sendsKycDocuments(createProfileDto);
    // Spent: one verified number, one account.
    await consumeSignupToken(this.redis, createProfileDto.signupToken);

    // Email is optional at signup, and most workers have none. `sendMail` would
    // drop this on its own, but rendering the welcome template is wasted work
    // and an unconditional-looking send here misreads as a bug. The WhatsApp
    // confirmation below is the real welcome, and it is not conditional.
    // A business gets its own welcome: its dashboard, by email only — the
    // worker/employer one sends to the client app and promises WhatsApp.
    if (entry === 'business' && createProfileDto.email) {
      await this.mailService.sendMail({
        to: createProfileDto.email,
        subject: 'Bienvenue sur Rabotka Business',
        html: await this.layoutService.wrap(
          businessWelcomeEmail(createProfileDto.firstName, {
            businessName: createProfileDto.business?.name ?? '',
            organisationUrl: businessOrganisationUrl(),
          }),
          { previewText: BUSINESS_WELCOME_EMAIL_PREVIEW, product: 'business' },
        ),
      });
    } else if (createProfileDto.email) {
      await this.mailService.sendMail({
        to: createProfileDto.email,
        subject: 'Bienvenue sur Rabotka',
        html: await this.layoutService.wrap(
          sendWelcomeEmail(createProfileDto.firstName, {
            appUrl: this.frontendUrl(),
            creditedBalance: result.creditedBalance,
            documentsSent,
            active: result.active,
            money:
              result.creditedBalance > 0
                ? await this.paymentRequests
                    ?.moneyFormatterForProfile(result.profileId, [
                      result.creditedBalance,
                    ])
                    .catch(() => undefined)
                : undefined,
          }),
          {
            previewText: result.active
              ? WELCOME_EMAIL_PREVIEW_ACTIVE
              : documentsSent
                ? WELCOME_EMAIL_PREVIEW
                : WELCOME_EMAIL_PREVIEW_NO_DOCUMENTS,
          },
        ),
      });
    }

    // Tell the user on WhatsApp that their profile is created and under
    // review. Onboarding is a web form, so there is no open 24h session —
    // this must be a template, not a free-form text. Fire-and-forget: a
    // WhatsApp failure must never fail signup.
    // Role decides the closing line: workers are pointed at offers that match
    // them, employers at profiles that match them. Both land on /home, which is
    // already role-aware.
    // Not for a business: its phone was never proven, so it is not a
    // WhatsApp line we write to (whatsapp_connected = false); the email above
    // is its welcome.
    const profileCreatedKey =
      createProfileDto.profileType === ProfileType.EMPLOYER
        ? ('profileCreatedEmployer' as const)
        : ('profileCreatedWorker' as const);
    // Not when the documents were skipped (« Plus tard »): both approved
    // templates say the profile is under review, which it is not. That person
    // gets the bot's « Envoyer mes documents » card instead (below).
    if (entry === 'whatsapp' && !documentsSent) {
      void this.sendDocumentsCard(
        createProfileDto.phone,
        createProfileDto.firstName,
        result.profileId,
      );
    }
    if (entry === 'whatsapp') void this.queueInstallMessage(result.profileId);
    if (entry === 'whatsapp' && documentsSent) {
      void this.whatsApp
        .sendTemplateMessage(
          createProfileDto.phone,
          profileCreatedKey,
          createProfileDto.firstName,
          result.profileId,
        )
        .catch((err: unknown) =>
          this.logger.warn(
            `Failed to send profile_created WhatsApp template to ${createProfileDto.phone}`,
            err,
          ),
        );
    }

    // A client holding its own session (rabotka-business keeps the tokens in
    // its own httpOnly cookies, on its own domain) gets the bearer pair the
    // mobile login gives, and no cookie on ours.
    if (sessionMode === 'bearer' && this.authService) {
      const session = await this.authService.issueBearerSession(
        result.profileId,
      );
      return {
        message: result.message,
        creditedBalance: result.creditedBalance,
        token: session.token,
        refreshToken: session.refreshToken,
        user: session.user,
      };
    }

    // Sign a JWT and set the auth cookie so the user is logged in immediately.
    // Through `setAuthCookie` rather than an inline `res.cookie`: it is the one
    // definition of the session cookie, and hand-rolling it here had quietly
    // given everyone who signed up a 24h session while every other login path
    // issued 30 days.
    const payload = {
      sub: result.profileId,
      type: 'profile',
      jti: randomUUID(),
    };
    setAuthCookie(res, this.configService, this.jwtService.sign(payload));

    return { message: result.message, creditedBalance: result.creditedBalance };
  }

  /**
   * « Envoyer mes documents », for a sign-up without them. A free-form card,
   * so no Meta template to approve: WhatsApp accepts it when the person wrote
   * to us in the last 24 hours (sign-up started from the chat), and otherwise
   * the outbound worker falls back to the approved `openApp` template, whose
   * button opens the app (its home asks for the documents). Through the queue
   * so the worker mints the one-tap link, as for every bot card. Never throws:
   * the account already exists.
   */
  private async sendDocumentsCard(
    phone: string,
    firstName: string,
    profileId: string,
  ): Promise<void> {
    if (!this.queue) return;
    await this.queue
      .addJob<WhatsAppOutboundJobData>(WHATSAPP_OUTBOUND_QUEUE, {
        type: 'cta',
        phone,
        profileId,
        cta: kycDocumentsMissingCta(firstName?.trim() || ''),
      })
      .catch((err: unknown) =>
        this.logger.warn(`Documents card not queued for ${profileId}`, err),
      );
  }

  /** Later, so it does not land on top of the sign-up's own message. */
  private async queueInstallMessage(profileId: string): Promise<void> {
    await this.queue
      ?.addJob<ReminderJobData>(
        WHATSAPP_REMINDERS_QUEUE,
        { type: 'install_app', profileId },
        { delay: INSTALL_MESSAGE_DELAY_MS, jobId: `install-app-${profileId}` },
      )
      .catch((err: unknown) =>
        this.logger.warn(`Install message not queued for ${profileId}`, err),
      );
  }

  private frontendUrl(): string {
    return (
      this.configService.get<string>('FRONTEND_URL') ?? 'http://localhost:3000'
    ).replace(/\/+$/, '');
  }

  @Get('me')
  @UseGuards(ProfileAuthGuard)
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Get current authenticated profile',
    description:
      'Returns the profile of the currently authenticated user. Requires valid JWT in cookie or Authorization header.',
  })
  @ApiResponse({
    status: 200,
    description: 'Profile retrieved successfully',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        firstName: { type: 'string' },
        lastName: { type: 'string' },
        email: { type: 'string', format: 'email' },
        phone: { type: 'string' },
        address: { type: 'string' },
        description: { type: 'string' },
        profileType: { type: 'string', enum: ['WORKER', 'EMPLOYER'] },
        status: {
          type: 'string',
          enum: ['PENDING_ACTIVATION', 'ACTIVE', 'SUSPENDED', 'BANNED'],
        },
        verificationStatus: {
          type: 'string',
          enum: ['NOT_SUBMITTED', 'PENDING', 'VERIFIED', 'REJECTED'],
        },
        canWork: {
          type: 'boolean',
          description:
            'May apply, publish and reach contacts: verified, or unverified while the admin allows it. Gate on this, not on verificationStatus.',
        },
        reliabilityScore: { type: 'number', nullable: true },
        whatsappConnected: { type: 'boolean' },
        avatarUrl: { type: 'string', nullable: true },
        firstLogin: { type: 'boolean' },
        createdAt: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized - no valid token' })
  @ApiResponse({ status: 404, description: 'Profile not found' })
  getMe(@Req() req: ProfileAuthenticatedRequest): Promise<ProfileMeResponse> {
    return this.profileService.findById(req.user.profileId);
  }

  @Patch('me/first-login-done')
  @UseGuards(ProfileAuthGuard)
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Mark first login as done (called after avatar step)',
  })
  @ApiResponse({ status: 200, description: 'first_login set to false' })
  async markFirstLoginDone(
    @Req() req: ProfileAuthenticatedRequest,
  ): Promise<{ success: boolean }> {
    await this.profileService.markFirstLoginDone(req.user.profileId);
    return { success: true };
  }

  @Get('penalties')
  @UseGuards(ProfileAuthGuard)
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Get penalties for current profile',
    description:
      'Returns all penalties for the authenticated worker. Requires valid JWT.',
  })
  @ApiResponse({
    status: 200,
    description: 'List of penalties',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          amount: { type: 'number' },
          reason: { type: 'string', nullable: true },
          appliedAt: { type: 'string', format: 'date-time' },
          applicationId: { type: 'string', format: 'uuid' },
          jobOfferTitle: { type: 'string' },
        },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized - no valid token' })
  getPenalties(
    @Req() req: ProfileAuthenticatedRequest,
  ): Promise<ProfilePenaltyItem[]> {
    return this.profileService.getPenaltiesByProfileId(req.user.profileId);
  }

  @Patch('penalties/:id/pay')
  @UseGuards(ProfileAuthGuard)
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Pay a penalty for the current profile',
    description:
      'Pays the penalty from the profile wallet: debits the wallet, credits the system wallet and marks the penalty paid, atomically. 400 when the balance is short. The body is accepted for compatibility and ignored. Returns the RBK reference (e.g. RBK-2025-20250304-abc123).',
  })
  @ApiBody({ type: PayPenaltyDto })
  @ApiResponse({
    status: 200,
    description: 'Penalty paid successfully',
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean', example: true },
        reference: { type: 'string', example: 'RBK-2025-20250304-a1b2c3d4' },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Penalty already paid, or wallet balance too low',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized - no valid token' })
  @ApiResponse({ status: 404, description: 'Penalty not found' })
  async payPenalty(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id') id: string,
    // Still validated so the mobile app's existing body is accepted, but its
    // content decides nothing: the client used to choose the payment method of
    // a payment that never happened (pentest A2-F05, #861).
    @Body() _body: PayPenaltyDto,
  ): Promise<{ success: boolean; reference: string }> {
    const { reference } = await this.walletService.payPenaltyFromWallet(
      id,
      req.user.profileId,
    );
    return { success: true, reference };
  }

  @Get('applications')
  @UseGuards(ProfileAuthGuard)
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Get applications for current profile (paginated)',
    description:
      'Returns paginated applications for the authenticated worker. Default: 10 per page.',
  })
  @ApiResponse({
    status: 200,
    description: 'Paginated list of applications',
    schema: {
      type: 'object',
      properties: {
        data: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', format: 'uuid' },
              status: { type: 'string' },
              createdAt: { type: 'string', format: 'date-time' },
              jobOffer: {
                type: 'object',
                properties: {
                  id: { type: 'string', format: 'uuid' },
                  title: { type: 'string' },
                  scheduledAt: { type: 'string', format: 'date-time' },
                  amount: { type: 'number' },
                  address: { type: 'string' },
                  status: { type: 'string' },
                },
              },
            },
          },
        },
        total: { type: 'number' },
        page: { type: 'number' },
        limit: { type: 'number' },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized - no valid token' })
  getApplications(
    @Req() req: ProfileAuthenticatedRequest,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ): Promise<ProfileApplicationsResponse> {
    const pageNum = Math.max(1, Number.parseInt(String(page || '1'), 10) || 1);
    const limitNum = Math.min(
      100,
      Math.max(1, Number.parseInt(String(limit || '10'), 10) || 10),
    );
    return this.profileService.getApplicationsByProfileId(
      req.user.profileId,
      pageNum,
      limitNum,
    );
  }

  @Patch()
  @UseGuards(ProfileAuthGuard, UnblockedProfileGuard)
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Update profile information',
    description:
      'Updates the profile information (firstName, lastName, description) for the authenticated user.',
  })
  @ApiBody({ type: UpdateProfileDto })
  @ApiResponse({
    status: 200,
    description: 'Profile updated successfully',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        firstName: { type: 'string' },
        lastName: { type: 'string' },
        email: { type: 'string', format: 'email' },
        phone: { type: 'string' },
        address: { type: 'string' },
        description: { type: 'string' },
        profileType: { type: 'string', enum: ['WORKER', 'EMPLOYER'] },
        status: {
          type: 'string',
          enum: ['PENDING_ACTIVATION', 'ACTIVE', 'SUSPENDED', 'BANNED'],
        },
        verificationStatus: {
          type: 'string',
          enum: ['NOT_SUBMITTED', 'PENDING', 'VERIFIED', 'REJECTED'],
        },
        reliabilityScore: { type: 'number', nullable: true },
        whatsappConnected: { type: 'boolean' },
        avatarUrl: { type: 'string', nullable: true },
        createdAt: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized - no valid token' })
  @ApiResponse({ status: 404, description: 'Profile not found' })
  updateProfile(
    @Req() req: ProfileAuthenticatedRequest,
    @Body() updateProfileDto: UpdateProfileDto,
  ): Promise<ProfileMeResponse> {
    const refusal = holderOnlyRefusal(req.user.memberId, updateProfileDto);
    if (refusal) throw new ForbiddenException(refusal);
    return this.profileService.updateProfile(
      req.user.profileId,
      updateProfileDto,
    );
  }

  @Post('avatar')
  @UseGuards(ProfileAuthGuard, UnblockedProfileGuard)
  @UseInterceptors(
    FileInterceptor('avatar', {
      limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
      // Silent reject, unlike `imageMulterOptions`: changing this route to
      // throw is a behaviour change its callers have not been prepared for.
      // Only the list is shared here — see the follow-up to unify the rest.
      fileFilter: (_req, file, cb) => {
        cb(null, isAllowedImageMimeType(file.mimetype));
      },
    }),
  )
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Upload profile avatar',
    description:
      'Uploads a new avatar image for the authenticated user. The image is stored and the avatar_url is updated.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['avatar'],
      properties: {
        avatar: {
          type: 'string',
          format: 'binary',
          description: 'Avatar image file (PNG, JPG up to 5MB)',
        },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Avatar uploaded successfully',
    schema: {
      type: 'object',
      properties: {
        avatarUrl: {
          type: 'string',
          description: 'URL of the uploaded avatar',
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Bad request - missing file or invalid format',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized - no valid token' })
  @ApiResponse({ status: 404, description: 'Profile not found' })
  async uploadAvatar(
    @Req() req: ProfileAuthenticatedRequest,
    @UploadedFile() avatar: Express.Multer.File,
  ): Promise<{ avatarUrl: string }> {
    if (!avatar) {
      throw new BadRequestException('La photo de profil est requise');
    }

    return this.profileService.updateAvatar(req.user.profileId, avatar);
  }

  @Post('avatar/illustrated')
  @UseGuards(ProfileAuthGuard, UnblockedProfileGuard)
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Use an illustrated avatar as the profile photo',
    description:
      'Draws the avatar chosen in the builder (GET public/avatars/illustrated/options), stores it as a PNG like an uploaded photo and sets avatar_url.',
  })
  @ApiResponse({ status: 201, description: '{ avatarUrl }' })
  @ApiResponse({ status: 400, description: 'Not a choice on offer' })
  async useIllustratedAvatar(
    @Req() req: ProfileAuthenticatedRequest,
    @Body() dto: IllustratedAvatarDto,
  ): Promise<{ avatarUrl: string }> {
    return this.profileService.setIllustratedAvatar(req.user.profileId, dto);
  }

  @Post('kyc-upload')
  // Token checked before the body is read; see SignupUploadGuard.
  @UseGuards(SignupUploadGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', KYC_FILE_OPTIONS))
  @ApiOperation({
    summary: 'Pre-upload a KYC file during onboarding',
    description:
      'Uploads a single KYC file (identity document or selfie) to storage and returns its descriptor. The descriptor is later sent in the JSON body of POST /profile, so no file bytes travel in the profile-creation request. Callable before a profile exists (no auth).',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'KYC file (JPG, PNG, WEBP, or PDF up to 10MB)',
        },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'File uploaded successfully',
    schema: {
      type: 'object',
      properties: {
        // `key` was always returned and never documented, and the declared
        // return type said `{ url }`. A client author reading either would not
        // know to send the key back — which is how KYC rows ended up with a
        // NULL `storage_key` and an unre-signable url.
        key: {
          type: 'string',
          description:
            'Storage key of the uploaded object. The durable half: send it ' +
            'back in POST /profile.',
        },
        url: {
          type: 'string',
          description:
            'Signed preview url. Expires within the hour — never persist it.',
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Bad request - missing file or invalid format',
  })
  async uploadKyc(
    @UploadedFile() file: Express.Multer.File,
  ): Promise<{ url: string; key: string }> {
    return this.profileService.uploadKycFile(assertKycFile(file));
  }

  @Post('me/kyc-upload')
  @UseGuards(ProfileAuthGuard, UnblockedProfileGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', KYC_FILE_OPTIONS))
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Upload one identity document file, signed in',
    description:
      'For a person who signed up without their documents, or whose documents were rejected. Same file rules as POST /profile/kyc-upload; the descriptor is then sent to POST /profile/me/kyc.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  async uploadMyKyc(
    @UploadedFile() file: Express.Multer.File,
  ): Promise<{ url: string; key: string }> {
    return this.profileService.uploadKycFile(assertKycFile(file));
  }

  @Post('me/kyc')
  @UseGuards(ProfileAuthGuard, UnblockedProfileGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Send identity documents for verification',
    description:
      'From NOT_SUBMITTED (signed up without them) or REJECTED. The profile becomes PENDING and the reviewers are alerted. 409 when verified or already under review.',
  })
  @ApiResponse({ status: 201, description: 'Documents received: now PENDING.' })
  async submitMyKyc(
    @Req() req: ProfileAuthenticatedRequest,
    @Body() dto: SubmitKycDocumentsDto,
  ) {
    return this.profileService.submitKycDocuments(req.user.profileId, dto);
  }

  @Post('me/accounts')
  @UseGuards(ProfileAuthGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Add the other account type on the same number',
    description:
      'A worker adds an employer account, or the reverse (at most one of each per number). Names, number, address, verification and identity documents are reused; the photo too unless avatar is NONE (a different one goes to POST me/accounts/:id/avatar). Then POST auth/switch-profile opens it. Refused for a business, a team member, a banned or admin-suspended account, and an existing type.',
  })
  @ApiResponse({ status: 201, description: '{ id, profileType }' })
  @ApiResponse({ status: 409, description: 'That account already exists' })
  async addAccount(
    @Req() req: ProfileAuthenticatedRequest,
    @Body() dto: AddAccountDto,
  ) {
    return this.profileService.addSiblingAccount(
      req.user.profileId,
      req.user.memberId,
      dto,
    );
  }

  @Post('me/accounts/:id/avatar')
  @UseGuards(ProfileAuthGuard, UnblockedProfileGuard)
  @UseInterceptors(
    FileInterceptor('avatar', {
      limits: { fileSize: 5 * 1024 * 1024 }, // 5MB, as POST avatar
      fileFilter: (_req, file, cb) => {
        cb(null, isAllowedImageMimeType(file.mimetype));
      },
    }),
  )
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Upload the photo of the person’s other account',
    description:
      'From the account in use, the photo of its sibling on the same number (« Ajouter un compte » chose a different photo). Refused for anyone else’s account and for a team member.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['avatar'],
      properties: { avatar: { type: 'string', format: 'binary' } },
    },
  })
  @ApiResponse({ status: 201, description: '{ avatarUrl }' })
  @ApiResponse({ status: 404, description: 'Not this person’s account' })
  async uploadSiblingAvatar(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() avatar: Express.Multer.File,
  ): Promise<{ avatarUrl: string }> {
    if (!avatar) {
      throw new BadRequestException('La photo de profil est requise');
    }
    return this.profileService.updateSiblingAvatar(
      req.user.profileId,
      req.user.memberId,
      id,
      avatar,
    );
  }

  @Post('phone-change/request')
  @UseGuards(ProfileAuthGuard, UnblockedProfileGuard)
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Start changing the authenticated profile WhatsApp number',
    description:
      'Sends a 6-digit code to the NEW number and stores the pending change for 5 minutes. Nothing is written to the profile until the code comes back — the number is the login identity, so it only moves once the new handset is proven.',
  })
  @ApiResponse({ status: 200, description: 'Code sent to the new number' })
  @ApiResponse({ status: 400, description: 'Invalid or unchanged number' })
  @ApiResponse({
    status: 409,
    description: 'Number already used by another account',
  })
  @ApiResponse({
    status: 503,
    description: 'WhatsApp unavailable or number unreachable',
  })
  async requestPhoneChange(
    @Body() dto: RequestPhoneChangeDto,
    @Req() req: ProfileAuthenticatedRequest,
  ): Promise<{ success: boolean }> {
    return this.profileService.requestPhoneChange(
      req.user.profileId,
      dto.newPhone,
    );
  }

  @Post('phone-change/confirm')
  @UseGuards(ProfileAuthGuard, UnblockedProfileGuard)
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Confirm the WhatsApp number change with the code',
    description:
      'Commits the pending number change. The code is single-use and the pending change is discarded after 5 failed attempts.',
  })
  @ApiResponse({ status: 200, description: 'Number changed' })
  @ApiResponse({ status: 400, description: 'Wrong, expired or missing code' })
  async confirmPhoneChange(
    @Body() dto: ConfirmPhoneChangeDto,
    @Req() req: ProfileAuthenticatedRequest,
  ): Promise<{ success: boolean; phone: string }> {
    return this.profileService.confirmPhoneChange(req.user.profileId, dto.code);
  }

  @Post('verify-whatsapp')
  @UseGuards(ProfileAuthGuard)
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Request WhatsApp verification for the authenticated profile',
    description:
      'Generates a secure verification token and sends it via WhatsApp to the authenticated profile phone number. The token expires in 30 minutes.',
  })
  @ApiResponse({
    status: 200,
    description: 'Verification token sent successfully',
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean', example: true },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized - no valid token' })
  @ApiResponse({ status: 404, description: 'Profile not found' })
  @ApiResponse({
    status: 503,
    description: 'WhatsApp service unavailable or message send failed',
  })
  async requestWhatsAppVerification(
    @Req() req: ProfileAuthenticatedRequest,
  ): Promise<{ success: boolean }> {
    return this.profileService.requestWhatsAppVerification(req.user.profileId);
  }

  @Get('agreement/download')
  @UseGuards(ProfileAuthGuard)
  @ApiOperation({
    summary: 'Download the platform agreement prefilled with profile data',
  })
  @ApiCookieAuth()
  @ApiBearerAuth()
  @ApiResponse({ status: 200, description: 'PDF file stream' })
  @ApiResponse({ status: 404, description: 'No agreement template found' })
  async downloadAgreement(
    @Req() req: ProfileAuthenticatedRequest,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.profileService.downloadAgreement(
      req.user.profileId,
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }
}
