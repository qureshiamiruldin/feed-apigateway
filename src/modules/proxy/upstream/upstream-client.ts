import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { isIP } from 'node:net';
import { Agent, type Dispatcher, request } from 'undici';
import { ApplicationError } from '../../../common/errors/application-errors.js';
import type { ProxyConfig } from '../../../config/configuration.js';
import { isAddressAllowed } from './ip-policy.js';

const BLOCKED_CODE = 'EGATEWAY_BLOCKED';
/** Failures that happen before any request bytes are sent: safe to retry idempotent calls. */
const PRE_SEND_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
]);
const TIMEOUT_CODES = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT']);
const IDEMPOTENT = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface UpstreamRequest {
  readonly url: URL;
  readonly method: string;
  readonly headers: Record<string, string | string[]>;
  readonly body: Buffer | undefined;
  readonly signal: AbortSignal;
}

/** DNS lookup that refuses blocked addresses (defeats DNS rebinding to metadata etc.). */
export function guardedLookup(allowLoopback: boolean) {
  return (
    hostname: string,
    options: { all?: boolean; family?: number },
    callback: (err: Error | null, address?: string | LookupAddress[], family?: number) => void,
  ): void => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err);
      if (
        addresses.length === 0 ||
        addresses.some((a) => !isAddressAllowed(a.address, allowLoopback))
      ) {
        return callback(
          Object.assign(new Error('Upstream address not allowed'), { code: BLOCKED_CODE }),
        );
      }
      if (options.all) return callback(null, addresses);
      const first = addresses[0] as LookupAddress;
      callback(null, first.address, first.family);
    });
  };
}

/** Maps transport errors to gateway errors (no internal detail in messages). */
export function toGatewayError(error: unknown): ApplicationError {
  const code = (error as { code?: string } | null)?.code ?? '';
  if (TIMEOUT_CODES.has(code)) return new ApplicationError('gateway_timeout', 'Upstream timed out');
  return new ApplicationError('bad_gateway', 'Upstream unavailable');
}

/** One keep-alive connection pool per upstream origin, shared process-wide. */
export class UpstreamClient {
  private readonly agent: Agent;

  constructor(private readonly config: ProxyConfig) {
    this.agent = new Agent({
      connections: config.maxConnectionsPerOrigin,
      headersTimeout: config.headersTimeoutMs,
      bodyTimeout: config.bodyTimeoutMs,
      connect: {
        timeout: config.connectTimeoutMs,
        lookup: guardedLookup(config.allowLoopback) as never,
      },
    });
  }

  async send(req: UpstreamRequest): Promise<Dispatcher.ResponseData> {
    // IP-literal hosts bypass DNS lookup, so check them here.
    const host = req.url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && !isAddressAllowed(host, this.config.allowLoopback)) {
      throw new ApplicationError('bad_gateway', 'Upstream unavailable');
    }
    const attempts = IDEMPOTENT.has(req.method) ? 2 : 1;
    for (let attempt = 1; ; attempt++) {
      try {
        return await request(req.url, {
          dispatcher: this.agent,
          method: req.method,
          headers: req.headers,
          body: req.body ?? null,
          signal: req.signal,
        });
      } catch (error) {
        if (req.signal.aborted) throw error;
        const code = (error as { code?: string }).code ?? '';
        if (attempt < attempts && PRE_SEND_CODES.has(code)) continue;
        throw toGatewayError(error);
      }
    }
  }

  close(): Promise<void> {
    return this.agent.close();
  }
}
