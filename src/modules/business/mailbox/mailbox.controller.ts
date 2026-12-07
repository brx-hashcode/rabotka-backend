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
import {
  ConnectMailboxDto,
  MailboxMailsQueryDto,
  ShareMailboxDto,
} from './dto/mailbox.dto';
import { callerOf, MailboxService } from './mailbox.service';
import { OpenToBlockedBusiness } from '../../auth/decorators/open-to-blocked-business.decorator';

/** The mailboxes a business picks CVs from, for « Analyse de CV ». */
@ApiTags('Business')
@ApiBearerAuth()
@Controller('business/me/mailboxes')
@UseGuards(ProfileAuthGuard, BusinessProfileGuard)
export class MailboxController {
  constructor(private readonly mailboxes: MailboxService) {}

  @Get()
  @ApiOperation({
    summary: 'Its connected mailboxes, and which can be connected',
  })
  list(@Req() req: ProfileAuthenticatedRequest) {
    return this.mailboxes.list(callerOf(req.user));
  }

  @Post()
  // Reaches candidates or uses the plan: only once the organisation is approved.
  @UseGuards(KycVerifiedGuard)
  // Each try logs in to a mail server: few, so it cannot test passwords.
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Connect a mailbox by its address and (application) password',
  })
  connect(
    @Req() req: ProfileAuthenticatedRequest,
    @Body() body: ConnectMailboxDto,
  ) {
    return this.mailboxes.connect(callerOf(req.user), body);
  }

  @Patch(':id')
  @ApiOperation({
    summary:
      'Share a mailbox with the team, or keep it private (by whoever connected it)',
  })
  share(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ShareMailboxDto,
  ) {
    return this.mailboxes.share(callerOf(req.user), id, body.shared);
  }

  @Get(':id/mails')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Recent mails with a CV attached (read on demand)' })
  mails(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: MailboxMailsQueryDto,
  ) {
    return this.mailboxes.mails(callerOf(req.user), id, query.q, query.page);
  }

  @Get(':id/mails/:messageId/attachments/:attachmentId')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'One attachment, shown before it is ticked (PDF, Word or photo)',
  })
  async preview(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId') messageId: string,
    @Param('attachmentId') attachmentId: string,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.mailboxes.preview(
      callerOf(req.user),
      id,
      messageId.slice(0, 500),
      attachmentId.slice(0, 500),
    );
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
  @ApiOperation({ summary: 'Disconnect a mailbox (its password is forgotten)' })
  disconnect(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.mailboxes.disconnect(callerOf(req.user), id);
  }
}
