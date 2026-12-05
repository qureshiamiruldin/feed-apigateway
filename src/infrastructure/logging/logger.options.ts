import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { LoggerOptions } from 'pino';
import type { Options as PinoHttpOptions } from 'pino-http';
import type { AppConfig } from '../../config/configuration.js';

export const REDACTED = '[REDACTED]';

/**
 * Paths censored in every log line. Defence in depth: request headers and
 * bodies are not logged by default (see serializers), but errors or ad-hoc
 * log objects may still carry sensitive fields.
 */
export const REDACT_PATHS: readonly string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["proxy-authorization"]',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  'authorization',
  'password',
  'token',
  'accessToken',
  'refreshToken',
  'apiKey',
  'secret',
  'connectionString',
  '*.authorization',
  '*.password',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.apiKey',
  '*.secret',
  '*.connectionString',
];

/** Base pino options, shared by the HTTP logger and tests. */
export function buildPinoOptions(config: AppConfig): LoggerOptions {
  return {
    level: config.logLevel,
    redact: { paths: [...REDACT_PATHS], censor: REDACTED },
    base: { service: 'feed-apigateway', env: config.nodeEnv },
    timestamp: () => `,"time":"${new Date().toISOString()}"`,
  };
}

/** Strips query strings: they may carry tokens and are not needed for ops logs. */
function pathOnly(url: string | undefined): string | undefined {
  return url?.split('?', 1)[0];
}

export function buildPinoHttpOptions(config: AppConfig): PinoHttpOptions {
  return {
    ...buildPinoOptions(config),
    // Reuse the id Fastify assigned (see request-id.ts) so logs, error bodies
    // and the x-request-id response header all agree.
    genReqId: (req: IncomingMessage) =>
      (req as IncomingMessage & { id?: string }).id ?? randomUUID(),
    serializers: {
      req: (req: { id?: unknown; method?: string; url?: string }) => ({
        id: req.id,
        method: req.method,
        url: pathOnly(req.url),
      }),
      res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
    },
    customLogLevel: (req, res, err) => {
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      // Successful probes are high-volume and low-value; failed probes still log.
      if ((req.url ?? '').startsWith('/health/')) return 'silent';
      return 'info';
    },
  };
}
