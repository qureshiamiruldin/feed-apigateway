import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig, RedisConfig } from '../../config/configuration.js';

/** Command connection (rate limits, publish). `null` when REDIS_URL is unset. */
export const REDIS_CLIENT = Symbol('REDIS_CLIENT');
/** Dedicated pub/sub connection (subscriber mode blocks other commands). `null` when unset. */
export const REDIS_SUBSCRIBER = Symbol('REDIS_SUBSCRIBER');

/**
 * Connects in the background and reconnects forever with capped backoff, so a
 * Redis outage never blocks startup. Logs state transitions only (no URL:
 * it may contain a password).
 */
export function createRedisClient(
  config: RedisConfig,
  role: 'commands' | 'subscriber',
  logger: Pick<Logger, 'log' | 'warn'> = new Logger('Redis'),
): Redis {
  const client = new Redis(config.url, {
    connectionName: `feed-gateway:${role}`,
    connectTimeout: 2000,
    commandTimeout: config.commandTimeoutMs,
    // Commands fail fast while disconnected (callers fall back to memory);
    // the subscriber queues SUBSCRIBE until the first connection.
    enableOfflineQueue: role === 'subscriber',
    maxRetriesPerRequest: role === 'subscriber' ? null : 0,
    retryStrategy: (attempt) => Math.min(attempt * 200, 5000),
  });
  let healthy = false;
  let warned = false;
  client.on('ready', () => {
    healthy = true;
    warned = false;
    logger.log(`Redis ${role} connection ready`);
  });
  client.on('error', (error: Error & { code?: string }) => {
    if (warned) return;
    warned = true;
    logger.warn(
      `Redis ${role} connection ${healthy ? 'lost' : 'unavailable'} (${error.code ?? error.name}); using fallback`,
    );
    healthy = false;
  });
  return client;
}

/** Graceful QUIT when connected; otherwise (or if QUIT stalls) drop the socket. */
async function closeQuietly(client: Redis | null): Promise<void> {
  if (!client) return;
  if (client.status !== 'ready') {
    client.disconnect();
    return;
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      client.quit(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('quit timeout')), 1000);
      }),
    ]);
  } catch {
    client.disconnect();
  } finally {
    clearTimeout(timer);
  }
}

@Injectable()
class RedisLifecycle implements OnApplicationShutdown {
  constructor(
    @Inject(REDIS_CLIENT) private readonly client: Redis | null,
    @Inject(REDIS_SUBSCRIBER) private readonly subscriber: Redis | null,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([closeQuietly(this.client), closeQuietly(this.subscriber)]);
  }
}

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): Redis | null =>
        config.redis ? createRedisClient(config.redis, 'commands') : null,
    },
    {
      provide: REDIS_SUBSCRIBER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): Redis | null =>
        config.redis ? createRedisClient(config.redis, 'subscriber') : null,
    },
    RedisLifecycle,
  ],
  exports: [REDIS_CLIENT, REDIS_SUBSCRIBER],
})
export class RedisModule {}
