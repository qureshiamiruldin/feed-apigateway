import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import type { Validator } from 'typebox/compile';
import {
  ApplicationError,
  badRequest,
  methodNotAllowed,
  notFound,
  insufficientScope,
  tooManyRequests,
  unauthorized,
} from '../../common/errors/application-errors.js';
import type { ErrorDetail } from '../../common/errors/error-response.js';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/configuration.js';
import {
  bearerToken,
  JwtVerificationError,
  JwtVerifier,
  type VerifiedIdentity,
} from './auth/jwt-verifier.js';
import { FixedWindowRateLimiter } from './rate-limit/fixed-window-rate-limiter.js';
import { parseRequestPath } from './routing/request-path.js';
import type { CompiledRoute } from './routing/route-table.js';
import { RouteTableService } from './routing/route-table.service.js';
import {
  buildUpstreamHeaders,
  buildUpstreamUrl,
  filterResponseHeaders,
} from './upstream/http-policy.js';
import { UpstreamClient } from './upstream/upstream-client.js';

const BODYLESS = new Set(['GET', 'HEAD', 'OPTIONS']);
const MAX_DETAILS = 20;

type ProxyRequest = FastifyRequest & { rawBody?: Buffer };

function check(
  validator: Validator | undefined,
  value: unknown,
  coerce: boolean,
  prefix: string,
): ErrorDetail[] {
  if (!validator) return [];
  const candidate = coerce ? validator.Convert(value) : value;
  if (validator.Check(candidate)) return [];
  const details: ErrorDetail[] = [];
  for (const e of validator.Errors(candidate)) {
    details.push({ path: `${prefix}${e.instancePath}`, message: e.message });
    if (details.length >= MAX_DETAILS) break;
  }
  return details;
}

/** Proxy pipeline: match -> authenticate -> rate limit -> validate -> forward -> stream back. */
@Injectable()
export class ProxyService implements OnApplicationShutdown {
  private readonly limiter: FixedWindowRateLimiter;

  constructor(
    private readonly routes: RouteTableService,
    private readonly jwt: JwtVerifier,
    private readonly upstream: UpstreamClient,
    @Inject(APP_CONFIG) config: AppConfig,
    @InjectPinoLogger('Proxy') private readonly logger: PinoLogger,
  ) {
    this.limiter = new FixedWindowRateLimiter(
      config.proxy.rateLimit.max,
      config.proxy.rateLimit.windowMs,
    );
  }

  async handle(req: ProxyRequest, reply: FastifyReply): Promise<void> {
    const started = performance.now();
    const parsed = parseRequestPath(req.url);
    if (!parsed) throw badRequest('Invalid request path');

    const table = this.routes.current();
    if (!table) throw new ApplicationError('service_unavailable', 'Routing not available');
    const match = table.match(req.method, parsed.segments);
    if (match.kind === 'not_found') throw notFound('Route');
    if (match.kind === 'method_not_allowed') throw methodNotAllowed(match.allow);
    const { route, params } = match;

    const identity = route.authMode === 'jwt' ? await this.authenticate(req) : undefined;

    const decision = this.limiter.consume(identity ? `sub:${identity.subject}` : `ip:${req.ip}`);
    if (!decision.allowed) throw tooManyRequests(decision.retryAfterS);

    // Authorization: the token must carry every scope the route requires.
    if (identity && !route.requiredScopes.every((s) => identity.scopes.has(s))) {
      this.logger.warn({ route: route.name }, 'Insufficient scope');
      throw insufficientScope();
    }

    this.validate(route, params, req);

    const url = buildUpstreamUrl(
      route.baseUrl,
      route.upstreamPath ?? route.path,
      params,
      parsed.rawQuery,
    );
    const abort = new AbortController();
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) abort.abort();
    });

    const response = await this.upstream.send({
      url,
      method: req.method,
      headers: buildUpstreamHeaders(req.headers, route.declaredHeaders, {
        requestId: req.id,
        clientIp: req.ip,
        protocol: req.protocol,
        host: req.headers.host,
        identity,
      }),
      body: this.body(req),
      signal: abort.signal,
    });

    this.logger.info(
      {
        route: route.name,
        routeId: route.id,
        service: route.serviceName,
        template: route.path,
        upstreamStatus: response.statusCode,
        latencyMs: Math.round(performance.now() - started),
        sub: identity?.subject,
      },
      'Proxied request',
    );

    if (response.statusCode >= 500) {
      await response.body.dump();
      throw new ApplicationError(
        'upstream_error',
        'Upstream error',
        undefined,
        undefined,
        response.statusCode,
      );
    }

    void reply
      .status(response.statusCode)
      .headers(filterResponseHeaders(response.headers, url.origin));
    await reply.send(response.body);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.upstream.close();
  }

  private async authenticate(req: FastifyRequest): Promise<VerifiedIdentity> {
    const token = bearerToken(req.headers.authorization);
    if (!token) throw unauthorized();
    try {
      return await this.jwt.verify(token);
    } catch (error) {
      const reason = error instanceof JwtVerificationError ? error.reason : 'invalid_token';
      this.logger.warn({ reason }, 'JWT rejected');
      throw unauthorized();
    }
  }

  private validate(route: CompiledRoute, params: Record<string, string>, req: ProxyRequest): void {
    const v = route.validators;
    const details = [
      ...check(v.path, params, true, '/path'),
      ...check(v.query, req.query ?? {}, true, '/query'),
      ...check(v.header, req.headers, true, '/header'),
    ];
    if (v.body) {
      const body: unknown = req.body;
      if (
        typeof body !== 'object' ||
        body === null ||
        Array.isArray(body) ||
        Buffer.isBuffer(body)
      ) {
        details.push({ path: '/body', message: 'must be a JSON object' });
      } else {
        details.push(...check(v.body, body, false, '/body'));
      }
    }
    if (details.length) throw badRequest('Validation failed', details.slice(0, MAX_DETAILS));
  }

  /** Forward the exact bytes received (rawBody for JSON, Buffer for other types). */
  private body(req: ProxyRequest): Buffer | undefined {
    if (BODYLESS.has(req.method)) return undefined;
    if (req.rawBody) return req.rawBody;
    return Buffer.isBuffer(req.body) ? req.body : undefined;
  }
}
