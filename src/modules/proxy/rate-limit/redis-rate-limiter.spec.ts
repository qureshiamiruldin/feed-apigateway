import { jest } from '@jest/globals';
import { FixedWindowRateLimiter } from './fixed-window-rate-limiter.js';
import { MemoryRateLimiter, RedisRateLimiter } from './redis-rate-limiter.js';

const options = { max: 2, windowMs: 10_000, keyPrefix: 'gw:' };

function fakeRedis(status: string, evalImpl: (...args: unknown[]) => Promise<unknown>) {
  return { status, eval: evalImpl } as never;
}

describe('RedisRateLimiter', () => {
  it('allows within the limit and reports Retry-After from the key TTL', async () => {
    const calls: unknown[][] = [];
    let count = 0;
    const redis = fakeRedis('ready', (...args) => {
      calls.push(args);
      return Promise.resolve([++count, 4200]);
    });
    const limiter = new RedisRateLimiter(redis, new FixedWindowRateLimiter(1, 1), options);
    expect(await limiter.consume('sub:u1')).toEqual({ allowed: true });
    expect(await limiter.consume('sub:u1')).toEqual({ allowed: true });
    expect(await limiter.consume('sub:u1')).toEqual({ allowed: false, retryAfterS: 5 });
    expect(calls[0]?.slice(1)).toEqual([1, 'gw:rl:sub:u1', 10_000]);
  });

  it('falls back to the in-memory limiter when Redis is not ready', async () => {
    const onFallback = jest.fn();
    const evalFn = jest.fn();
    const limiter = new RedisRateLimiter(
      fakeRedis('reconnecting', evalFn as never),
      new FixedWindowRateLimiter(1, 10_000),
      options,
      onFallback,
    );
    expect(await limiter.consume('ip:1')).toEqual({ allowed: true });
    expect(await limiter.consume('ip:1')).toMatchObject({ allowed: false });
    expect(evalFn).not.toHaveBeenCalled();
    expect(onFallback).toHaveBeenCalled();
  });

  it('falls back when a command fails or times out', async () => {
    const onFallback = jest.fn();
    const limiter = new RedisRateLimiter(
      fakeRedis('ready', () => Promise.reject(new Error('Command timed out'))),
      new FixedWindowRateLimiter(5, 10_000),
      options,
      onFallback,
    );
    expect(await limiter.consume('ip:1')).toEqual({ allowed: true });
    expect(onFallback).toHaveBeenCalledWith(expect.any(Error));
  });
});

describe('MemoryRateLimiter', () => {
  it('wraps the fixed-window limiter', async () => {
    const limiter = new MemoryRateLimiter(new FixedWindowRateLimiter(1, 10_000));
    expect(await limiter.consume('k')).toEqual({ allowed: true });
    expect(await limiter.consume('k')).toMatchObject({ allowed: false });
  });
});
