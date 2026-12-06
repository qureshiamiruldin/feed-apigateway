import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { APP_CONFIG } from '../../../config/config.module.js';
import type { AppConfig } from '../../../config/configuration.js';
import { DatabaseClient } from '../../../infrastructure/database/database.client.js';
import { ReadinessService } from '../../health/readiness.service.js';
import type { RouteParam } from '../../route-management/domain/route-management.types.js';
import { RouteRegistryEvents } from '../../route-management/route-registry.events.js';
import { type RouteRecord, RouteTable } from './route-table.js';

interface ActiveRouteRow {
  id: string;
  name: string;
  method: RouteRecord['method'];
  path: string;
  upstream_path: string | null;
  auth_mode: RouteRecord['authMode'];
  required_scopes: string[];
  service_name: string;
  base_url: string;
  params: RouteParam[];
}

/** Read model: active routes of active services, with their params. */
const LOAD_ACTIVE_ROUTES = `
  SELECT r.id, r.name, r.method, r.path, r.upstream_path, r.auth_mode,
         r.required_scopes,
         s.name AS service_name, s.base_url,
         COALESCE((
           SELECT json_agg(json_build_object(
                    'name', p.param_name, 'location', p.location,
                    'dataType', p.data_type, 'required', p.is_required))
           FROM route_params p WHERE p.route_id = r.id
         ), '[]'::json) AS params
  FROM routes r
  JOIN services s ON s.id = r.service_id
  WHERE r.status = 'active' AND s.status = 'active'
  ORDER BY r.id`;

/**
 * Holds the in-memory route table. Refreshes on an interval and on registry
 * changes in this process. A failed refresh keeps the last good table.
 */
@Injectable()
export class RouteTableService implements OnModuleInit, OnModuleDestroy {
  private table: RouteTable | undefined;
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;

  constructor(
    private readonly db: DatabaseClient,
    private readonly readiness: ReadinessService,
    private readonly events: RouteRegistryEvents,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @InjectPinoLogger('RouteTable') private readonly logger: PinoLogger,
  ) {}

  async onModuleInit(): Promise<void> {
    this.readiness.register('routes', () =>
      this.table ? Promise.resolve() : Promise.reject(new Error('route table not loaded')),
    );
    this.events.onChange(() => void this.refresh());
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), this.config.proxy.routeRefreshMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  current(): RouteTable | undefined {
    return this.table;
  }

  /** Coalesces concurrent refreshes into one query. */
  refresh(): Promise<void> {
    this.inFlight ??= this.load().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async load(): Promise<void> {
    try {
      const { rows } = await this.db.query<ActiveRouteRow>(LOAD_ACTIVE_ROUTES, [], {
        label: 'routeTable.load',
      });
      this.table = new RouteTable(
        rows.map((r) => ({
          id: r.id,
          name: r.name,
          method: r.method,
          path: r.path,
          upstreamPath: r.upstream_path,
          authMode: r.auth_mode,
          requiredScopes: r.required_scopes,
          serviceName: r.service_name,
          baseUrl: r.base_url,
          params: r.params,
        })),
      );
      this.logger.debug({ routes: this.table.size }, 'Route table loaded');
    } catch (error) {
      this.logger.warn({ err: error }, 'Route table refresh failed; keeping previous table');
    }
  }
}
