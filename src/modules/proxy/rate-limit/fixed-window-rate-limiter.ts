export type RateLimitDecision = { allowed: true } | { allowed: false; retryAfterS: number };

/**
 * In-memory fixed-window limiter, per process. N instances allow N x max.
 * Used directly without Redis, and as the fallback when Redis is unavailable.
 * Expired windows are swept periodically to bound memory.
 */
export class FixedWindowRateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private calls = 0;

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  consume(key: string): RateLimitDecision {
    const t = this.now();
    if (++this.calls % 1000 === 0) this.sweep(t);
    let w = this.windows.get(key);
    if (!w || t - w.start >= this.windowMs) {
      w = { start: t, count: 0 };
      this.windows.set(key, w);
    }
    w.count += 1;
    if (w.count <= this.max) return { allowed: true };
    return {
      allowed: false,
      retryAfterS: Math.max(1, Math.ceil((w.start + this.windowMs - t) / 1000)),
    };
  }

  private sweep(t: number): void {
    for (const [key, w] of this.windows) if (t - w.start >= this.windowMs) this.windows.delete(key);
  }
}
