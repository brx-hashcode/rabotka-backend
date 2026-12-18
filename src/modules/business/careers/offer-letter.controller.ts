import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { clientIp } from '../../../common/utils/request-meta.util';
import { Public } from '../../auth/decorators/public.decorator';
import { BusinessProfileGuard } from '../../auth/guards/business-profile.guard';
import { ProfileAuthGuard } from '../../auth/guards/profile-auth.guard';
import { CandidateStatusService } from './candidate-status.service';
import {
  AnswerOfferLetterDto,
  SendOfferLetterDto,
} from './dto/offer-letter.dto';
import { OfferLetterService } from './offer-letter.service';

function sendPdf(
  res: Response,
  { buffer, filename }: { buffer: Buffer; filename: string },
) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  // Terms and a name: never kept by a shared cache.
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buffer);
}

/** « Proposition d'emploi » to an outside candidate, from the business. */
@ApiTags('Business')
@ApiBearerAuth()
@Controller('business/me/external-applications')
@UseGuards(ProfileAuthGuard, BusinessProfileGuard)
export class OfferLetterController {
  constructor(private readonly letters: OfferLetterService) {}

  @Get(':id/offer-letter')
  @ApiOperation({
    summary:
      'The latest proposition, what a new one starts from, and why none can go',
  })
  get(
    @Req() req: { user: { profileId: string } },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.letters.forBusiness(req.user.profileId, id);
  }

  @Post(':id/offer-letter')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: '« Envoyer une proposition »: the candidate is told by e-mail',
    description:
      'Leaves the application in the running; the candidate’s « J’accepte » retains it. Answers the card as it now stands.',
  })
  send(
    @Req() req: { user: { profileId: string; memberId?: string } },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendOfferLetterDto,
  ) {
    return this.letters.send(req.user.profileId, id, dto, {
      memberId: req.user.memberId,
    });
  }

  @Post(':id/offer-letter/cancel')
  @HttpCode(200)
  @ApiOperation({
    summary: '« Annuler la proposition », while it waits for an answer',
  })
  cancel(
    @Req() req: { user: { profileId: string } },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.letters.cancel(req.user.profileId, id);
  }

  @Get(':id/offer-letter.pdf')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'The latest proposition as a PDF' })
  async pdf(
    @Req() req: { user: { profileId: string } },
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ): Promise<void> {
    sendPdf(res, await this.letters.pdfForBusiness(req.user.profileId, id));
  }
}

/** The candidate's side, from their status page link. */
@ApiTags('Public')
@Controller('public/careers')
export class OfferLetterPublicController {
  constructor(
    private readonly letters: OfferLetterService,
    private readonly status: CandidateStatusService,
  ) {}

  @Public()
  @Post('status/:token/offer-letter')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @ApiOperation({
    summary: '« J’accepte » / « Je refuse » a proposition',
    description:
      'Recorded with its date and IP. Accepting retains the application; 409 when every post went meanwhile. Answers the status page as it now stands.',
  })
  async answer(
    @Param('token') token: string,
    @Body() dto: AnswerOfferLetterDto,
    @Req() req: Request,
  ) {
    await this.letters.answer(
      token,
      dto.accept ? 'ACCEPTED' : 'DECLINED',
      dto.message,
      clientIp(req) ?? null,
    );
    return this.status.view(token);
  }

  @Public()
  @Get('status/:token/offer-letter.pdf')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'The proposition as a PDF' })
  async pdf(
    @Param('token') token: string,
    @Res() res: Response,
  ): Promise<void> {
    sendPdf(res, await this.letters.pdfForCandidate(token));
  }
}
