import { Logger } from '@nestjs/common';
import {
  chatCountKey,
  LABOS_AGENT_CHAT_DAILY_LIMIT,
  LabosAgentChatLimit,
  LabosAgentRateLimitException,
  nextUtcMidnight,
} from './labos-agent-chat-limit';

/** An in-memory Redis with promise-style INCR and EXPIRE, as `redisReply` accepts. */
function fakeRedis() {
  const counts = new Map<string, number>();
  const client = {
    incr: jest.fn(async (key: string) => {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return counts.get(key);
    }),
    expire: jest.fn(async () => 1),
  };
  const limit = new LabosAgentChatLimit({ store: { getClient: () => client } } as any);
  return { counts, client, limit };
}

async function takeMany(limit: LabosAgentChatLimit, memberUid: string, times: number) {
  for (let i = 0; i < times; i++) await limit.take(memberUid);
}

describe('LabosAgentChatLimit (LAB-3358)', () => {
  const originalEnv = process.env.ENVIRONMENT;
  let now: jest.SpyInstance;

  beforeEach(() => {
    process.env.ENVIRONMENT = 'dev';
    now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-01T21:30:00.000Z'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => {
    process.env.ENVIRONMENT = originalEnv;
  });

  it('T1: lets 50 messages of one UTC day through and stops the 51st with 429, Retry-After seconds and the body', async () => {
    const { limit } = fakeRedis();
    await takeMany(limit, 'member-1', LABOS_AGENT_CHAT_DAILY_LIMIT);

    const error = await limit.take('member-1').catch((e) => e);

    expect(error).toBeInstanceOf(LabosAgentRateLimitException);
    expect(error.getStatus()).toBe(429);
    // 21:30 UTC: 2.5 hours to the next 00:00 UTC.
    expect(error.retryAfterSeconds).toBe(2.5 * 60 * 60);
    expect(error.getResponse()).toEqual({
      statusCode: 429,
      code: 'RATE_LIMITED',
      message: "You've reached today's limit of 50 messages to the agent. It resets at 00:00 UTC.",
      limit: 50,
      resetAt: '2026-12-02T00:00:00.000Z',
    });
    // Every later message of the day is stopped too.
    await expect(limit.take('member-1')).rejects.toBeInstanceOf(LabosAgentRateLimitException);
  });

  it('T2: a new UTC day starts a new count', async () => {
    const { limit } = fakeRedis();
    await takeMany(limit, 'member-1', LABOS_AGENT_CHAT_DAILY_LIMIT);
    await expect(limit.take('member-1')).rejects.toBeInstanceOf(LabosAgentRateLimitException);

    now.mockReturnValue(Date.parse('2026-12-01T23:59:59.500Z'));
    const lastSecond = await limit.take('member-1').catch((e) => e);
    expect(lastSecond.retryAfterSeconds).toBe(1);

    now.mockReturnValue(Date.parse('2026-12-02T00:00:00.000Z'));
    await expect(takeMany(limit, 'member-1', LABOS_AGENT_CHAT_DAILY_LIMIT)).resolves.toBeUndefined();
    await expect(limit.take('member-1')).rejects.toBeInstanceOf(LabosAgentRateLimitException);
  });

  it('T3: two members count separately', async () => {
    const { limit } = fakeRedis();
    await takeMany(limit, 'member-1', LABOS_AGENT_CHAT_DAILY_LIMIT);
    await expect(limit.take('member-1')).rejects.toBeInstanceOf(LabosAgentRateLimitException);
    await expect(takeMany(limit, 'member-2', LABOS_AGENT_CHAT_DAILY_LIMIT)).resolves.toBeUndefined();
    await expect(limit.take('member-2')).rejects.toBeInstanceOf(LabosAgentRateLimitException);
  });

  it('counts with an atomic INCR on a per-member, per-day key with the env prefix, and a TTL past the reset', async () => {
    const { client, limit } = fakeRedis();
    await limit.take('member-1');

    expect(chatCountKey('member-1', '2026-12-01')).toBe('dev:labos-agent:chat-count:["member-1","2026-12-01"]');
    expect(client.incr).toHaveBeenCalledWith(chatCountKey('member-1', '2026-12-01'), expect.any(Function));
    // 2.5 hours to the reset, plus one hour.
    expect(client.expire).toHaveBeenCalledWith(
      chatCountKey('member-1', '2026-12-01'),
      3.5 * 60 * 60,
      expect.any(Function)
    );
  });

  it('T5: a Redis error lets the message through and logs a warning (fail open)', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { client, limit } = fakeRedis();
    client.incr.mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(limit.take('member-1')).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));
  });

  it('T5: a Redis that does not answer lets the message through after one second', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { client, limit } = fakeRedis();
    client.incr.mockImplementation(() => new Promise(() => undefined));
    jest.useFakeTimers('legacy');
    try {
      const taken = limit.take('member-1');
      jest.advanceTimersByTime(1_000);
      await expect(taken).resolves.toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('timeout'));
  });

  it('falls back to get and set when the store has no raw Redis client', async () => {
    const values = new Map<string, unknown>();
    const cache = {
      get: jest.fn(async (key: string) => values.get(key)),
      set: jest.fn(async (key: string, value: unknown) => void values.set(key, value)),
    };
    const limit = new LabosAgentChatLimit(cache as any);
    await takeMany(limit, 'member-1', LABOS_AGENT_CHAT_DAILY_LIMIT);
    await expect(limit.take('member-1')).rejects.toBeInstanceOf(LabosAgentRateLimitException);
    expect(cache.set).toHaveBeenCalledWith(chatCountKey('member-1', '2026-12-01'), 1, { ttl: 3.5 * 60 * 60 });
  });

  it('nextUtcMidnight crosses month and year ends', () => {
    expect(nextUtcMidnight(new Date('2026-12-31T23:00:00.000Z')).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(nextUtcMidnight(new Date('2026-02-28T00:00:00.000Z')).toISOString()).toBe('2026-03-01T00:00:00.000Z');
  });
});
