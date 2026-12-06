import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { ConfigModule } from './config/config.module.js';
import type { AppConfig } from './config/configuration.js';
import { DatabaseModule } from './infrastructure/database/database.module.js';
import { LoggingModule } from './infrastructure/logging/logging.module.js';
import { RedisModule } from './infrastructure/redis/redis.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { ProxyModule } from './modules/proxy/proxy.module.js';
import { RouteRegistryEventsModule } from './modules/route-management/route-registry.events.js';
import { RouteManagementModule } from './modules/route-management/route-management.module.js';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        LoggingModule.forRoot(config),
        HealthModule,
        DatabaseModule,
        RedisModule,
        RouteRegistryEventsModule,
        RouteManagementModule.forRoot({
          exposeAdminApi: config.admin.apiKeySha256 !== undefined,
        }),
        // Last: its catch-all must not shadow gateway-owned routes.
        ...(config.proxy.enabled ? [ProxyModule] : []),
      ],
      providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }],
    };
  }
}
