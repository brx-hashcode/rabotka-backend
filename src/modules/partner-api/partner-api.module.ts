import { Module } from '@nestjs/common';
import { OAuthModule } from '../oauth/oauth.module';
import { PartnerActivityModule } from '../partner-activity/partner-activity.module';
import { PartnerWalletModule } from '../partner-wallet/partner-wallet.module';
import { PartnerClientAuthGuard } from '../identity-check/guards/partner-client-auth.guard';
import { PartnerAccountController } from './partner-account.controller';
import { PaymentRequestModule } from '../payment-request/payment-request.module';
import { PartnerTopUpService } from './partner-top-up.service';
import { PartnerOtpController } from './partner-otp.controller';
import { PartnerOtpService } from './partner-otp.service';
import { WhatsAppModule } from '../whatsapp/whatsapp.module';
import { PartnerWorkersController } from './partner-workers.controller';
import { PartnerWorkersService } from './partner-workers.service';

/**
 * The partner API under `/partner`: services a "Login with Rabotka" app's
 * backend calls with its client credentials (balance, top-ups, OTP, workers). Identity
 * checks predate it and keep their own module and path (`/identity-checks`).
 */
@Module({
  imports: [
    OAuthModule,
    PartnerActivityModule,
    PartnerWalletModule,
    PaymentRequestModule,
    WhatsAppModule,
  ],
  controllers: [
    PartnerAccountController,
    PartnerOtpController,
    PartnerWorkersController,
  ],
  providers: [
    PartnerClientAuthGuard,
    PartnerTopUpService,
    PartnerOtpService,
    PartnerWorkersService,
  ],
})
export class PartnerApiModule {}
