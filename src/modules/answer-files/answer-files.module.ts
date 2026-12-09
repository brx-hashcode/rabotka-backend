import { forwardRef, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import {
  BusinessAnswerFilesController,
  WorkerAnswerFilesController,
} from './answer-files.controller';
import { AnswerFilesService } from './answer-files.service';
import { AnswerTranscriptionScheduler } from './answer-transcription.scheduler';
import { AnswerTranscriptionService } from './answer-transcription.service';

/** Files candidates send as answers to an offer's FILE questions, and recordings to its VOICE ones. */
@Module({
  // AuthModule for ProfileAuthGuard's JwtService.
  imports: [ConfigModule, forwardRef(() => AuthModule)],
  controllers: [WorkerAnswerFilesController, BusinessAnswerFilesController],
  providers: [
    AnswerFilesService,
    AnswerTranscriptionService,
    AnswerTranscriptionScheduler,
  ],
  exports: [AnswerFilesService, AnswerTranscriptionService],
})
export class AnswerFilesModule {}
