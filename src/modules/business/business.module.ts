import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ProfileModule } from '../profile/profile.module';
import { BusinessCatalogController } from './business-catalog.controller';
import { BusinessController } from './business.controller';
import { PaymentRequestModule } from '../payment-request/payment-request.module';
import { LogModule } from '../log/log.module';
import { MailModule } from '../mail/mail.module';
import { BusinessSubscriptionModule } from './subscription/business-subscription.module';
import { BusinessCheckoutService } from './subscription/business-checkout.service';
import { BusinessStatsService } from './business-stats.service';
import { BusinessContactsService } from './business-contacts.service';
import { BusinessTalentService } from './business-talent.service';
import { PoolCandidatesService } from './pool-candidates.service';
import { AdminBusinessSubscriptionController } from './subscription/admin-business-subscription.controller';
import { CvScreeningModule } from './cv-screening/cv-screening.module';
import { InterviewModule } from './interview/interview.module';
import { OfferWriterModule } from './offer-writer/offer-writer.module';
import { AutomationsModule } from './automations/automations.module';
import { PayBenchmarkModule } from './pay-benchmark/pay-benchmark.module';
import { RefusalsModule } from './refusals/refusals.module';
import { ShortlistModule } from './shortlist/shortlist.module';
import { BusinessMessagesModule } from './messages/business-messages.module';
import { ApplicantScoreModule } from './applicant-score/applicant-score.module';
import { BusinessContractModule } from './contract/business-contract.module';
import { BusinessReportController } from './report/business-report.controller';
import { BusinessReportService } from './report/business-report.service';
import { CareersModule } from './careers/careers.module';
import { ImportsModule } from './imports/imports.module';
import { TeamModule } from './team/team.module';
import { HrExportsModule } from './hr-exports/hr-exports.module';
import { LinkedinModule } from './linkedin/linkedin.module';
import { MailboxModule } from './mailbox/mailbox.module';
import { WhatsappCvModule } from './whatsapp-cv/whatsapp-cv.module';
import { AdminBusinessController } from './admin/admin-business.controller';
import { AdminBusinessService } from './admin/admin-business.service';
import { CandidateNotesModule } from './candidate-notes/candidate-notes.module';
import { CandidateSearchModule } from './candidate-search/candidate-search.module';
import { OfferApprovalModule } from './offer-approval/offer-approval.module';
import { InterviewPracticeModule } from './interview-practice/interview-practice.module';

/** Business accounts: the public catalog and the dashboard's own routes. */
import { DemoRequestModule } from './demo-request/demo-request.module';
@Module({
  // AuthModule for ProfileAuthGuard's JwtService.
  imports: [
    AuthModule,
    // « Mes profils » search in plain words (PoolCandidatesService).
    CandidateSearchModule,
    // Offer approval and the « responsable du recrutement » (item 13).
    OfferApprovalModule,
    InterviewPracticeModule,
    ProfileModule,
    PaymentRequestModule,
    LogModule,
    MailModule,
    BusinessSubscriptionModule,
    CvScreeningModule,
    InterviewModule,
    OfferWriterModule,
    RefusalsModule,
    AutomationsModule,
    PayBenchmarkModule,
    ShortlistModule,
    BusinessMessagesModule,
    ApplicantScoreModule,
    BusinessContractModule,
    CareersModule,
    ImportsModule,
    TeamModule,
    CandidateNotesModule,
    MailboxModule,
    WhatsappCvModule,
    LinkedinModule,
    HrExportsModule,
    DemoRequestModule,
  ],
  controllers: [
    BusinessCatalogController,
    BusinessController,
    AdminBusinessSubscriptionController,
    AdminBusinessController,
    BusinessReportController,
  ],
  providers: [
    BusinessCheckoutService,
    BusinessStatsService,
    BusinessContactsService,
    BusinessTalentService,
    PoolCandidatesService,
    BusinessReportService,
    AdminBusinessService,
  ],
})
export class BusinessModule {}
