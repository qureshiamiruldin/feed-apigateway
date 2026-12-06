import 'reflect-metadata';
import helmet from '@fastify/helmet';
import type { DynamicModule, Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import type { AppConfig } from './config/configuration.js';
import { generateRequestId, REQUEST_ID_HEADER } from './infrastructure/logging/request-id.js';

/**
 * Builds the Nest application on the Fastify adapter without listening.
 * Shared by main.ts and e2e tests so both exercise the same HTTP setup.
 * `rootModule` lets tests wrap AppModule with test-only controllers.
 */
export async function createApp(
  config: AppConfig,
  rootModule: Type | DynamicModule = AppModule.forRoot(config),
): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter({
    bodyLimit: config.http.bodyLimitBytes,
    // Do not trust X-Forwarded-* until the AWS ingress topology is defined.
    trustProxy: false,
    // Request ids are generated/validated by us; Fastify must not trust the raw header.
    requestIdHeader: false,
    genReqId: generateRequestId,
    // Fastify's built-in logger stays off; nestjs-pino owns request logging.
    logger: false,
  });

  const app = await NestFactory.create<NestFastifyApplication>(rootModule, adapter, {
    bufferLogs: true,
    // Keep the exact JSON bytes so the proxy forwards bodies unchanged.
    rawBody: true,
  });
  app.useLogger(app.get(Logger));
  app.flushLogs();

  const fastify = app.getHttpAdapter().getInstance();
  // Other content types (forms, binary, text) are buffered as-is (bounded by bodyLimit)
  // so the proxy can forward them; JSON keeps Nest's parser.
  fastify.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => {
    done(null, body);
  });
  fastify.addHook('onRequest', async (request, reply) => {
    void reply.header(REQUEST_ID_HEADER, request.id);
  });

  await app.register(helmet, {
    // API-only: lock CSP down unless the Swagger UI (non-production) needs to render.
    contentSecurityPolicy: config.swaggerEnabled
      ? {
          directives: {
            defaultSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'"],
            imgSrc: ["'self'", 'data:'],
            scriptSrc: ["'self'"],
          },
        }
      : { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
  });

  // CORS intentionally not enabled until allowed origins are defined.

  if (config.swaggerEnabled) {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('Feedonomics API Gateway')
        .setVersion(process.env['npm_package_version'] ?? '0.0.0')
        .addApiKey({ type: 'apiKey', in: 'header', name: 'x-admin-api-key' }, 'admin-api-key')
        .build(),
    );
    SwaggerModule.setup('docs', app, document);
  }

  app.enableShutdownHooks();
  return app;
}
