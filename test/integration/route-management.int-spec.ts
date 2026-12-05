import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { loadConfig } from '../../src/config/configuration.js';
import { PG_POOL } from '../../src/infrastructure/database/database.tokens.js';
import { loadMigrationFiles } from '../../src/infrastructure/database/migrations/migration-files.js';
import { MigrationRunner } from '../../src/infrastructure/database/migrations/migration-runner.js';
import { setUpTestDatabase, type TestDatabase } from './test-database.js';

const KEY = 'integration-admin-key-0123456789abcdef';
const auth = { 'x-admin-api-key': KEY };

describe('Route management admin API (integration)', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    tdb = await setUpTestDatabase();
    await new MigrationRunner(tdb.pool, loadMigrationFiles(join(process.cwd(), 'migrations'))).up();

    const config = loadConfig({
      ...Object.fromEntries(Object.entries(process.env)),
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DB_NAME: tdb.config.database.name,
      DB_USER: tdb.config.database.user,
      DB_PASSWORD: tdb.config.database.password,
      DB_HOST: tdb.config.database.host,
      DB_PORT: String(tdb.config.database.port),
      ADMIN_API_KEY_SHA256: createHash('sha256').update(KEY).digest('hex'),
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config)] })
      .overrideProvider(PG_POOL)
      .useValue(tdb.pool)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
    await tdb.cleanup();
  });

  beforeEach(async () => {
    await tdb.pool.query('TRUNCATE route_params, routes, services RESTART IDENTITY CASCADE');
  });

  const post = (url: string, payload: object) =>
    app.inject({ method: 'POST', url, headers: auth, payload });
  const put = (url: string, payload: object) =>
    app.inject({ method: 'PUT', url, headers: auth, payload });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: auth });

  async function createService(name = 'customer-svc'): Promise<string> {
    const res = await post('/admin/v1/services', { name, baseUrl: `http://${name}:8080/` });
    expect(res.statusCode).toBe(201);
    return res.json<{ id: string }>().id;
  }

  const routeBody = (serviceId: string, overrides: object = {}) => ({
    name: 'get-customer',
    method: 'GET',
    path: '/v1/customers/{id}',
    serviceId,
    upstreamPath: '/customers/{id}',
    params: [
      { name: 'id', location: 'path', dataType: 'uuid', required: true },
      { name: 'include', location: 'query', dataType: 'string' },
      { name: 'X-Trace-Hint', location: 'header', dataType: 'string' },
    ],
    ...overrides,
  });

  describe('authentication', () => {
    it('rejects missing and wrong keys', async () => {
      expect((await app.inject({ method: 'GET', url: '/admin/v1/routes' })).statusCode).toBe(401);
      const wrong = await app.inject({
        method: 'GET',
        url: '/admin/v1/routes',
        headers: { 'x-admin-api-key': 'nope' },
      });
      expect(wrong.statusCode).toBe(401);
    });
  });

  describe('services', () => {
    it('creates with normalised base URL and audit fields', async () => {
      const res = await post('/admin/v1/services', {
        name: 'crm',
        baseUrl: 'HTTP://CRM.internal:8080/api/',
      });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({
        id: '1',
        name: 'crm',
        baseUrl: 'http://crm.internal:8080/api',
        status: 'active',
        addedBy: 'admin-api-key',
      });
    });

    it('rejects unsafe base URLs with details', async () => {
      const res = await post('/admin/v1/services', {
        name: 'meta',
        baseUrl: 'http://169.254.169.254/latest',
      });
      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({
        code: 'UNPROCESSABLE_ENTITY',
        details: [{ path: '/baseUrl' }],
      });
    });

    it('returns 409 on duplicate name', async () => {
      await createService('crm');
      const res = await post('/admin/v1/services', { name: 'crm', baseUrl: 'http://other:1' });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ message: 'A service with this name already exists' });
    });

    it('updates status via PUT and 404s unknown ids', async () => {
      const id = await createService();
      const res = await put(`/admin/v1/services/${id}`, {
        name: 'customer-svc',
        baseUrl: 'http://customer-svc:9090',
        status: 'inactive',
      });
      expect(res.json()).toMatchObject({ status: 'inactive', baseUrl: 'http://customer-svc:9090' });
      expect((await get('/admin/v1/services/999')).statusCode).toBe(404);
      expect((await get('/admin/v1/services/abc')).statusCode).toBe(400);
    });
  });

  describe('routes', () => {
    it('creates a route with params (headers lower-cased, ordered)', async () => {
      const serviceId = await createService();
      const res = await post('/admin/v1/routes', routeBody(serviceId));
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({
        method: 'GET',
        path: '/v1/customers/{id}',
        serviceId,
        upstreamPath: '/customers/{id}',
        status: 'active',
        params: [
          { name: 'x-trace-hint', location: 'header', dataType: 'string', required: false },
          { name: 'id', location: 'path', dataType: 'uuid', required: true },
          { name: 'include', location: 'query', dataType: 'string', required: false },
        ],
      });
    });

    it('422s on rule violations with every issue listed', async () => {
      const serviceId = await createService();
      const res = await post(
        '/admin/v1/routes',
        routeBody(serviceId, { path: '/v1/customers/{id}/{x}' }),
      );
      expect(res.statusCode).toBe(422);
      expect(
        res.json<{ details: { message: string }[] }>().details.map((d) => d.message),
      ).toContain('path placeholder {x} has no parameter definition');
    });

    it('400s on schema violations (unknown fields, bad method)', async () => {
      const serviceId = await createService();
      expect((await post('/admin/v1/routes', routeBody(serviceId, { extra: 1 }))).statusCode).toBe(
        400,
      );
      expect(
        (await post('/admin/v1/routes', routeBody(serviceId, { method: 'TRACE' }))).statusCode,
      ).toBe(400);
    });

    it('422s when serviceId is not registered', async () => {
      const res = await post('/admin/v1/routes', routeBody('424242'));
      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({ details: [{ path: '/serviceId' }] });
    });

    it('409s on an equivalent path for the same method, allows other methods', async () => {
      const serviceId = await createService();
      await post('/admin/v1/routes', routeBody(serviceId));
      const clash = await post(
        '/admin/v1/routes',
        routeBody(serviceId, {
          name: 'other-name',
          path: '/v1/customers/{customerId}',
          upstreamPath: null,
          params: [{ name: 'customerId', location: 'path', dataType: 'uuid', required: true }],
        }),
      );
      expect(clash.statusCode).toBe(409);
      expect(clash.json()).toMatchObject({
        message: 'A route with this method and an equivalent path already exists',
      });
      const del = await post(
        '/admin/v1/routes',
        routeBody(serviceId, {
          name: 'delete-customer',
          method: 'DELETE',
          params: [routeBody('1').params[0]],
        }),
      );
      expect(del.statusCode).toBe(201);
    });

    it('PUT replaces the param set atomically; a failed PUT changes nothing', async () => {
      const serviceId = await createService();
      const id = (await post('/admin/v1/routes', routeBody(serviceId))).json<{ id: string }>().id;
      await post(
        '/admin/v1/routes',
        routeBody(serviceId, { name: 'taken', path: '/v1/other', upstreamPath: null, params: [] }),
      );

      const ok = await put(
        `/admin/v1/routes/${id}`,
        routeBody(serviceId, {
          status: 'inactive',
          params: [{ name: 'id', location: 'path', dataType: 'integer', required: true }],
        }),
      );
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({
        status: 'inactive',
        params: [{ name: 'id', dataType: 'integer' }],
      });

      const failed = await put(`/admin/v1/routes/${id}`, routeBody(serviceId, { name: 'taken' }));
      expect(failed.statusCode).toBe(409);
      const after = (await get(`/admin/v1/routes/${id}`)).json<{
        name: string;
        params: unknown[];
      }>();
      expect(after.name).toBe('get-customer');
      expect(after.params).toHaveLength(1);
    });

    it('lists with keyset pagination and filters', async () => {
      const serviceId = await createService();
      for (const [i, method] of ['GET', 'POST', 'GET'].entries()) {
        const res = await post('/admin/v1/routes', {
          name: `r${i}`,
          method,
          path: `/v1/items${i}`,
          serviceId,
          params: [],
        });
        expect(res.statusCode).toBe(201);
      }
      const first = (await get('/admin/v1/routes?limit=2')).json<{
        items: { name: string }[];
        nextCursor: string;
      }>();
      expect(first.items.map((r) => r.name)).toEqual(['r0', 'r1']);
      const second = (await get(`/admin/v1/routes?limit=2&after=${first.nextCursor}`)).json<{
        items: { name: string }[];
        nextCursor: string | null;
      }>();
      expect(second.items.map((r) => r.name)).toEqual(['r2']);
      expect(second.nextCursor).toBeNull();
      const gets = (await get('/admin/v1/routes?method=GET')).json<{ items: unknown[] }>();
      expect(gets.items).toHaveLength(2);
      expect((await get('/admin/v1/routes?limit=500')).statusCode).toBe(400);
    });
  });

  describe('database constraints (defence in depth)', () => {
    it('rejects invalid rows even when the application is bypassed', async () => {
      const serviceId = await createService();
      const insert = (method: string, path: string) =>
        tdb.pool.query(
          `INSERT INTO routes (name, method, path, service_id, added_by, updated_by)
           VALUES ($1, $2, $3, $4, 'test', 'test')`,
          [`n-${method}-${path}`, method, path, serviceId],
        );
      await expect(insert('get', '/v1/x')).rejects.toMatchObject({ code: '23514' });
      await expect(insert('GET', 'no-slash')).rejects.toMatchObject({ code: '23514' });
      await expect(
        tdb.pool.query(
          `INSERT INTO services (name, base_url, added_by, updated_by) VALUES ('x-svc', 'ftp://x', 't', 't')`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
    });
  });
});
