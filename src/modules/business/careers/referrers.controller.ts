import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BusinessProfileGuard } from '../../auth/guards/business-profile.guard';
import { ProfileAuthGuard } from '../../auth/guards/profile-auth.guard';
import { ReferrerNameDto } from './dto/referrer.dto';
import { ReferrersService } from './referrers.service';

type Req_ = { user: { profileId: string } };

/**
 * « Liens de cooptation »: employees who share the offers with their own
 * link. Recruteurs and Administrateurs manage them (team-access.ts).
 */
@ApiTags('Business')
@ApiBearerAuth()
@Controller('business/me/referrers')
@UseGuards(ProfileAuthGuard, BusinessProfileGuard)
export class ReferrersController {
  constructor(private readonly referrers: ReferrersService) {}

  @Get()
  @ApiOperation({
    summary: 'The people who share the offers with their own link',
    description:
      'Each with the `source` their links carry, and the candidates they brought and those retained.',
  })
  list(@Req() req: Req_) {
    return this.referrers.list(req.user.profileId);
  }

  @Post()
  @ApiOperation({ summary: '« Ajouter une personne »: a new personal link' })
  create(@Req() req: Req_, @Body() dto: ReferrerNameDto) {
    return this.referrers.create(req.user.profileId, dto.name);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Rename someone on the list',
    description: 'Returns them as renamed.',
  })
  rename(
    @Req() req: Req_,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReferrerNameDto,
  ) {
    return this.referrers.rename(req.user.profileId, id, dto.name);
  }

  @Delete(':id')
  @ApiOperation({
    summary: '« Retirer »: their links stop naming them',
    description:
      'Returns them with `removedAt` set. The candidates they brought keep their name; the code is never reused.',
  })
  remove(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) {
    return this.referrers.remove(req.user.profileId, id);
  }
}
