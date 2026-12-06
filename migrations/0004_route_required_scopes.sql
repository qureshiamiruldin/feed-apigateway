-- Phase 6: per-route OAuth2 scopes. A token must carry every listed scope.
-- Empty array = any valid token. Scopes only make sense on jwt routes.
ALTER TABLE routes
  ADD COLUMN required_scopes text[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT chk_routes_required_scopes CHECK (
    cardinality(required_scopes) <= 32
    AND array_position(required_scopes, NULL) IS NULL
    AND (auth_mode = 'jwt' OR cardinality(required_scopes) = 0)
  );
