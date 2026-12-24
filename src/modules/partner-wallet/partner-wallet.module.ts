import { Module } from '@nestjs/common';
import { PartnerWalletService } from './partner-wallet.service';

/**
 * Partner apps' prepaid wallets. A leaf: Prisma and SystemConfig are global,
 * so OAuthModule and the partner APIs can import it without a cycle.
 */
@Module({
  providers: [PartnerWalletService],
  exports: [PartnerWalletService],
})
export class PartnerWalletModule {}
