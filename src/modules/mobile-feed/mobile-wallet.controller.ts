import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Length,
} from 'class-validator';
import { ProfileAuthGuard } from '../auth/guards/profile-auth.guard';
import { UnblockedProfileGuard } from '../auth/guards/unblocked-profile.guard';
import type { ProfileAuthenticatedRequest } from '../auth/guards/jwt-auth.guard';
import { WalletService } from '../wallet/wallet.service';
import { PaymentRequestService } from '../payment-request/payment-request.service';

export class WalletTopUpDto {
  /** In `currency`; the bounds are checked against GET top-up-options. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  amount!: number;

  /** The profile's own currency (« USD » in the DRC); XAF when absent. */
  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;
}

/**
 * Mobile wallet: read the balance and start a mobile-money top-up. Mirrors the
 * WhatsApp credit-wallet flow — a top-up creates a WALLET_TOP_UP payment request
 * and returns its token, which drives the shared /pay/:token screen. Available to
 * any authenticated profile (workers and employers both have wallets).
 */
@ApiTags('Mobile — Wallet')
@ApiBearerAuth()
@Controller('profile/wallet')
@UseGuards(ProfileAuthGuard)
export class MobileWalletController {
  constructor(
    private readonly wallet: WalletService,
    private readonly paymentRequest: PaymentRequestService,
  ) {}

  @Get('balance')
  @ApiOperation({
    summary: '[Mobile] Current wallet balance',
    description:
      "`balance` is XAF, as the books keep it (`currency`). `local` is the same balance in the profile's country currency, converted by the backend as checkout would: what the apps show.",
  })
  @ApiResponse({ status: 200, description: 'Wallet balance' })
  async balance(@Req() req: ProfileAuthenticatedRequest) {
    const balance = await this.wallet.getProfileWalletBalance(
      req.user.profileId,
    );
    const local = await this.paymentRequest.localPricesForProfile(
      req.user.profileId,
      [balance],
    );
    return {
      balance,
      currency: 'XAF',
      local: {
        currency: local.currency,
        amount: local.prices[0]?.amount ?? balance,
      },
    };
  }

  @Get('top-up-options')
  @ApiOperation({
    summary: '[Mobile] How to top the wallet up, in the profile currency',
    description:
      'The currency the profile tops up and pays in, its bounds and round preset amounts (« 2 $, 5 $, 10 $ » in the DRC). Francs in the CFA zone.',
  })
  @ApiResponse({ status: 200, description: 'Top-up options' })
  topUpOptions(@Req() req: ProfileAuthenticatedRequest) {
    return this.paymentRequest.topUpOptionsForProfile(req.user.profileId);
  }

  @Post('top-up')
  @UseGuards(UnblockedProfileGuard)
  @ApiOperation({
    summary: '[Mobile] Start a mobile-money wallet top-up',
    description:
      "Creates a WALLET_TOP_UP payment request and returns its token for the /pay/:token screen. An amount in the profile's own currency is charged as is and credits its XAF value.",
  })
  @ApiResponse({ status: 200, description: 'Payment token' })
  @ApiResponse({ status: 400, description: 'Amount out of range' })
  async topUp(
    @Req() req: ProfileAuthenticatedRequest,
    @Body() dto: WalletTopUpDto,
  ) {
    const token = await this.paymentRequest.createWalletTopUp(
      req.user.profileId,
      dto.amount,
      dto.currency,
    );
    return { token };
  }
}
