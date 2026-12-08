import { Body, Controller, Get, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BusinessProfileGuard } from '../../auth/guards/business-profile.guard';
import { ProfileAuthGuard } from '../../auth/guards/profile-auth.guard';
import { AutomationsService } from './automations.service';
import { AutomationsDto } from './dto/automations.dto';

/** The organisation's automations (Organisation page). */
@ApiTags('Business')
@ApiBearerAuth()
@Controller('business/me/automations')
@UseGuards(ProfileAuthGuard, BusinessProfileGuard)
export class AutomationsController {
  constructor(private readonly automations: AutomationsService) {}

  @Get()
  @ApiOperation({
    summary: '« Message de présélection » and « Rappel hebdomadaire »',
  })
  get(@Req() req: { user: { profileId: string } }) {
    return this.automations.get(req.user.profileId);
  }

  @Put()
  @ApiOperation({
    summary: 'Change them; answers the settings as they now are',
    description:
      'A message with contact details is refused: a Rabotka candidate gets it in the app.',
  })
  set(
    @Req() req: { user: { profileId: string } },
    @Body() dto: AutomationsDto,
  ) {
    return this.automations.set(req.user.profileId, dto);
  }
}
