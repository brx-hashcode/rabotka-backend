import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BusinessProfileGuard } from '../../auth/guards/business-profile.guard';
import type { ProfileAuthenticatedRequest } from '../../auth/guards/jwt-auth.guard';
import { ProfileAuthGuard } from '../../auth/guards/profile-auth.guard';
import {
  OfferApprovalSettingsDto,
  OfferManagerDto,
  RefuseOfferDto,
} from './dto/offer-approval.dto';
import { OfferApprovalService } from './offer-approval.service';

/**
 * Offer approval and the « responsable du recrutement » (ATS plan, item 13).
 * The setting, approving and sending back are the Administrateurs'
 * (team-access.ts); a Recruteur sends its offer again and picks a manager.
 */
@ApiTags('Business')
@ApiBearerAuth()
@Controller('business/me')
@UseGuards(ProfileAuthGuard, BusinessProfileGuard)
export class OfferApprovalController {
  constructor(private readonly approval: OfferApprovalService) {}

  @Get('offer-approval')
  @ApiOperation({
    summary: '« Les offres des recruteurs doivent être validées »',
  })
  settings(@Req() req: ProfileAuthenticatedRequest) {
    return this.approval.settings(req.user.profileId);
  }

  @Put('offer-approval')
  @ApiOperation({ summary: 'Turn offer approval on or off (Administrateurs)' })
  setSettings(
    @Req() req: ProfileAuthenticatedRequest,
    @Body() dto: OfferApprovalSettingsDto,
  ) {
    return this.approval.setSettings(
      req.user.profileId,
      dto.offersNeedApproval,
    );
  }

  @Get('job-offers/:id/approval')
  @ApiOperation({
    summary: 'An offer’s approval, author and « responsable du recrutement »',
  })
  view(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.approval.view(req.user.profileId, id);
  }

  @Post('job-offers/:id/approve')
  @ApiOperation({
    summary: 'Approve an offer waiting for it: online now (Administrateurs)',
  })
  approve(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.approval.approve(req.user.profileId, id);
  }

  @Post('job-offers/:id/refuse')
  @ApiOperation({
    summary:
      'Send an offer back to its Recruteur, with a reason; it stays hidden (Administrateurs)',
  })
  refuse(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RefuseOfferDto,
  ) {
    return this.approval.refuse(req.user.profileId, id, dto.reason);
  }

  @Post('job-offers/:id/submit')
  @ApiOperation({ summary: 'Send an offer sent back for approval again' })
  submit(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.approval.submit(req.user.profileId, id);
  }

  @Put('job-offers/:id/manager')
  @ApiOperation({
    summary:
      'Set the « responsable du recrutement »: gets the offer’s e-mails with the Administrateurs',
  })
  setManager(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OfferManagerDto,
  ) {
    return this.approval.setManager(req.user.profileId, id, dto.memberId);
  }
}
