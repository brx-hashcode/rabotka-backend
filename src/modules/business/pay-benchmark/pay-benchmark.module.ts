import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module';
import { PayBenchmarkController } from './pay-benchmark.controller';
import { PayBenchmarkService } from './pay-benchmark.service';

/** « Repères de salaire » (ATS plan, item 2). */
@Module({
  // AuthModule for ProfileAuthGuard's JwtService.
  imports: [AuthModule],
  controllers: [PayBenchmarkController],
  providers: [PayBenchmarkService],
})
export class PayBenchmarkModule {}
