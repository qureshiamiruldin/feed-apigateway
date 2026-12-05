import { jest } from '@jest/globals';
import { ReadinessService } from './readiness.service.js';

describe('ReadinessService', () => {
  let service: ReadinessService;

  beforeEach(() => {
    service = new ReadinessService();
  });

  it('is ready with no checks', async () => {
    await expect(service.evaluate()).resolves.toEqual({
      ready: true,
      status: 'ready',
      checks: {},
    });
  });

  it('reports not_ready when any check fails, without exposing the reason', async () => {
    service.register('ok', () => Promise.resolve());
    service.register('db', () => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.5')));
    const result = await service.evaluate();
    expect(result).toEqual({ ready: false, status: 'not_ready', checks: { ok: 'up', db: 'down' } });
    expect(JSON.stringify(result)).not.toContain('ECONNREFUSED');
  });

  it('treats a hung check as down', async () => {
    jest.useFakeTimers();
    service.register('slow', () => new Promise(() => undefined));
    const pending = service.evaluate();
    await jest.advanceTimersByTimeAsync(2500);
    await expect(pending).resolves.toMatchObject({ ready: false, checks: { slow: 'down' } });
    jest.useRealTimers();
  });

  it('reports shutting_down once shutdown begins', async () => {
    service.beforeApplicationShutdown();
    await expect(service.evaluate()).resolves.toMatchObject({
      ready: false,
      status: 'shutting_down',
    });
  });

  it('rejects duplicate check names', () => {
    service.register('db', () => Promise.resolve());
    expect(() => service.register('db', () => Promise.resolve())).toThrow(/already registered/);
  });
});
