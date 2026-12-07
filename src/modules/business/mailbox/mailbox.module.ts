import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../../auth/auth.module';
import { BusinessSubscriptionModule } from '../subscription/business-subscription.module';
import { MailboxController } from './mailbox.controller';
import { MailboxService } from './mailbox.service';

/** The mailboxes a business picks CVs from (IMAP, read-only). */
@Module({
  // AuthModule for ProfileAuthGuard's JwtService.
  imports: [ConfigModule, AuthModule, BusinessSubscriptionModule],
  controllers: [MailboxController],
  providers: [MailboxService],
  exports: [MailboxService],
})
export class MailboxModule {}
