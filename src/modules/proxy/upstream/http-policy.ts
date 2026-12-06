import type { IncomingHttpHeaders } from 'node:http';

/** Request headers forwarded to upstreams (plus route-declared header params). */
const REQUEST_ALLOW = new Set([
  'accept',
  'accept-encoding',
  'accept-language',
  'authorization', // forwarded as-is (design decision §0)
  'cache-control',
  'content-type',
  'content-encoding',
  'if-match',
  'if-none-match',
  'if-modified-since',
  'if-unmodified-since',
  'range',
  'user-agent',
]);

/** Response headers returned to clients. */
const RESPONSE_ALLOW = new Set([
  'content-type',
  'content-length',
  'content-encoding',
  'content-language',
  'content-disposition',
  'content-range',
  'accept-ranges',
  'cache-control',
  'etag',
  'last-modified',
  'expires',
  'vary',
  'retry-after',
  'set-cookie',
  'link',
  'location',
]);

/** Never forwarded regardless of allowlists (RFC 9110 §7.6.1 hop-by-hop + host). */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'cookie',
]);

type HeaderValue = string | string[] | undefined;

function connectionTokens(value: HeaderValue): Set<string> {
  const raw = Array.isArray(value) ? value.join(',') : (value ?? '');
  return new Set(
    raw
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean),
  );
}

export interface ForwardContext {
  readonly requestId: string;
  readonly clientIp: string;
  readonly protocol: string;
  readonly host: string | undefined;
  /** Verified token identity; absent on authMode 'none' routes. */
  readonly identity?: { readonly subject: string; readonly scopes: ReadonlySet<string> };
}

export function buildUpstreamHeaders(
  incoming: IncomingHttpHeaders,
  declared: ReadonlySet<string>,
  ctx: ForwardContext,
): Record<string, string | string[]> {
  const listedInConnection = connectionTokens(incoming.connection);
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined || HOP_BY_HOP.has(name) || listedInConnection.has(name)) continue;
    if (name.startsWith('x-user-')) continue; // only the gateway may assert identity
    if (REQUEST_ALLOW.has(name) || declared.has(name)) out[name] = value;
  }
  out['x-request-id'] = ctx.requestId;
  out['x-forwarded-for'] = ctx.clientIp;
  out['x-forwarded-proto'] = ctx.protocol;
  if (ctx.identity) {
    out['x-user-id'] = ctx.identity.subject;
    out['x-user-scopes'] = [...ctx.identity.scopes].join(' ');
  }
  if (ctx.host && /^[A-Za-z0-9.\-:[\]]{1,255}$/.test(ctx.host)) out['x-forwarded-host'] = ctx.host;
  return out;
}

export function filterResponseHeaders(
  upstream: Record<string, HeaderValue>,
  upstreamOrigin: string,
): Record<string, string | string[]> {
  const listedInConnection = connectionTokens(upstream['connection']);
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(upstream)) {
    const lower = name.toLowerCase();
    if (value === undefined || HOP_BY_HOP.has(lower) || listedInConnection.has(lower)) continue;
    if (!RESPONSE_ALLOW.has(lower)) continue;
    if (lower === 'location') {
      const location = rewriteLocation(String(value), upstreamOrigin);
      if (location !== null) out[lower] = location;
      continue;
    }
    out[lower] = value;
  }
  return out;
}

/** Absolute redirects to the internal upstream origin must not leak its host. */
function rewriteLocation(location: string, upstreamOrigin: string): string | null {
  try {
    const url = new URL(location, upstreamOrigin);
    if (url.origin === upstreamOrigin) return `${url.pathname}${url.search}${url.hash}`;
    return /^[a-z][a-z0-9+.-]*:/i.test(location) ? location : null;
  } catch {
    return null;
  }
}

/** base_url + template (placeholders encoded) + raw client query. */
export function buildUpstreamUrl(
  baseUrl: string,
  template: string,
  params: Readonly<Record<string, string>>,
  rawQuery: string,
): URL {
  const path = template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, name: string) =>
    encodeURIComponent(params[name] ?? ''),
  );
  return new URL(`${baseUrl}${path}${rawQuery ? `?${rawQuery}` : ''}`);
}
