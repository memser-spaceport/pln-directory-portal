import { Injectable, Inject, CACHE_MANAGER, InternalServerErrorException } from '@nestjs/common';
import { Cache } from 'cache-manager';
import axios from 'axios';
import { LogService } from '../../shared/log.service';
import { cacheFailureLog } from '../../shared/redis-error-log';

@Injectable()
export class CacheService {
  constructor(
    @Inject(CACHE_MANAGER) private cache: Cache,
    private logService: LogService
  ) { }

  // Mapping service names to tags
  private serviceTagsMap = {
    members: ['member-filters', 'member-list', 'members-roles', "featured", "member-airtable", "member-repositories", "member-detail", "team-list", "project-detail"],
    projects: ['project-list', 'focus-areas', "project-detail", "team-detail", "featured", "project-oso"],
    teams: ['team-filters', 'team-list', 'focus-areas', "team-detail", "featured", "team-airtable", 'member-list',"member-detail" ],
    'participants-requests': ['member-filters', 'member-list', 'team-filters', 'team-list', 'focus-areas'],
    PLEventGuest: ["irl-locations", "irl-guests", "irl-locations-topic", "irl-guest-events", "featured","team-detail","member-detail"],
    'member-subscription': ["featured"]
  };

  private readonly resetFailures = cacheFailureLog('cache reset');

  /**
   * Empties the API cache and asks the web app to drop its cached data of `service`. Never throws (LAB-3803): many
   * callers do not wait for it, and a save must not fail after its write because the cache is away. A missed reset
   * leaves old answers in the cache until they expire, one day at most.
   */
  async reset(data) {
    const { service } = data;
    try {
      await this.cache.reset();
      this.resetFailures.worked();
    } catch (error) {
      this.resetFailures.failed(error);
    }
    const tags = this.serviceTagsMap[service];
    if (tags) {
      await this.revalidateCache(tags);
    }
  }

  /**
   * Drops the web app's cached data under `tags`, and nothing else: unlike `reset`, the API's own cache stays.
   * Ends after `timeoutMs` at most and never throws: a failed call is logged once. False when no call was made, as the
   * web app's address or the token is not set.
   */
  async revalidateTags(tags: string[], timeoutMs: number): Promise<boolean> {
    return this.revalidateCache(tags, timeoutMs);
  }

  /**
   * Opens pages of the web app at the same time, signed out, so that it fills its cache again. `timeoutMs` is for each.
   * Never throws and one page does not stop the others: a failed one is logged as an error, one over the limit as info,
   * as that is expected while the web app's cache is cold.
   */
  async warmPages(paths: string[], timeoutMs: number): Promise<void> {
    const baseUrl = process.env.WEB_UI_BASE_URL;
    if (!baseUrl) {
      this.logService.error('WEB_UI_BASE_URL is not defined in the environment variables.');
      return;
    }
    await Promise.all(
      paths.map((path) =>
        this.callWebApp(
          `Error warming ${path}`,
          timeoutMs,
          (signal) => axios.get(`${baseUrl}${path}`, { signal, responseType: 'text' }),
          () => this.logService.info(`Warming ${path}: no answer within ${timeoutMs} ms`)
        )
      )
    );
  }

  /**
   * Runs one call to the web app; a failure is logged once, never thrown. axios's own `timeout` starts again with
   * each byte of the answer, `timeoutMs` is for the whole call.
   */
  private async callWebApp(
    problem: string,
    timeoutMs: number | undefined,
    call: (signal: AbortSignal) => Promise<unknown>,
    onTimeout = () => this.logService.error(`${problem}: no answer within ${timeoutMs} ms`)
  ): Promise<void> {
    const limit = new AbortController();
    const timer = timeoutMs ? setTimeout(() => limit.abort(), timeoutMs) : undefined;
    try {
      await call(limit.signal);
    } catch (error) {
      if (limit.signal.aborted) onTimeout();
      else this.logService.error(`${problem}: ${error.message}`);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // Function to call the revalidate API
  private async revalidateCache(tags: string[], timeoutMs?: number): Promise<boolean> {
    const baseUrl = process.env.WEB_UI_BASE_URL;
    const token = process.env.REVALIDATE_API_TOKEN; // Assuming token is stored in env variable
    if (!baseUrl) {
      this.logService.error('WEB_UI_BASE_URL is not defined in the environment variables.');
      return false;
    }
    if (!token) {
      this.logService.error('REVALIDATE_API_TOKEN is not defined in the environment variables.');
      return false;
    }
    const url = `${baseUrl}/api/revalidate`;
    await this.callWebApp('Error calling revalidate API', timeoutMs, async (signal) => {
      await axios.post(
        url,
        { tags },
        {
          headers: {
            Authorization: `Bearer ${token}`, // Adding Bearer token to headers
          },
          signal,
        }
      );
      this.logService.info(`Revalidation API called successfully with tags: ${tags.join(', ')}`);
    });
    return true;
  }

  /**
   * Flushes/resets the  cache, removing all cached items.
   * This method is useful when you need to clear all cached data,
   * 
   * @throws {InternalServerErrorException} Thrown when there's an error while flushing the cache
   * @returns {Promise<void>} A promise that resolves when the cache is successfully flushed
   */
  async flushCache() {
    try {
      await this.cache.reset();   //reset the cache
      return;
    } catch (error) {
      throw new InternalServerErrorException('Error while flushing cache : ', error.message);
    }
  }
}
