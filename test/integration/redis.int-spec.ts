import { jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { loadConfig } from '../../src/config/configuration.js';
import { readEnvironment } from '../../src/config/env.loader.js';
import { createRedisClient } from '../../src/infrastructure/redis/redis.module.js';
import { FixedWindowRateLimiter } from '../../src/modules/proxy/rate-limit/fixed-window-rate-limiter.js';
import { RedisRateLimiter } from '../../src/modules/proxy/rate-limit/redis-rate-limiter.js';
import { RouteRegistryEvents } from '../../src/modules/route-management/route-registry.events.js';

/**
 * Runs against a real Redis (TEST_REDIS_URL, else REDIS_URL from .env).
 * Skipped when neither is set. Keys use a random prefix and are removed.
 */
const env = readEnvironment();
const url = env['TEST_REDIS_URL'] ?? env['REDIS_URL'];
const suite = url ? describe : describe.skip;
const quiet = { log: () => undefined, warn: () => undefined };

suite('Redis (integration)', () => {
  const keyPrefix = `it-${randomUUID().slice(0, 8)}:`;
  const config = loadConfig({
    NODE_ENV: 'test',
    DB_NAME: 'x',
    DB_USER: 'x',
    DB_PASSWORD: 'x',
    REDIS_URL: url,
    REDIS_KEY_PREFIX: keyPrefix,
  });
  const redisConfig = config.redis as NonNullable<typeof config.redis>;
  const clients: Redis[] = [];
  const client = (role: 'commands' | 'subscriber'): Redis => {
    const c = createRedisClient(redisConfig, role, quiet);
    clients.push(c);
    return c;
  };
  const ready = (c: Redis): Promise<void> =>
    c.status === 'ready' ? Promise.resolve() : new Promise((r) => c.once('ready', () => r()));

  afterAll(async () => {
    const admin = clients[0] as Redis;
    const keys = await admin.keys(`${keyPrefix}*`);
    if (keys.length) await admin.del(...keys);
    await Promise.all(clients.map((c) => c.quit()));
  });

  it('shares one fixed window across limiter instances (simulated gateways)', async () => {
    const a = client('commands');
    const b = client('commands');
    await Promise.all([ready(a), ready(b)]);
    const options = { max: 3, windowMs: 5000, keyPrefix };
    const limiterA = new RedisRateLimiter(a, new FixedWindowRateLimiter(100, 1000), options);
    const limiterB = new RedisRateLimiter(b, new FixedWindowRateLimiter(100, 1000), options);
    const results = [
      await limiterA.consume('sub:u1'),
      await limiterB.consume('sub:u1'),
      await limiterA.consume('sub:u1'),
      await limiterB.consume('sub:u1'),
    ];
    expect(results.slice(0, 3)).toEqual([{ allowed: true }, { allowed: true }, { allowed: true }]);
    expect(results[3]).toMatchObject({ allowed: false });
    expect((results[3] as { retryAfterS: number }).retryAfterS).toBeGreaterThanOrEqual(1);
    const ttl = await a.pttl(`${keyPrefix}rl:sub:u1`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(5000);
  });

  it('propagates route changes from one instance to another', async () => {
    const pubA = client('commands');
    const subA = client('subscriber');
    const pubB = client('commands');
    const subB = client('subscriber');
    await Promise.all([pubA, subA, pubB, subB].map(ready));
    const instanceA = new RouteRegistryEvents(config, pubA, subA);
    const instanceB = new RouteRegistryEvents(config, pubB, subB);
    instanceA.onModuleInit();
    instanceB.onModuleInit();
    await new Promise((r) => setTimeout(r, 100)); // let SUBSCRIBE complete

    const onA = jest.fn();
    const received = new Promise<void>((resolve) => instanceB.onChange(resolve));
    instanceA.onChange(onA);
    instanceA.changed();
    await received;
    expect(onA).toHaveBeenCalledTimes(1); // own change once, own echo ignored
    instanceA.onModuleDestroy();
    instanceB.onModuleDestroy();
  });
});
