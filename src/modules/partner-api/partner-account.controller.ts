import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Max,
  Min,
} from 'class-validator';
import {
  ApiBasicAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { OAuthExceptionFilter } from '../oauth/filters/oauth-exception.filter';
import {
  PartnerClientAuthGuard,
  PartnerRateLimit,
  PartnerScope,
  type PartnerRequest,
} from '../identity-check/guards/partner-client-auth.guard';
import { PartnerWalletService } from '../partner-wallet/partner-wallet.service';
import { PartnerExceptionFilter } from '../identity-check/partner-exception.filter';
import {
  PARTNER_TOP_UP_MAX,
  PARTNER_TOP_UP_MIN,
  PartnerTopUpService,
} from './partner-top-up.service';

export class CreatePartnerTopUpDto {
  @ApiProperty({
    description: 'FCFA to add to the balance, whole',
    minimum: PARTNER_TOP_UP_MIN,
    maximum: PARTNER_TOP_UP_MAX,
  })
  @IsInt()
  @Min(PARTNER_TOP_UP_MIN)
  @Max(PARTNER_TOP_UP_MAX)
  amount: number;

  @ApiProperty({
    required: false,
    description:
      'Where the pay page sends the payer back once done: https, or http on localhost',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  return_url?: string;
}

/**
 * What a partner's backend can read about its own account. Any active app may
 * call it, whatever services it has switched on.
 */
@ApiTags('Partner API')
@ApiBasicAuth()
@Controller('partner')
// OAuthError (credentials) and HttpException (everything else), both as
// `{ error, error_description }`.
@UseFilters(OAuthExceptionFilter, PartnerExceptionFilter)
@UseGuards(PartnerClientAuthGuard)
@PartnerScope(null)
export class PartnerAccountController {
  constructor(
    private readonly wallet: PartnerWalletService,
    private readonly topUps: PartnerTopUpService,
  ) {}

  @Public()
  @PartnerRateLimit(60)
  @Get('balance')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: "The app's prepaid balance and its price per service, in FCFA",
  })
  balance(@Req() req: PartnerRequest) {
    return this.wallet.partnerView(req.partnerApp);
  }

  /**
   * A payment link for `amount` FCFA. Whoever opens it pays by mobile money
   * on Rabotka's pay page; the balance is credited as soon as the payment
   * settles. An unpaid link costs nothing.
   */
  @Public()
  @PartnerRateLimit(10)
  @Post('top-ups')
  @HttpCode(201)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Get a mobile-money payment link to top the balance up',
  })
  createTopUp(@Req() req: PartnerRequest, @Body() dto: CreatePartnerTopUpDto) {
    return this.topUps.create(req.partnerApp, dto.amount, dto.return_url);
  }

  @Public()
  @PartnerRateLimit(60)
  @Get('top-ups/:id')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Where a top-up stands: pending, paid or failed' })
  topUp(
    @Req() req: PartnerRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.topUps.get(req.partnerApp, id);
  }
}
