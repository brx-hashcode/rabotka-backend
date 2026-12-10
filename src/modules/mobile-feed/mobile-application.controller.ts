import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ProfileType, PaymentRequestType } from '@prisma/client';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { ProfileAuthGuard } from '../auth/guards/profile-auth.guard';
import { WorkAllowedGuard } from '../auth/guards/work-allowed.guard';
import { ActiveProfileGuard } from '../auth/guards/active-profile.guard';
import type { ProfileAuthenticatedRequest } from '../auth/guards/jwt-auth.guard';
import { ApplicationService } from '../application/application.service';
import { ContactUnlockService } from '../contact-unlock/contact-unlock.service';
import { SystemConfigService } from '../system-config/system-config.service';
import { WalletService } from '../wallet/wallet.service';
import { PaymentRequestService } from '../payment-request/payment-request.service';

export class RejectApplicationDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class EmployerCancelApplicationDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class CompleteMissionDto {
  @IsInt()
  @Min(1)
  @Max(5)
  score!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/**
 * Mobile-facing (EMPLOYER) application actions: accept / reject a candidate, then
 * pay the contact-unlock fee (wallet or mobile money) and read the revealed
 * contact. Thin ProfileAuthGuard wrappers over the same services the WhatsApp bot
 * uses. State machine: PENDING/VIEWED --accept--> WAITING_PAYMENT --pay--> ACCEPTED.
 */
@ApiTags('Mobile — Applications')
@ApiBearerAuth()
@Controller('profile/applications')
@UseGuards(ProfileAuthGuard)
export class MobileApplicationController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly applicationService: ApplicationService,
    private readonly contactUnlock: ContactUnlockService,
    private readonly systemConfig: SystemConfigService,
    private readonly wallet: WalletService,
    private readonly paymentRequest: PaymentRequestService,
  ) {}

  @Get(':id')
  @ApiOperation({
    summary: '[Mobile/EMPLOYER] Application detail (+ unlock state + contact)',
  })
  @ApiResponse({ status: 200, description: 'Composite application detail' })
  @ApiResponse({ status: 403, description: 'Not the owner employer' })
  @ApiResponse({ status: 404, description: 'Application not found' })
  async getDetail(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id') id: string,
  ) {
    await this.assertEmployer(req.user.profileId);
    return this.buildDetail(id, req.user.profileId);
  }

  @Post(':id/accept')
  @UseGuards(ActiveProfileGuard, WorkAllowedGuard)
  @ApiOperation({
    summary: '[Mobile/EMPLOYER] Accept a candidate (→ WAITING_PAYMENT)',
  })
  async accept(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id') id: string,
  ) {
    const profileId = req.user.profileId;
    await this.assertEmployer(profileId);
    await this.applicationService.accept(id, profileId);
    return this.buildDetail(id, profileId);
  }

  @Post(':id/reject')
  @UseGuards(ActiveProfileGuard)
  @ApiOperation({
    summary: '[Mobile/EMPLOYER] Reject a candidate (→ REJECTED)',
  })
  async reject(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: RejectApplicationDto,
  ) {
    const profileId = req.user.profileId;
    await this.assertEmployer(profileId);
    const application = await this.applicationService.reject(
      id,
      profileId,
      body.reason,
    );
    return { application };
  }

  /**
   * The employer undoing a hire.
   *
   * The mirror of `accept`, and guarded like it rather than like `reject`: it
   * moves money — the contact-unlock refund — and the employer's reliability
   * score, so it deserves the same bar. (`reject` carries neither guard; that
   * looks like an oversight rather than a rule to copy.)
   *
   * Distinct from the worker's own `POST profile/worker/missions/:id/cancel`,
   * and the difference is now recorded: only a worker's own cancellation bars
   * them from applying to the offer again.
   */
  @Post(':id/cancel')
  @UseGuards(ActiveProfileGuard, WorkAllowedGuard)
  @ApiOperation({
    summary: '[Mobile/EMPLOYER] Cancel an accepted candidate (→ CANCELLED)',
    description:
      'The worker keeps the right to apply to this offer again, unlike a ' +
      'cancellation they make themselves.',
  })
  async cancel(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: EmployerCancelApplicationDto,
  ) {
    const profileId = req.user.profileId;
    await this.assertEmployer(profileId);
    const application = await this.applicationService.cancelAcceptedByEmployer(
      id,
      profileId,
      body.reason,
    );
    return { application };
  }

  @Post(':id/rate')
  @UseGuards(ActiveProfileGuard)
  @ApiOperation({
    summary: '[Mobile/EMPLOYER] Rate the worker for a finished mission',
    description:
      'Records the employer→worker rating (1–5) and the optional note. Does NOT complete the mission — only the worker can confirm that, and this returns 400 until they have.',
  })
  @ApiResponse({ status: 200, description: 'Worker rated' })
  @ApiResponse({
    status: 400,
    description:
      'Invalid score, or the worker has not confirmed completion yet',
  })
  @ApiResponse({ status: 403, description: 'Not an EMPLOYER / not the owner' })
  async rateWorker(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: CompleteMissionDto,
  ) {
    const profileId = req.user.profileId;
    await this.assertEmployer(profileId);
    await this.applicationService.rateWorkerForMission(
      id,
      profileId,
      body.score,
      body.note,
    );
    return { success: true };
  }

  @Post(':id/unlock/pay-wallet')
  @UseGuards(ActiveProfileGuard, WorkAllowedGuard)
  @ApiOperation({
    summary: '[Mobile/EMPLOYER] Pay the contact-unlock fee with wallet credit',
  })
  async payWallet(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id') id: string,
  ) {
    const profileId = req.user.profileId;
    await this.assertEmployer(profileId);
    const attempt = await this.getOwnedAttempt(id, profileId);
    const result = await this.contactUnlock.payUnlock(
      attempt.id,
      profileId,
      true,
    );
    // Deliver the contacts if this payment completed the unlock. Paying from
    // wallet credit does not go through the payment-request flow, which is
    // where the delivery used to live exclusively — so this call was missing
    // and both parties were left waiting for a message that never came.
    await this.contactUnlock.dispatchUnlockedContacts(result);
    return this.buildDetail(id, profileId);
  }

  @Post(':id/unlock/pay-mobile')
  @UseGuards(ActiveProfileGuard, WorkAllowedGuard)
  @ApiOperation({
    summary:
      '[Mobile/EMPLOYER] Create a mobile-money payment for the contact unlock',
  })
  @ApiResponse({
    status: 200,
    description: 'Payment token to drive /pay/:token',
  })
  async payMobile(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id') id: string,
  ) {
    const profileId = req.user.profileId;
    await this.assertEmployer(profileId);
    const attempt = await this.getOwnedAttempt(id, profileId);
    // Without this the gateway happily collects a second time: on a multi-seat
    // offer the employer's single payment cascades `employer_paid` onto every
    // other candidate's attempt, so opening this screen on candidate #2 used to
    // charge again. payUnlock then rejects it and the throw is swallowed
    // downstream — money taken, nothing unlocked, no refund.
    if (attempt.employer_paid) {
      throw new BadRequestException(
        'Vous avez déjà payé pour ce déverrouillage.',
      );
    }
    const url = await this.paymentRequest.createPaymentUrl(
      profileId,
      Number(attempt.employer_amount),
      'Déverrouillage du contact',
      PaymentRequestType.CONTACT_UNLOCK,
      { contactUnlockAttemptId: attempt.id },
    );
    const token = url.split('/pay/')[1] ?? '';
    return { token };
  }

  // --- helpers ---

  private async buildDetail(id: string, profileId: string) {
    const application = await this.applicationService.findById(id);
    if (!application) {
      throw new NotFoundException('Candidature introuvable');
    }
    if (application.job_offer.employer_id !== profileId) {
      throw new ForbiddenException(
        "Vous n'êtes pas l'employeur de cette offre",
      );
    }
    // The offer was deleted: the application went with it, as it did from
    // the lists. Checked after ownership so a 404 says nothing to a stranger.
    const offerLive = await this.prisma.jobOffer.count({
      where: { id: application.job_offer.id, deleted_at: null },
    });
    if (offerLive === 0) {
      throw new NotFoundException('Candidature introuvable');
    }

    // Public portfolio slug so the employer can open the candidate's profile.
    const workerProfile = await this.prisma.profile.findUnique({
      where: { id: application.worker_id },
      select: { portfolio_slug: true },
    });
    const workerSlug = workerProfile?.portfolio_slug ?? null;

    const attempt = await this.contactUnlock.getByApplicationId(id);
    if (!attempt) {
      // No unlock attempt yet, so there is no fee to report — but the employer
      // still needs to know what accepting will cost *before* committing to it.
      // Quote the configured fee alongside the balance it would be drawn from,
      // mirroring the recommended-worker detail endpoint.
      // The offer's country prices it (the employer's own without one).
      const offer = await this.prisma.jobOffer.findUnique({
        where: { id: application.job_offer.id },
        select: {
          country_code: true,
          employer: { select: { country_code: true } },
        },
      });
      const country = offer?.country_code ?? offer?.employer.country_code;
      const [fees, balance] = await Promise.all([
        this.systemConfig.getContactUnlockFees(country),
        this.wallet.getProfileWalletBalance(profileId),
      ]);
      return {
        application,
        unlock: null,
        quote: {
          employerFee: fees.employerFeeFcfa,
          walletBalance: balance,
        },
        workerSlug,
      };
    }

    const balance = await this.wallet.getProfileWalletBalance(profileId);
    const unlock = {
      attemptId: attempt.id,
      status: attempt.status,
      employerFee: Number(attempt.employer_amount),
      walletBalance: balance,
      expiresAt: attempt.expires_at,
      employerPaid: attempt.employer_paid,
      workerPaid: attempt.worker_paid,
    };

    // Contact details are delivered to both parties over WhatsApp once both
    // have paid — never exposed through this API.
    // `quote` is null once an attempt exists: `unlock` carries the real, already
    // committed amount, so a prospective quote would only invite ambiguity.
    return { application, unlock, quote: null, workerSlug };
  }

  private async getOwnedAttempt(id: string, profileId: string) {
    const application = await this.applicationService.findById(id);
    if (!application) {
      throw new NotFoundException('Candidature introuvable');
    }
    if (application.job_offer.employer_id !== profileId) {
      throw new ForbiddenException(
        "Vous n'êtes pas l'employeur de cette offre",
      );
    }
    const attempt = await this.contactUnlock.getByApplicationId(id);
    if (!attempt) {
      throw new BadRequestException(
        "Cette candidature n'a pas de déverrouillage en attente. Acceptez-la d'abord.",
      );
    }
    return attempt;
  }

  private async assertEmployer(profileId: string): Promise<void> {
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { profile_type: true },
    });
    if (!profile) {
      throw new ForbiddenException('Profil introuvable');
    }
    if (profile.profile_type !== ProfileType.EMPLOYER) {
      throw new ForbiddenException('Réservé aux employeurs');
    }
  }
}
