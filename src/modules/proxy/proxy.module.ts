import { Module } from '@nestjs/common';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/configuration.js';
import { DatabaseModule } from '../../infrastructure/database/database.module.js';
import { HealthModule } from '../health/health.module.js';
import { JwtVerifier } from './auth/jwt-verifier.js';
import { ProxyController } from './proxy.controller.js';
import { ProxyService } from './proxy.service.js';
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
    RouteTableService,
    ProxyService,
  ],
})
export class ProxyModule {}
