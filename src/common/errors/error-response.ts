import { STATUS_CODES } from 'node:http';

export interface ErrorDetail {
  readonly path: string;
  readonly message: string;
}

/** The only error shape returned to clients. */
export interface ErrorResponse {
  readonly statusCode: number;
  readonly code: string;
  readonly message: string;
  readonly requestId: string;
  readonly details?: readonly ErrorDetail[];
}

/** e.g. 404 -> NOT_FOUND, 413 -> PAYLOAD_TOO_LARGE. */
export function statusToCode(status: number): string {
  return (STATUS_CODES[status] ?? 'Error')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

export function statusMessage(status: number): string {
  return STATUS_CODES[status] ?? 'Error';
}
