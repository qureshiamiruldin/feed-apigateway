# Phase 5 — Proxy Engine & JWT Authentication: Design

Status: **APPROVED with decisions in §0** · 2026-12-06

## 0. Decisions (2026-12-06)

| Question              | Decision                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| JWT verification key  | Static public key (PEM file via `JWT_PUBLIC_KEY_PATH`; optional `JWT_PUBLIC_KEY_NEXT_PATH` for rotation overlap). Asymmetric algorithms only. No JWKS. |
| Identity to upstreams | Forward the original `Authorization: Bearer` header unchanged.                                                                                         |
| Upstream 5xx          | Status kept, body replaced by the gateway's standard error.                                                                                            |
| Cookies               | `Cookie` request header dropped; `Set-Cookie` responses pass back.                                                                                     |
| Rate limiting         | In-house fixed-window limiter executed after authentication (keyed by `sub`); `@fastify/rate-limit` not used because it runs before route handlers.    |
| Unknown params        | Allowed and forwarded (registry describes required/typed inputs only).                                                                                 |

## 1. Scope

**In scope**

- Forward requests that match an **active route** of an **active registered service** to that
  service, streaming the response back.
- Route matching (method + path template) with deterministic precedence; 404 / 405 handling.
- **JWT authentication** (signature, `iss`, `aud`, `exp`/`nbf`, algorithm allowlist) on routes that
  require it — deny by default.
- Per-route parameter validation from `route_params` (path, query, header, top-level JSON body).
- Header policy, upstream timeouts, cancellation, limited safe retries, SSRF controls at connect
  time, error mapping, per-instance rate limiting, observability.

**Out of scope (later phases / separate approval)**

- Authorization: roles, tenant/client membership, policies (Phase 6). Phase 5 only establishes
  _who_ the caller is.
- Streaming request bodies (uploads are buffered up to `BODY_LIMIT_BYTES`; responses stream).
- Distributed rate limiting (needs Redis — not approved), circuit breakers, caching, WebSockets,
  gRPC, request/response body transformation.

## 2. Request pipeline

```
client ─▶ Fastify (body limit, request id)
       ─▶ 1. Route match ............ 404 / 405 (+Allow)
       ─▶ 2. Authenticate (JWT) ..... 401 (WWW-Authenticate: Bearer)
       ─▶ 3. Rate limit ............. 429 (+Retry-After)
       ─▶ 4. Validate params ........ 400 (details)
       ─▶ 5. Build upstream request (URL, headers, body)
       ─▶ 6. Forward (undici) ....... 502 / 503 / 504 on gateway-side failure
       ─▶ 7. Stream response back (filtered headers)
```

Implemented as a Nest controller with a catch-all handler (`@All('*path')`) plus small,
individually tested services. Gateway-owned routes (`/health`, `/admin`, `/docs`) are registered
as static routes and win over the catch-all; the registry already forbids those prefixes.

### 2.1 Route table (in-memory)

- Loaded at startup from active routes joined to active services; **refreshed every
  `ROUTE_CACHE_REFRESH_MS` (default 30 s)** and immediately after an admin change on the same
  instance. Other instances converge within one refresh interval (PostgreSQL `LISTEN/NOTIFY` can
  make this instant later).
- If the DB is unreachable, the last good table keeps serving; readiness reports `routes: down`
  only if no table was ever loaded.
- Compiled per route at load time: segment matcher, TypeBox validators, upstream URL template.

### 2.2 Matching rules

- Exact method match; path compared segment by segment on the **decoded** path.
- Precedence: more literal segments win, left to right
  (`/v1/customers/me` beats `/v1/customers/{id}`). Uniqueness of equivalent templates is already
  enforced by the DB (`method + path_key`).
- Path exists but method doesn't → **405** with `Allow`. No match → **404** (standard body).
- Rejected before matching (400): encoded slashes (`%2F`), dot segments (`.`/`..`, also encoded),
  empty segments, invalid UTF-8.

### 2.3 JWT authentication (library: `jose`)

