import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Req,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiCookieAuth,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { MAX_VOICE_BYTES } from '../../answer-files/audio-files';
import { Public } from '../../auth/decorators/public.decorator';
import type { ProfileAuthenticatedRequest } from '../../auth/guards/jwt-auth.guard';
import { ProfileAuthGuard } from '../../auth/guards/profile-auth.guard';
import { InterviewPracticeService } from './interview-practice.service';

const RECORDING = FileInterceptor('file', {
  limits: { fileSize: MAX_VOICE_BYTES, files: 1 },
});

function audio(buffer: Buffer): StreamableFile {
  return new StreamableFile(buffer, {
    type: 'audio/mpeg',
    disposition: 'inline',
    length: buffer.length,
  });
}

/**
 * « S'entraîner à l'entretien » from the invitation's private link, without
 * an account. The link is the key, as for the invitation itself.
 */
@ApiTags('Public')
@Controller('public/interviews')
export class PublicInterviewPracticeController {
  constructor(private readonly practice: InterviewPracticeService) {}

  @Public()
  @Get(':token/practice')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary: 'The practice: what is left, its price, past sessions',
  })
  async state(@Param('token') token: string) {
    return this.practice.state(await this.practice.byToken(token), {
      kind: 'link',
    });
  }

  @Public()
  @Post(':token/practice')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Start a practice session (or resume the one under way)',
  })
  async start(@Param('token') token: string) {
    return this.practice.start(await this.practice.byToken(token));
  }

  @Public()
  @Post(':token/practice/buy')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'A mobile-money link for one more session, without an account',
  })
  async buy(@Param('token') token: string) {
    return this.practice.buy(await this.practice.byToken(token), {
      kind: 'link',
    });
  }

  @Public()
  @Get(':token/practice/:id')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary: 'One practice session: questions, answers, debrief',
  })
  async view(
    @Param('token') token: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.practice.view(await this.practice.byToken(token), id);
  }

  @Public()
  @Get(':token/practice/:id/debrief/audio')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'The debrief said aloud (MP3); 404: use the browser’s voice',
  })
  async debriefAudio(
    @Param('token') token: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return audio(
      await this.practice.debriefAudio(await this.practice.byToken(token), id),
    );
  }

  @Public()
  @Get(':token/practice/:id/questions/:index/audio')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'A question said aloud (MP3); 404: use the browser’s voice',
  })
  async questionAudio(
    @Param('token') token: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('index', ParseIntPipe) index: number,
  ) {
    return audio(
      await this.practice.questionAudio(
        await this.practice.byToken(token),
        id,
        index,
      ),
    );
  }

  @Public()
  @Get(':token/practice/:id/answers/:index/reaction/audio')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'The reaction to an answer said aloud (MP3); 404: use the browser’s voice',
  })
  async reactionAudio(
    @Param('token') token: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('index', ParseIntPipe) index: number,
  ) {
    return audio(
      await this.practice.reactionAudio(
        await this.practice.byToken(token),
        id,
        index,
      ),
    );
  }

  @Public()
  @Post(':token/practice/:id/answers/:index')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseInterceptors(RECORDING)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Answer a question: multipart `file` (a recording, 2 minutes, 8 MB) and `seconds`',
  })
  async answer(
    @Param('token') token: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('index', ParseIntPipe) index: number,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body('seconds') seconds?: string,
  ) {
    return this.practice.answer(
      await this.practice.byToken(token),
      id,
      index,
      file,
      Number(seconds),
    );
  }
}

/** The same practice for a worker, from their interview in the app. */
@ApiTags('Profile — interviews')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller('profile/interviews')
@UseGuards(ProfileAuthGuard)
export class ProfileInterviewPracticeController {
  constructor(private readonly practice: InterviewPracticeService) {}

  @Get(':id/practice')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({ summary: 'The practice of one of my interviews' })
  async state(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const workerId = req.user.profileId;
    return this.practice.state(await this.practice.byWorker(id, workerId), {
      kind: 'worker',
      workerId,
    });
  }

  @Post(':id/practice')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Start a practice session (or resume the one under way)',
  })
  async start(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.practice.start(
      await this.practice.byWorker(id, req.user.profileId),
    );
  }

  @Post(':id/practice/buy')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'A mobile-money link for one more session' })
  async buy(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const workerId = req.user.profileId;
    return this.practice.buy(await this.practice.byWorker(id, workerId), {
      kind: 'worker',
      workerId,
    });
  }

  @Post(':id/practice/buy-with-wallet')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'One more session, paid from my wallet' })
  async buyWithWallet(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const workerId = req.user.profileId;
    return this.practice.buyWithWallet(
      await this.practice.byWorker(id, workerId),
      workerId,
    );
  }

  @Get(':id/practice/:practiceId')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary: 'One practice session: questions, answers, debrief',
  })
  async view(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('practiceId', ParseUUIDPipe) practiceId: string,
  ) {
    return this.practice.view(
      await this.practice.byWorker(id, req.user.profileId),
      practiceId,
    );
  }

  @Get(':id/practice/:practiceId/debrief/audio')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'The debrief said aloud (MP3); 404: use the device’s voice',
  })
  async debriefAudio(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('practiceId', ParseUUIDPipe) practiceId: string,
  ) {
    return audio(
      await this.practice.debriefAudio(
        await this.practice.byWorker(id, req.user.profileId),
        practiceId,
      ),
    );
  }

  @Get(':id/practice/:practiceId/questions/:index/audio')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'A question said aloud (MP3); 404: use the device’s voice',
  })
  async questionAudio(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('practiceId', ParseUUIDPipe) practiceId: string,
    @Param('index', ParseIntPipe) index: number,
  ) {
    return audio(
      await this.practice.questionAudio(
        await this.practice.byWorker(id, req.user.profileId),
        practiceId,
        index,
      ),
    );
  }

  @Get(':id/practice/:practiceId/answers/:index/reaction/audio')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'The reaction to an answer said aloud (MP3); 404: use the device’s voice',
  })
  async reactionAudio(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('practiceId', ParseUUIDPipe) practiceId: string,
    @Param('index', ParseIntPipe) index: number,
  ) {
    return audio(
      await this.practice.reactionAudio(
        await this.practice.byWorker(id, req.user.profileId),
        practiceId,
        index,
      ),
    );
  }

  @Post(':id/practice/:practiceId/answers/:index')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseInterceptors(RECORDING)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Answer a question: multipart `file` (a recording, 2 minutes, 8 MB) and `seconds`',
  })
  async answer(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('practiceId', ParseUUIDPipe) practiceId: string,
    @Param('index', ParseIntPipe) index: number,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body('seconds') seconds?: string,
  ) {
    return this.practice.answer(
      await this.practice.byWorker(id, req.user.profileId),
      practiceId,
      index,
      file,
      Number(seconds),
    );
  }
}
