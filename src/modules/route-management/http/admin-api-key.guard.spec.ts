import { createHash } from 'node:crypto';
import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { testConfig } from '../../../infrastructure/database/test-doubles.js';
import { AdminApiKeyGuard } from './admin-api-key.guard.js';

const KEY = 'correct-horse-battery-staple-0123456789';
const sha = (v: string): string => createHash('sha256').update(v).digest('hex');

function context(headers: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ headers }) }),
  } as unknown as ExecutionContext;
}

describe('AdminApiKeyGuard', () => {
  const guard = new AdminApiKeyGuard(testConfig({ ADMIN_API_KEY_SHA256: sha(KEY) }));

  it('allows the correct key', () => {
    expect(guard.canActivate(context({ 'x-admin-api-key': KEY }))).toBe(true);
  });

  it.each([
    [{}],
    [{ 'x-admin-api-key': '' }],
    [{ 'x-admin-api-key': 'wrong' }],
    [{ 'x-admin-api-key': sha(KEY) }], // the digest itself is not the key
    [{ 'x-admin-api-key': [KEY, KEY] }],
  ])('rejects %j', (headers) => {
    expect(() => guard.canActivate(context(headers))).toThrow(UnauthorizedException);
  });

  it('rejects everything when no key is configured', () => {
    const disabled = new AdminApiKeyGuard(testConfig());
    expect(() => disabled.canActivate(context({ 'x-admin-api-key': KEY }))).toThrow(
      UnauthorizedException,
    );
  });
});
