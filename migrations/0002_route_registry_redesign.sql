-- Route registry redesign (Phase 4, approved 2026-12-05):
--  * `services`: admin-controlled upstream registry. Routes never store hosts,
--    so the gateway can only forward to registered base URLs (SSRF control).
--  * `routes`: one HTTP method per row; public `path` template separated from
--    the upstream (service + optional upstream_path rewrite).
--  * status limited to active | inactive.
--
-- The baseline tables are replaced. This is only safe because they are empty;
-- the guard below aborts the migration (and rolls back) if any row exists.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM route_params) OR EXISTS (SELECT 1 FROM routes) THEN
    RAISE EXCEPTION '0002 aborted: routes/route_params contain data; write a data-preserving migration instead';
  END IF;
END
$$;

DROP TABLE route_params;
DROP TABLE routes;

CREATE TABLE services (
  id         bigint GENERATED ALWAYS AS IDENTITY,
  name       varchar(100) NOT NULL,
  base_url   varchar(2048) NOT NULL,
  status     varchar(10)  NOT NULL DEFAULT 'active',
  added_on   timestamptz  NOT NULL DEFAULT now(),
  added_by   varchar(100) NOT NULL,
  updated_on timestamptz  NOT NULL DEFAULT now(),
  updated_by varchar(100) NOT NULL,
  CONSTRAINT services_pkey PRIMARY KEY (id),
  CONSTRAINT services_name_key UNIQUE (name),
  CONSTRAINT chk_services_name CHECK (name ~ '^[a-z][a-z0-9-]{1,99}$'),
  -- Defence in depth; full URL validation happens in the application.
  CONSTRAINT chk_services_base_url CHECK (base_url ~ '^https?://[^/?#@[:space:]]+(/[^?#[:space:]]*)?$'),
  CONSTRAINT chk_services_status CHECK (status IN ('active', 'inactive'))
);

CREATE TABLE routes (
  id            bigint GENERATED ALWAYS AS IDENTITY,
  name          varchar(150) NOT NULL,
  method        varchar(7)   NOT NULL,
  path          varchar(500) NOT NULL,
  -- Path with parameter names erased: /v1/x/{id} and /v1/x/{key} collide.
  path_key      varchar(500) GENERATED ALWAYS AS (regexp_replace(path, '\{[^}]*\}', '{}', 'g')) STORED,
  service_id    bigint       NOT NULL,
  upstream_path varchar(500),
  status        varchar(10)  NOT NULL DEFAULT 'active',
  added_on      timestamptz  NOT NULL DEFAULT now(),
  added_by      varchar(100) NOT NULL,
  updated_on    timestamptz  NOT NULL DEFAULT now(),
  updated_by    varchar(100) NOT NULL,
  CONSTRAINT routes_pkey PRIMARY KEY (id),
  CONSTRAINT routes_name_key UNIQUE (name),
  CONSTRAINT routes_method_path_key UNIQUE (method, path_key),
  CONSTRAINT fk_routes_service FOREIGN KEY (service_id) REFERENCES services (id) ON DELETE RESTRICT,
  CONSTRAINT chk_routes_method CHECK (method IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS')),
  CONSTRAINT chk_routes_path CHECK (path ~ '^(/([A-Za-z0-9._~-]+|\{[A-Za-z_][A-Za-z0-9_]{0,62}\}))+$'),
  CONSTRAINT chk_routes_upstream_path CHECK (upstream_path ~ '^(/([A-Za-z0-9._~-]+|\{[A-Za-z_][A-Za-z0-9_]{0,62}\}))+$'),
  CONSTRAINT chk_routes_status CHECK (status IN ('active', 'inactive'))
);

-- Supports FK checks on services and "routes of a service" queries.
CREATE INDEX routes_service_id_idx ON routes (service_id);

CREATE TABLE route_params (
  route_id    bigint       NOT NULL,
  location    varchar(6)   NOT NULL,
  param_name  varchar(100) NOT NULL,
  data_type   varchar(10)  NOT NULL,
  is_required boolean      NOT NULL DEFAULT false,
  CONSTRAINT route_params_pkey PRIMARY KEY (route_id, location, param_name),
  CONSTRAINT fk_route_params_route FOREIGN KEY (route_id) REFERENCES routes (id) ON DELETE CASCADE,
  CONSTRAINT chk_route_params_location CHECK (location IN ('path', 'query', 'header', 'body')),
  CONSTRAINT chk_route_params_data_type CHECK (data_type IN ('string', 'integer', 'number', 'boolean', 'uuid')),
  CONSTRAINT chk_route_params_name CHECK (
    (location = 'header' AND param_name ~ '^[a-z0-9][a-z0-9-]{0,99}$')
    OR (location <> 'header' AND param_name ~ '^[A-Za-z_][A-Za-z0-9_]{0,99}$')
  ),
  CONSTRAINT chk_route_params_path_required CHECK (location <> 'path' OR is_required)
);
