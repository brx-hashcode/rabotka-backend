import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../../auth/auth.module';
import { MailModule } from '../../mail/mail.module';
import { CvScreeningModule } from '../cv-screening/cv-screening.module';
import { MailboxModule } from '../mailbox/mailbox.module';
import { WhatsappCvModule } from '../whatsapp-cv/whatsapp-cv.module';
import { AnswerFilesModule } from '../../answer-files/answer-files.module';
import { BusinessSubscriptionModule } from '../subscription/business-subscription.module';
import {
  CareersController,
  ExternalApplicationsController,
} from './careers.controller';
import { CareersService } from './careers.service';
import { JobBoardController } from './job-board.controller';
import { CandidateStatusService } from './candidate-status.service';
import { CareersAlertsController } from './careers-alerts.controller';
import {
  CandidateIdentityController,
  CandidateIdentityPublicController,
} from './candidate-identity.controller';
import { CandidateIdentityScheduler } from './candidate-identity.scheduler';
import {
  OfferLetterController,
  OfferLetterPublicController,
} from './offer-letter.controller';
import { OfferLetterScheduler } from './offer-letter.scheduler';
import {
  RabotkaReferencesController,
  ReferencesController,
  ReferencesPublicController,
} from './references.controller';
import { ReferencesScheduler } from './references.scheduler';
import {
  PracticalTestController,
  PracticalTestPublicController,
} from './practical-test.controller';
import { AiSignalsScheduler } from './ai-signals.scheduler';
import { AiSignalsService } from './ai-signals.service';
import { BasicCvScheduler } from './basic-cv.scheduler';
import { BasicCvService } from './basic-cv.service';
import { PracticalTestListener } from './practical-test.listener';
import { PracticalTestScheduler } from './practical-test.scheduler';
import { PracticalTestService } from './practical-test.service';
import { LlmModule } from '../../rag/llm/llm.module';
import { ReferencesService } from './references.service';
import { OfferLetterService } from './offer-letter.service';
import { CandidateIdentityService } from './candidate-identity.service';
import { IdentityCheckModule } from '../../identity-check/identity-check.module';
import { CareersAlertsScheduler } from './careers-alerts.scheduler';
import { CareersAlertsService } from './careers-alerts.service';
import { CareersPageController } from './careers-page.controller';
import { CareersPageService } from './careers-page.service';
import { FileModule } from '../../file/file.module';
import { LogModule } from '../../log/log.module';
import { NotificationDispatchModule } from '../../notification-dispatch/notification-dispatch.module';
import { AdminExternalApplicationsController } from './admin-external-applications.controller';

/** A business's public careers page, and who applied from it. */
import { ReferrersController } from './referrers.controller';
import { ReferrersService } from './referrers.service';

@Module({
  // AuthModule for ProfileAuthGuard's JwtService.
  imports: [
    ConfigModule,
    AuthModule,
    MailModule,
    CvScreeningModule,
    // The CVs a business imports from its mailbox, and from WhatsApp.
    MailboxModule,
    WhatsappCvModule,
    // « Fichier » answers sent with an application.
    AnswerFilesModule,
    BusinessSubscriptionModule,
    // « Vérifier l'identité »: Rabotka's WhatsApp consent, for an outside candidate.
    IdentityCheckModule,
    // « Test pratique » to a Rabotka applicant, on WhatsApp.
    NotificationDispatchModule,
    FileModule,
    LogModule,
    // « Suggérer des questions » for a practical test.
    LlmModule,
  ],
  controllers: [
    CareersController,
    JobBoardController,
    CareersAlertsController,
    CandidateIdentityPublicController,
    OfferLetterPublicController,
    ReferencesPublicController,
    PracticalTestPublicController,
    ExternalApplicationsController,
    CandidateIdentityController,
    OfferLetterController,
    ReferencesController,
    RabotkaReferencesController,
    PracticalTestController,
    ReferrersController,
    CareersPageController,
    AdminExternalApplicationsController,
  ],
  providers: [
    CareersService,
    CareersPageService,
    CandidateStatusService,
    CareersAlertsService,
    CareersAlertsScheduler,
    CandidateIdentityService,
    CandidateIdentityScheduler,
    OfferLetterService,
    OfferLetterScheduler,
    ReferencesService,
    ReferencesScheduler,
    PracticalTestService,
    PracticalTestScheduler,
    PracticalTestListener,
    AiSignalsService,
    AiSignalsScheduler,
    BasicCvService,
    BasicCvScheduler,
    ReferrersService,
  ],
  // For rabotka-admin's view of a business (AdminBusinessService).
  // CareersService for the CV analysis queue (applicant-score).
  exports: [CareersPageService, CareersService],
})
export class CareersModule {}
