import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../auth/decorators/public.decorator';
import { BusinessProfileGuard } from '../../auth/guards/business-profile.guard';
import { ProfileAuthGuard } from '../../auth/guards/profile-auth.guard';
import {
  SaveOfferTestDto,
  SendTestDto,
  SuggestTestDto,
  TestAnswersDto,
} from './dto/practical-test.dto';
import { PracticalTestService } from './practical-test.service';

type Req_ = { user: { profileId: string } };

/** « Test pratique »: the offer's test, and sending it to a candidate. */
@ApiTags('Business')
@ApiBearerAuth()
@Controller('business/me')
@UseGuards(ProfileAuthGuard, BusinessProfileGuard)
export class PracticalTestController {
  constructor(private readonly tests: PracticalTestService) {}

  @Get('offers/:offerId/test')
  @ApiOperation({
    summary: 'The offer’s test, and the other offers’ tests to copy from',
  })
  get(@Req() req: Req_, @Param('offerId', ParseUUIDPipe) offerId: string) {
    return this.tests.offerTest(req.user.profileId, offerId);
  }

  @Put('offers/:offerId/test')
  @ApiOperation({
    summary: 'Saves the offer’s test',
    description:
      'Up to 20 questions with their right answers and points, and an optional time limit. A test already sent keeps the questions it was sent with.',
  })
  save(
    @Req() req: Req_,
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @Body() dto: SaveOfferTestDto,
  ) {
    return this.tests.saveOfferTest(req.user.profileId, offerId, dto);
  }

  @Delete('offers/:offerId/test')
  @ApiOperation({ summary: 'Removes the offer’s test (those sent stay)' })
  remove(@Req() req: Req_, @Param('offerId', ParseUUIDPipe) offerId: string) {
    return this.tests.deleteOfferTest(req.user.profileId, offerId);
  }

  @Post('offers/:offerId/test/suggest')
  @HttpCode(200)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @ApiOperation({
    summary: '« Suggérer des questions »: the AI’s questions, not saved',
  })
  suggest(
    @Req() req: Req_,
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @Body() dto: SuggestTestDto,
  ) {
    return this.tests.suggest(req.user.profileId, offerId, dto.avoid ?? [], {
      instructions: dto.instructions,
      count: dto.count,
    });
  }

  @Get('applications/:id/test')
  @ApiOperation({ summary: 'A Rabotka applicant’s test' })
  forRabotkaApplication(
    @Req() req: Req_,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.tests.forBusiness(req.user.profileId, id, 'rabotka');
  }

  @Post('applications/:id/test')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: '« Envoyer le test » to a Rabotka applicant',
    description:
      'As for a careers-page candidate; the applicant is told in the app and on WhatsApp.',
  })
  sendToRabotka(
    @Req() req: Req_,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendTestDto,
  ) {
    return this.tests.send(
      req.user.profileId,
      id,
      dto.questions
        ? { questions: dto.questions, timeLimitMinutes: dto.timeLimitMinutes }
        : undefined,
      'rabotka',
    );
  }

  @Get('external-applications/:id/test')
  @ApiOperation({
    summary: 'A candidate’s test: sent, taken, their answers once handed in',
  })
  forApplication(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) {
    return this.tests.forBusiness(req.user.profileId, id);
  }

  @Post('external-applications/:id/test')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: '« Envoyer le test » to a careers-page candidate',
    description:
      'One of the plan’s tests for the period, given back if never started. The candidate is told by e-mail. With questions: they are saved as the offer’s test first.',
  })
  send(
    @Req() req: Req_,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendTestDto,
  ) {
    return this.tests.send(
      req.user.profileId,
      id,
      dto.questions
        ? { questions: dto.questions, timeLimitMinutes: dto.timeLimitMinutes }
        : undefined,
    );
  }
}

/** The candidate takes the test from their status page. No account. */
@ApiTags('Public')
@Controller('public')
export class PracticalTestPublicController {
  constructor(private readonly tests: PracticalTestService) {}

  @Public()
  @Get('careers/status/:token/test')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'The test page: the questions only once started, never their answers',
  })
  get(@Param('token') token: string) {
    return this.tests.take(token);
  }

  @Public()
  @Post('careers/status/:token/test/start')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: '« Commencer »: the time starts' })
  start(@Param('token') token: string) {
    return this.tests.start(token);
  }

  @Public()
  @Put('careers/status/:token/test/answers')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @ApiOperation({ summary: 'Saves the answers so far' })
  save(@Param('token') token: string, @Body() dto: TestAnswersDto) {
    return this.tests.save(token, dto.answers);
  }

  @Public()
  @Post('careers/status/:token/test/submit')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: '« Terminer le test »: graded at once' })
  submit(@Param('token') token: string, @Body() dto: TestAnswersDto) {
    return this.tests.submit(token, dto.answers);
  }

  @Public()
  @Post('careers/status/:token/test/left')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'The candidate left the page: answers kept, and the second time ends the test',
  })
  left(@Param('token') token: string, @Body() dto: TestAnswersDto) {
    return this.tests.left(token, dto.answers);
  }
}
