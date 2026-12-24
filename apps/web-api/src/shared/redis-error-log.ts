import { Logger } from '@nestjs/common';
import * as redisStore from 'cache-manager-redis-store';
import { errorFields } from './request-error-log';

/**
 * The error listener of every Redis client the API makes (LAB-3733).
 *
 * A client with no `error` listener breaks on a refused or dropped connection: the node_redis 3 client of
 * `cache-manager-redis-store` throws the event as an uncaught error and stops the process, and ioredis prints
 * "[ioredis] Unhandled error event" with a stack on every retry. Both retry by themselves, so the listener only logs.
 *
 * A client retries every few hundred milliseconds, up to 2 seconds apart, so the log gets one line when the client
 * fails, one more every `REDIS_STILL_DOWN_LOG_MS` while it keeps failing, and one when it is ready again. A line
 * names the client and its host, never the user, password or query of the URL.
 */

/** How often a line repeats while a client keeps failing. */
export const REDIS_STILL_DOWN_LOG_MS = 10 * 60 * 1000;

/** The error of node_redis 3 when it stops retrying for good (after `connect_timeout`, one hour by default). */
const GAVE_UP = 'CONNECTION_BROKEN';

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
): void {
  const label = `Redis client "${name}" at ${host}`;
  let failedSince: number | undefined;
  let lastLine = 0;
  let errors = 0;

  client.on('error', (error) => {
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
  });

  client.on('ready', () => {
    if (failedSince === undefined) return;
    const seconds = Math.round((now() - failedSince) / 1000);
    logger.log('info', `${label} is ready again after ${errors} errors in ${seconds} s`);
    failedSince = undefined;
    errors = 0;
  });
}

type RedisStoreOptions = Parameters<typeof redisStore.create>[0] & { url?: string };

/** `cache-manager-redis-store` with the listener on its client, for `CacheModule.register` and `caching`. */
export function watchedRedisStore(name: string, logger?: RedisLogger) {
  return {
    create(options?: RedisStoreOptions) {
      const store = redisStore.create(options);
      const host = options?.url ? redisHost(options.url) : `${options?.host ?? 'localhost'}:${options?.port ?? 6379}`;
      watchRedisClient(store.getClient(), name, host, logger);
      return store;
    },
  };
}
