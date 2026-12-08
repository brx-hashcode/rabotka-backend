import { forwardRef, Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module';
import { JobOfferModule } from '../../job-offer/job-offer.module';
import { MailModule } from '../../mail/mail.module';
import { OfferApprovalController } from './offer-approval.controller';
import { OfferApprovalService } from './offer-approval.service';

/** Offer approval and the « responsable du recrutement » (ATS plan, item 13). */
@Module({
  // AuthModule for ProfileAuthGuard's JwtService.
  imports: [forwardRef(() => AuthModule), JobOfferModule, MailModule],
  controllers: [OfferApprovalController],
  providers: [OfferApprovalService],
})
export class OfferApprovalModule {}
