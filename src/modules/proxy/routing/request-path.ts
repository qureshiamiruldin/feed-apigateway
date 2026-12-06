export interface ParsedRequestPath {
  /** Decoded path segments (no leading empty segment). */
  readonly segments: readonly string[];
  /** Raw query string without '?', forwarded byte-for-byte. */
  readonly rawQuery: string;
}

/**
 * Splits and decodes the request target. Returns null for anything that could
 * be used for traversal or matcher confusion: encoded slashes/backslashes,
 * dot segments (plain or encoded), empty segments, invalid percent-encoding.
 */
export function parseRequestPath(url: string): ParsedRequestPath | null {
  const q = url.indexOf('?');
  const rawPath = q === -1 ? url : url.slice(0, q);
  const rawQuery = q === -1 ? '' : url.slice(q + 1);

  if (!rawPath.startsWith('/') || /%2f|%5c|\\/i.test(rawPath)) return null;
  if (rawPath === '/') return { segments: [], rawQuery };

  const segments: string[] = [];
  for (const raw of rawPath.slice(1).split('/')) {
    if (raw === '') return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (decoded === '.' || decoded === '..' || decoded.includes('/')) return null;
    segments.push(decoded);
  }
  return { segments, rawQuery };
}
