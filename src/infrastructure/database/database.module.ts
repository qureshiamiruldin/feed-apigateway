import {
  Inject,
  Injectable,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import pg from 'pg';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/configuration.js';
import { HealthModule } from '../../modules/health/health.module.js';
import { ReadinessService } from '../../modules/health/readiness.service.js';
import { DatabaseClient } from './database.client.js';
import { buildPoolConfig } from './database.config.js';
import { toDatabaseError } from './database.errors.js';
import { PG_POOL } from './database.tokens.js';
import { TransactionManager } from './transaction.manager.js';

/** Wires pool error reporting, the readiness check and pool shutdown. */
@Injectable()
class DatabaseLifecycle implements OnModuleInit, OnApplicationShutdown {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly db: DatabaseClient,
    private readonly readiness: ReadinessService,
    @InjectPinoLogger('Database') private readonly logger: PinoLogger,
  ) {}

  onModuleInit(): void {
    // An idle client erroring (e.g. server restart) must not crash the process.
    this.pool.on('error', (error) => {
      this.logger.error({ err: toDatabaseError(error) }, 'Idle database client error');
    });
    this.readiness.register('database', () => this.db.ping());
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
    this.logger.info('Database pool closed');
  }
}

/**
 * PostgreSQL access via node-postgres. One Pool per process; connections are
 * opened lazily, so startup does not fail when the DB is down — readiness does.
 */
@Module({
  imports: [HealthModule],
  providers: [
    {
      provide: PG_POOL,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): pg.Pool => new pg.Pool(buildPoolConfig(config.database)),
    },
    DatabaseClient,
    TransactionManager,
    DatabaseLifecycle,
  ],
  exports: [DatabaseClient, TransactionManager],
})
export class DatabaseModule {}
