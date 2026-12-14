import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../../auth/auth.module';
import { BusinessSubscriptionModule } from '../subscription/business-subscription.module';
import { WhatsappNumbersController } from './whatsapp-numbers.controller';
import { WhatsappNumbersService } from './whatsapp-numbers.service';

/**
 * The WhatsApp Business numbers a business connects to import the CVs they
 * receive (Meta coexistence). Webhooks reach it from the Cloud webhook, as an
 * event, for every number that is not Rabotka's own.
 */
@Module({
  // AuthModule for ProfileAuthGuard's JwtService.
  imports: [ConfigModule, AuthModule, BusinessSubscriptionModule],
  controllers: [WhatsappNumbersController],
  providers: [WhatsappNumbersService],
  exports: [WhatsappNumbersService],
})
export class WhatsappCvModule {}
