import { Logger } from '@nestjs/common';
import { createApp } from './app.factory.js';
import { type AppConfig, ConfigValidationError, loadConfig } from './config/configuration.js';
import { readEnvironment } from './config/env.loader.js';

const logger = new Logger('Bootstrap');

/** Ensures a stuck shutdown cannot hang the process (and the deploy) forever. */
function armShutdownDeadline(config: AppConfig): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      logger.log(`${signal} received, shutting down`);
      setTimeout(() => {
        logger.error(`Graceful shutdown exceeded ${config.shutdownTimeoutMs}ms, forcing exit`);
        process.exit(1);
      }, config.shutdownTimeoutMs).unref();
    });
  }
}

function installFatalHandlers(): void {
  process.on('unhandledRejection', (reason: unknown) => {
    logger.fatal(reason instanceof Error ? reason.stack : 'Unhandled promise rejection');
    process.exit(1);
  });
  process.on('uncaughtException', (error: Error) => {
    logger.fatal(error.stack);
    process.exit(1);
  });
}

async function bootstrap(): Promise<void> {
  const config = loadConfig(readEnvironment());
  installFatalHandlers();
  armShutdownDeadline(config);

  const app = await createApp(config);
  await app.listen({ host: config.http.host, port: config.http.port });
  logger.log(`API Gateway listening on ${config.http.host}:${config.http.port}`);
}

bootstrap().catch((error: unknown) => {
  // Config errors list variable names and rules only, never values.
  const message =
    error instanceof ConfigValidationError
      ? error.message
      : error instanceof Error
        ? (error.stack ?? error.message)
        : 'Startup failed';
  logger.fatal(message);
  process.exit(1);
});
