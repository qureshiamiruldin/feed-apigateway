import { type BeforeApplicationShutdown, Injectable } from '@nestjs/common';

/** A dependency check. Resolve to pass; reject or time out to fail. */
export type ReadinessCheck = () => Promise<void>;

export interface ReadinessResult {
  ready: boolean;
  status: 'ready' | 'not_ready' | 'shutting_down';
  checks: Record<string, 'up' | 'down'>;
}

const CHECK_TIMEOUT_MS = 2000;

/**
 * Aggregates dependency checks for the readiness probe. Infrastructure modules
 * (e.g. the database in Phase 3) register their own checks. Failure reasons are
 * deliberately not exposed — only up/down per named dependency.
 */
@Injectable()
export class ReadinessService implements BeforeApplicationShutdown {
  private readonly checks = new Map<string, ReadinessCheck>();
  private shuttingDown = false;

  register(name: string, check: ReadinessCheck): void {
    if (this.checks.has(name)) throw new Error(`Readiness check "${name}" already registered`);
    this.checks.set(name, check);
  }

  beforeApplicationShutdown(): void {
    this.shuttingDown = true;
  }

  async evaluate(): Promise<ReadinessResult> {
    if (this.shuttingDown) return { ready: false, status: 'shutting_down', checks: {} };

    const entries = await Promise.all(
      [...this.checks].map(async ([name, check]) => {
        try {
          await withTimeout(check(), CHECK_TIMEOUT_MS);
          return [name, 'up'] as const;
        } catch {
          return [name, 'down'] as const;
        }
      }),
    );
    const checks = Object.fromEntries(entries);
    const ready = entries.every(([, state]) => state === 'up');
    return { ready, status: ready ? 'ready' : 'not_ready', checks };
  }
}

async function withTimeout(promise: Promise<void>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('readiness check timed out')), ms);
  });
  try {
    await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
