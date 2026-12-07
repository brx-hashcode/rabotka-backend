import {
  Body,
  Controller,
  Delete,
  Get,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ProfileAuthGuard } from '../auth/guards/profile-auth.guard';
import type { ProfileAuthenticatedRequest } from '../auth/guards/jwt-auth.guard';
import { ProfileLinkedinUrlDto } from './dto/profile-linkedin.dto';
import { ProfileLinkedinService } from './profile-linkedin.service';

/** The signed-in profile's public LinkedIn link, sent with every application. */
@ApiTags('Profile')
@ApiBearerAuth()
@Controller('profile/me/linkedin')
@UseGuards(ProfileAuthGuard)
export class ProfileLinkedinController {
  constructor(private readonly linkedin: ProfileLinkedinService) {}

  @Get()
  @ApiOperation({ summary: 'Its LinkedIn profile link, if any' })
  get(@Req() req: ProfileAuthenticatedRequest) {
    return this.linkedin.get(req.user.profileId);
  }

  @Put()
  @ApiOperation({
    summary: 'Set its LinkedIn profile link (linkedin.com/in/…)',
  })
  set(
    @Req() req: ProfileAuthenticatedRequest,
    @Body() dto: ProfileLinkedinUrlDto,
  ) {
    return this.linkedin.set(req.user.profileId, dto.url);
  }

  @Delete()
  @ApiOperation({ summary: 'Remove its LinkedIn profile link' })
  remove(@Req() req: ProfileAuthenticatedRequest) {
    return this.linkedin.remove(req.user.profileId);
  }
}
