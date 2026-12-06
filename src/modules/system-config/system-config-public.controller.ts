import { welcomeCreditFor } from './welcome-credits';
import { Public } from '../auth/decorators/public.decorator';
import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { SystemConfigService } from './system-config.service';

@ApiTags('Public – System Config')
@Controller('public/config')
export class SystemConfigPublicController {
  constructor(private readonly systemConfigService: SystemConfigService) {}

  @Public()
  @Get('contact')
  @ApiOperation({
    summary: 'Public contact information and social links',
    description:
      'E-mail, phone, address, and `socials`: the networks set in Settings → Contact, http(s) links only.',
  })
  @ApiResponse({ status: 200, description: 'Contact info and socials' })
  getContact() {
    return this.systemConfigService.getPublicContact();
  }

  @Public()
  @Get('application-terms')
  @ApiOperation({
    summary: 'Terms a worker commits to when applying',
    description:
      'Feeds the confirmation sheet shown before applying, so the penalty and ' +
      'threshold the worker sees always match the ones the server enforces.',
  })
  @ApiResponse({
    status: 200,
    description: 'Late-cancellation penalty and threshold',
    schema: {
      type: 'object',
      properties: {
        lateCancellationPenaltyFcfa: { type: 'number' },
        cancellationThresholdHours: { type: 'number' },
      },
    },
  })
  async getApplicationTerms() {
    const fees = await this.systemConfigService.getFees();
    return {
      lateCancellationPenaltyFcfa: fees.lateCancellationPenaltyFcfa,
      cancellationThresholdHours: fees.cancellationThresholdHours,
    };
  }

  @Public()
  @Get('welcome-credits')
  @ApiOperation({
    summary: 'Get the welcome credit for a profile type in a country',
    description:
      "In XAF, as the books keep it (the apps show it in the country's currency). 0 for a country that is not configured, or when no country is given: there is no default credit.",
  })
  @ApiQuery({
    name: 'profileType',
    enum: ['WORKER', 'EMPLOYER'],
    required: true,
  })
  @ApiQuery({
    name: 'country',
    description: 'ISO 3166-1 alpha-2',
    required: false,
    example: 'CG',
  })
  @ApiResponse({
    status: 200,
    description: 'Welcome credit amount in XAF',
    schema: {
      type: 'object',
      properties: {
        creditFcfa: { type: 'number' },
        country: { type: 'string', nullable: true },
        configured: { type: 'boolean' },
      },
    },
  })
  async getWelcomeCredits(
    @Query('profileType') profileType: 'WORKER' | 'EMPLOYER',
    @Query('country') country?: string,
  ) {
    const table = await this.systemConfigService.getWelcomeCredits();
    const code = country?.trim().toUpperCase() || null;
    const credit = welcomeCreditFor(
      table,
      code,
      profileType === 'EMPLOYER' ? 'employer' : 'worker',
    );
    return {
      creditFcfa: credit ?? 0,
      country: code,
      configured: credit !== null,
    };
  }
}
