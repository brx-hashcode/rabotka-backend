import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { PartnerApiCallKind } from '@prisma/client';
import type { Request, Response } from 'express';
import type Redis from 'ioredis';
import {
  REDIS_CONNECTION,
  REDIS_KEY_PREFIX,
} from '../../../common/services/redis/redis.constants';
import { PARTNER_API_CALL } from '../../partner-activity/partner-api-call.decorator';
import { PartnerRequestLogService } from '../../partner-activity/partner-request-log.service';
import {
  OAuthAppService,
  type OAuthAppRow,
} from '../../oauth/services/oauth-app.service';
import { readClientCredentials } from '../../oauth/utils/client-credentials.util';
import { IDENTITY_CHECK_SCOPE } from '../../oauth/oauth.constants';
import { partnerError } from '../partner-error';

export type PartnerRequest = Request & {
  partnerApp: OAuthAppRow;
  partnerCallStartedAt?: number;
};

export const PARTNER_SCOPE = 'partner-scope';

/**
 * The switch (an `allowed_scopes` entry) a partner route requires. `null`:
 * any active app may call it (its own balance, say). A route of a controller
 * using the guard without this decorator requires the identity-check switch,
 * which is what the guard has always required.
 */
export const PartnerScope = (scope: string | null) =>
  SetMetadata(PARTNER_SCOPE, scope);

export const PARTNER_RATE_LIMIT = 'partner-rate-limit';

/**
 * Requests a minute one application may make on this route, whatever the
 * number of servers or addresses it calls from. `@Throttle` counts per IP
 * address, which a partner spreading its calls over several servers (or an
 * attacker holding its secret) would not meet; this counts per app.
 */
export const PartnerRateLimit = (perMinute: number) =>
  SetMetadata(PARTNER_RATE_LIMIT, perMinute);

const RATE_PREFIX = `${REDIS_KEY_PREFIX}partner-rate:`;

/**
 * Authenticates a partner's backend with its client credentials, exactly as
 * `POST /oauth/token` does, and requires the route's switch (`@PartnerScope`,
 * the identity-check one by default).
 *
 * Authentication failures surface as `invalid_client` through the OAuth
 * exception filter on the controller. The switch is checked after, so an app
 * with the switch off learns that it is off only once it has proved who it is.
 */
@Injectable()
export class PartnerClientAuthGuard implements CanActivate {
  constructor(
    private readonly apps: OAuthAppService,
    private readonly reflector: Reflector,
    private readonly log: PartnerRequestLogService,
    @Inject(REDIS_CONNECTION)
    private readonly redis: Pick<Redis, 'incr' | 'expire'>,
  ) {}

  /**
   * Refusals are recorded here: the log interceptor runs after guards, so it
   * never sees a request this guard turns away.
   */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<PartnerRequest>();
    req.partnerCallStartedAt = Date.now();
    // These answers carry contacts, identity verdicts and balances: no proxy
    // or client cache may keep them.
    const res = context.switchToHttp().getResponse<Response | undefined>();
    res?.setHeader?.('Cache-Control', 'no-store');
    res?.setHeader?.('Pragma', 'no-cache');
    const scope = this.reflector.getAllAndOverride<string | null | undefined>(
      PARTNER_SCOPE,
      [context.getHandler(), context.getClass()],
    );
    try {
      await this.authorize(
        req,
        scope === undefined ? IDENTITY_CHECK_SCOPE : scope,
      );
      const perMinute = this.reflector.get<number | undefined>(
        PARTNER_RATE_LIMIT,
        context.getHandler(),
      );
      if (perMinute) {
        await this.enforceAppRate(
          req.partnerApp.id,
          `${context.getClass().name}.${context.getHandler().name}`,
          perMinute,
        );
      }
      return true;
    } catch (error) {
      const kind = this.reflector.get<PartnerApiCallKind | undefined>(
        PARTNER_API_CALL,
        context.getHandler(),
      );
      if (kind) {
        this.log.record({
          kind,
          req,
          startedAt: req.partnerCallStartedAt,
          error,
        });
      }
      throw error;
    }
  }

  private async authorize(
    req: PartnerRequest,
    scope: string | null,
  ): Promise<boolean> {
    // Body credentials (`client_secret_post`) are not accepted here: the body
    // is the check itself, and HTTP Basic is what every partner already uses
    // against the token endpoint.
    const credentials = readClientCredentials(req, {});
    const app = await this.apps.authenticateClient(
      credentials.clientId,
      credentials.clientSecret,
    );

    if (scope === IDENTITY_CHECK_SCOPE && !app.allowed_scopes.includes(scope)) {
      throw partnerError(
        403,
        'identity_check_not_enabled',
        'Identity checks are not enabled for this application. Contact Rabotka to enable them.',
      );
    }
    if (scope && !app.allowed_scopes.includes(scope)) {
      throw partnerError(
        403,
        'service_not_enabled',
        `This service (${scope}) is not enabled for this application. Contact Rabotka to enable it.`,
      );
    }

    req.partnerApp = app;
    return true;
  }

  /** A fixed one-minute window per app and route, counted in Redis. */
  private async enforceAppRate(
    appId: string,
    route: string,
    perMinute: number,
  ): Promise<void> {
    const minute = Math.floor(Date.now() / 60_000);
    const key = `${RATE_PREFIX}${appId}:${route}:${minute}`;
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, 120);
    if (count > perMinute) {
      throw partnerError(
        429,
        'rate_limited',
        `At most ${perMinute} requests a minute per application on this endpoint. Retry after a short wait.`,
      );
    }
  }
}
