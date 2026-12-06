import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { ApplicationError, type ApplicationErrorKind } from '../errors/application-errors.js';
import {
  DatabaseError,
  type DatabaseErrorKind,
} from '../../infrastructure/database/database.errors.js';
import {
  type ErrorDetail,
  type ErrorResponse,
  statusMessage,
  statusToCode,
} from '../errors/error-response.js';

const DATABASE_ERROR_STATUS: Partial<Record<DatabaseErrorKind, number>> = {
  unique_violation: HttpStatus.CONFLICT,
  foreign_key_violation: HttpStatus.CONFLICT,
  serialization_failure: HttpStatus.SERVICE_UNAVAILABLE,
  deadlock_detected: HttpStatus.SERVICE_UNAVAILABLE,
  query_canceled: HttpStatus.SERVICE_UNAVAILABLE,
  connection: HttpStatus.SERVICE_UNAVAILABLE,
};

const APPLICATION_ERROR_STATUS: Record<ApplicationErrorKind, number> = {
  bad_request: HttpStatus.BAD_REQUEST,
  unauthorized: HttpStatus.UNAUTHORIZED,
  forbidden: HttpStatus.FORBIDDEN,
  not_found: HttpStatus.NOT_FOUND,
  method_not_allowed: HttpStatus.METHOD_NOT_ALLOWED,
  conflict: HttpStatus.CONFLICT,
  invalid: HttpStatus.UNPROCESSABLE_ENTITY,
  too_many_requests: HttpStatus.TOO_MANY_REQUESTS,
  bad_gateway: HttpStatus.BAD_GATEWAY,
  service_unavailable: HttpStatus.SERVICE_UNAVAILABLE,
  gateway_timeout: HttpStatus.GATEWAY_TIMEOUT,
  upstream_error: HttpStatus.BAD_GATEWAY,
};

interface ResolvedError {
  status: number;
  message: string;
  details?: readonly ErrorDetail[];
  headers?: Readonly<Record<string, string>>;
}

/**
 * Converts every error into ErrorResponse. Client-facing text is limited to:
 *  - messages from HttpExceptions we threw deliberately (4xx),
 *  - generic status text for framework 4xx errors (e.g. body too large),
 *  - a generic message for everything else (5xx), with the real error logged.
 * Stack traces, SQL, hostnames and internal messages are never returned.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(@InjectPinoLogger(AllExceptionsFilter.name) private readonly logger: PinoLogger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<FastifyRequest>();
    const reply = ctx.getResponse<FastifyReply>();

    const resolved = this.resolve(exception);
    if (resolved.status >= 500) {
      this.logger.error({ err: exception, reqId: request.id }, 'Unhandled exception');
    }

    const body: ErrorResponse = {
      statusCode: resolved.status,
      code: statusToCode(resolved.status),
      message: resolved.message,
      requestId: request.id,
      ...(resolved.details ? { details: resolved.details } : {}),
    };
    if (resolved.headers) void reply.headers(resolved.headers);
    void reply.status(resolved.status).send(body);
  }

  private resolve(exception: unknown): ResolvedError {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status >= 500) return { status, message: statusMessage(status) };
      return { status, ...this.fromHttpExceptionBody(exception.getResponse(), status) };
    }

    if (exception instanceof ApplicationError) {
      const status = exception.status ?? APPLICATION_ERROR_STATUS[exception.kind];
      return {
        status,
        // Upstream 5xx: never echo anything; generic status text only.
        message: exception.kind === 'upstream_error' ? statusMessage(status) : exception.message,
        ...(exception.headers ? { headers: exception.headers } : {}),
        ...(exception.details ? { details: exception.details } : {}),
      };
    }

    // Fallback mapping; services should translate expected DB errors themselves.
    if (exception instanceof DatabaseError) {
      const status = DATABASE_ERROR_STATUS[exception.kind] ?? HttpStatus.INTERNAL_SERVER_ERROR;
      return { status, message: statusMessage(status) };
    }

    // Fastify framework errors (content-type, body size, malformed JSON) carry statusCode.
    const statusCode = (exception as { statusCode?: unknown } | null)?.statusCode;
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      return { status: statusCode, message: statusMessage(statusCode) };
    }

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      message: statusMessage(HttpStatus.INTERNAL_SERVER_ERROR),
    };
  }

  /**
   * Nest's router-generated 404 ("Cannot GET /path?query") reflects the raw
   * URL, which may contain tokens in the query string. Replace it.
   */
  private static isRouterNotFound(status: number, message: unknown): boolean {
    return status === 404 && typeof message === 'string' && /^Cannot [A-Z]+ /.test(message);
  }

  private fromHttpExceptionBody(
    body: string | object,
    status: number,
  ): Omit<ResolvedError, 'status'> {
    if (typeof body === 'string') {
      return {
        message: AllExceptionsFilter.isRouterNotFound(status, body) ? statusMessage(status) : body,
      };
    }
    const { message, details } = body as { message?: unknown; details?: unknown };
    const safe =
      typeof message === 'string' && !AllExceptionsFilter.isRouterNotFound(status, message);
    return {
      message: safe ? message : statusMessage(status),
      ...(Array.isArray(details) ? { details: details as ErrorDetail[] } : {}),
    };
  }
}
