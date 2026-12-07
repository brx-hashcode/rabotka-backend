import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../../auth/auth.module';
import { MailModule } from '../../mail/mail.module';
import { CvScreeningModule } from '../cv-screening/cv-screening.module';
import { MailboxModule } from '../mailbox/mailbox.module';
import { AnswerFilesModule } from '../../answer-files/answer-files.module';
import { BusinessSubscriptionModule } from '../subscription/business-subscription.module';
import {
  CareersController,
  ExternalApplicationsController,
} from './careers.controller';
import { CareersService } from './careers.service';
import { CandidateStatusService } from './candidate-status.service';
import { CareersAlertsController } from './careers-alerts.controller';
import { CareersAlertsScheduler } from './careers-alerts.scheduler';
import { CareersAlertsService } from './careers-alerts.service';
import { CareersPageController } from './careers-page.controller';
import { CareersPageService } from './careers-page.service';
import { FileModule } from '../../file/file.module';
import { LogModule } from '../../log/log.module';
import { AdminExternalApplicationsController } from './admin-external-applications.controller';

/** A business's public careers page, and who applied from it. */
@Module({
  // AuthModule for ProfileAuthGuard's JwtService.
  imports: [
    ConfigModule,
    AuthModule,
    MailModule,
    CvScreeningModule,
    // The CVs a business imports from its mailbox.
    MailboxModule,
    // « Fichier » answers sent with an application.
    AnswerFilesModule,
    BusinessSubscriptionModule,
    FileModule,
    LogModule,
  ],
  controllers: [
    CareersController,
    CareersAlertsController,
    ExternalApplicationsController,
    CareersPageController,
    AdminExternalApplicationsController,
  ],
  providers: [
    CareersService,
    CareersPageService,
    CandidateStatusService,
    CareersAlertsService,
    CareersAlertsScheduler,
  ],
  // For rabotka-admin's view of a business (AdminBusinessService).
  // CareersService for the CV analysis queue (applicant-score).
  exports: [CareersPageService, CareersService],
})
export class CareersModule {}
