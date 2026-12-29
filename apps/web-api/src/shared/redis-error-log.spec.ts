// The LinkedIn service imports reach the `ai` package, which Jest 27 cannot load; its spec stubs them the same way.
jest.mock('../admin/member.service', () => ({ MemberService: class MemberService {} }));
jest.mock('../utils/aws/aws.service', () => ({ AwsService: class AwsService {} }));

import { Logger } from '@nestjs/common';
import { EventEmitter } from 'events';
import * as net from 'net';
import cacheManager from 'cache-manager';
import Redis from 'ioredis';
import {
  cacheFailureLog,
  REDIS_CONNECT_TIMEOUT_MS,
  REDIS_RETRY_MAX_DELAY_MS,
  REDIS_STILL_DOWN_LOG_MS,
  redisHost,
  redisRetryDelay,
  watchRedisClient,
  watchedRedisStore,
} from './redis-error-log';
import { cacheModuleOptions } from '../cache-module.options';
import { resetCacheAfterCreateOrUpdateOrDelete } from '../utils/forest-admin/reset-cache-after-cud';
import { RedisCacheDbService } from '../husky/db/redis-cache-db.service';
import { LinkedInVerificationService } from '../linkedin-verification/linkedin-verification.service';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const redisStoreModule = require('cache-manager-redis-store');

jest.setTimeout(20000);

// ioredis keeps a 2 s timer after `disconnect()` of a socket that never connected (`disconnectTimeout`), so Jest would
// close the worker with a warning: let it run out.
afterAll(() => new Promise((resolve) => setTimeout(resolve, 2500)));

function fakeLogger() {
  return { warn: jest.fn(), log: jest.fn() };
}

const warnLines = (logger: { warn: jest.Mock }) => logger.warn.mock.calls.map(([line]) => String(line));
const infoLines = (logger: { log: jest.Mock }) => logger.log.mock.calls.map(([, line]) => String(line));

