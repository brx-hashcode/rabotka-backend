import { Module } from '@nestjs/common';
import { ApplicationModule } from '../../application/application.module';
import { AuthModule } from '../../auth/auth.module';
import { CareersModule } from '../careers/careers.module';
import { BusinessMessagesModule } from '../messages/business-messages.module';
import { AutomationsController } from './automations.controller';
import { AutomationsScheduler } from './automations.scheduler';
import { AutomationsService } from './automations.service';

/** « Refus automatique », « Message de présélection », « Rappel hebdomadaire ». */
@Module({
  // AuthModule for ProfileAuthGuard's JwtService.
  imports: [
    AuthModule,
    ApplicationModule,
    CareersModule,
    BusinessMessagesModule,
  ],
  controllers: [AutomationsController],
  providers: [AutomationsService, AutomationsScheduler],
})
export class AutomationsModule {}
