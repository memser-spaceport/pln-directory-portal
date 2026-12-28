import { Cache } from 'cache-manager';
import { cacheFailureLog, CacheFailureLog } from '../shared/redis-error-log';

export const AUTH_CLIENT_TOKEN_KEY = 'authserviceClientToken';
const AUTH_CLIENT_TOKEN_TTL_SECONDS = 3600;

/**
 * The auth service's client token in the app cache, shared by every pod (LAB-3803). When the cache fails, the caller
 * gets a new token from the auth service on each call: sign-in goes on without the cache. Neither method throws, and
 * the log never has the token.
 */
export class AuthClientTokenCache {
  private readonly failures: CacheFailureLog;

  constructor(private readonly cache: Cache, name: string) {
    this.failures = cacheFailureLog(name);
  }

  /** The cached token; undefined when there is none or the cache fails. */
  async read(): Promise<string | undefined> {
    try {
      const token = await this.cache.store.get<string>(AUTH_CLIENT_TOKEN_KEY);
      this.failures.worked();
      return token || undefined;
    } catch (error) {
      this.failures.failed(error);
      return undefined;
    }
  }

  async save(token: string): Promise<void> {
    try {
      await this.cache.store.set(AUTH_CLIENT_TOKEN_KEY, token, { ttl: AUTH_CLIENT_TOKEN_TTL_SECONDS });
      this.failures.worked();
    } catch (error) {
      this.failures.failed(error);
    }
  }
}
