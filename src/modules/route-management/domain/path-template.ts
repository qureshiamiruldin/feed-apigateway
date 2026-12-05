/**
 * Public route path templates, e.g. /v1/customers/{customerId}/orders.
 * Segments are literal (unreserved URL chars) or a single {param}.
 */

const SEGMENT = /^(?:[A-Za-z0-9._~-]+|\{([A-Za-z_][A-Za-z0-9_]{0,62})\})$/;

/** Prefixes owned by the gateway itself; configured routes may not use them. */
export const RESERVED_PREFIXES = ['/admin', '/health', '/docs'] as const;

export const MAX_PATH_LENGTH = 500;

export interface ParsedPathTemplate {
  readonly params: readonly string[];
}

/** Returns placeholder names, or a list of problems. */
export function parsePathTemplate(path: string): ParsedPathTemplate | { errors: string[] } {
  const errors: string[] = [];
  if (path.length > MAX_PATH_LENGTH) errors.push(`must be at most ${MAX_PATH_LENGTH} characters`);
  if (!path.startsWith('/') || path === '/' || path.endsWith('/')) {
    errors.push('must start with "/", have at least one segment and no trailing "/"');
    return { errors };
  }
  const params: string[] = [];
  for (const segment of path.slice(1).split('/')) {
    const match = SEGMENT.exec(segment);
    if (!match) {
      errors.push(`invalid segment "${segment.slice(0, 40)}"`);
      continue;
    }
    if (segment === '.' || segment === '..') errors.push('dot segments are not allowed');
    const name = match[1];
    if (name !== undefined) {
      if (params.includes(name)) errors.push(`duplicate parameter {${name}}`);
      params.push(name);
    }
  }
  return errors.length ? { errors } : { params };
}

export function isReservedPath(path: string): boolean {
  const lower = path.toLowerCase();
  return RESERVED_PREFIXES.some((p) => lower === p || lower.startsWith(`${p}/`));
}
