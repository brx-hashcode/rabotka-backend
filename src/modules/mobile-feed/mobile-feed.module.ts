import { PortfolioModule } from '../portfolio/portfolio.module';
import { BusinessSubscriptionModule } from '../business/subscription/business-subscription.module';
import { Module } from '@nestjs/common';
import { ContactedProfilesModule } from '../recommendation/contacted-profiles.module';
import { PrismaModule } from '../../common/services/prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { JobOfferModule } from '../job-offer/job-offer.module';
import { ApplicationModule } from '../application/application.module';
import { MatchingModule } from '../matching/matching.module';
import { ContactUnlockModule } from '../contact-unlock/contact-unlock.module';
import { SystemConfigModule } from '../system-config/system-config.module';
import { WalletModule } from '../wallet/wallet.module';
import { PaymentRequestModule } from '../payment-request/payment-request.module';
import { RecommendationModule } from '../recommendation/recommendation.module';
import { RecommendationEngineModule } from '../recommendation-engine/recommendation-engine.module';
import { MobileFeedController } from './mobile-feed.controller';
import { MobileApplicationController } from './mobile-application.controller';
import { MobileRecommendationController } from './mobile-recommendation.controller';
import { MobileWorkerMissionController } from './mobile-worker-mission.controller';
import { MobileWalletController } from './mobile-wallet.controller';
import { MobileSavedJobController } from './mobile-saved-job.controller';
import { MobilePenaltyController } from './mobile-penalty.controller';
import { ProfileNotificationModule } from '../profile-notification/profile-notification.module';
import { WorkerSearchModule } from '../worker-search/worker-search.module';

@Module({
  imports: [
    WorkerSearchModule,
    PrismaModule,
    // The preselection is a business plan feature.
    BusinessSubscriptionModule,
    PortfolioModule,
    ContactedProfilesModule,
    AuthModule,
    JobOfferModule,
    ApplicationModule,
    MatchingModule,
    ContactUnlockModule,
    SystemConfigModule,
    WalletModule,
    PaymentRequestModule,
    RecommendationModule,
    RecommendationEngineModule,
    ProfileNotificationModule,
  ],
  controllers: [
    MobileFeedController,
    MobileApplicationController,
    MobileRecommendationController,
    MobileWorkerMissionController,
    MobileWalletController,
    MobileSavedJobController,
    MobilePenaltyController,
  ],
})
export class MobileFeedModule {}
