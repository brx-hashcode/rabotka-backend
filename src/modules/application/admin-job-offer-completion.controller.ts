import {
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { ApplicationService } from './application.service';
import { AdminAuthGuard } from '../auth/guards/admin-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { LogService } from '../log/log.service';
import { extractRequestMeta } from '../../common/utils/request-meta.util';
import type { AdminAuthenticatedRequest } from '../auth/guards/jwt-auth.guard';

/**
 * Lives beside ApplicationService rather than in AdminJobOfferController:
 * completing an offer settles its applications, and the job-offer module
 * cannot import the application module without a cycle.
 */
@ApiTags('Admin – Job Offers')
@Controller('admin/job-offers')
@UseGuards(AdminAuthGuard, RolesGuard)
@ApiBearerAuth()
@ApiCookieAuth()
export class AdminJobOfferCompletionController {
  constructor(
    private readonly applicationService: ApplicationService,
    private readonly logService: LogService,
  ) {}

  @Post(':id/complete')
  @Roles(UserRole.MANAGER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Mark a job offer as completed (admin only)',
    description:
      "Ends the hired workers' missions, opens rating on both sides and turns down whoever is still waiting.",
  })
  @ApiResponse({ status: 200, description: 'Offer completed' })
  @ApiResponse({ status: 400, description: 'Nothing to complete' })
  @ApiResponse({ status: 404, description: 'Job offer not found' })
  async complete(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AdminAuthenticatedRequest,
  ): Promise<{ ok: true }> {
    await this.applicationService.completeOfferByAdmin(id);
    await this.logService.create({
      action: 'JOB_OFFER_COMPLETED',
      entityType: 'JobOffer',
      entityId: id,
      userId: req.user?.userId,
      ...extractRequestMeta(req),
    });
    return { ok: true };
  }
}
