import {
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  ApiBasicAuth,
  ApiOperation,
  ApiPropertyOptional,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { PartnerApiCallKind } from '@prisma/client';
import { Public } from '../auth/decorators/public.decorator';
import { OAuthExceptionFilter } from '../oauth/filters/oauth-exception.filter';
import { WORKERS_SCOPE } from '../oauth/oauth.constants';
import {
  PartnerClientAuthGuard,
  PartnerRateLimit,
  PartnerScope,
  type PartnerRequest,
} from '../identity-check/guards/partner-client-auth.guard';
import { PartnerExceptionFilter } from '../identity-check/partner-exception.filter';
import { PartnerApiCall } from '../partner-activity/partner-api-call.decorator';
import { PartnerRequestLogInterceptor } from '../partner-activity/partner-request-log.interceptor';
import {
  PartnerWorkersService,
  WORKERS_PAGE_SIZE_MAX,
} from './partner-workers.service';

export class ListPartnerWorkersQuery {
  @ApiProperty({ description: 'A category slug from GET /partner/categories' })
  @IsString()
  @MaxLength(80)
  category: string;

  @ApiProperty({ description: 'ISO country code, e.g. CG', example: 'CG' })
  @Matches(/^[A-Za-z]{2}$/, { message: 'country must be a 2-letter ISO code' })
  country: string;

  @ApiPropertyOptional({ example: 'Brazzaville' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  page?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: WORKERS_PAGE_SIZE_MAX,
    default: 20,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(WORKERS_PAGE_SIZE_MAX)
  page_size?: number;
}

/**
 * The worker directory: who works in a trade, anonymously and for free, then
 * one worker's contact, paid once.
 */
@ApiTags('Partner API')
@ApiBasicAuth()
@Controller('partner')
@UseFilters(OAuthExceptionFilter, PartnerExceptionFilter)
@UseGuards(PartnerClientAuthGuard)
@PartnerScope(WORKERS_SCOPE)
@UseInterceptors(PartnerRequestLogInterceptor)
export class PartnerWorkersController {
  constructor(private readonly workers: PartnerWorkersService) {}

  @Public()
  @PartnerRateLimit(60)
  @Get('categories')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({ summary: 'The trades workers can be listed by' })
  categories() {
    return this.workers.categories();
  }

  @Public()
  @PartnerApiCall(PartnerApiCallKind.WORKERS_LIST)
  @PartnerRateLimit(60)
  @Get('workers')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Workers of a trade in a country, anonymous, verified first',
  })
  list(@Req() req: PartnerRequest, @Query() query: ListPartnerWorkersQuery) {
    return this.workers.list(req.partnerApp, query);
  }

  @Public()
  @PartnerApiCall(PartnerApiCallKind.WORKER_VIEW)
  @PartnerRateLimit(120)
  @Get('workers/:id')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: "A worker's profile and portfolio, without a contact (free)",
  })
  detail(@Req() req: PartnerRequest, @Param('id') id: string) {
    return this.workers.detail(req.partnerApp, id.slice(0, 120));
  }

  @Public()
  @PartnerApiCall(PartnerApiCallKind.WORKER_CONTACT)
  @PartnerRateLimit(60)
  @Post('workers/:id/contact')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: "A worker's phone and email: charged the first time, free after",
  })
  contact(@Req() req: PartnerRequest, @Param('id') id: string) {
    return this.workers.contact(req.partnerApp, id.slice(0, 120));
  }
}
