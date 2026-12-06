import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { SignJWT } from 'jose';
import type { JwtConfig } from '../../config/configuration.js';
import { bearerToken, JwtVerificationError, JwtVerifier } from './auth/jwt-verifier.js';
import { FixedWindowRateLimiter } from './rate-limit/fixed-window-rate-limiter.js';
import { parseRequestPath } from './routing/request-path.js';
import { type RouteRecord, RouteTable } from './routing/route-table.js';
import {
  buildUpstreamHeaders,
  buildUpstreamUrl,
  filterResponseHeaders,
} from './upstream/http-policy.js';
import { isAddressAllowed } from './upstream/ip-policy.js';

describe('parseRequestPath', () => {
  it('decodes segments and keeps the raw query', () => {
    expect(parseRequestPath('/v1/caf%C3%A9/x?a=1&b=%20')).toEqual({
      segments: ['v1', 'café', 'x'],
      rawQuery: 'a=1&b=%20',
    });
  });

  it.each([
    '/v1/../admin',
    '/v1/%2e%2e/admin',
    '/v1/a%2Fb',
    '/v1/a%5cb',
    '/v1//x',
    '/v1/x/',
    '/v1/%E0%A4%A',
    'v1',
  ])('rejects %s', (url) => {
    expect(parseRequestPath(url)).toBeNull();
  });
});

describe('RouteTable', () => {
  const route = (id: string, method: RouteRecord['method'], path: string): RouteRecord => ({
    id,
    name: `r${id}`,
    method,
    path,
    upstreamPath: null,
    authMode: 'jwt',
    requiredScopes: [],
    serviceName: 's',
    baseUrl: 'http://s',
    params: [],
  });
  const table = new RouteTable([
    route('1', 'GET', '/v1/customers/{id}'),
    route('2', 'GET', '/v1/customers/me'),
    route('3', 'POST', '/v1/customers/{id}'),
  ]);

  it('prefers literal segments over parameters', () => {
    expect(table.match('GET', ['v1', 'customers', 'me'])).toMatchObject({ route: { id: '2' } });
    expect(table.match('GET', ['v1', 'customers', '42'])).toMatchObject({
      route: { id: '1' },
      params: { id: '42' },
    });
  });

  it('returns 405 with Allow when only the method differs', () => {
    expect(table.match('DELETE', ['v1', 'customers', '42'])).toEqual({
      kind: 'method_not_allowed',
      allow: ['GET', 'POST'],
    });
  });

  it('returns not_found otherwise (case-sensitive literals)', () => {
    expect(table.match('GET', ['v1', 'Customers', '42'])).toEqual({ kind: 'not_found' });
    expect(table.match('GET', ['v1'])).toEqual({ kind: 'not_found' });
  });
});

describe('isAddressAllowed', () => {
  it.each([
    ['10.0.0.5', false, true],
    ['192.168.1.10', false, true],
    ['127.0.0.1', false, false],
    ['127.0.0.1', true, true],
    ['::1', false, false],
    ['169.254.169.254', true, false],
    ['::ffff:169.254.169.254', true, false],
    ['fd00:ec2::254', true, false],
    ['fe80::1', true, false],
    ['0.0.0.0', true, false],
    ['224.0.0.1', true, false],
    ['not-an-ip', true, false],
  ])('%s (loopback allowed: %s) -> %s', (ip, loopback, allowed) => {
    expect(isAddressAllowed(ip, loopback)).toBe(allowed);
  });
});

describe('http policy', () => {
  it('forwards only allowlisted/declared request headers and sets forwarding headers', () => {
    const out = buildUpstreamHeaders(
      {
        authorization: 'Bearer t',
        accept: 'application/json',
        cookie: 'sid=1',
        'x-forwarded-for': '6.6.6.6',
        'x-user-id': 'admin',
        connection: 'keep-alive, x-tenant',
        'x-tenant': 't1',
        'x-trace-hint': 'abc',
        host: 'gw.example',
      },
      new Set(['x-trace-hint', 'x-tenant']),
      { requestId: 'rid', clientIp: '1.2.3.4', protocol: 'https', host: 'gw.example' },
    );
    expect(out).toEqual({
      authorization: 'Bearer t',
      accept: 'application/json',
      'x-trace-hint': 'abc',
      'x-request-id': 'rid',
      'x-forwarded-for': '1.2.3.4',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'gw.example',
    });
  });

  it('strips client-sent identity headers and sets verified ones', () => {
    const out = buildUpstreamHeaders(
      { 'x-user-id': 'admin', 'x-user-scopes': 'everything' },
      new Set(['x-user-id']),
      { requestId: 'r', clientIp: 'i', protocol: 'http', host: undefined },
    );
    expect(out['x-user-id']).toBeUndefined();
    expect(out['x-user-scopes']).toBeUndefined();
    const withId = buildUpstreamHeaders({}, new Set(), {
      requestId: 'r',
      clientIp: 'i',
      protocol: 'http',
      host: undefined,
      identity: { subject: 'u1', scopes: new Set(['a:read', 'b:write']) },
    });
    expect(withId).toMatchObject({ 'x-user-id': 'u1', 'x-user-scopes': 'a:read b:write' });
  });

  it('filters response headers and hides the upstream origin in Location', () => {
    const out = filterResponseHeaders(
      {
        'content-type': 'application/json',
        server: 'internal/1.0',
        'x-powered-by': 'Express',
        'transfer-encoding': 'chunked',
        location: 'http://customer-svc:8080/customers/7?x=1',
      },
      'http://customer-svc:8080',
    );
    expect(out).toEqual({ 'content-type': 'application/json', location: '/customers/7?x=1' });
  });

  it('encodes path params into the upstream URL and keeps the raw query', () => {
    const url = buildUpstreamUrl(
      'http://svc:8080/api',
      '/customers/{id}',
      { id: 'a b/../c' },
      'q=1',
    );
    expect(url.href).toBe('http://svc:8080/api/customers/a%20b%2F..%2Fc?q=1');
  });
});