- Route column `auth_mode`: `jwt` (default) | `none` (public routes, explicit opt-out).
- `Authorization: Bearer <token>` only; tokens in query strings/cookies are not accepted.
- Verification: signature via **JWKS URL** (cached, refreshed on unknown `kid` → key rotation
  works without restarts) or a static public key; algorithm allowlist (default `RS256`, `ES256`;
  `none` and HS* rejected unless explicitly configured); `iss`, `aud` required; `exp` required;
  `nbf`/`iat` checked with small clock tolerance (default 30 s).
- Result: a verified `subject` (`sub`) and claims attached to the request for logging (subject
  only — never the token) and for Phase 6 authorization.
- Failures → **401** with generic message; reason (expired, bad signature, wrong audience) is
  logged at `warn`, not returned.

### 2.4 Parameter validation

- One TypeBox schema per location, compiled when the route table loads:
  path (always required), query (with string→type coercion), headers (lower-case names),
  body (top-level fields of a JSON object; `Content-Type: application/json` required when body
  params exist).
- Undeclared query/header/body fields are **allowed and forwarded** (the registry describes
  required/typed inputs, not an exhaustive contract). _Alternative: reject unknown — stricter,
  but every upstream field must then be registered._
- The raw request body is forwarded byte-for-byte (Nest `rawBody`), so signatures/hashes computed
  by clients still verify; the parsed copy is used only for validation.

### 2.5 Upstream request

- **URL** = service `base_url` + (`upstream_path` ?? `path`) with placeholders replaced by
  `encodeURIComponent(value)` + the client's raw query string. The client `Host` header is never
  used to choose a destination.
- **Request headers — allowlist**: `accept`, `accept-encoding`, `accept-language`,
  `authorization` (forwarded as-is; see Q3), `cache-control`, `content-type`, `content-encoding`,
  `if-match`, `if-none-match`, `if-modified-since`, `if-unmodified-since`, `range`, `user-agent`,
  plus header names declared in the route's params. Everything else is dropped, including
  hop-by-hop headers, `cookie` (see Q-list), client `x-forwarded-*`, and any identity-looking
  headers.
- **Added**: `x-request-id`, `x-forwarded-for` (socket address; `trustProxy` stays off until the
  AWS ingress is defined), `x-forwarded-proto`, `x-forwarded-host`.
- **No redirects followed** (`maxRedirections: 0`).

### 2.6 Upstream response

- Status passed through for 1xx–4xx. **5xx bodies are replaced** with the gateway's standard
  error (status kept, `code` from status) to avoid leaking upstream internals (see Q4).
- **Response headers — allowlist**: `content-type`, `content-length`, `content-encoding`,
  `content-language`, `content-disposition`, `content-range`, `accept-ranges`, `cache-control`,
  `etag`, `last-modified`, `expires`, `vary`, `retry-after`, `set-cookie`, `link`, `location`.
  `location` pointing at the upstream origin is rewritten to the public path or dropped.
- Body is **streamed** with backpressure (`pipeline`); no buffering.

### 2.7 Timeouts, cancellation, retries

| Setting                            | Default | Meaning                                  |
| ---------------------------------- | ------- | ---------------------------------------- |
| `PROXY_CONNECT_TIMEOUT_MS`         | 2 000   | TCP/TLS connect                          |
| `PROXY_HEADERS_TIMEOUT_MS`         | 10 000  | time to first response headers           |
| `PROXY_BODY_TIMEOUT_MS`            | 30 000  | max idle gap while streaming the body    |
| `PROXY_MAX_CONNECTIONS_PER_ORIGIN` | 64      | keep-alive pool size per upstream origin |

- Client disconnect aborts the upstream request (`AbortSignal`), freeing the connection.
- **Retry**: at most 1, only for `GET`/`HEAD`/`OPTIONS`, only when the failure happened
  **before any request bytes were sent** (connect refused/reset, DNS). Never for POST/PUT/PATCH/
  DELETE, never after a response started.
- Mapping: connect/DNS failure → **502**; headers timeout → **504**; service inactive / route
  table unavailable → **503**.

### 2.8 SSRF controls

- Destinations come only from the admin registry (Phase 4 already rejects credentials,
  link-local/metadata hosts, non-http(s) schemes).
