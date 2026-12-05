import { type DynamicModule, Module } from '@nestjs/common';
import { DatabaseModule } from '../../infrastructure/database/database.module.js';
import { RoutesService } from './application/routes.service.js';
import { ServiceRegistryService } from './application/service-registry.service.js';
import { AdminApiKeyGuard } from './http/admin-api-key.guard.js';
import { RoutesController } from './http/routes.controller.js';
import { ServicesController } from './http/services.controller.js';
import { RoutesRepository } from './persistence/routes.repository.js';
import { ServicesRepository } from './persistence/services.repository.js';

/**
 * Route registry: upstream services, routes and route parameters.
 * Admin HTTP endpoints are registered only when an admin key is configured;
 * the application services are always available (e.g. to the Phase 5 proxy).
 */
@Module({})
export class RouteManagementModule {
  static forRoot(options: { exposeAdminApi: boolean }): DynamicModule {
    return {
      module: RouteManagementModule,
      imports: [DatabaseModule],
      controllers: options.exposeAdminApi ? [ServicesController, RoutesController] : [],
      providers: [
        ServicesRepository,
        RoutesRepository,
        ServiceRegistryService,
        RoutesService,
        AdminApiKeyGuard,
      ],
      exports: [ServiceRegistryService, RoutesService],
    };
  }
}
