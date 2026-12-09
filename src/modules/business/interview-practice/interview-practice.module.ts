import { forwardRef, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AnswerFilesModule } from '../../answer-files/answer-files.module';
import { AuthModule } from '../../auth/auth.module';
import { MailModule } from '../../mail/mail.module';
import { PaymentRequestModule } from '../../payment-request/payment-request.module';
import { LlmModule } from '../../rag/llm/llm.module';
import { WalletModule } from '../../wallet/wallet.module';
import {
  ProfileInterviewPracticeController,
  PublicInterviewPracticeController,
} from './interview-practice.controller';
import { InterviewPracticeScheduler } from './interview-practice.scheduler';
import { InterviewPracticeService } from './interview-practice.service';
import { PracticeSpeechService } from './practice-speech.service';

/** « S'entraîner à l'entretien »: the candidate practises with the AI before the interview. */
@Module({
  // AuthModule for ProfileAuthGuard's JwtService.
  imports: [
    ConfigModule,
    forwardRef(() => AuthModule),
    AnswerFilesModule,
    LlmModule,
    MailModule,
    PaymentRequestModule,
    WalletModule,
  ],
  controllers: [
    PublicInterviewPracticeController,
    ProfileInterviewPracticeController,
  ],
  providers: [
    InterviewPracticeService,
    InterviewPracticeScheduler,
    PracticeSpeechService,
  ],
})
export class InterviewPracticeModule {}
