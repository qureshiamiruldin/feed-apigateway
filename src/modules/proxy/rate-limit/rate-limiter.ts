import type { RateLimitDecision } from './fixed-window-rate-limiter.js';

export const RATE_LIMITER = Symbol('RATE_LIMITER');

export interface RateLimiter {
  consume(key: string): Promise<RateLimitDecision>;
}
