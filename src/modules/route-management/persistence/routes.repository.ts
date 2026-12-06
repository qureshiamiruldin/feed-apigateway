import { Injectable } from '@nestjs/common';
import type { SqlExecutor } from '../../../infrastructure/database/sql-executor.js';
import type {
  AuthMode,
  HttpMethod,
  RecordStatus,
  Route,
  RouteDefinition,
  RouteParam,
} from '../domain/route-management.types.js';

interface RouteRow {
  id: string;
  name: string;
  method: HttpMethod;
  path: string;
  service_id: string;
  upstream_path: string | null;
  status: RecordStatus;
  auth_mode: AuthMode;
  required_scopes: string[];
  added_on: Date;
  added_by: string;
  updated_on: Date;
  updated_by: string;
  params: RouteParam[];
}

/** Route columns plus its parameters aggregated in deterministic order. */
const SELECT_ROUTE = `
  SELECT r.id, r.name, r.method, r.path, r.service_id, r.upstream_path, r.status, r.auth_mode,
         r.required_scopes,
         r.added_on, r.added_by, r.updated_on, r.updated_by,
         COALESCE((
           SELECT json_agg(json_build_object(
                    'name', p.param_name, 'location', p.location,
                    'dataType', p.data_type, 'required', p.is_required)
                  ORDER BY p.location, p.param_name)
           FROM route_params p WHERE p.route_id = r.id
         ), '[]'::json) AS params
  FROM routes r`;

function toDomain(row: RouteRow): Route {
  return {
    id: row.id,
    name: row.name,
    method: row.method,
    path: row.path,
    serviceId: row.service_id,
    upstreamPath: row.upstream_path,
    status: row.status,
    authMode: row.auth_mode,
    requiredScopes: row.required_scopes,
    params: row.params,
    addedOn: row.added_on,
    addedBy: row.added_by,
    updatedOn: row.updated_on,
    updatedBy: row.updated_by,
  };
}

export interface RouteListQuery {
  readonly serviceId?: string;
  readonly status?: RecordStatus;
  readonly method?: HttpMethod;
  readonly afterId?: string;
  readonly limit: number;
}

/**
 * Explicit SQL for `routes` + `route_params` (one aggregate). Multi-statement
 * writes must be called with a transaction executor.
 */
@Injectable()
export class RoutesRepository {
  /** Call inside a transaction: inserts the route and its params. */
  async insert(tx: SqlExecutor, def: RouteDefinition, actor: string): Promise<string> {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO routes (name, method, path, service_id, upstream_path, status, auth_mode, required_scopes, added_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
       RETURNING id`,
      [
        def.name,
        def.method,
        def.path,
        def.serviceId,
        def.upstreamPath,
        def.status,
        def.authMode,
        def.requiredScopes,
        actor,
      ],
      { label: 'routes.insert' },
    );
    const id = (rows[0] as { id: string }).id;
    await this.insertParams(tx, id, def.params);
    return id;
  }

  /** Call inside a transaction: replaces the route and its full parameter set. */
  async replace(
    tx: SqlExecutor,
    id: string,
    def: RouteDefinition,
    actor: string,
  ): Promise<boolean> {
    const { rowCount } = await tx.query(
      `UPDATE routes
       SET name = $2, method = $3, path = $4, service_id = $5, upstream_path = $6,
           status = $7, auth_mode = $8, required_scopes = $9,
           updated_by = $10, updated_on = now()
       WHERE id = $1`,
      [
        id,
        def.name,
        def.method,
        def.path,
        def.serviceId,
        def.upstreamPath,
        def.status,
        def.authMode,
        def.requiredScopes,
        actor,
      ],
      { label: 'routes.update' },
    );
    if (!rowCount) return false;
    await tx.query('DELETE FROM route_params WHERE route_id = $1', [id], {
      label: 'routeParams.deleteByRoute',
    });
    await this.insertParams(tx, id, def.params);
    return true;
  }

  async findById(db: SqlExecutor, id: string): Promise<Route | null> {
    const { rows } = await db.query<RouteRow>(`${SELECT_ROUTE} WHERE r.id = $1`, [id], {
      label: 'routes.findById',
    });
    return rows[0] ? toDomain(rows[0]) : null;
  }

  /** Keyset pagination on id. Filters are optional (NULL = no filter). */
  async list(db: SqlExecutor, q: RouteListQuery): Promise<Route[]> {
    const { rows } = await db.query<RouteRow>(
      `${SELECT_ROUTE}
       WHERE ($1::bigint IS NULL OR r.service_id = $1)
         AND ($2::varchar IS NULL OR r.status = $2)
         AND ($3::varchar IS NULL OR r.method = $3)
         AND ($4::bigint IS NULL OR r.id > $4)
       ORDER BY r.id
       LIMIT $5`,
      [q.serviceId ?? null, q.status ?? null, q.method ?? null, q.afterId ?? null, q.limit],
      { label: 'routes.list' },
    );
    return rows.map(toDomain);
  }

  /** One statement for all params via parallel arrays (no dynamic SQL). */
  private async insertParams(
    tx: SqlExecutor,
    routeId: string,
    params: readonly RouteParam[],
  ): Promise<void> {
    if (params.length === 0) return;
    await tx.query(
      `INSERT INTO route_params (route_id, location, param_name, data_type, is_required)
       SELECT $1, t.location, t.name, t.data_type, t.required
       FROM unnest($2::varchar[], $3::varchar[], $4::varchar[], $5::boolean[])
            AS t(location, name, data_type, required)`,
      [
        routeId,
        params.map((p) => p.location),
        params.map((p) => p.name),
        params.map((p) => p.dataType),
        params.map((p) => p.required),
      ],
      { label: 'routeParams.insertMany' },
    );
  }
}
