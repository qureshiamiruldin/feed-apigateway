-- Baseline: the route tables exactly as they existed before migrations were
-- introduced (captured from the local api_gateway database, 2026-12-05).
-- Existing databases are marked with `migrate baseline 0001` (not executed);
-- new databases (tests, fresh environments) execute this file.
--
-- DO NOT EDIT. Applied migrations are checksum-verified. Change the schema in
-- a new file (0002_...). The route/proxy schema redesign is pending (Phase 4).

CREATE TABLE routes (
  id           bigint GENERATED ALWAYS AS IDENTITY,
  name         varchar(150) NOT NULL,
  url          text         NOT NULL,
  http_methods text[]       NOT NULL,
  status       varchar(30)  NOT NULL DEFAULT 'active',
  added_on     timestamptz  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  added_by     varchar(100),
  service_name varchar(150) NOT NULL,
  CONSTRAINT routes_pkey PRIMARY KEY (id)
);

CREATE TABLE route_params (
  route_id    bigint       NOT NULL,
  param_name  varchar(150) NOT NULL,
  data_type   varchar(50)  NOT NULL,
  location    varchar(20)  NOT NULL,
  is_required boolean      NOT NULL DEFAULT false,
  CONSTRAINT route_params_pkey PRIMARY KEY (route_id, param_name, location),
  CONSTRAINT fk_route_params_route FOREIGN KEY (route_id) REFERENCES routes (id) ON DELETE CASCADE,
  CONSTRAINT chk_param_location CHECK (location IN ('path', 'query', 'body', 'header'))
);
