import { createHash, timingSafeEqual } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { APP_CONFIG } from '../../../config/config.module.js';
import type { AppConfig } from '../../../config/configuration.js';

export const ADMIN_API_KEY_HEADER = 'x-admin-api-key';
/** Recorded in added_by/updated_by until real identities exist (Phase 6). */
export const ADMIN_API_KEY_ACTOR = 'admin-api-key';

/**
 * TEMPORARY admin protection until Phase 6 authentication.
 * Compares SHA-256(presented key) to the configured digest in constant time.
 * The plaintext key is never stored in config or logged.
 */
@Injectable()
export class AdminApiKeyGuard implements CanActivate {
  private readonly expected: Buffer | undefined;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    const digest = config.admin.apiKeySha256;
    this.expected = digest ? Buffer.from(digest, 'hex') : undefined;
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const presented = request.headers[ADMIN_API_KEY_HEADER];
    if (!this.expected || typeof presented !== 'string' || presented.length === 0) {
      throw new UnauthorizedException();
    }
    const actual = createHash('sha256').update(presented, 'utf8').digest();
    if (!timingSafeEqual(actual, this.expected)) throw new UnauthorizedException();
    return true;
  }
}
