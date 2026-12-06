import { jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { loadConfig } from '../../config/configuration.js';
import { RouteRegistryEvents } from './route-registry.events.js';

const base = { NODE_ENV: 'test', DB_NAME: 'x', DB_USER: 'x', DB_PASSWORD: 'x' };
const withRedis = loadConfig({
  ...base,
  REDIS_URL: 'redis://localhost:6379',
  REDIS_KEY_PREFIX: 't:',
});

class FakeSubscriber extends EventEmitter {
  status = 'ready';
  subscribe = jest.fn(() => Promise.resolve(1));
}

describe('RouteRegistryEvents', () => {
  it('works in-process without Redis', () => {
    const events = new RouteRegistryEvents(loadConfig(base), null, null);
    events.onModuleInit();
    const listener = jest.fn();
    events.onChange(listener);
    events.changed();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('publishes changes and reacts only to other instances', () => {
    const published: [string, string][] = [];
    const publisher = {
      status: 'ready',
      publish: (channel: string, message: string) => {
        published.push([channel, message]);
        return Promise.resolve(1);
      },
    };
    const subscriber = new FakeSubscriber();
    const events = new RouteRegistryEvents(withRedis, publisher as never, subscriber as never);
    events.onModuleInit();
    expect(subscriber.subscribe).toHaveBeenCalledWith('t:routes:changed');

    const listener = jest.fn();
    events.onChange(listener);
    events.changed();
    expect(listener).toHaveBeenCalledTimes(1);
    const [channel, ownId] = published[0] as [string, string];
    expect(channel).toBe('t:routes:changed');

    subscriber.emit('message', channel, ownId); // own echo: ignored
    subscriber.emit('message', 'other:channel', 'peer');
    expect(listener).toHaveBeenCalledTimes(1);
    subscriber.emit('message', channel, 'peer-instance');
    expect(listener).toHaveBeenCalledTimes(2);
    subscriber.emit('ready'); // reconnect: resync
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('does not publish while Redis is down', () => {
    const publish = jest.fn();
    const events = new RouteRegistryEvents(
      withRedis,
      { status: 'reconnecting', publish } as never,
      new FakeSubscriber() as never,
    );
    events.changed();
    expect(publish).not.toHaveBeenCalled();
  });
});
