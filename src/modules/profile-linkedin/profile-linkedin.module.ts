import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ProfileLinkedinController } from './profile-linkedin.controller';
import { ProfileLinkedinService } from './profile-linkedin.service';

/** A worker's public LinkedIn link, sent with every application. */
@Module({
  // AuthModule for ProfileAuthGuard.
  imports: [AuthModule],
  controllers: [ProfileLinkedinController],
  providers: [ProfileLinkedinService],
})
export class ProfileLinkedinModule {}