- **At connect time** a custom DNS lookup checks every resolved address and blocks link-local
  (`169.254.0.0/16`, `fe80::/10`), unspecified (`0.0.0.0`, `::`), multicast, broadcast and
  known metadata addresses — defeating DNS rebinding. Loopback blocked unless
  `UPSTREAM_ALLOW_LOOPBACK=true` (development/tests). Private ranges allowed (internal services).

### 2.9 Rate limiting (in-house, in-memory, after authentication)

- Key: JWT `sub` when authenticated, else client IP. Defaults `RATE_LIMIT_MAX=300` per
  `RATE_LIMIT_WINDOW_MS=60000`. **Per instance** — N instances allow N× the limit until a shared
  store is approved. 429 with `Retry-After`; health endpoints exempt.

### 2.10 Observability

- One access log line per proxied request: request id, route id/name, service name, method,
  matched template (not the raw path), status, upstream status, upstream latency, total latency,
  subject (`sub`). Never tokens, query strings, headers or bodies.
- Readiness adds `routes` (table loaded). Upstream health is not part of gateway readiness
  (one bad upstream must not take the gateway out of rotation).
- Metrics/tracing vendors remain out of scope; timing data is structured for OpenTelemetry later.

## 3. Changes to existing parts

- **Migration `0003`**: `routes.auth_mode varchar(10) NOT NULL DEFAULT 'jwt'
CHECK (auth_mode IN ('jwt','none'))`. Admin API/schemas gain `authMode`.
- **Config** (validated, documented in `.env.example`): `PROXY_*` timeouts/pool,
  `ROUTE_CACHE_REFRESH_MS`, `UPSTREAM_ALLOW_LOOPBACK`, `JWT_ISSUER`, `JWT_AUDIENCE`,
  `JWT_JWKS_URL` **or** `JWT_PUBLIC_KEY_PEM`, `JWT_ALGORITHMS`, `JWT_CLOCK_TOLERANCE_S`,
  `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS`. Startup fails if proxying is enabled without JWT
  settings.
- `NestFactory.create(..., { rawBody: true })` and a buffered parser for non-JSON content types
  (bounded by `BODY_LIMIT_BYTES`).

## 4. Dependencies (verified 2026-12-06)

| Package  | Version | Why                                                                                         | Alternative considered                                                                     |
| -------- | ------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `undici` | 8.14.1  | HTTP client: keep-alive pools, streaming, timeouts, custom DNS lookup, abort. Node ≥22.19 ✓ | `@fastify/reply-from` 12 (bundles undici 7; less control over header allowlists/SSRF hook) |
| `jose`   | 6.3.0   | JWT/JWKS verification, key rotation, alg allowlist, zero deps                               | `jsonwebtoken` (no JWKS, older API)                                                        |

Dev: none required; integration tests start local upstream servers with `node:http`.

## 5. Testing plan

- **Unit**: matcher precedence & 404/405; path normalisation attacks (`%2e%2e`, `%2F`, `//`);
  URL builder encoding; header allow/strip lists; IP classifier (IPv4/IPv6/mapped); JWT verifier
  with locally generated keys (valid, expired, nbf, wrong iss/aud, wrong key, `alg: none`,
  HS-for-RS confusion, unknown `kid` → JWKS refresh); retry eligibility; error mapping.
- **Integration** (real PostgreSQL + local upstreams): end-to-end proxy; large streamed response;
  backpressure; upstream slow headers → 504; connection refused → 502 (+1 retry for GET only);
  client abort cancels upstream; 5xx body replaced; header stripping both ways; param validation;
  inactive route/service → 404/503; route table refresh; 429.
- **Load (manual, before production)**: `autocannon` baseline against a local echo upstream;
  report p50/p99 latency and throughput; no performance claims until measured.

## 6. Delivery plan (each step = tests green, then report)

1. Migration 0003 + config + JWT verifier (unit-tested).
2. Route table loader + matcher.
3. Upstream client (undici, SSRF lookup, timeouts, retries) + header/URL builders.
4. Proxy controller wiring, validation, rate limiting, observability.
5. Integration test suite + README/`.env.example` + phase report.

## 7. Open questions

See the questions asked alongside this document (JWT issuer/keys, identity forwarding,
upstream 5xx policy, cookie forwarding, unknown-parameter policy).
