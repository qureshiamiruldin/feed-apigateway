-- Phase 5: per-route authentication mode. Deny by default: every route
-- requires a valid JWT unless explicitly marked public ('none').
ALTER TABLE routes
  ADD COLUMN auth_mode varchar(10) NOT NULL DEFAULT 'jwt',
  ADD CONSTRAINT chk_routes_auth_mode CHECK (auth_mode IN ('jwt', 'none'));
