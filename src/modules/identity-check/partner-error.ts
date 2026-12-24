import { HttpException } from '@nestjs/common';

export type PartnerErrorCode =
  | 'identity_check_not_enabled'
  | 'invalid_phone'
  | 'not_found'
  | 'not_pending'
  | 'rate_limited'
  | 'idempotency_conflict'
  /** The app's prepaid wallet cannot pay for the call (HTTP 402). */
  | 'insufficient_balance'
  /** The service is not switched on for this app (HTTP 403). */
  | 'service_not_enabled'
  /** WhatsApp refused a partner OTP; the charge is refunded (HTTP 503). */
  | 'otp_send_failed'
  /** A worker-list category slug Rabotka does not have (HTTP 400). */
  | 'invalid_category';

/**
 * An error in the same `{ error, error_description }` shape the OIDC endpoints
 * return, so a partner's client handles one format for everything Rabotka
 * sends back.
 */
export function partnerError(
  status: number,
  code: PartnerErrorCode,
  description: string,
): HttpException {
  return new HttpException(
    { error: code, error_description: description },
    status,
  );
}
