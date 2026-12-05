import { Body, Controller, Get, InternalServerErrorException, Module, Post } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import Type from 'typebox';
import { createApp } from '../src/app.factory.js';
import { AppModule } from '../src/app.module.js';
import { TypeBoxValidationPipe } from '../src/common/validation/typebox-validation.pipe.js';
import { type AppConfig, loadConfig } from '../src/config/configuration.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EchoSchema = Type.Object({ name: Type.String({ minLength: 1 }) });

/** Test-only routes mounted on the real application wiring. */
@Controller('__test')
class TestController {
  @Get('crash')
  crash(): never {
    throw new Error('db password=hunter2 at host internal-db.local');
  }

  @Get('explicit-500')
  explicit500(): never {
    throw new InternalServerErrorException('SELECT secret FROM internal_table');
  }

  @Post('echo')
  echo(@Body(new TypeBoxValidationPipe(EchoSchema)) body: { name: string }): { name: string } {
    return body;
  }
}

async function boot(env: Record<string, string> = {}): Promise<NestFastifyApplication> {
  const config: AppConfig = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    BODY_LIMIT_BYTES: '1024',
    // Deliberately unreachable DB: e2e must not need PostgreSQL.
    // (Real-DB readiness is covered by test/integration.)
    DB_HOST: '127.0.0.1',
    DB_PORT: '1',
    DB_NAME: 'unreachable',
    DB_USER: 'nobody',
    DB_PASSWORD: 'not-a-real-password',
    DB_CONNECTION_TIMEOUT_MS: '500',
    ...env,
  });
  @Module({ imports: [AppModule.forRoot(config)], controllers: [TestController] })
  class TestRootModule {}

  const app = await createApp(config, TestRootModule);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

describe('Application (e2e)', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    app = await boot();
  });
  afterAll(async () => {
    await app.close();
  });

  it('boots on the Fastify adapter', () => {
    expect(app.getHttpAdapter().getType()).toBe('fastify');
  });

  describe('health', () => {
    it('GET /health/live -> 200', async () => {
      const res = await app.inject({ method: 'GET', url: '/health/live' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ status: 'ok' });
    });

    it('GET /health/ready -> 503 when the database is unreachable, without details', async () => {
      const res = await app.inject({ method: 'GET', url: '/health/ready' });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ status: 'not_ready', checks: { database: 'down' } });
      expect(res.body).not.toMatch(/ECONNREFUSED|127\.0\.0\.1|unreachable/);
    });

    it('GET /health/live stays 200 while the database is down', async () => {
      const res = await app.inject({ method: 'GET', url: '/health/live' });
      expect(res.statusCode).toBe(200);
    });
  });

  describe('request id', () => {
    it('generates a UUID and returns it in x-request-id', async () => {
      const res = await app.inject({ method: 'GET', url: '/health/live' });
      expect(res.headers['x-request-id']).toMatch(UUID);
    });

    it('propagates a well-formed inbound id', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/health/live',
        headers: { 'x-request-id': 'ingress-abc.123' },
      });
      expect(res.headers['x-request-id']).toBe('ingress-abc.123');
    });

    it('replaces a malformed inbound id', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/health/live',
        headers: { 'x-request-id': 'bad id <script>' },
      });
      expect(res.headers['x-request-id']).toMatch(UUID);
    });
  });

  describe('error responses', () => {
    it('unknown route -> 404 standard shape, requestId matches header', async () => {
      const res = await app.inject({ method: 'GET', url: '/does-not-exist?token=QSECRET' });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({
        statusCode: 404,
        code: 'NOT_FOUND',
        message: 'Not Found',
        requestId: res.headers['x-request-id'],
      });
      // The raw URL (which may carry tokens) must not be reflected back.
      expect(res.body).not.toMatch(/QSECRET|does-not-exist/);
    });

    it('unexpected error -> generic 500 without internals', async () => {
      const res = await app.inject({ method: 'GET', url: '/__test/crash' });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toMatchObject({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Internal Server Error',
      });
      expect(res.body).not.toMatch(/hunter2|internal-db|password|at /);
    });

    it('explicit 5xx HttpException message is not leaked', async () => {
      const res = await app.inject({ method: 'GET', url: '/__test/explicit-500' });
      expect(res.statusCode).toBe(500);
      expect(res.body).not.toMatch(/SELECT|internal_table/);
    });

    it('malformed JSON -> 400 standard shape without parser details', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/__test/echo',
        headers: { 'content-type': 'application/json' },
        payload: '{"name":',
      });
      expect(res.statusCode).toBe(400);
      // Fastify's fixed message ("Body is not valid JSON ...") is acceptable;
      // parser internals (token, position, stack) are not.
      expect(res.json()).toMatchObject({ statusCode: 400, code: 'BAD_REQUEST' });
      expect(res.body).not.toMatch(/Unexpected token|Unexpected end|position \d|\bat \w/);
    });

    it('body over BODY_LIMIT_BYTES -> 413 standard shape', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/__test/echo',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ name: 'a'.repeat(2048) }),
      });
      expect(res.statusCode).toBe(413);
      expect(res.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    });
  });

  describe('validation', () => {
    it('valid body passes the TypeBox pipe', async () => {
      const res = await app.inject({ method: 'POST', url: '/__test/echo', payload: { name: 'x' } });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toEqual({ name: 'x' });
    });

    it('invalid body -> 400 with field details', async () => {
      const res = await app.inject({ method: 'POST', url: '/__test/echo', payload: { name: '' } });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'BAD_REQUEST',
        message: 'Validation failed',
        details: [{ path: '/name' }],
      });
    });
  });

  describe('security headers', () => {
    it('sets helmet headers and no CORS allow-origin', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/health/live',
        headers: { origin: 'https://evil.example' },
      });
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toContain("default-src 'none'");
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('does not serve /docs when Swagger is disabled', async () => {
      const res = await app.inject({ method: 'GET', url: '/docs' });
      expect(res.statusCode).toBe(404);
    });
  });
});

describe('Swagger enabled (e2e)', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    app = await boot({ SWAGGER_ENABLED: 'true' });
  });
  afterAll(async () => {
    await app.close();
  });

  it('serves the OpenAPI document with TypeBox-derived health schemas', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs-json' });
    expect(res.statusCode).toBe(200);
    const doc = res.json<{ paths: Record<string, unknown> }>();
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining(['/health/live', '/health/ready']),
    );
  });

  it('serves the UI', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs' });
    expect(res.statusCode).toBe(200);
  });
});

describe('Admin API exposure (e2e)', () => {
  it('is not registered when no admin key is configured', async () => {
    const app = await boot();
    try {
      const res = await app.inject({ method: 'GET', url: '/admin/v1/routes' });
      expect(res.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('requires the admin key when configured (checked before any DB access)', async () => {
    const app = await boot({ ADMIN_API_KEY_SHA256: 'a'.repeat(64) });
    try {
      for (const url of ['/admin/v1/routes', '/admin/v1/services']) {
        const res = await app.inject({ method: 'GET', url, headers: { 'x-admin-api-key': 'x' } });
        expect(res.statusCode).toBe(401);
        expect(res.json()).toMatchObject({ code: 'UNAUTHORIZED' });
      }
    } finally {
      await app.close();
    }
  });
});
