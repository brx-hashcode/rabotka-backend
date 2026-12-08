import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ProfileAuthGuard } from '../auth/guards/profile-auth.guard';
import { WorkAllowedGuard } from '../auth/guards/work-allowed.guard';
import { ActiveProfileGuard } from '../auth/guards/active-profile.guard';
import type { ProfileAuthenticatedRequest } from '../auth/guards/jwt-auth.guard';
import { readerQuestion } from './offer-questions';
import { JobOfferService } from './job-offer.service';
import { CreateJobOfferDto } from './dto/create-job-offer.dto';
import { RepublishJobOfferDto } from './dto/republish-job-offer.dto';

@ApiTags('Job Offers')
@Controller('job-offers')
@UseGuards(ProfileAuthGuard)
export class JobOfferController {
  constructor(private readonly jobOfferService: JobOfferService) {}

  @Post()
  @UseGuards(ActiveProfileGuard, WorkAllowedGuard)
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Publish a job offer (employer). Returns the created offer.',
  })
  async create(
    @Req() req: ProfileAuthenticatedRequest,
    @Body() dto: CreateJobOfferDto,
  ) {
    // EMPLOYER enforcement (profile type, account status, reliability, hard-block)
    // lives inside JobOfferService.create() and throws Forbidden otherwise.
    // Publishing sends no WhatsApp message: the employer is already on the web
    // form and gets the reference on the success screen, so a push adds nothing
    // but noise. The bot's own publish flow still answers inline, in-conversation.
    return this.jobOfferService.create(req.user.profileId, dto, {
      memberId: req.user.memberId,
    });
  }

  @Get('amount-rules')
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: "The currency and floor of the pay of this employer's next offer",
    description:
      "`country`: the job's country (its organisation's when omitted, for a " +
      "remote job). `choices`: that country's currency and USD; `currency`: " +
      'the one picked (or the first), with the 1 000 FCFA floor (`min`) ' +
      'converted into it. There is no ceiling.',
  })
  amountRules(
    @Req() req: ProfileAuthenticatedRequest,
    @Query('country') country?: string,
    @Query('currency') currency?: string,
  ) {
    return this.jobOfferService.amountRulesFor(req.user.profileId, {
      country: country || null,
      currency: currency || null,
    });
  }

  @Post(':id/close')
  @UseGuards(ActiveProfileGuard)
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Stop recruiting on an open offer (employer).',
    description:
      'Expires it, or fills it if someone is hired. Candidates still waiting are told.',
  })
  @ApiResponse({ status: 201, description: 'The offer is closed' })
  @ApiResponse({
    status: 400,
    description: 'Already closed, or a payment is due',
  })
  @ApiResponse({ status: 403, description: 'Not the offer owner' })
  @ApiResponse({ status: 404, description: 'Job offer not found' })
  async close(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id') id: string,
  ) {
    await this.jobOfferService.closeByEmployer(id, req.user.profileId);
    return { closed: true };
  }

  @Post(':id/republish')
  @UseGuards(ActiveProfileGuard, WorkAllowedGuard)
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Republish an expired job offer at a new date (employer).',
    description:
      'Reopens an EXPIRED offer by setting a new start date and returning it to ACTIVE. Previously only possible from the WhatsApp expiry message, which left employers who ignored it with no way to reopen the offer.',
  })
  @ApiResponse({ status: 201, description: 'The republished offer' })
  @ApiResponse({
    status: 400,
    description: 'Offer is not EXPIRED, or the date is under 4 hours away',
  })
  @ApiResponse({ status: 403, description: 'Not the offer owner' })
  @ApiResponse({ status: 404, description: 'Job offer not found' })
  async republish(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: RepublishJobOfferDto,
  ) {
    return this.jobOfferService.republish(
      id,
      req.user.profileId,
      dto.scheduledAt ? new Date(dto.scheduledAt) : null,
      { memberId: req.user.memberId },
    );
  }

  @Get(':id')
  @ApiBearerAuth()
  @ApiCookieAuth()
  @ApiOperation({
    summary: 'Get a single job offer by id (with employer info).',
  })
  @ApiResponse({ status: 200, description: 'The job offer detail' })
  @ApiResponse({ status: 404, description: 'Job offer not found' })
  // A malformed id (« me », an old link) is a 400, not a database error (500).
  async getById(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const offer = await this.jobOfferService.findById(id, req.user?.profileId);
    if (!offer) {
      throw new NotFoundException('Offre introuvable');
    }
    // Only the owner sees which answers are accepted and their points: a
    // candidate reading it could otherwise tune theirs.
    if (offer.employer_id !== req.user?.profileId) {
      return {
        ...offer,
        questions: (offer.questions ?? []).map(readerQuestion),
      };
    }
    return {
      ...offer,
      autoRefuse: await this.jobOfferService.autoRefuseFor(id),
    };
  }
}
