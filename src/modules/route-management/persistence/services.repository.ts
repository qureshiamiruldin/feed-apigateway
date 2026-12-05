import { Injectable } from '@nestjs/common';
import type { SqlExecutor } from '../../../infrastructure/database/sql-executor.js';
import type {
  RecordStatus,
  RegisteredService,
  ServiceDefinition,
} from '../domain/route-management.types.js';

interface ServiceRow {
  id: string;
  name: string;
  base_url: string;
  status: RecordStatus;
  added_on: Date;
  added_by: string;
  updated_on: Date;
  updated_by: string;
}

const COLUMNS = 'id, name, base_url, status, added_on, added_by, updated_on, updated_by';

function toDomain(row: ServiceRow): RegisteredService {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    status: row.status,
    addedOn: row.added_on,
    addedBy: row.added_by,
    updatedOn: row.updated_on,
    updatedBy: row.updated_by,
  };
}

export interface ServiceListQuery {
  readonly status?: RecordStatus;
  readonly afterId?: string;
  readonly limit: number;
}

/** Explicit SQL for the `services` table. Callers choose the executor (pool or tx). */
@Injectable()
export class ServicesRepository {
  async insert(db: SqlExecutor, def: ServiceDefinition, actor: string): Promise<RegisteredService> {
    const { rows } = await db.query<ServiceRow>(
      `INSERT INTO services (name, base_url, status, added_by, updated_by)
       VALUES ($1, $2, $3, $4, $4)
       RETURNING ${COLUMNS}`,
      [def.name, def.baseUrl, def.status, actor],
      { label: 'services.insert' },
    );
    return toDomain(rows[0] as ServiceRow);
  }

  async findById(db: SqlExecutor, id: string): Promise<RegisteredService | null> {
    const { rows } = await db.query<ServiceRow>(
      `SELECT ${COLUMNS} FROM services WHERE id = $1`,
      [id],
      { label: 'services.findById' },
    );
    return rows[0] ? toDomain(rows[0]) : null;
  }

  /** Keyset pagination on id (stable, index-backed). */
  async list(db: SqlExecutor, q: ServiceListQuery): Promise<RegisteredService[]> {
    const { rows } = await db.query<ServiceRow>(
      `SELECT ${COLUMNS} FROM services
       WHERE ($1::varchar IS NULL OR status = $1)
         AND ($2::bigint IS NULL OR id > $2)
       ORDER BY id
       LIMIT $3`,
      [q.status ?? null, q.afterId ?? null, q.limit],
      { label: 'services.list' },
    );
    return rows.map(toDomain);
  }

  async update(
    db: SqlExecutor,
    id: string,
    def: ServiceDefinition,
    actor: string,
  ): Promise<RegisteredService | null> {
    const { rows } = await db.query<ServiceRow>(
      `UPDATE services
       SET name = $2, base_url = $3, status = $4, updated_by = $5, updated_on = now()
       WHERE id = $1
       RETURNING ${COLUMNS}`,
      [id, def.name, def.baseUrl, def.status, actor],
      { label: 'services.update' },
    );
    return rows[0] ? toDomain(rows[0]) : null;
  }
}
