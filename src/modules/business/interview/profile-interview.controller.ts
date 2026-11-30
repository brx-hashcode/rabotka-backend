import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ProfileAuthGuard } from '../../auth/guards/profile-auth.guard';
import type { ProfileAuthenticatedRequest } from '../../auth/guards/jwt-auth.guard';
import { InterviewAnswerDto } from './dto/interview.dto';
import { InterviewService } from './interview.service';

/**
 * A worker's interviews, in the app: what « Entretien proposé » opens. The
 * same view and the same answers as the e-mailed link, signed in instead of
 * by token — only for the interviews of the worker's own applications.
 */
@ApiTags('Profile — interviews')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('profile/interviews')
@UseGuards(ProfileAuthGuard)
export class ProfileInterviewController {
  constructor(private readonly interviews: InterviewService) {}

  @Get()
  @ApiOperation({ summary: 'The interviews of one of my applications' })
  list(
    @Req() req: ProfileAuthenticatedRequest,
    @Query('applicationId', ParseUUIDPipe) applicationId: string,
  ) {
    return this.interviews.forWorkerApplication(
      applicationId,
      req.user.profileId,
    );
  }

  @Get(':id')
  @ApiOperation({ summary: 'One of my interviews' })
  get(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.interviews.forWorker(id, req.user.profileId);
  }

  @Post(':id/answer')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Confirm (or pick a time), ask for another time, or decline',
  })
  answer(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: InterviewAnswerDto,
  ) {
    return this.interviews.respondAsWorker(
      id,
      req.user.profileId,
      dto.answer,
      dto.note,
      dto.slotId,
    );
  }
}
