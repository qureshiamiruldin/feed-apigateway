# feed-apigateway

Feedonomics API Gateway — NestJS 12 on the Fastify adapter, TypeScript (strict, ESM).

> Foundation stage. Not production-ready: no auth, proxying, validated config or database yet.

## Requirements

- Node.js `24.13.1` (see `.nvmrc`; `engine-strict` is enabled)
- npm 11

## Setup

```sh
npm ci
cp .env.example .env   # local only; never commit .env
```

## Scripts

| Script              | Purpose                                              |
| ------------------- | ---------------------------------------------------- |
| `npm run start:dev` | Compile in watch mode and restart on change          |
| `npm run build`     | Production build to `dist/`                          |
| `npm start`         | Run the built app                                    |
| `npm test`          | Unit tests (`src/**/*.spec.ts`, no network/DB)       |
| `npm run test:e2e`  | In-process HTTP tests (`test/**/*.e2e-spec.ts`)      |
| `npm run lint`      | ESLint (type-aware)                                  |
| `npm run format`    | Prettier                                             |
| `npm run verify`    | format check + lint + typecheck + unit + e2e + build |

## Configuration

All settings come from environment variables (see `.env.example`), validated at startup with
TypeBox. Invalid or missing values stop the process with a list of offending variable names
(values are never printed). A local `.env` file is read if present; real environment variables
take precedence.

## Database (PostgreSQL 18, `pg`, no ORM)

- One `pg.Pool` per process (`src/infrastructure/database`). Connections open lazily; a DB outage
  makes `/health/ready` return 503 but does not stop the process or fail liveness.
- Repositories depend on `SqlExecutor.query(text, values, { label })`. SQL stays explicit; values
  always go in `values` as `$1, $2…`. Never interpolate input. Dynamic identifiers only via
  `quoteIdentifier()` / `pickAllowed()`.
- `TransactionManager.run(tx => …, { isolationLevel?, readOnly? })` keeps all statements on one
  connection, commits or rolls back, always releases, and rejects nesting.
- Driver errors become `DatabaseError` (`kind`, `retryable`, schema metadata only — PostgreSQL error
  messages/details can contain row values and are discarded).
- Pool sizing: `DB_POOL_MAX × gateway processes + other clients` must stay below the server's
  `max_connections` minus a reserve. Tune from measured load; the default (10) is a dev default.
- Note: `bigint` columns are returned as strings by `pg` (no precision loss); map explicitly.

### Migrations

Forward-only SQL files in `migrations/NNNN_description.sql`, applied in order, each in its own
transaction, recorded in `schema_migrations` with a checksum. **Never edit an applied migration**
(the runner refuses); add a new file. A PostgreSQL advisory lock serialises concurrent runners.

```sh
npm run migrate -- status          # read-only
npm run migrate -- up              # apply pending
npm run migrate -- baseline 0001   # mark pre-existing schema as applied (empty ledger only)
```

### Tests

- `npm test` — unit, no database.
- `npm run test:e2e` — HTTP-level, uses a deliberately unreachable database.
- `npm run test:int` — real PostgreSQL. Uses `TEST_DB_NAME` (default `<DB_NAME>_test`, must end in
  `_test`; created if missing) and a throwaway schema per test file. Never touches `DB_NAME`.

## Route registry (Phase 4)

Tables (`migrations/0002_route_registry_redesign.sql`):

- `services` — admin-controlled upstream registry: `name` (slug, unique), `base_url`
  (http/https, no credentials/query/fragment, no link-local/metadata hosts), `status`.
- `routes` — one HTTP method per row: public `path` template (`/v1/customers/{id}`),
  `service_id` → `services`, optional `upstream_path` rewrite, `status` (`active` | `inactive`).
  `(method, path)` is unique with parameter names ignored (`{id}` ≡ `{key}`).
  `/admin`, `/health`, `/docs` are reserved prefixes.
- `route_params` — `location` (`path|query|header|body`), `data_type`
  (`string|integer|number|boolean|uuid`), `is_required`. Every `{placeholder}` needs a required
  `path` param; header names are stored lower-case; GET/HEAD/DELETE/OPTIONS have no body params.

Admin API (routes also accept `authMode` and `requiredScopes`; only registered when `ADMIN_API_KEY_SHA256` is set; send `x-admin-api-key`):

