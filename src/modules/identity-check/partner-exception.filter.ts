import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';

/**
 * Renders the partner API's errors as `{ error, error_description }`, the shape
 * its documentation promises and the OIDC endpoints already use.
 *
 * Without it the global HttpExceptionFilter rebuilt every body as
 * `{ statusCode, message: "Http Exception" }`: a partner could not tell
 * `not_found` from `invalid_phone`, nor `insufficient_balance` from anything.
 *
 * A `partnerError(...)` body passes through as is. Anything else Nest raises
 * on these routes (validation, throttling) gets a code from its status, and
 * its message as the description.
 */
@Catch(HttpException)
export class PartnerExceptionFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const status = exception.getStatus();
    const body = exception.getResponse();

    res.setHeader('Cache-Control', 'no-store');
    res.status(status).json(partnerBody(status, body, exception.message));
  }
}

function partnerBody(
  status: number,
  body: string | object,
  fallback: string,
): { error: string; error_description: string } {
  if (typeof body === 'object' && body !== null) {
    const rec = body as Record<string, unknown>;
    // partnerError(): already in the wire format.
    if (
      typeof rec.error === 'string' &&
      typeof rec.error_description === 'string'
    ) {
      return { error: rec.error, error_description: rec.error_description };
    }
    const message = Array.isArray(rec.message)
      ? rec.message.join('; ')
      : typeof rec.message === 'string'
        ? rec.message
        : fallback;
    return { error: codeFor(status), error_description: message };
  }
  return { error: codeFor(status), error_description: body || fallback };
}

const CODE_BY_STATUS: Record<number, string> = {
  [HttpStatus.BAD_REQUEST]: 'invalid_request',
  [HttpStatus.UNAUTHORIZED]: 'invalid_client',
  [HttpStatus.PAYMENT_REQUIRED]: 'insufficient_balance',
  [HttpStatus.FORBIDDEN]: 'forbidden',
  [HttpStatus.NOT_FOUND]: 'not_found',
  [HttpStatus.CONFLICT]: 'conflict',
  [HttpStatus.TOO_MANY_REQUESTS]: 'rate_limited',
};

function codeFor(status: number): string {
  return (
    CODE_BY_STATUS[status] ??
    (status >= 500 ? 'server_error' : 'invalid_request')
  );
}
