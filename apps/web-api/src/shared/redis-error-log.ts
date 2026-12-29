import { Logger } from '@nestjs/common';
import * as redisStore from 'cache-manager-redis-store';
import { errorFields } from './request-error-log';

/**
 * The error listener of every Redis client the API makes (LAB-3733).
 *
 * A client with no `error` listener breaks on a refused or dropped connection: the node_redis 3 client of
 * `cache-manager-redis-store` throws the event as an uncaught error and stops the process, and ioredis prints
 * "[ioredis] Unhandled error event" with a stack on every retry. ioredis retries forever by itself, so for it the
 * listener only logs. node_redis 3 stops for good after an hour of failed retries; `watchedRedisStore` keeps it going.
 *
 * A client retries every few hundred milliseconds, up to 2 seconds apart, so the log gets one line when the client
 * fails, one more every `REDIS_STILL_DOWN_LOG_MS` while it keeps failing, and one when it is ready again. A line
 * names the client and its host, never the user, password or query of the URL.
 */

/** How often a line repeats while a client keeps failing. */
export const REDIS_STILL_DOWN_LOG_MS = 10 * 60 * 1000;

/** The error of node_redis 3 when it stops retrying for good. */
const GAVE_UP = 'CONNECTION_BROKEN';

/** The longest wait between two connection attempts of a node_redis client (ioredis waits up to 2 s by default). */
export const REDIS_RETRY_MAX_DELAY_MS = 2500;

/**
 * node_redis 3 stops retrying for good once its waits add up to `connect_timeout` (one hour by default), and a
 * `retry_strategy` does not change that. This is the largest timeout Node accepts, about 24.8 days. The same value is
 * the time limit of one connection attempt; the operating system ends a TCP connect that gets no answer long before.
 */
export const REDIS_CONNECT_TIMEOUT_MS = 2 ** 31 - 1;

/** The wait before connection attempt `attempt` of a node_redis client: 250 ms more each time, at most 2.5 s. */
export function redisRetryDelay(attempt: number): number {
  return Math.min(Math.max(attempt, 1) * 250, REDIS_RETRY_MAX_DELAY_MS);
}

/** ioredis and the node_redis 3 client are both event emitters. */
export interface RedisEvents {
  on(event: 'error' | 'ready', listener: (error?: unknown) => void): unknown;
}

export interface RedisLogger {
  warn(message: string): void;
  log(level: 'info', message: string): void;
}

/** `host:port` of a Redis URL. A URL that does not parse is not logged: it may hold the password. */
export function redisHost(url: string | undefined): string {
  if (!url) return 'no URL';
  try {
    const { hostname, port } = new URL(url);
    return port ? `${hostname}:${port}` : hostname;
  } catch {
    return 'URL that does not parse';
  }
}

function fields(error: unknown): string {
  return JSON.stringify(typeof error === 'object' && error !== null ? errorFields(error) : { message: String(error) });
}

export function watchRedisClient(
  client: RedisEvents,
  name: string,
  host: string,
  logger: RedisLogger = new Logger('Redis'),
  now: () => number = Date.now
): (error: unknown) => void {
  const label = `Redis client "${name}" at ${host}`;
  let failedSince: number | undefined;
  let lastLine = 0;
  let errors = 0;

  const failed = (error: unknown) => {
    const at = now();
    errors += 1;
    const gaveUp = (error as { code?: unknown } | undefined)?.code === GAVE_UP;
    if (failedSince === undefined) {
      failedSince = at;
      lastLine = at;
      logger.warn(`${label} failed, retrying: ${fields(error)}`);
    } else if (gaveUp || at - lastLine >= REDIS_STILL_DOWN_LOG_MS) {
      lastLine = at;
      const state = gaveUp ? 'stopped retrying' : 'still fails';
      logger.warn(
        `${label} ${state} after ${errors} errors in ${Math.round((at - failedSince) / 1000)} s: ${fields(error)}`
      );
    }
  };

  client.on('error', failed);
  client.on('ready', () => {
    if (failedSince === undefined) return;
    const seconds = Math.round((now() - failedSince) / 1000);
    logger.log('info', `${label} is ready again after ${errors} errors in ${seconds} s`);
    failedSince = undefined;
    errors = 0;
  });
  return failed;
}

type RedisStoreOptions = Parameters<typeof redisStore.create>[0] & { url?: string };

/**
 * `cache-manager-redis-store` for `CacheModule.register` and `caching`: its client retries however long Redis is away
 * and logs through `watchRedisClient`. With a `retry_strategy`, node_redis no longer emits a failed connection as an
 * `error` event, so the strategy reports it.
 *
 * A command fails at once while the client is not connected (LAB-3803). With the offline queue, node_redis held it
 * until Redis was back, so a request waited for as long as the outage lasted, and the queue had no size limit. A
 * caller that can go on without the cache catches the error; `cacheFailureLog` logs it.
 */
export function watchedRedisStore(name: string, logger?: RedisLogger) {
  return {
    create(options?: RedisStoreOptions) {
      let failed: (error: unknown) => void = () => undefined;
      const store = redisStore.create({
        ...options,
        enable_offline_queue: false,
        connect_timeout: REDIS_CONNECT_TIMEOUT_MS,
        retry_strategy: ({ attempt, error }) => {
          failed(error ?? new Error('Connection closed'));
          return redisRetryDelay(attempt);
        },
      });
      const host = options?.url ? redisHost(options.url) : `${options?.host ?? 'localhost'}:${options?.port ?? 6379}`;
      failed = watchRedisClient(store.getClient(), name, host, logger);
      return store;
    },
  };
}

export interface CacheFailureLog {
  /** Logs the first failure of an outage, and nothing more until a call works again. */
  failed(error: unknown): void;
  /** Ends the outage with one line, if there was one. */
  worked(): void;
}

/**
 * The log of a caller that goes on without the app cache when a cache call fails (LAB-3803): one line when calls start
 * to fail, one when one works again, with the number of failed calls. The client's own log (`watchRedisClient`) says
 * why. The line has named fields of the error only: an error of node_redis carries the arguments of the command.
 */
export function cacheFailureLog(name: string, logger: RedisLogger = new Logger('Redis')): CacheFailureLog {
  let failures = 0;
  return {
    failed(error) {
      failures += 1;
      if (failures === 1) logger.warn(`Cache calls of "${name}" fail, going on without the cache: ${fields(error)}`);
    },
    worked() {
      if (failures === 0) return;
      logger.log('info', `Cache calls of "${name}" work again after ${failures} failed calls`);
      failures = 0;
    },
  };
}
