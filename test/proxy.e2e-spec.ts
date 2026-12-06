import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApp } from '../src/app.factory.js';
import { AppModule } from '../src/app.module.js';
import { loadConfig } from '../src/config/configuration.js';

/**
 * Boots the real app with PROXY_ENABLED=true so the catch-all controller is
 * registered on Fastify. The DB is unreachable, so the route table never
 * loads: proxied paths must reach ProxyService and answer 503.
 */
describe('Proxy enabled (e2e)', () => {
  let app: NestFastifyApplication;
  let keyDir: string;

  beforeAll(async () => {
    keyDir = mkdtempSync(join(tmpdir(), 'gw-jwt-'));
    const keyPath = join(keyDir, 'public.pem');
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    writeFileSync(keyPath, publicKey.export({ type: 'spki', format: 'pem' }));

    const config = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DB_HOST: '127.0.0.1',
      DB_PORT: '1',
      DB_NAME: 'unreachable',
      DB_USER: 'nobody',
      DB_PASSWORD: 'not-a-real-password',
      DB_CONNECTION_TIMEOUT_MS: '500',
      PROXY_ENABLED: 'true',
      JWT_PUBLIC_KEY_PATH: keyPath,
      JWT_ISSUER: 'https://iam.test',
      JWT_AUDIENCE: 'feed-gateway',
      // Unreachable Redis: startup, requests and shutdown must not block on it.
      REDIS_URL: 'redis://127.0.0.1:1',
    });
    app = await createApp(config, AppModule.forRoot(config));
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
    rmSync(keyDir, { recursive: true, force: true });
  });

  it('keeps gateway-owned routes ahead of the catch-all', async () => {
    const res = await app.inject({ method: 'GET', url: '/health/live' });
    expect(res.statusCode).toBe(200);
  });

  it.each([
    ['GET', '/v1/customers/42'],
    ['POST', '/v1/orders'],
    ['DELETE', '/a/b/c'],
  ] as const)('routes %s %s to the proxy', async (method, url) => {
    const res = await app.inject({
      method,
      url,
      ...(method === 'POST' ? { payload: { a: 1 } } : {}),
    });
    expect(res.statusCode).toBe(503);
    const body = res.json<{ statusCode: number; requestId: unknown }>();
    expect(body.statusCode).toBe(503);
    expect(typeof body.requestId).toBe('string');
  });

  it('reports not-ready while the route table is not loaded', async () => {
    const res = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(503);
  });
});
