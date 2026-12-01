import { CACHE_MANAGER, HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { Cache } from 'cache-manager';
import { LABOS_AGENT_ERROR_CODES, LabosAgentRateLimitedError } from 'libs/contracts/src/schema/labos-agent';
import { RedisReply, redisReply } from '../utils/cache/redis-reply.util';
import { keyPrefix } from './labos-agent-key-prefix';

/** LAB-3358: C1 messages per member per UTC day. The count resets at 00:00 UTC. */
export const LABOS_AGENT_CHAT_DAILY_LIMIT = 50;
/** A slow Redis never holds a chat turn longer than this: the turn goes through (fail open). */
const CHAT_LIMIT_TIMEOUT_MS = 1_000;
/** The key is per day, so its TTL only cleans up. It outlives the day by an hour. */
const KEY_GRACE_SECONDS = 60 * 60;

/** The UTC day of `now`, as `YYYY-MM-DD`. */
export const utcDay = (now: Date) => now.toISOString().slice(0, 10);

/** The next 00:00 UTC after `now`. */
export function nextUtcMidnight(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

/** The `<env>:labos-agent` prefix keeps environments that share a Redis apart; JSON keeps any uid collision free. */
export const chatCountKey = (memberUid: string, day: string) =>
  `${keyPrefix()}:chat-count:${JSON.stringify([memberUid, day])}`;

/** The C1 429. `LabosAgentExceptionFilter` sends the body as-is and sets `Retry-After` from `retryAfterSeconds`. */
export class LabosAgentRateLimitException extends HttpException {
  constructor(readonly retryAfterSeconds: number, resetAt: Date) {
    const body: LabosAgentRateLimitedError = {
      statusCode: 429,
      code: LABOS_AGENT_ERROR_CODES.RATE_LIMITED,
      message: `You've reached today's limit of ${LABOS_AGENT_CHAT_DAILY_LIMIT} messages to the agent. It resets at 00:00 UTC.`,
      limit: LABOS_AGENT_CHAT_DAILY_LIMIT,
      resetAt: resetAt.toISOString(),
    };
    super(body, 429);
  }
}

type CountRedis = {
  incr: (key: string, callback?: RedisReply<number>) => unknown;
  expire: (key: string, seconds: number, callback?: RedisReply<number>) => unknown;
};

/**
 * LAB-3358: the daily C1 message count of each member, in the shared cache (Redis), so it holds across pods.
 * Redis INCR is atomic, so two pods never let a 51st message through. If the cache fails or is slow, the turn goes
 * through and a warning is logged (fail open).
 */
@Injectable()
export class LabosAgentChatLimit {
  private readonly logger = new Logger(LabosAgentChatLimit.name);

  constructor(@Inject(CACHE_MANAGER) private readonly cache: Cache) {}

  /** Counts one C1 message of the member. Throws `LabosAgentRateLimitException` (429) over the daily limit. */
  async take(memberUid: string): Promise<void> {
    const now = new Date(Date.now());
    const resetAt = nextUtcMidnight(now);
    const secondsLeft = Math.max(1, Math.ceil((resetAt.getTime() - now.getTime()) / 1000));
    let count: number;
    try {
      count = await this.withTimeout(this.increment(chatCountKey(memberUid, utcDay(now)), secondsLeft));
    } catch (error) {
      this.logger.warn(
        `LabOS agent chat limit unavailable, the turn goes through: ${(error as Error)?.message ?? error}`
      );
      return;
    }
    if (count > LABOS_AGENT_CHAT_DAILY_LIMIT) throw new LabosAgentRateLimitException(secondsLeft, resetAt);
  }

  private async increment(key: string, secondsLeft: number): Promise<number> {
    const ttl = secondsLeft + KEY_GRACE_SECONDS;
    const client = this.redisClient();
    if (client) {
      const count = Number(await redisReply<number>((callback) => client.incr(key, callback)));
      // Every time, not only on 1: a lost EXPIRE then only leaves the key until the next message. The day is in the
      // key, so a key without a TTL never carries a count into the next day.
      await redisReply<number>((callback) => client.expire(key, ttl, callback));
      return count;
    }
    // A store without a raw client (not the deployed Redis store): get then set. Two pods at the same moment can
    // read the same count, so a few extra messages can pass, at most one per concurrent request.
    const count = Number((await this.cache.get<number>(key)) ?? 0) + 1;
    await this.cache.set(key, count, { ttl });
    return count;
  }

  private redisClient(): CountRedis | null {
    const store = (this.cache as { store?: { getClient?: () => CountRedis } }).store;
    const client = store?.getClient?.();
    return client && typeof client.incr === 'function' && typeof client.expire === 'function' ? client : null;
  }

  private async withTimeout<T>(step: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), CHAT_LIMIT_TIMEOUT_MS);
      timer.unref?.();
    });
    try {
      return await Promise.race([step, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
