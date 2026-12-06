import { randomUUID } from 'node:crypto';
import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/configuration.js';
import { REDIS_CLIENT, REDIS_SUBSCRIBER } from '../../infrastructure/redis/redis.module.js';

type RedisPubSub = Pick<Redis, 'status' | 'publish' | 'subscribe' | 'unsubscribe' | 'on' | 'off'>;

/**
 * Notifies listeners (the proxy route table) that the route registry changed.
 *
 * - Always: in-process listeners run immediately.
 * - With Redis: the change is also published so every other instance reloads
 *   at once. Messages from this instance are ignored. After a (re)connect the
 *   listeners run once, covering changes missed while Redis was down.
 * - Without Redis (or during an outage): other instances converge on their
 *   periodic refresh (ROUTE_CACHE_REFRESH_MS).
 *
 * The message carries only an instance id, never route data: receivers
 * re-read the database, which stays the source of truth.
 */
@Injectable()
export class RouteRegistryEvents implements OnModuleInit, OnModuleDestroy {
  private readonly listeners = new Set<() => void>();
  private readonly instanceId = randomUUID();
  private readonly channel: string;
  private readonly logger = new Logger('RouteSync');
  private readonly onMessage = (channel: string, message: string): void => {
    if (channel === this.channel && message !== this.instanceId) this.emit();
  };
  private readonly onReady = (): void => this.emit();

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(REDIS_CLIENT) private readonly publisher: RedisPubSub | null,
    @Inject(REDIS_SUBSCRIBER) private readonly subscriber: RedisPubSub | null,
  ) {
    this.channel = `${config.redis?.keyPrefix ?? ''}routes:changed`;
  }

  onModuleInit(): void {
    if (!this.subscriber) return;
    this.subscriber.on('message', this.onMessage);
    this.subscriber.on('ready', this.onReady);
    // Not awaited: an unreachable Redis must not block startup.
    this.subscriber.subscribe(this.channel).catch((error: unknown) => {
      this.logger.warn(`Route sync subscribe failed (${String((error as Error).message)})`);
    });
  }

  onModuleDestroy(): void {
    this.subscriber?.off('message', this.onMessage);
    this.subscriber?.off('ready', this.onReady);
  }

  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }

  changed(): void {
    this.emit();
    if (this.publisher?.status !== 'ready') return;
    this.publisher.publish(this.channel, this.instanceId).catch(() => {
      // Best effort: peers still converge on their periodic refresh.
    });
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

@Global()
@Module({ providers: [RouteRegistryEvents], exports: [RouteRegistryEvents] })
export class RouteRegistryEventsModule {}
