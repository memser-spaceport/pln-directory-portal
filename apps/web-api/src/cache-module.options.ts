import { watchedRedisStore } from './shared/redis-error-log';

/** The options of the app-wide cache (`CacheModule.register` in `AppModule`), apart so a spec can build its client. */
export function cacheModuleOptions() {
  return {
    store: watchedRedisStore('cache'),
    url: process.env.REDIS_TLS_URL,
    isGlobal: true,
    ttl: 86400, // 1 day in seconds
    max: 100, // maximum number of items in cache
    tls: process.env.REDIS_WITH_TLS
      ? {
          rejectUnauthorized: false,
          requestCert: true,
        }
      : null,
  };
}
