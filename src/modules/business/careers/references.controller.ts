import {
  Body,
  Controller,
  Get,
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
import { ProfileAuthGuard } from '../../auth/guards/profile-auth.guard';
import { CandidateStatusService } from './candidate-status.service';
import {
  AddReferencesDto,
  AskReferencesDto,
  ReferenceAnswerDto,
} from './dto/references.dto';
import { ReferencesService } from './references.service';

/** « Demander des références » to an outside candidate, from the business. */
@ApiTags('Business')
@ApiBearerAuth()
@Controller('business/me/external-applications')
@UseGuards(ProfileAuthGuard, BusinessProfileGuard)
export class ReferencesController {
  constructor(private readonly references: ReferencesService) {}

  @Get(':id/references')
  @ApiOperation({
    summary:
      'The references asked, named and answered, and why none can be asked',
  })
  get(
    @Req() req: { user: { profileId: string } },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.references.forBusiness(req.user.profileId, id);
  }

  @Post(':id/references')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: '« Demander des références » (1 to 3)',
    description:
      'Asking again changes how many, never below those already named. The candidate is told by e-mail. Answers the card as it now is.',
  })
  ask(
    @Req() req: { user: { profileId: string } },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AskReferencesDto,
  ) {
    return this.references.ask(
      req.user.profileId,
      id,
      dto.count,
      dto.questions,
    );
  }
}

/** The same for a Rabotka applicant: told in the app and on WhatsApp. */
@ApiTags('Business')
@ApiBearerAuth()
@Controller('business/me/applications')
@UseGuards(ProfileAuthGuard, BusinessProfileGuard)
export class RabotkaReferencesController {
  constructor(private readonly references: ReferencesService) {}

  @Get(':id/references')
  @ApiOperation({ summary: 'A Rabotka applicant’s references' })
  get(
    @Req() req: { user: { profileId: string } },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.references.forBusiness(req.user.profileId, id, 'rabotka');
  }

  @Post(':id/references')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: '« Demander des références » of a Rabotka applicant (1 to 3)',
    description:
      'As for a careers-page candidate; the applicant is told in the app and on WhatsApp.',
  })
  ask(
    @Req() req: { user: { profileId: string } },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AskReferencesDto,
  ) {
    return this.references.ask(
      req.user.profileId,
      id,
      dto.count,
      dto.questions,
      'rabotka',
    );
  }
}

/** The candidate names referees; the referee answers. No account on either side. */
@ApiTags('Public')
@Controller('public')
export class ReferencesPublicController {
  constructor(
    private readonly references: ReferencesService,
    private readonly status: CandidateStatusService,
  ) {}

  @Public()
  @Post('careers/status/:token/references')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @ApiOperation({
    summary: 'The candidate names their referees, from their status page',
    description:
      'Each gets the form by e-mail at once. Never the candidate’s own address, never twice. Answers the status page as it now stands.',
  })
  async add(@Param('token') token: string, @Body() dto: AddReferencesDto) {
    await this.references.add(token, dto.referees);
    return this.status.view(token);
  }

  @Public()
  @Get('applications/:token/references')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'A Rabotka applicant’s referees screen, from their link',
  })
  forWorker(@Param('token') token: string) {
    return this.references.forWorker(token);
  }

  @Public()
  @Post('applications/:token/references')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @ApiOperation({
    summary: 'A Rabotka applicant names their referees, from the app',
    description:
      'Each gets the form by e-mail at once. Answers the screen as it now stands.',
  })
  addForWorker(@Param('token') token: string, @Body() dto: AddReferencesDto) {
    return this.references.addForWorker(token, dto.referees);
  }

  @Public()
  @Get('references/:token')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'A referee’s page: who asks, about whom' })
  get(@Param('token') token: string) {
    return this.references.forReferee(token);
  }

  @Public()
  @Post('references/:token')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @ApiOperation({
    summary: 'The referee’s answers',
    description: 'For the business only, never the candidate.',
  })
  answer(@Param('token') token: string, @Body() dto: ReferenceAnswerDto) {
    return this.references.answer(token, dto);
  }

  @Public()
  @Post('references/:token/decline')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @ApiOperation({
    summary:
      '« Je ne connais pas cette personne » / « Je préfère ne pas répondre »',
  })
  decline(@Param('token') token: string) {
    return this.references.decline(token);
  }
}
