import { AdminArchiveModule } from '../admin-archive/admin-archive.module';
import { Module, forwardRef } from '@nestjs/common';
import { ProfileController } from './profile.controller';
import { AdminProfileController } from './admin-profile.controller';
import { ProfileService } from './profile.service';
import { ProfileFilesService } from './profile-files.service';
import { FileModule } from '../file/file.module';
import { MailModule } from '../mail/mail.module';
import { AuthModule } from '../auth/auth.module';
import { WhatsAppLoginLinkModule } from '../auth/whatsapp-login-link.module';
import { WhatsAppModule } from '../whatsapp/whatsapp.module';
import { BotPauseModule } from '../bot/services/bot-pause.module';
import { NotificationDispatchModule } from '../notification-dispatch/notification-dispatch.module';
import { WalletModule } from '../wallet/wallet.module';
import { LogModule } from '../log/log.module';
import { ContactedProfilesModule } from '../recommendation/contacted-profiles.module';
import { PrismaModule } from '../../common/services/prisma/prisma.module';
import { PaymentRequestModule } from '../payment-request/payment-request.module';
import { DocumentModule } from '../document/document.module';
import { MatchingModule } from '../matching/matching.module';
import { InterestGraphModule } from '../interest-graph/interest-graph.module';
import { GeocodingModule } from '../../common/services/geocoding/geocoding.module';
import { PortfolioModule } from '../portfolio/portfolio.module';
import { ReferralModule } from '../referral/referral.module';
import { ContactUnlockModule } from '../contact-unlock/contact-unlock.module';
import { WhatsAppDocumentModule } from '../whatsapp/documents/whatsapp-document.module';
import { OnboardingAttemptModule } from '../onboarding-attempt/onboarding-attempt.module';

import { IllustratedAvatarController } from './illustrated-avatar.controller';
@Module({
  imports: [
    AdminArchiveModule,
    PortfolioModule,
    FileModule,
    MailModule,
    AuthModule,
    // For the one-tap login codes on the suspension / KYC-rejection CTAs.
    // AuthModule imports this but does not re-export it, and these
    // notifications go straight to the provider rather than through the
    // outbound queue — so nothing else would fill their button variable.
    WhatsAppLoginLinkModule,
    WhatsAppModule,
    NotificationDispatchModule,
    BotPauseModule,
    WalletModule,
    LogModule,
    PrismaModule,
    ContactedProfilesModule,
    PaymentRequestModule,
    DocumentModule,
    MatchingModule,
    InterestGraphModule,
    GeocodingModule,
    PortfolioModule,
    ReferralModule,
    // Marks the sign-up attempt completed when the account is created.
    OnboardingAttemptModule,
    // For the admin profile "contacts payés" tab. forwardRef: ContactUnlockModule
    // pulls in Bot/Wallet, which reach back to profile.
    forwardRef(() => ContactUnlockModule),
    // For the agreement PDF delivered over WhatsApp on KYC approval.
    WhatsAppDocumentModule,
  ],
  controllers: [
    ProfileController,
    AdminProfileController,
    IllustratedAvatarController,
  ],
  providers: [ProfileService, ProfileFilesService],
  exports: [ProfileService],
})
export class ProfileModule {}
