import type { ErrorDetail } from './error-response.js';

/**
 * Transport-independent errors raised by application services. Messages are
 * authored by us and safe to return; the exception filter maps them to HTTP.
 */
export type ApplicationErrorKind = 'not_found' | 'conflict' | 'invalid';

export class ApplicationError extends Error {
  constructor(
    readonly kind: ApplicationErrorKind,
    message: string,
    readonly details?: readonly ErrorDetail[],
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