async function until(check: () => boolean, ms = 8000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Splits RESP command arrays off the buffer: `*N\r\n` and N `$len\r\n<bytes>\r\n`. */
function takeCommands(buffer: string): [string[][], string] {
  const commands: string[][] = [];
  let rest = buffer;
  for (;;) {
    const head = /^\*(\d+)\r\n/.exec(rest);
    if (!head) return [commands, rest];
    let at = head[0].length;
    const args: string[] = [];
    for (let i = 0; i < Number(head[1]); i++) {
      const bulk = /^\$(\d+)\r\n/.exec(rest.slice(at));
      if (!bulk || rest.length < at + bulk[0].length + Number(bulk[1]) + 2) return [commands, rest];
      at += bulk[0].length;
      args.push(rest.slice(at, at + Number(bulk[1])));
      at += Number(bulk[1]) + 2;
    }
    commands.push(args);
    rest = rest.slice(at);
  }
}

/** Enough of a Redis server for both clients: the ready check (INFO), GET, SET and QUIT. */
class FakeRedis {
  private server?: net.Server;
  private readonly sockets = new Set<net.Socket>();
  private readonly values = new Map<string, string>();
  port = 0;

  async start() {
    this.server = net.createServer((socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
      socket.on('error', () => undefined);
      let buffer = '';
      socket.on('data', (data) => {
        const [commands, rest] = takeCommands(buffer + data.toString('latin1'));
        buffer = rest;
        for (const [name, ...args] of commands) socket.write(this.reply(name.toUpperCase(), args));
      });
    });
    await new Promise<void>((resolve) => this.server?.listen(this.port, '127.0.0.1', resolve));
    this.port = (this.server.address() as net.AddressInfo).port;
  }

  private reply(name: string, args: string[]) {
    const bulk = (text: string) => `$${Buffer.byteLength(text)}\r\n${text}\r\n`;
    if (name === 'INFO') return bulk('# Server\r\nredis_version:7.2.7\r\nloading:0\r\n');
    if (name === 'GET') return this.values.has(args[0]) ? bulk(this.values.get(args[0]) as string) : '$-1\r\n';
    if (name === 'SET') this.values.set(args[0], args[1]);
    if (name === 'SETEX') this.values.set(args[0], args[2]);
    return '+OK\r\n';
  }

  /** Drops every connection and stops listening: what the clients see when Redis goes away. */
  async stop() {
    for (const socket of this.sockets) socket.destroy();
    await new Promise((resolve) => this.server?.close(resolve));
  }
}

function emitter() {
  return new EventEmitter();
}

describe('watchRedisClient', () => {
  const error = Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:6379'), { code: 'ECONNREFUSED' });

  it('logs one line when the client fails and one when it is ready again, whatever the number of retries', () => {
    const client = emitter();
    const logger = fakeLogger();
    watchRedisClient(client, 'cache', 'cache.example:6379', logger);

    client.emit('ready');
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.log).not.toHaveBeenCalled();

    for (let i = 0; i < 50; i++) client.emit('error', error);
    expect(warnLines(logger)).toEqual([
      'Redis client "cache" at cache.example:6379 failed, retrying: {"name":"Error","message":"connect ECONNREFUSED 10.0.0.5:6379","code":"ECONNREFUSED"}',
    ]);

    client.emit('ready');
    expect(infoLines(logger)).toEqual([
      'Redis client "cache" at cache.example:6379 is ready again after 50 errors in 0 s',
    ]);
    expect(logger.log).toHaveBeenCalledWith('info', expect.any(String));

    client.emit('ready');
    expect(logger.log).toHaveBeenCalledTimes(1);

    client.emit('error', error);
    client.emit('error', error);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    client.emit('ready');
    expect(infoLines(logger)[1]).toBe(
      'Redis client "cache" at cache.example:6379 is ready again after 2 errors in 0 s'
    );
  });

  it('repeats the line once per interval while the client keeps failing', () => {
    const client = emitter();
    const logger = fakeLogger();
    let now = 1_000_000;
    watchRedisClient(client, 'husky-cache', 'h:1', logger, () => now);

    client.emit('error', error);
    now += REDIS_STILL_DOWN_LOG_MS - 1;
    client.emit('error', error);
    expect(logger.warn).toHaveBeenCalledTimes(1);

    now += 1;
    client.emit('error', error);
    expect(warnLines(logger)[1]).toBe(
      `Redis client "husky-cache" at h:1 still fails after 3 errors in ${REDIS_STILL_DOWN_LOG_MS / 1000} s: ` +
        '{"name":"Error","message":"connect ECONNREFUSED 10.0.0.5:6379","code":"ECONNREFUSED"}'
    );

    now += REDIS_STILL_DOWN_LOG_MS - 1;
    client.emit('error', error);
    expect(logger.warn).toHaveBeenCalledTimes(2);

    now += 2000;
    client.emit('ready');
    expect(infoLines(logger)).toEqual([
      `Redis client "husky-cache" at h:1 is ready again after 4 errors in ${Math.round(
        (2 * REDIS_STILL_DOWN_LOG_MS + 1999) / 1000
      )} s`,
    ]);
  });

  it('logs at once when node_redis stops retrying for good', () => {
    const client = emitter();
    const logger = fakeLogger();
    watchRedisClient(client, 'cache', 'h:1', logger);

    client.emit('error', error);
    client.emit('error', Object.assign(new Error('Redis connection in broken state'), { code: 'CONNECTION_BROKEN' }));
    expect(warnLines(logger)[1]).toMatch(
      /^Redis client "cache" at h:1 stopped retrying after 2 errors in 0 s: .*CONNECTION_BROKEN/
    );
  });

  it('logs named fields of the error only', () => {
    const client = emitter();
    const logger = fakeLogger();
    watchRedisClient(client, 'cache', 'h:1', logger);

    client.emit(
      'error',
      Object.assign(new Error('Connection lost'), { code: 'UNCERTAIN_STATE', args: ['k', 'secret value'] })
    );
    expect(warnLines(logger)[0]).not.toContain('secret value');
  });

  it('writes to the Nest Logger by default', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const client = emitter();
    watchRedisClient(client, 'cache', 'h:1');
    client.emit('error', error);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('cacheFailureLog', () => {
  const error = Object.assign(new Error("GET can't be processed. Stream not writeable."), {
    code: 'NR_CLOSED',
    args: ['authserviceClientToken', 'secret-token'],
  });

  it('logs the first failure of an outage and the end of it, with named fields only', () => {
    const logger = fakeLogger();
    const log = cacheFailureLog('cache reset', logger);

    log.worked();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.log).not.toHaveBeenCalled();

    for (let i = 0; i < 30; i++) log.failed(error);
    expect(warnLines(logger)).toEqual([
      `Cache calls of "cache reset" fail, going on without the cache: {"name":"Error","message":"GET can't be processed. Stream not writeable.","code":"NR_CLOSED"}`,
    ]);

    log.worked();
    log.worked();
    expect(infoLines(logger)).toEqual(['Cache calls of "cache reset" work again after 30 failed calls']);

    log.failed(error);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify([logger.warn.mock.calls, logger.log.mock.calls])).not.toContain('secret-token');
  });

  it('writes to the Nest Logger by default', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      cacheFailureLog('cache reset').failed(error);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('redisHost', () => {
  it('keeps the host and port, never the user, password, path or query', () => {
    expect(redisHost('rediss://admin:s3cret@cache.example.com:6380/2?password=q-secret')).toBe(
      'cache.example.com:6380'
    );
    expect(redisHost('redis://:s3cret@10.1.2.3')).toBe('10.1.2.3');
  });

  it('does not log a URL that does not parse, or a missing one', () => {
    expect(redisHost('s3cret@cache:6379')).toBe('URL that does not parse');
    expect(redisHost(undefined)).toBe('no URL');
  });
});

describe('real clients against a Redis that goes away and comes back', () => {
  let redis: FakeRedis;
  let consoleError: jest.SpyInstance;

  beforeEach(async () => {
    redis = new FakeRedis();
    await redis.start();
    consoleError = jest.spyOn(console, 'error');
  });

  afterEach(async () => {
    consoleError.mockRestore();
    await redis.stop();
  });

  // Counts retries, not `error` events: with a retry_strategy, node_redis emits no error for a failed connection.
  async function outage(client: EventEmitter, logger: ReturnType<typeof fakeLogger>) {
    let retries = 0;
    let ready = 0;
    client.on('reconnecting', () => (retries += 1));
    client.on('ready', () => (ready += 1));
    await until(() => ready === 1);

    await redis.stop();
    await until(() => retries >= 3);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(warnLines(logger)[0]).toContain(`at 127.0.0.1:${redis.port} failed, retrying:`);

    await redis.start();
    await until(() => ready === 2);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(infoLines(logger)).toEqual([expect.stringMatching(/is ready again after \d+ errors in \d+ s$/)]);
    expect(consoleError).not.toHaveBeenCalled();
  }

  it('cache-manager-redis-store (node_redis 3): no uncaught error, one line each way, and the cache works again', async () => {
    const logger = fakeLogger();
    const cache = cacheManager.caching({
      store: watchedRedisStore('cache', logger),
      url: `redis://127.0.0.1:${redis.port}`,
      ttl: 60,
    } as never) as unknown as {
      get(key: string): Promise<unknown>;
      set(key: string, value: unknown): Promise<unknown>;
      store: { getClient(): EventEmitter & { end(flush: boolean): void } };
    };
    const client = cache.store.getClient();
    try {
      await outage(client, logger);
      await cache.set('k', 'v');
      expect(await cache.get('k')).toBe('v');
    } finally {
      client.end(false);
    }
  });

  it('ioredis: no "Unhandled error event" print, one line each way, and commands work again', async () => {
    const logger = fakeLogger();
    const client = new Redis(`redis://127.0.0.1:${redis.port}`);
    watchRedisClient(client, 'husky-cache', redisHost(`redis://127.0.0.1:${redis.port}`), logger);
    try {
      await outage(client, logger);
      await client.set('k', 'v');
      expect(await client.get('k')).toBe('v');
    } finally {
      client.disconnect();
    }
  });
});

/** The promise's outcome, or 'no answer' after `ms`. */
async function within(promise: Promise<unknown>, ms: number) {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise((resolve) => (timer = setTimeout(() => resolve('no answer'), ms)));
  try {
    return await Promise.race([
      promise.then(
        (value) => ({ value }),
        (error: Error) => ({ error: error.message })
      ),
      late,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

describe('the app cache while Redis is away (LAB-3803)', () => {
  type Cache = {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<unknown>;
    reset(): Promise<unknown>;
    store: {
      getClient(): EventEmitter & { end(flush: boolean): void; ready: boolean; offline_queue: { length: number } };
    };
  };

  it('fails a command at once, queues nothing, and works again when Redis is back', async () => {
    const redis = new FakeRedis();
    await redis.start();
    const cache = cacheManager.caching({
      store: watchedRedisStore('cache', fakeLogger()),
      url: `redis://127.0.0.1:${redis.port}`,
      ttl: 60,
    } as never) as unknown as Cache;
    const client = cache.store.getClient();
    let retries = 0;
    client.on('reconnecting', () => (retries += 1));
    try {
      await until(() => client.ready);
      await cache.set('k', 'v');

      await redis.stop();
      await until(() => retries >= 1);
      const start = Date.now();
      expect(await within(cache.get('k'), 1000)).toEqual({ error: expect.stringContaining("can't be processed") });
      expect(await within(cache.set('k', 'w'), 1000)).toEqual({ error: expect.stringContaining("can't be processed") });
      expect(await within(cache.reset(), 1000)).toEqual({ error: expect.stringContaining("can't be processed") });
      expect(Date.now() - start).toBeLessThan(500);
      expect(client.offline_queue.length).toBe(0);

      await redis.start();
      await until(() => client.ready);
      expect(await cache.get('k')).toBe('v');
    } finally {
      client.end(false);
      await redis.stop();
    }
  });

  it('the Forest Admin hook ends at once and logs one line when the reset fails', async () => {
    const env = { ...process.env };
    process.env.REDIS_TLS_URL = `redis://127.0.0.1:${await closedPort()}`;
    delete process.env.REDIS_WITH_TLS;
    delete process.env.REDIS_PASSWORD;
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const clients: { end(flush: boolean): void }[] = [];
    const create = redisStoreModule.create;
    const spy = jest.spyOn(redisStoreModule, 'create').mockImplementation((...args: unknown[]) => {
      const store = create(...args);
      clients.push(store.getClient());
      return store;
    });
    const hooks: (() => Promise<void>)[] = [];
    try {
      await resetCacheAfterCreateOrUpdateOrDelete(null, {
        addHook: (_when: string, _what: string, hook: () => Promise<void>) => hooks.push(hook),
      });
      expect(hooks).toHaveLength(3);
      for (const hook of [...hooks, ...hooks]) expect(await within(hook(), 1000)).toEqual({ value: undefined });
      const lines = warn.mock.calls.map(([line]) => String(line));
      expect(lines.filter((line) => line.startsWith('Cache calls of "forest-admin-cache-reset" fail'))).toHaveLength(1);
    } finally {
      clients.forEach((client) => client.end(false));
      spy.mockRestore();
      warn.mockRestore();
      process.env = env;
    }
  });
});

describe('node_redis clients retry however long Redis is away', () => {
  type Cache = {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<unknown>;
    store: { getClient(): EventEmitter & { end(flush: boolean): void; options: Record<string, unknown> } };
  };

  it('waits 250 ms more on each attempt, at most 2.5 s, and never stops', () => {
    expect([0, 1, 2, 9, 10, 11, 1_000_000].map(redisRetryDelay)).toEqual([250, 250, 500, 2250, 2500, 2500, 2500]);
  });

  it('keeps connect_timeout within what a Node timer takes', () => {
    // A larger socket timeout is cut to this value with a TimeoutOverflowWarning, which Jest's sandbox cannot see.
    expect(REDIS_CONNECT_TIMEOUT_MS).toBe(2 ** 31 - 1);
  });

  it('comes back after an outage longer than connect_timeout, where the plain store gives up for good', async () => {
    const redis = new FakeRedis();
    await redis.start();
    const options = { url: `redis://127.0.0.1:${redis.port}`, ttl: 60, connect_timeout: 800 };
    const plain = cacheManager.caching({ ...options, store: redisStoreModule } as never) as unknown as Cache;
    const watched = cacheManager.caching({
      ...options,
      store: watchedRedisStore('cache', fakeLogger()),
    } as never) as unknown as Cache;
    const plainErrors: unknown[] = [];
    plain.store.getClient().on('error', (error) => plainErrors.push(error));
    try {
      const clientOptions = watched.store.getClient().options;
      expect(clientOptions.connect_timeout).toBe(REDIS_CONNECT_TIMEOUT_MS);
      // Without the strategy, node_redis waits 1.7 times longer on each attempt, up to the connect_timeout.
      const strategy = clientOptions.retry_strategy as (options: { attempt: number; error?: Error }) => unknown;
      expect(strategy({ attempt: 200, error: new Error('connect ECONNREFUSED') })).toBe(REDIS_RETRY_MAX_DELAY_MS);
      await plain.set('k', 'v');
      await watched.set('k', 'v');

      await redis.stop();
      await until(() => plainErrors.some((error) => (error as { code?: string }).code === 'CONNECTION_BROKEN'));
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await redis.start();

      await expect(plain.get('k')).rejects.toThrow('The connection is already closed');
      await until(() => (watched.store.getClient() as unknown as { ready: boolean }).ready);
      expect(await watched.get('k')).toBe('v');
    } finally {
      plain.store.getClient().end(false);
      watched.store.getClient().end(false);
      await redis.stop();
    }
  });
});

describe('every Redis client of the API has the listener', () => {
  const env = { ...process.env };
  let warn: jest.SpyInstance;
  let consoleError: jest.SpyInstance;
  let url: string;
  let port: number;

  beforeEach(async () => {
    port = await closedPort();
    url = `redis://user:s3cret@127.0.0.1:${port}`;
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    consoleError = jest.spyOn(console, 'error');
  });

  afterEach(() => {
    process.env = { ...env };
    warn.mockRestore();
    consoleError.mockRestore();
    jest.restoreAllMocks();
  });

  async function expectOneLine(name: string) {
    await until(() => warn.mock.calls.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toMatch(
      new RegExp(`^Redis client "${name}" at 127\\.0\\.0\\.1:${port} failed, retrying: .*ECONNREFUSED`)
    );
    expect(line).not.toContain('s3cret');
    expect(consoleError).not.toHaveBeenCalled();
  }

  it('the app cache (CacheModule)', async () => {
    process.env.REDIS_TLS_URL = url;
    delete process.env.REDIS_WITH_TLS;
    const cache = cacheManager.caching(cacheModuleOptions() as never) as unknown as {
      store: { getClient(): { end(flush: boolean): void } };
    };
    try {
      await expectOneLine('cache');
    } finally {
      cache.store.getClient().end(false);
    }
  });

  it('the Forest Admin cache reset', async () => {
    process.env.REDIS_TLS_URL = url;
    delete process.env.REDIS_WITH_TLS;
    delete process.env.REDIS_PASSWORD;
    const clients: { end(flush: boolean): void }[] = [];
    const create = redisStoreModule.create;
    jest.spyOn(redisStoreModule, 'create').mockImplementation((...args: unknown[]) => {
      const store = create(...args);
      clients.push(store.getClient());
      return store;
    });
    const collection = { addHook: jest.fn() };
    await resetCacheAfterCreateOrUpdateOrDelete(null, collection);
    try {
      expect(clients).toHaveLength(1);
      expect(collection.addHook).toHaveBeenCalledTimes(3);
      await expectOneLine('forest-admin-cache-reset');
    } finally {
      clients.forEach((client) => client.end(false));
    }
  });

  it('the Husky cache (ioredis)', async () => {
    process.env.REDIS_CACHE_URL = url;
    delete process.env.REDIS_CACHE_TLS;
    const service = new RedisCacheDbService();
    try {
      await expectOneLine('husky-cache');
    } finally {
      (service as unknown as { redis: Redis }).redis.disconnect();
    }
  });

  it('the LinkedIn verification state (ioredis)', async () => {
    process.env.REDIS_CACHE_URL = url;
    delete process.env.REDIS_CACHE_TLS;
    const service = new LinkedInVerificationService({} as never, {} as never, {} as never, {} as never, {} as never);
    try {
      await expectOneLine('linkedin-verification');
    } finally {
      (service as unknown as { redis: Redis }).redis.disconnect();
    }
  });
});
