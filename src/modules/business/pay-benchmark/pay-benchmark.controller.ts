import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BusinessProfileGuard } from '../../auth/guards/business-profile.guard';
import { ProfileAuthGuard } from '../../auth/guards/profile-auth.guard';
import type { ProfileAuthenticatedRequest } from '../../auth/guards/jwt-auth.guard';
import { PayBenchmarkQueryDto } from './dto/pay-benchmark.dto';
import { PayBenchmarkService } from './pay-benchmark.service';

/** « Repères de salaire », under the pay of the offer being written. */
@ApiTags('Business')
@ApiBearerAuth()
@Controller('business/me/pay-benchmark')
@UseGuards(ProfileAuthGuard, BusinessProfileGuard)
export class PayBenchmarkController {
  constructor(private readonly benchmarks: PayBenchmarkService) {}

  @Get()
  @ApiOperation({
    summary: 'What other offers pay for the same métier, type and period',
    description:
      'The 25th, 50th and 75th percentiles of the pay of offers published on ' +
      'Rabotka in the last 12 months (other employers only), in the city when ' +
      'it has enough of them, else the country. `benchmark` is null for a ' +
      'mission, or below the anonymity thresholds.',
  })
  async get(
    @Req() req: ProfileAuthenticatedRequest,
    @Query() q: PayBenchmarkQueryDto,
  ) {
    return {
      benchmark: await this.benchmarks.forOffer(req.user.profileId, q),
    };
  }
}
