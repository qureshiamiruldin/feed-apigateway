/**
 * Validates an upstream service base URL entered by an administrator.
 *
 * Registry entries are trusted configuration, so internal/private hosts are
 * allowed here (internal services are the point of the gateway). Phase 5's
 * proxy must still enforce resolution-time SSRF policy (e.g. block link-local
 * and cloud metadata addresses such as 169.254.169.254 after DNS resolution).
 */
const BLOCKED_HOSTS = new Set(['169.254.169.254', 'metadata.google.internal', '[fd00:ec2::254]']);

export function validateBaseUrl(raw: string): { url: string } | { errors: string[] } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { errors: ['must be an absolute URL'] };
  }
  const errors: string[] = [];
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    errors.push('scheme must be http or https');
  if (url.username || url.password) errors.push('must not contain credentials');
  if (url.search || url.hash || raw.includes('?') || raw.includes('#')) {
    errors.push('must not contain a query string or fragment');
  }
  if (!url.hostname) errors.push('must include a host');
  if (BLOCKED_HOSTS.has(url.hostname.toLowerCase()) || url.hostname.startsWith('169.254.')) {
    errors.push('link-local / metadata addresses are not allowed');
  }
  if (errors.length) return { errors };

  // Canonical form: no trailing slash on the base path.
  const pathname = url.pathname.replace(/\/+$/, '');
  return { url: `${url.protocol}//${url.host}${pathname}` };
}
