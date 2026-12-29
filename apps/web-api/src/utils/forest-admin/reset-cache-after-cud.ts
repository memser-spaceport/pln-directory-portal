import { CollectionCustomizer } from '@forestadmin/agent';
import cacheManager from 'cache-manager';
import { cacheFailureLog, watchedRedisStore } from '../../shared/redis-error-log';

/**
 * This is a quick & short-term solution
 * to avoid having stale data on our in-memory cache.
 *
 * TODO:
 * Implement a better cache invalidation mechanism that's able
 * to map the Forest Admin collection being created/updated/deleted
 * to all of our API endpoints that are affected by those data changes.
 *
 * @param dataSource
 * @param collection
 */
export async function resetCacheAfterCreateOrUpdateOrDelete(
  dataSource,
  collection
) {
  // Allow the plugin to be used both on the dataSource or on individual collections
  const collections: CollectionCustomizer[] = collection
    ? [collection]
    : dataSource.collections;
  const redisCache = cacheManager.caching({
    store: watchedRedisStore('forest-admin-cache-reset'),
    host: process.env.REDIS_HOST,
    url: process.env.REDIS_TLS_URL,
    port: Number(process.env.REDIS_PORT),
    // No need if we are using elasticache
    ...(process.env.REDIS_PASSWORD && { password: process.env.REDIS_PASSWORD }),
    tls: process.env.REDIS_WITH_TLS
      ? {
          rejectUnauthorized: false,
          requestCert: true,
        }
      : null,
  });

  // A failed reset must not fail the admin action after its write (LAB-3803).
  const failures = cacheFailureLog('forest-admin-cache-reset');
  const reset = async () => {
    try {
      await redisCache.reset();
      failures.worked();
    } catch (error) {
      failures.failed(error);
    }
  };

  // Clear cache after create or update
  for (const currentCollection of collections) {
    currentCollection.addHook('After', 'Create', reset);
    currentCollection.addHook('After', 'Update', reset);
    currentCollection.addHook('After', 'Delete', reset);
  }
  
}
