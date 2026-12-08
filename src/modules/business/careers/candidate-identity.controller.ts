import {
  Body,
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../auth/decorators/public.decorator';
import { BusinessProfileGuard } from '../../auth/guards/business-profile.guard';
import { KycVerifiedGuard } from '../../auth/guards/kyc-verified.guard';
import { ProfileAuthGuard } from '../../auth/guards/profile-auth.guard';
import { CandidateIdentityService } from './candidate-identity.service';
import { CandidateIdentityPhoneDto } from './dto/candidate-identity.dto';

/** « Vérifier l'identité », asked by the business about an outside candidate. */
@ApiTags('Business')
@ApiBearerAuth()
@Controller('business/me/external-applications')
@UseGuards(ProfileAuthGuard, BusinessProfileGuard)
export class CandidateIdentityController {
  constructor(private readonly identity: CandidateIdentityService) {}

  @Post(':id/identity')
  @HttpCode(200)
  // Reaches the candidate and uses the plan: only once the organisation is approved.
  @UseGuards(KycVerifiedGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: '« Vérifier l’identité »: the candidate is asked by e-mail',
    description:
      'Uses one of the plan’s identity checks, given back if the candidate never answers within 7 days. The business only ever learns VERIFIED, TO_REVIEW or NOT_VERIFIED.',
  })
  request(
    @Req() req: { user: { profileId: string } },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.identity.request(req.user.profileId, id);
  }
}

/** The candidate's side, from their status page link. */
@ApiTags('Public')
@Controller('public/careers')
export class CandidateIdentityPublicController {
  constructor(private readonly identity: CandidateIdentityService) {}

  @Public()
  @Post('status/:token/identity')
  @HttpCode(200)
  // Each call can send a WhatsApp message: few per visitor.
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @ApiOperation({
    summary: '« Recevoir la demande sur WhatsApp »',
    description:
      'Sends Rabotka’s consent request to this number when it has a verified account; the answer is the same either way: the identity card as it now stands (last sent, sends left today).',
  })
  send(@Param('token') token: string, @Body() dto: CandidateIdentityPhoneDto) {
    return this.identity.send(token, dto.phone);
  }
}