| Method & path                     | Purpose                                        |
| --------------------------------- | ---------------------------------------------- |
| `POST /admin/v1/services`         | Register a service                             |
| `GET /admin/v1/services`          | List (`status`, `limit` ≤ 100, `after` cursor) |
| `GET/PUT /admin/v1/services/{id}` | Read / replace                                 |
| `POST /admin/v1/routes`           | Create a route with its params                 |
| `GET /admin/v1/routes`            | List (`serviceId`, `status`, `method`, cursor) |
| `GET/PUT /admin/v1/routes/{id}`   | Read / replace (params replaced atomically)    |

Errors: 400 schema violation, 401 bad key, 404 unknown id, 409 duplicate name / equivalent
route, 422 rule violation (with `details`). Routes are not deleted; set `status: inactive`.

## Proxy and authorization (Phases 5-6)

Enabled with `PROXY_ENABLED=true` (needs `JWT_PUBLIC_KEY_PATH`, `JWT_ISSUER`, `JWT_AUDIENCE`; see
`.env.example`). Every path not owned by the gateway is matched against active routes of active
services, held in memory and reloaded every `ROUTE_CACHE_REFRESH_MS` and after admin changes.

Request pipeline: path normalisation (400 on `..`, `%2F`, `//`) -> route match (404 / 405 with
`Allow`) -> JWT check on `authMode: jwt` routes (401) -> rate limit (429 with `Retry-After`) ->
scope check (403 `insufficient_scope`) -> param validation (400) -> upstream call (502 unreachable,
504 timeout, generic error for upstream 5xx).

- **Routes** carry `authMode` (`jwt` default | `none`) and `requiredScopes` (token `scope` claim must
  contain all of them; empty = any valid token). Migrations `0003`, `0004`.
- **Tokens**: RS/ES-signed only, static PEM key (+ optional rotation key), `iss`, `aud`, `exp`, `sub`
  required. The `Authorization` header is forwarded unchanged.
- **Identity headers**: upstreams receive `x-user-id` and `x-user-scopes` from the verified token;
  client-sent `x-user-*` headers are always stripped.
- **Headers**: allowlisted both ways; cookies and hop-by-hop headers dropped; `x-request-id` and
  `x-forwarded-*` set by the gateway; upstream `Location` rewritten to hide internal hosts.
- **Upstream safety**: metadata, link-local, multicast and reserved addresses are refused at DNS
  and IP level; loopback only with `UPSTREAM_ALLOW_LOOPBACK=true` (never in production).
- **Redis (optional, `REDIS_URL`)**: rate-limit counters are shared by all instances (atomic Lua
  fixed window, keys `<prefix>rl:<sub|ip>`), and admin route changes are published on
  `<prefix>routes:changed` so every instance reloads immediately (messages carry no route data;
  the database stays the source of truth). If Redis is down or slow, the gateway falls back to
  per-instance limits and periodic refresh, never blocks startup, and resyncs on reconnect.
  Without `REDIS_URL`, limits are per instance and peers converge on `ROUTE_CACHE_REFRESH_MS`.

## Endpoints

- `GET /health/live` — process liveness; never checks dependencies.
- `GET /health/ready` — dependency readiness; `503` when a check fails or shutdown has begun.
- `GET /docs`, `/docs-json` — OpenAPI UI/spec, only when `SWAGGER_ENABLED=true` (refused in production).

## Conventions

- **Errors** always use `{ statusCode, code, message, requestId, details? }`. 5xx responses are
  generic; internals are logged, never returned.
- **Request IDs**: a well-formed inbound `x-request-id` is propagated, otherwise a UUID is
  generated. Returned in the `x-request-id` header and included in logs and error bodies.
- **Logs** are JSON (pino) with credential redaction; query strings, headers and bodies are not
  logged. Successful health probes are not logged.
- **Validation** uses `TypeBoxValidationPipe` with JSON Schema (static or built at runtime).
- **Security headers** via `@fastify/helmet`; CORS is disabled until origins are defined.

## Notes

- Nest 12 ships ESM-only, so this project is ESM (`"type": "module"`); relative imports use `.js` extensions.
- Jest runs ESM via Node's `--experimental-vm-modules` (an `ExperimentalWarning` is expected).
- `@nestjs/cli` is not used: `@nestjs/schematics` 12.0.1+ requires Node `>=24.15.0`. Builds use `tsc` directly.
