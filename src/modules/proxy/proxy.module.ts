import { Logger, Module } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/configuration.js';
import { DatabaseModule } from '../../infrastructure/database/database.module.js';
import { REDIS_CLIENT } from '../../infrastructure/redis/redis.module.js';
import { HealthModule } from '../health/health.module.js';
import { JwtVerifier } from './auth/jwt-verifier.js';
import { ProxyController } from './proxy.controller.js';
import { ProxyService } from './proxy.service.js';
import { FixedWindowRateLimiter } from './rate-limit/fixed-window-rate-limiter.js';
import { RATE_LIMITER, type RateLimiter } from './rate-limit/rate-limiter.js';
import { MemoryRateLimiter, RedisRateLimiter } from './rate-limit/redis-rate-limiter.js';
import { RouteTableService } from './routing/route-table.service.js';
import { UpstreamClient } from './upstream/upstream-client.js';

/** Registered only when PROXY_ENABLED=true (config guarantees JWT settings). */
@Module({
  imports: [DatabaseModule, HealthModule],
  controllers: [ProxyController],
  providers: [
    {
      provide: JwtVerifier,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): JwtVerifier => {
        if (!config.jwt) throw new Error('JWT configuration is required when the proxy is enabled');
        return JwtVerifier.fromConfig(config.jwt);
      },
    },
    {
      provide: UpstreamClient,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): UpstreamClient => new UpstreamClient(config.proxy),
    },
    {
      provide: RATE_LIMITER,
      inject: [APP_CONFIG, REDIS_CLIENT],
      useFactory: (config: AppConfig, redis: Redis | null): RateLimiter => {
        const { max, windowMs } = config.proxy.rateLimit;
        const memory = new FixedWindowRateLimiter(max, windowMs);
        if (!redis || !config.redis) return new MemoryRateLimiter(memory);
        const logger = new Logger('RateLimit');
        let lastWarn = 0;
        return new RedisRateLimiter(
          redis,
          memory,
          { max, windowMs, keyPrefix: config.redis.keyPrefix },
          (error) => {
            // At most one warning per 30 s while degraded.
            if (Date.now() - lastWarn < 30_000) return;
            lastWarn = Date.now();
            const reason = (error as { code?: string; message?: string }).code ?? 'unavailable';
            logger.warn(`Redis rate limiting unavailable (${reason}); using per-instance limits`);
          },
        );
      },
    },
    RouteTableService,
    ProxyService,
  ],
})
export class ProxyModule {}
