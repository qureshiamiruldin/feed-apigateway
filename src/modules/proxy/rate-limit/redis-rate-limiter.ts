import type { Redis } from 'ioredis';
import type { FixedWindowRateLimiter, RateLimitDecision } from './fixed-window-rate-limiter.js';
import type { RateLimiter } from './rate-limiter.js';

/**
 * Atomic fixed window: INCR, start the window on the first hit, return the
 * count and remaining ms. Repairs a key that somehow lost its TTL.
 */
const FIXED_WINDOW_LUA = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}`;

type RedisLike = Pick<Redis, 'status' | 'eval'>;

/**
 * Rate limits shared by every gateway instance. When Redis is not ready, slow
 * (command timeout) or failing, the per-instance limiter is used instead so
 * traffic keeps flowing with local protection.
 */
export class RedisRateLimiter implements RateLimiter {
  constructor(
    private readonly redis: RedisLike,
    private readonly fallback: FixedWindowRateLimiter,
    private readonly options: { max: number; windowMs: number; keyPrefix: string },
    private readonly onFallback: (error: unknown) => void = () => undefined,
  ) {}

  async consume(key: string): Promise<RateLimitDecision> {
    if (this.redis.status !== 'ready') {
      this.onFallback(new Error(`redis status ${this.redis.status}`));
      return this.fallback.consume(key);
    }
    try {
      const [count, ttlMs] = (await this.redis.eval(
        FIXED_WINDOW_LUA,
        1,
        `${this.options.keyPrefix}rl:${key}`,
        this.options.windowMs,
      )) as [number, number];
      if (count <= this.options.max) return { allowed: true };
      return { allowed: false, retryAfterS: Math.max(1, Math.ceil(ttlMs / 1000)) };
    } catch (error) {
      this.onFallback(error);
      return this.fallback.consume(key);
    }
  }
}

/** Process-local limiter behind the async interface (no Redis configured). */
export class MemoryRateLimiter implements RateLimiter {
  constructor(private readonly limiter: FixedWindowRateLimiter) {}

  consume(key: string): Promise<RateLimitDecision> {
    return Promise.resolve(this.limiter.consume(key));
  }
}
