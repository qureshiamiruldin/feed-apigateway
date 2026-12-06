import { isReservedPath, parsePathTemplate } from './path-template.js';
import { type RouteDefinition, RouteDefinitionError } from './route-management.types.js';

type Issue = { path: string; message: string };

/** Headers the gateway sets itself; routes may not declare them as params. */
const GATEWAY_HEADERS = /^(x-user-|x-forwarded-|x-request-id$)/;

/**
 * Cross-field rules a JSON schema cannot express. Throws RouteDefinitionError
 * listing every problem. Returns the definition with header names lower-cased.
 */
export function assertValidRouteDefinition(def: RouteDefinition): RouteDefinition {
  const issues: Issue[] = [];

  const parsed = parsePathTemplate(def.path);
  let placeholders: readonly string[] = [];
  if ('errors' in parsed) parsed.errors.forEach((m) => issues.push({ path: '/path', message: m }));
  else placeholders = parsed.params;
  if (isReservedPath(def.path)) {
    issues.push({ path: '/path', message: 'uses a prefix reserved by the gateway' });
  }

  if (def.upstreamPath !== null) {
    const up = parsePathTemplate(def.upstreamPath);
    if ('errors' in up) {
      up.errors.forEach((m) => issues.push({ path: '/upstreamPath', message: m }));
    } else {
      // Upstream may only reuse placeholders that the public path captures.
      for (const p of up.params.filter((x) => !placeholders.includes(x))) {
        issues.push({
          path: '/upstreamPath',
          message: `{${p}} is not captured by the public path`,
        });
      }
    }
  }

  const params = def.params.map((p) =>
    p.location === 'header' ? { ...p, name: p.name.toLowerCase() } : p,
  );

  const seen = new Set<string>();
  params.forEach((p, i) => {
    const key = `${p.location}:${p.name}`;
    if (seen.has(key)) issues.push({ path: `/params/${i}`, message: `duplicate ${key}` });
    seen.add(key);
    if (p.location === 'path') {
      if (!placeholders.includes(p.name)) {
        issues.push({
          path: `/params/${i}`,
          message: `path parameter "${p.name}" is not in the path`,
        });
      }
      if (!p.required)
        issues.push({ path: `/params/${i}`, message: 'path parameters must be required' });
    }
  });
  for (const name of placeholders) {
    if (!params.some((p) => p.location === 'path' && p.name === name)) {
      issues.push({
        path: '/params',
        message: `path placeholder {${name}} has no parameter definition`,
      });
    }
  }
  if (['GET', 'HEAD', 'DELETE', 'OPTIONS'].includes(def.method)) {
    params.forEach((p, i) => {
      if (p.location === 'body') {
        issues.push({
          path: `/params/${i}`,
          message: `${def.method} routes cannot declare body parameters`,
        });
      }
    });
  }

  if (def.authMode !== 'jwt' && def.requiredScopes.length > 0) {
    issues.push({ path: '/requiredScopes', message: 'scopes require authMode jwt' });
  }
  def.requiredScopes.forEach((s, i) => {
    if (def.requiredScopes.indexOf(s) !== i) {
      issues.push({ path: `/requiredScopes/${i}`, message: `duplicate scope ${s}` });
    }
  });
  params.forEach((p, i) => {
    if (p.location === 'header' && GATEWAY_HEADERS.test(p.name)) {
      issues.push({ path: `/params/${i}`, message: 'header is set by the gateway' });
    }
  });

  if (issues.length) throw new RouteDefinitionError(issues);
  return { ...def, params };
}
