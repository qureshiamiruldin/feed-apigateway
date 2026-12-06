import { validateBaseUrl } from './base-url.js';
import { isReservedPath, parsePathTemplate } from './path-template.js';
import { type RouteDefinition, RouteDefinitionError } from './route-management.types.js';
import { assertValidRouteDefinition } from './route-rules.js';

describe('parsePathTemplate', () => {
  it.each([
    ['/v1/customers', []],
    ['/v1/customers/{customerId}/orders/{orderId}', ['customerId', 'orderId']],
    ['/v1/a.b~c-d_e', []],
  ])('accepts %s', (path, params) => {
    expect(parsePathTemplate(path)).toEqual({ params });
  });

  it.each([
    '',
    '/',
    'v1/x',
    '/v1/x/',
    '/v1//x',
    '/v1/{id',
    '/v1/x{id}',
    '/v1/{1id}',
    '/v1/{id}/{id}',
    '/v1/../admin',
    '/v1/x?y=1',
    '/v1/%2e%2e',
    `/${'a'.repeat(500)}`,
  ])('rejects %j', (path) => {
    expect(parsePathTemplate(path)).toHaveProperty('errors');
  });

  it('flags reserved gateway prefixes case-insensitively', () => {
    expect(isReservedPath('/admin/v1/routes')).toBe(true);
    expect(isReservedPath('/Health')).toBe(true);
    expect(isReservedPath('/administrators')).toBe(false);
  });
});

describe('validateBaseUrl', () => {
  it.each([
    ['http://customer-svc:8080', 'http://customer-svc:8080'],
    ['https://crm.internal/api/', 'https://crm.internal/api'],
    ['HTTPS://Example.COM', 'https://example.com'],
  ])('accepts and normalises %s', (raw, url) => {
    expect(validateBaseUrl(raw)).toEqual({ url });
  });

  it.each([
    'not a url',
    'ftp://files.internal',
    'file:///etc/passwd',
    'http://user:pass@svc',
    'http://svc/?x=1',
    'http://svc/#frag',
    'http://169.254.169.254/latest/meta-data',
    'http://metadata.google.internal',
  ])('rejects %s', (raw) => {
    expect(validateBaseUrl(raw)).toHaveProperty('errors');
  });
});

describe('assertValidRouteDefinition', () => {
  const base: RouteDefinition = {
    name: 'get-customer',
    method: 'GET',
    path: '/v1/customers/{id}',
    serviceId: '1',
    upstreamPath: '/customers/{id}',
    status: 'active',
    authMode: 'jwt',
    requiredScopes: ['customers:read'],
    params: [
      { name: 'id', location: 'path', dataType: 'uuid', required: true },
      { name: 'X-Tenant-Hint', location: 'header', dataType: 'string', required: false },
    ],
  };

  const issuesOf = (def: RouteDefinition): string[] => {
    try {
      assertValidRouteDefinition(def);
      return [];
    } catch (e) {
      return (e as RouteDefinitionError).issues.map((i) => i.message);
    }
  };

  it('accepts a valid definition and lower-cases header names', () => {
    expect(assertValidRouteDefinition(base).params[1]?.name).toBe('x-tenant-hint');
  });

  it('requires every placeholder to have a path param and vice versa', () => {
    expect(issuesOf({ ...base, params: [] })).toContain(
      'path placeholder {id} has no parameter definition',
    );
    expect(
      issuesOf({
        ...base,
        params: [
          ...base.params,
          { name: 'other', location: 'path', dataType: 'string', required: true },
        ],
      }),
    ).toContain('path parameter "other" is not in the path');
  });

  it('restricts scopes to jwt routes, without duplicates, and reserves gateway headers', () => {
    expect(issuesOf({ ...base, authMode: 'none' })).toContain('scopes require authMode jwt');
    expect(issuesOf({ ...base, requiredScopes: ['a', 'a'] })).toContain('duplicate scope a');
    const params = [
      ...base.params,
      {
        name: 'X-User-Id',
        location: 'header' as const,
        dataType: 'string' as const,
        required: false,
      },
    ];
    expect(issuesOf({ ...base, params })).toContain('header is set by the gateway');
  });

  it('requires path params to be required', () => {
    expect(
      issuesOf({
        ...base,
        params: [{ name: 'id', location: 'path', dataType: 'uuid', required: false }],
      }),
    ).toContain('path parameters must be required');
  });

  it('rejects duplicate params (header names compared case-insensitively)', () => {
    const header = { location: 'header' as const, dataType: 'string' as const, required: false };
    expect(
      issuesOf({
        ...base,
        params: [base.params[0]!, { ...header, name: 'X-A' }, { ...header, name: 'x-a' }],
      }),
    ).toContain('duplicate header:x-a');
  });

  it('rejects upstream placeholders not captured by the public path', () => {
    expect(issuesOf({ ...base, upstreamPath: '/customers/{tenant}' })).toContain(
      '{tenant} is not captured by the public path',
    );
  });

  it('rejects body params on GET and reserved prefixes', () => {
    const issues = issuesOf({
      ...base,
      path: '/admin/{id}',
      params: [
        base.params[0]!,
        { name: 'payload', location: 'body', dataType: 'string', required: true },
      ],
    });
    expect(issues).toEqual(
      expect.arrayContaining([
        'uses a prefix reserved by the gateway',
        'GET routes cannot declare body parameters',
      ]),
    );
  });

  it('reports all problems at once', () => {
    expect(() => assertValidRouteDefinition({ ...base, path: 'bad', params: [] })).toThrow(
      RouteDefinitionError,
    );
  });
});
