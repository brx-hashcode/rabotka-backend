import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../auth/decorators/public.decorator';
import { CareersAlertsService } from './careers-alerts.service';
import { CareersAlertDto } from './dto/careers-alert.dto';

/**
 * « Recevoir les nouvelles offres » on a careers page, for people with no
 * Rabotka account. None of these routes can be taken by CareersController's
 * `:slug` ones: they have another shape or method.
 */
@ApiTags('Public')
@Controller('public/careers')
export class CareersAlertsController {
  constructor(private readonly alerts: CareersAlertsService) {}

  @Public()
  @Get(':slug/alerts')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'What the job alert form offers: the métiers' })
  options(@Param('slug') slug: string) {
    return this.alerts.options(slug);
  }

  @Public()
  @Post(':slug/alerts')
  @HttpCode(200)
  // Each call can send an e-mail: few per visitor.
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @ApiOperation({
    summary: 'Sign up for new offers; a confirmation e-mail is sent',
    description:
      'Double opt-in: nothing is sent before the link in that e-mail is opened. The answer is the same whether or not the address was already signed up.',
  })
  subscribe(@Param('slug') slug: string, @Body() dto: CareersAlertDto) {
    return this.alerts.subscribe(slug, dto);
  }

  @Public()
  @Post('alerts/:token/confirm')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Confirm a job alert, from its e-mail' })
  confirm(@Param('token') token: string) {
    return this.alerts.confirm(token);
  }

  @Public()
  @Post('alerts/:token/stop')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      '« Ne plus recevoir ces e-mails » (also the mail client’s one-click)',
  })
  stop(@Param('token') token: string) {
    return this.alerts.stop(token);
  }
}
