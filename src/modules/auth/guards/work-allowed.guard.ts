import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { SystemConfigService } from '../../system-config/system-config.service';
import { assertCanWork } from '../work-access/work-access';
import { AuthenticatedRequest } from './jwt-auth.guard';

/**
 * Refuses a work action — applying, publishing, accepting, paying to reach a
 * contact — to a profile that may not work yet (`assertCanWork`): a business
 * whose organisation is not approved, or anyone unverified once the admin
 * restores the identity-first rule.
 *
 * KycVerifiedGuard stays on the business-only routes, where an approved
 * organisation is the rule whatever the switch says. Like it, apply per
 * HANDLER after the auth guard; both services it needs are global.
 */
@Injectable()
export class WorkAllowedGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly systemConfig: SystemConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const profileId = request.user?.profileId;
    if (!profileId) {
      throw new ForbiddenException('Accès refusé');
    }
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { verification_status: true, is_business: true },
    });
    if (!profile) {
      throw new ForbiddenException('Profil introuvable');
    }
    await assertCanWork(this.systemConfig, profile);
    return true;
  }
}
