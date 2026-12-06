import { Injectable } from '@nestjs/common';
import { conflict, invalid, notFound } from '../../../common/errors/application-errors.js';
import { RouteRegistryEvents } from '../route-registry.events.js';
import { DatabaseClient } from '../../../infrastructure/database/database.client.js';
import { DatabaseError } from '../../../infrastructure/database/database.errors.js';
import { TransactionManager } from '../../../infrastructure/database/transaction.manager.js';
import {
  type Route,
  type RouteDefinition,
  RouteDefinitionError,
} from '../domain/route-management.types.js';
import { assertValidRouteDefinition } from '../domain/route-rules.js';
import { type RouteListQuery, RoutesRepository } from '../persistence/routes.repository.js';

/** Constraint name -> client-safe message. */
const CONSTRAINT_MESSAGES: Readonly<Record<string, () => Error>> = {
  routes_name_key: () => conflict('A route with this name already exists'),
  routes_method_path_key: () =>
    conflict('A route with this method and an equivalent path already exists'),
  fk_routes_service: () =>
    invalid('Invalid route definition', [
      { path: '/serviceId', message: 'does not reference a registered service' },
    ]),
};

/** Use cases for routes and their parameters (one aggregate, written atomically). */
@Injectable()
export class RoutesService {
  constructor(
    private readonly db: DatabaseClient,
    private readonly tx: TransactionManager,
    private readonly routes: RoutesRepository,
    private readonly events: RouteRegistryEvents,
  ) {}

  async create(def: RouteDefinition, actor: string): Promise<Route> {
    const valid = this.validate(def);
    try {
      return await this.tx.run(async (t) => {
        const id = await this.routes.insert(t, valid, actor);
        return (await this.routes.findById(t, id)) as Route;
      });
    } catch (error) {
      throw this.translate(error);
    } finally {
      this.events.changed();
    }
  }

  async get(id: string): Promise<Route> {
    const found = await this.routes.findById(this.db, id);
    if (!found) throw notFound('Route');
    return found;
  }

  list(query: RouteListQuery): Promise<Route[]> {
    return this.routes.list(this.db, query);
  }

  /** Full replacement of the route definition, including its parameter set. */
  async replace(id: string, def: RouteDefinition, actor: string): Promise<Route> {
    const valid = this.validate(def);
    try {
      return await this.tx.run(async (t) => {
        if (!(await this.routes.replace(t, id, valid, actor))) throw notFound('Route');
        return (await this.routes.findById(t, id)) as Route;
      });
    } catch (error) {
      throw this.translate(error);
    } finally {
      this.events.changed();
    }
  }

  private validate(def: RouteDefinition): RouteDefinition {
    try {
      return assertValidRouteDefinition(def);
    } catch (error) {
      if (error instanceof RouteDefinitionError) {
        throw invalid('Invalid route definition', error.issues);
      }
      throw error;
    }
  }

  private translate(error: unknown): unknown {
    if (error instanceof DatabaseError && error.meta.constraint) {
      const mapped = CONSTRAINT_MESSAGES[error.meta.constraint];
      if (mapped) return mapped();
    }
    return error;
  }
}
