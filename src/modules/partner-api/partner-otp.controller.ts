import {
  Body,
  Controller,
  Header,
  Headers,
  HttpCode,
  Post,
  Req,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import {
  ApiBasicAuth,
  ApiHeader,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { PartnerApiCallKind } from '@prisma/client';
import { Public } from '../auth/decorators/public.decorator';
import { OAuthExceptionFilter } from '../oauth/filters/oauth-exception.filter';
import { OTP_SCOPE } from '../oauth/oauth.constants';
import {
  PartnerClientAuthGuard,
  PartnerRateLimit,
  PartnerScope,
  type PartnerRequest,
} from '../identity-check/guards/partner-client-auth.guard';
import { PartnerExceptionFilter } from '../identity-check/partner-exception.filter';
import { PartnerApiCall } from '../partner-activity/partner-api-call.decorator';
import { PartnerRequestLogInterceptor } from '../partner-activity/partner-request-log.interceptor';
import { PartnerOtpService } from './partner-otp.service';

const IDEMPOTENCY_KEY_MAX = 128;

export class SendPartnerOtpDto {
  @ApiProperty({
    description: 'WhatsApp number with its country code',
    example: '+242061234567',
  })
  @IsString()
  @MaxLength(32)
  phone: string;
}

export class VerifyPartnerOtpDto {
  @ApiProperty({ description: 'The otp_id the send returned' })
  @IsUUID()
  otp_id: string;

  @ApiProperty({ description: 'The code the person typed', example: '123456' })
  @IsString()
  @Matches(/^\s*\d{4,8}\s*$/, { message: 'code must be the digits received' })
  code: string;
}

/**
 * One-time codes for the partner's own users: Rabotka sends them from its
 * WhatsApp number and checks them; the partner never sees the code.
 */
@ApiTags('Partner API')
@ApiBasicAuth()
@Controller('partner')
@UseFilters(OAuthExceptionFilter, PartnerExceptionFilter)
@UseGuards(PartnerClientAuthGuard)
@PartnerScope(OTP_SCOPE)
@UseInterceptors(PartnerRequestLogInterceptor)
export class PartnerOtpController {
  constructor(private readonly otp: PartnerOtpService) {}

  @Public()
  @PartnerApiCall(PartnerApiCallKind.OTP_SEND)
  @Post('otp')
  @HttpCode(202)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'A retry with the same key is not sent or charged again.',
  })
  @ApiOperation({ summary: 'Send a one-time code to a WhatsApp number' })
  send(
    @Req() req: PartnerRequest,
    @Body() dto: SendPartnerOtpDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ) {
    const key =
      idempotencyKey?.trim().slice(0, IDEMPOTENCY_KEY_MAX) || undefined;
    return this.otp.send(req.partnerApp, dto.phone, key);
  }

  @Public()
  @PartnerApiCall(PartnerApiCallKind.OTP_VERIFY)
  @PartnerRateLimit(120)
  @Post('otp/verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Check the code the person typed' })
  verify(@Req() req: PartnerRequest, @Body() dto: VerifyPartnerOtpDto) {
    return this.otp.verify(req.partnerApp, dto.otp_id, dto.code);
  }
}
