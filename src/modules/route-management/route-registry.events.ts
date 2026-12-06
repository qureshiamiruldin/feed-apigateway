import { Global, Injectable, Module } from '@nestjs/common';

/**
 * In-process notification that the route registry changed, so the proxy can
 * refresh its route table immediately instead of waiting for the next poll.
 * Other instances converge on their next refresh interval.
 */
@Injectable()
export class RouteRegistryEvents {
  private readonly listeners = new Set<() => void>();

  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }

  changed(): void {
    for (const listener of this.listeners) listener();
  }
}

@Global()
@Module({ providers: [RouteRegistryEvents], exports: [RouteRegistryEvents] })
export class RouteRegistryEventsModule {}
