import type { ErrorDetail } from './error-response.js';

/**
 * Transport-independent errors raised by application services. Messages are
 * authored by us and safe to return; the exception filter maps kind -> HTTP.
 */
export type ApplicationErrorKind =
  | 'bad_request'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'method_not_allowed'
  | 'conflict'
  | 'invalid'
  | 'too_many_requests'
  | 'bad_gateway'
  | 'service_unavailable'
  | 'gateway_timeout'
  /** Upstream 5xx: `status` carries the upstream code; body is still generic. */
  | 'upstream_error';

export class ApplicationError extends Error {
  constructor(
    readonly kind: ApplicationErrorKind,
    message: string,
    readonly details?: readonly ErrorDetail[],
    /** Extra response headers (Allow, Retry-After, WWW-Authenticate). */
    readonly headers?: Readonly<Record<string, string>>,
    /** Overrides the kind's default status (used by upstream_error). */
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ApplicationError';
  }
}

export const notFound = (what: string): ApplicationError =>
  new ApplicationError('not_found', `${what} not found`);
export const conflict = (message: string): ApplicationError =>
  new ApplicationError('conflict', message);
export const invalid = (message: string, details?: readonly ErrorDetail[]): ApplicationError =>
  new ApplicationError('invalid', message, details);
export const badRequest = (message: string, details?: readonly ErrorDetail[]): ApplicationError =>
  new ApplicationError('bad_request', message, details);
export const unauthorized = (): ApplicationError =>
  new ApplicationError('unauthorized', 'Authentication required', undefined, {
    'www-authenticate': 'Bearer',
  });
/** RFC 6750 §3.1: token is valid but lacks a required scope. */
export const insufficientScope = (): ApplicationError =>
  new ApplicationError('forbidden', 'Insufficient scope', undefined, {
    'www-authenticate': 'Bearer error="insufficient_scope"',
  });
export const methodNotAllowed = (allow: readonly string[]): ApplicationError =>
  new ApplicationError('method_not_allowed', 'Method not allowed', undefined, {
    allow: allow.join(', '),
  });
export const tooManyRequests = (retryAfterS: number): ApplicationError =>
  new ApplicationError('too_many_requests', 'Too many requests', undefined, {
    'retry-after': String(retryAfterS),
  });
