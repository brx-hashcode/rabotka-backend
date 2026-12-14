import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ProfileAuthGuard } from '../../auth/guards/profile-auth.guard';
import { BusinessProfileGuard } from '../../auth/guards/business-profile.guard';
import { KycVerifiedGuard } from '../../auth/guards/kyc-verified.guard';
import type { ProfileAuthenticatedRequest } from '../../auth/guards/jwt-auth.guard';
import { OpenToBlockedBusiness } from '../../auth/decorators/open-to-blocked-business.decorator';
import { callerOf } from '../mailbox/mailbox.service';
import {
  ConnectWhatsappNumberDto,
  ShareWhatsappNumberDto,
  WhatsappFilesQueryDto,
} from './dto/whatsapp-numbers.dto';
import { WhatsappNumbersService } from './whatsapp-numbers.service';

/**
 * The WhatsApp Business numbers a business connected (Meta coexistence) to
 * pick the CVs they receive, for « Analyse de CV » and an offer's import.
 */
@ApiTags('Business')
@ApiBearerAuth()
@Controller('business/me/whatsapp-numbers')
@UseGuards(ProfileAuthGuard, BusinessProfileGuard)
export class WhatsappNumbersController {
  constructor(private readonly numbers: WhatsappNumbersService) {}

  @Get()
  @ApiOperation({
    summary:
      'Its connected WhatsApp numbers, and what Embedded Signup needs to connect one',
  })
  list(@Req() req: ProfileAuthenticatedRequest) {
    return this.numbers.list(callerOf(req.user));
  }

  @Post()
  // Reaches candidates or uses the plan: only once the organisation is approved.
  @UseGuards(KycVerifiedGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Connect the number chosen in Embedded Signup (its code exchanged)',
  })
  connect(
    @Req() req: ProfileAuthenticatedRequest,
    @Body() body: ConnectWhatsappNumberDto,
  ) {
    return this.numbers.connect(callerOf(req.user), body);
  }

  @Patch(':id')
  @ApiOperation({
    summary:
      'Share a number’s CVs with the team, or keep them private (by whoever connected it)',
  })
  share(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ShareWhatsappNumberDto,
  ) {
    return this.numbers.share(callerOf(req.user), id, body.shared);
  }

  @Get(':id/files')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'The CVs (PDF, Word, photos) the number received, newest first',
  })
  files(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: WhatsappFilesQueryDto,
  ) {
    return this.numbers.files(callerOf(req.user), id, query.page);
  }

  @Get(':id/files/:fileId')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'One file, shown before it is ticked' })
  async preview(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.numbers.preview(callerOf(req.user), id, fileId);
    const ascii = file.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
    res.setHeader('Content-Type', file.type);
    res.setHeader('Content-Length', String(file.buffer.length));
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    // Someone else's file: rendered as what its bytes are, and nothing more.
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    res.send(file.buffer);
  }

  @Delete(':id')
  @OpenToBlockedBusiness()
  @ApiOperation({
    summary:
      'Disconnect a number (its token and the files listed are forgotten)',
  })
  disconnect(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.numbers.disconnect(callerOf(req.user), id);
  }
}
