import { Writable } from 'node:stream';
import { pino } from 'pino';
import { testConfig } from '../database/test-doubles.js';
import { buildPinoOptions, REDACTED } from './logger.options.js';

function captureLogger(): { logger: pino.Logger; lines: () => Record<string, unknown>[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      chunks.push(chunk.toString());
      cb();
    },
  });
  const logger = pino(buildPinoOptions(testConfig({ LOG_LEVEL: 'info' })), stream);
  return {
    logger,
    lines: () =>
      chunks
        .join('')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

describe('logger redaction', () => {
  it('redacts credentials in request headers', () => {
    const { logger, lines } = captureLogger();
    logger.info({
      req: {
        headers: {
          authorization: 'Bearer abc.def',
          cookie: 'sid=1',
          'x-api-key': 'k-123',
          accept: 'application/json',
        },
      },
    });
    const out = JSON.stringify(lines()[0]);
    expect(out).not.toMatch(/abc\.def|sid=1|k-123/);
    expect(out).toContain('application/json');
    expect(out).toContain(REDACTED);
  });

  it('redacts sensitive fields at top level and one level deep', () => {
    const { logger, lines } = captureLogger();
    logger.info({
      password: 'p1',
      token: 't1',
      user: { password: 'p2', apiKey: 'a2', name: 'kept' },
      db: { connectionString: 'postgres://u:pw@h/d' },
    });
    const out = JSON.stringify(lines()[0]);
    expect(out).not.toMatch(/p1|t1|p2|a2|postgres:\/\//);
    expect(out).toContain('kept');
  });

  it('emits structured JSON with service metadata', () => {
    const { logger, lines } = captureLogger();
    logger.info('hello');
    expect(lines()[0]).toMatchObject({ msg: 'hello', service: 'feed-apigateway', env: 'test' });
  });
});
