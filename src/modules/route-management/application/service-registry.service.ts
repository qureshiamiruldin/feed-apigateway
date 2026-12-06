import { Injectable } from '@nestjs/common';
import { conflict, invalid, notFound } from '../../../common/errors/application-errors.js';
import { RouteRegistryEvents } from '../route-registry.events.js';
import { DatabaseClient } from '../../../infrastructure/database/database.client.js';
import { DatabaseError } from '../../../infrastructure/database/database.errors.js';
import { validateBaseUrl } from '../domain/base-url.js';
import type { RegisteredService, ServiceDefinition } from '../domain/route-management.types.js';
import { type ServiceListQuery, ServicesRepository } from '../persistence/services.repository.js';

/** Use cases for the upstream service registry. */
@Injectable()
export class ServiceRegistryService {
  constructor(
    private readonly db: DatabaseClient,
    private readonly services: ServicesRepository,
    private readonly events: RouteRegistryEvents,
  ) {}

  async create(def: ServiceDefinition, actor: string): Promise<RegisteredService> {
    const normalised = this.normalise(def);
    try {
      return await this.services.insert(this.db, normalised, actor);
    } catch (error) {
      throw this.translate(error);
    } finally {
      this.events.changed();
    }
  }

  async get(id: string): Promise<RegisteredService> {
    const found = await this.services.findById(this.db, id);
    if (!found) throw notFound('Service');
    return found;
  }

  list(query: ServiceListQuery): Promise<RegisteredService[]> {
    return this.services.list(this.db, query);
  }

  async replace(id: string, def: ServiceDefinition, actor: string): Promise<RegisteredService> {
    const normalised = this.normalise(def);
    try {
      const updated = await this.services.update(this.db, id, normalised, actor);
      if (!updated) throw notFound('Service');
      return updated;
    } catch (error) {
      throw this.translate(error);
    } finally {
      this.events.changed();
    }
  }

  private normalise(def: ServiceDefinition): ServiceDefinition {
    const result = validateBaseUrl(def.baseUrl);
    if ('errors' in result) {
      throw invalid(
        'Invalid service definition',
        result.errors.map((message) => ({ path: '/baseUrl', message })),
      );
    }
    return { ...def, baseUrl: result.url };
  }

  private translate(error: unknown): unknown {
    if (error instanceof DatabaseError && error.meta.constraint === 'services_name_key') {
      return conflict('A service with this name already exists');
    }
    return error;
  }
}