describe('JwtVerifier', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const config: JwtConfig = {
    publicKeyPaths: [],
    issuer: 'https://iam.test',
    audience: 'feed-gateway',
    algorithms: ['RS256'],
    clockToleranceS: 0,
  };
  const verifier = new JwtVerifier([publicKey], config);
  const sign = (claims: Record<string, unknown> = {}, key = privateKey, alg = 'RS256') =>
    new SignJWT({ ...claims })
      .setProtectedHeader({ alg })
      .setIssuer(config.issuer)
      .setAudience(config.audience)
      .setSubject('user-1')
      .setExpirationTime('5m')
      .sign(key);
  const reason = (p: Promise<unknown>) =>
    p.then(
      () => 'accepted',
      (e: unknown) => (e instanceof JwtVerificationError ? e.reason : 'other'),
    );

  it('accepts a valid token and parses the scope claim', async () => {
    const id = await verifier.verify(await sign({ scope: ' a:read  b:write ' }));
    expect(id.subject).toBe('user-1');
    expect([...id.scopes]).toEqual(['a:read', 'b:write']);
    expect((await verifier.verify(await sign({ scope: ['a:read'] }))).scopes.size).toBe(0);
  });

  it('rejects subjects that are unsafe to forward as a header', async () => {
    const bad = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(config.issuer)
      .setAudience(config.audience)
      .setSubject('u\r\nx-evil: 1')
      .setExpirationTime('5m')
      .sign(privateKey);
    expect(await reason(verifier.verify(bad))).toBe('invalid_sub');
  });

  it('rejects expired, wrong-key, wrong-audience and alg:none tokens', async () => {
    const expired = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(config.issuer)
      .setAudience(config.audience)
      .setSubject('u')
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(privateKey);
    expect(await reason(verifier.verify(expired))).toBe('ERR_JWT_EXPIRED');
    expect(await reason(verifier.verify(await sign({}, other.privateKey)))).toBe(
      'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
    );
    const wrongAud = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(config.issuer)
      .setAudience('someone-else')
      .setSubject('u')
      .setExpirationTime('5m')
      .sign(privateKey);
    expect(await reason(verifier.verify(wrongAud))).toBe('ERR_JWT_CLAIM_VALIDATION_FAILED');
    const header = Buffer.from('{"alg":"none"}').toString('base64url');
    const body = Buffer.from(
      JSON.stringify({ iss: config.issuer, aud: config.audience, sub: 'u', exp: 9e9 }),
    ).toString('base64url');
    expect(await reason(verifier.verify(`${header}.${body}.`))).not.toBe('accepted');
  });

  it('rejects HS256 tokens signed with the public key (key confusion)', async () => {
    const secret = new TextEncoder().encode(
      publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    );
    expect(await reason(verifier.verify(await sign({}, secret as never, 'HS256')))).not.toBe(
      'accepted',
    );
  });

  it('accepts the rotation key and rejects private keys as config', async () => {
    const rotating = new JwtVerifier([createPublicKey(other.privateKey), publicKey], config);
    await expect(rotating.verify(await sign())).resolves.toMatchObject({ subject: 'user-1' });
    expect(() => new JwtVerifier([privateKey], config)).toThrow('public keys');
  });

  it('parses only well-formed Bearer headers', () => {
    expect(bearerToken('Bearer a.b.c')).toBe('a.b.c');
    expect(bearerToken('bearer a.b.c')).toBeNull();
    expect(bearerToken('Basic dXNlcg==')).toBeNull();
    expect(bearerToken(['Bearer a.b.c'])).toBeNull();
  });
});

describe('FixedWindowRateLimiter', () => {
  it('limits per key per window and reports Retry-After', () => {
    let now = 0;
    const limiter = new FixedWindowRateLimiter(2, 10_000, () => now);
    expect(limiter.consume('a')).toEqual({ allowed: true });
    expect(limiter.consume('a')).toEqual({ allowed: true });
    expect(limiter.consume('a')).toEqual({ allowed: false, retryAfterS: 10 });
    expect(limiter.consume('b')).toEqual({ allowed: true });
    now = 10_000;
    expect(limiter.consume('a')).toEqual({ allowed: true });
  });
});
