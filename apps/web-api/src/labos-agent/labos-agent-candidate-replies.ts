import { CACHE_MANAGER, Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Cache } from 'cache-manager';
import {
  CANDIDATE_SUMMARY_SOURCE_CHANGED,
  CandidateSummarySourceChangedPayload,
} from '../candidate-ai-summaries/candidate-ai-summaries.events';
import { RedisReply, redisReply } from '../utils/cache/redis-reply.util';
import { keyPrefix } from './labos-agent-key-prefix';

export const CANDIDATE_REPLY_TTL_SECONDS = 24 * 60 * 60;
/** A slow Redis never holds a turn longer than this for one step: the turn goes on without the reply. */
const STEP_TIMEOUT_MS = 1_000;

export type CandidateReplyKey = {
  candidateUid: string;
  viewerUid: string;
  threadId: string;
  /** The hash of the data the reply was made from. */
  hash: string;
};

/** `<env>:labos-agent` keeps the environments that share a Redis apart; JSON keeps the parts free of collisions. */
export const candidateReplyKey = ({ candidateUid, viewerUid, threadId, hash }: CandidateReplyKey) =>
  `${keyPrefix()}:candidate-reply:${JSON.stringify([candidateUid, viewerUid, threadId, hash])}`;

/** The set of the reply keys of one candidate, so that all of them can be deleted without a scan. */
export const candidateReplyIndexKey = (candidateUid: string) =>
  `${keyPrefix()}:candidate-replies:${JSON.stringify(candidateUid)}`;

type ReplyMulti = {
  set: (key: string, value: string, mode: 'EX', seconds: number) => ReplyMulti;
  sadd: (key: string, member: string) => ReplyMulti;
  expire: (key: string, seconds: number) => ReplyMulti;
  exec: (callback?: RedisReply<unknown>) => unknown;
};
type ReplyRedis = {
  get: (key: string, callback?: RedisReply<string | null>) => unknown;
  del: (keys: string[], callback?: RedisReply<number>) => unknown;
  smembers: (key: string, callback?: RedisReply<string[]>) => unknown;
  srem: (key: string, members: string[], callback?: RedisReply<number>) => unknown;
  multi: () => ReplyMulti;
};

/**
 * The last reply about a candidate for one caller in one thread (LAB-3783), so that "make it shorter" works. It holds
 * facts of a CV, so it goes with the CV: read it only after the access check.
 *
 * No step throws. The log lines are fixed texts: a Redis error can hold the command arguments, that is, the reply.
 */
@Injectable()
export class LabosAgentCandidateReplies {
  private readonly logger = new Logger(LabosAgentCandidateReplies.name);

  constructor(@Inject(CACHE_MANAGER) private readonly cache: Cache) {}

  /** The reply, or '' when there is none. Replies about this candidate from other data are deleted. */
  async read(key: CandidateReplyKey): Promise<string> {
    const reply = await this.step('read', async (redis) => {
      const index = candidateReplyIndexKey(key.candidateUid);
      const keys = await redisReply<string[]>((done) => redis.smembers(index, done));
      await this.remove(
        redis,
        index,
        keys.filter((stored) => !stored.endsWith(`${JSON.stringify(key.hash)}]`))
      );
      return redisReply<string | null>((done) => redis.get(candidateReplyKey(key), done));
    });
    return reply ?? '';
  }

  async save(key: CandidateReplyKey, reply: string): Promise<void> {
    const index = candidateReplyIndexKey(key.candidateUid);
    await this.step('write', (redis) =>
      redisReply<unknown>((done) =>
        redis
          .multi()
          .set(candidateReplyKey(key), reply, 'EX', CANDIDATE_REPLY_TTL_SECONDS)
          .sadd(index, candidateReplyKey(key))
          .expire(index, CANDIDATE_REPLY_TTL_SECONDS)
          .exec(done)
      )
    );
  }

  async forget(key: CandidateReplyKey): Promise<void> {
    await this.step('delete', (redis) =>
      this.remove(redis, candidateReplyIndexKey(key.candidateUid), [candidateReplyKey(key)])
    );
  }

  /** The CV is removed or replaced, or the bio, name, handles or experience changed. Also with the switch off. */
  @OnEvent(CANDIDATE_SUMMARY_SOURCE_CHANGED)
  async forgetCandidate({ memberUid }: CandidateSummarySourceChangedPayload): Promise<void> {
    if (!memberUid) return;
    await this.step('delete', async (redis) => {
      const index = candidateReplyIndexKey(memberUid);
      await this.remove(redis, index, await redisReply<string[]>((done) => redis.smembers(index, done)));
    });
  }

  private async remove(redis: ReplyRedis, index: string, keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    await redisReply<number>((done) => redis.del(keys, done));
    await redisReply<number>((done) => redis.srem(index, keys, done));
  }

  /** A store without a raw client (not the deployed Redis store) keeps no replies. */
  private async step<T>(name: string, run: (redis: ReplyRedis) => Promise<T>): Promise<T | undefined> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const redis = (this.cache as { store?: { getClient?: () => ReplyRedis } }).store?.getClient?.();
      if (!redis) return undefined;
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), STEP_TIMEOUT_MS);
        timer.unref?.();
      });
      return await Promise.race([run(redis), timeout]);
    } catch {
      this.logger.error(`Failed to ${name} the last reply of a candidate turn`);
      return undefined;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
