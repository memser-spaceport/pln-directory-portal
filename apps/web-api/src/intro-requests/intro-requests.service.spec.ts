jest.mock('axios', () => ({
  __esModule: true,
  default: { post: jest.fn(), isAxiosError: () => false },
}));
jest.mock('../members/members.service', () => ({ MembersService: class MembersService {} }));

import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { MembersService } from '../members/members.service';
import { PrismaService } from '../shared/prisma.service';
import { IntroRequestsService } from './intro-requests.service';
import { IntroRequestTelegram, IntroRequestTelegramError } from './intro-request-telegram';
import { INTRO_REQUEST_TELEGRAM_MAX_LENGTH } from './intro-request-message';

type StoredRequest = {
  uid: string;
  requesterUid: string;
  type: 'MEMBER' | 'TEAM';
  targetUid: string;
  text: string;
  telegramMessageId: string | null;
  telegramClaimedAt: Date | null;
  telegramAttempts: number;
  telegramRetryAt: Date | null;
  telegramFailedAt: Date | null;
  createdAt: Date;
};

type Person = {
  uid: string;
  name: string;
  teamMemberRoles: { mainTeam: boolean; team: { name: string } }[];
  policyAssignmentsV2: { uid: string }[];
};

const UNSENT = {
  telegramMessageId: null,
  telegramClaimedAt: null,
  telegramAttempts: 0,
  telegramRetryAt: null,
  telegramFailedAt: null,
};

describe('IntroRequestsService', () => {
  const rows: StoredRequest[] = [];
  const people = new Map<string, Person>();
  const emailToUid = new Map<string, string>();
  const targets = new Map<string, { name: string }>();
  const teams = new Map<string, { uid?: string; name: string; status?: 'ACTIVE' | 'INACTIVE' }>();
  const admins = new Set<string>();
  const findMemberByEmail = jest.fn(async (email: string) => ({ isDirectoryAdmin: admins.has(email) }));
  const send = jest.fn();
  let service: IntroRequestsService;
  let errorLog: jest.SpyInstance;

  const prisma = {
    member: {
      findFirst: jest.fn(async ({ where }: { where: { email?: string; uid?: string } }) => {
        if (where.email) {
          const uid = emailToUid.get(where.email);
          return uid ? people.get(uid) ?? null : null;
        }
        if (where.uid) {
          return people.get(where.uid) ?? targets.get(where.uid) ?? null;
        }
        return null;
      }),
      findUnique: jest.fn(async ({ where }: { where: { uid: string } }) => people.get(where.uid) ?? null),
    },
    team: {
      findUnique: jest.fn(async ({ where }: { where: { uid: string } }) => teams.get(where.uid) ?? null),
    },
    introRequest: {
      create: jest.fn(async ({ data }) => {
        const row: StoredRequest = {
          uid: `req-${rows.length + 1}`,
          requesterUid: data.requesterUid,
          type: data.type,
          targetUid: data.targetUid,
          text: data.text,
          ...UNSENT,
          createdAt: new Date(),
        };
        rows.push(row);
        return { ...row };
      }),
      updateMany: jest.fn(async ({ where, data }) => {
        const matched = rows.filter((row) => matchesWhere(row, where));
        for (const row of matched) {
          applyData(row, data);
        }
        return { count: matched.length };
      }),
      update: jest.fn(async ({ where, data }) => {
        const row = rows.find((item) => item.uid === where.uid);
        if (!row) {
          throw new Error(`Intro request ${where.uid} was not found`);
        }
        applyData(row, data);
        return { ...row };
      }),
      findUnique: jest.fn(async ({ where }: { where: { uid: string } }) => {
        const row = rows.find((item) => item.uid === where.uid);
        return row ? { ...row } : null;
      }),
      findMany: jest.fn(async ({ where, take }: { where: Record<string, unknown>; take: number }) => {
        return rows
          .filter((row) => matchesWhere(row, where))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .slice(0, take)
          .map((row) => ({ uid: row.uid }));
      }),
    },
  };

  beforeEach(() => {
    rows.length = 0;
    people.clear();
    emailToUid.clear();
    targets.clear();
    teams.clear();
    admins.clear();
    findMemberByEmail.mockClear();
    prisma.introRequest.create.mockClear();
    send.mockReset();
    send.mockResolvedValue('42');
    process.env.WEB_UI_BASE_URL = 'https://directory.example';
    process.env.TELEGRAM_ASKS_BOT_TOKEN = 'asks-bot-token';
    process.env.TELEGRAM_ASKS_CHAT_ID = '-1001';
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    addPerson('ada@example.com', {
      uid: 'm-ada',
      name: 'Ada Lovelace',
      teamMemberRoles: [
        { mainTeam: false, team: { name: 'Protocol Labs' } },
        { mainTeam: true, team: { name: 'Filecoin' } },
      ],
      policyAssignmentsV2: [],
    });
    targets.set('m-grace', { name: 'Grace Hopper' });
    teams.set('t-acme', { uid: 't-acme', name: 'Acme', status: 'ACTIVE' });
    service = new IntroRequestsService(
      prisma as unknown as PrismaService,
      { send } as unknown as IntroRequestTelegram,
      { findMemberByEmail } as unknown as MembersService
    );
  });

  afterEach(() => {
    errorLog.mockRestore();
  });

  it('stores a portfolio member request and posts it once', async () => {
    const result = await service.create('Ada@Example.com', {
      type: 'MEMBER',
      targetId: 'm-grace',
      text: 'Please <introduce> us',
    });

    expect(result).toEqual({ uid: 'req-1' });
    expect(rows[0]).toEqual(
      expect.objectContaining({
        requesterUid: 'm-ada',
        type: 'MEMBER',
        targetUid: 'm-grace',
        text: 'Please <introduce> us',
        telegramMessageId: '42',
        telegramClaimedAt: null,
      })
    );
    expect(rows[0].createdAt).toBeInstanceOf(Date);
    expect(send).toHaveBeenCalledTimes(1);
    const text = send.mock.calls[0][0] as string;
    expect(text).toContain('<a href="https://directory.example/members/m-ada">Ada Lovelace</a>');
    expect(text).toContain('Team: Filecoin, Protocol Labs');
    expect(text).toContain('Type: intro to member');
    expect(text).toContain('<a href="https://directory.example/members/m-grace">Grace Hopper</a>');
    expect(text).toContain('Text: Please &lt;introduce&gt; us');
    expect(prisma.member.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { email: 'ada@example.com', deletedAt: null },
        select: expect.objectContaining({
          teamMemberRoles: expect.objectContaining({
            where: expect.objectContaining({
              team: { communityAffiliations: { some: { title: 'PL Portfolio' } } },
            }),
          }),
          policyAssignmentsV2: { where: { policy: { code: 'pl_infra_team_pl_internal' } }, select: { uid: true } },
        }),
      })
    );
  });

  it('stores a request from a PL Infra member who is not on a portfolio team', async () => {
    addPerson('niki@example.com', {
      uid: 'm-niki',
      name: 'Niki',
      teamMemberRoles: [],
      policyAssignmentsV2: [{ uid: 'pa-1' }],
    });

    await service.create('niki@example.com', { type: 'TEAM', targetId: 't-acme', text: 'Intro to the team' });

    expect(rows[0]).toEqual(expect.objectContaining({ requesterUid: 'm-niki', type: 'TEAM', targetUid: 't-acme' }));
    const text = send.mock.calls[0][0] as string;
    expect(text).toContain('Team: PL Infra');
    expect(text).toContain('Type: intro to team');
    expect(text).toContain('<a href="https://directory.example/teams/t-acme">Acme</a>');
  });

  it('returns 403 for a member who is not eligible and stores nothing', async () => {
    addPerson('sam@example.com', {
      uid: 'm-sam',
      name: 'Sam',
      teamMemberRoles: [],
      policyAssignmentsV2: [],
    });

    await expect(
      service.create('sam@example.com', { type: 'MEMBER', targetId: 'm-grace', text: 'Hello' })
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.create('missing@example.com', { type: 'MEMBER', targetId: 'm-grace', text: 'Hello' })
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(rows).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('returns 404 when the target does not exist and stores nothing', async () => {
    await expect(
      service.create('ada@example.com', { type: 'MEMBER', targetId: 'missing', text: 'Hello' })
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(rows).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });

  describe('a deleted (INACTIVE) team target (LAB-3323)', () => {
    beforeEach(() => {
      teams.set('t-gone', { uid: 't-gone', name: 'Gone Team', status: 'INACTIVE' });
    });

    it('R1: returns 404 "Team not found" to a non-admin', async () => {
      const result = service.create('ada@example.com', { type: 'TEAM', targetId: 't-gone', text: 'Hello' });

      await expect(result).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.create('ada@example.com', { type: 'TEAM', targetId: 't-gone', text: 'Hello' })
      ).rejects.toThrow(/^Team not found$/);
    });

    it('R2: stores no IntroRequest row and posts nothing to Telegram', async () => {
      await expect(
        service.create('ada@example.com', { type: 'TEAM', targetId: 't-gone', text: 'Hello' })
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(prisma.introRequest.create).not.toHaveBeenCalled();
      expect(rows).toHaveLength(0);
      expect(send).not.toHaveBeenCalled();
    });

    it('R3: uses the GET /v1/teams/:uid rule, so a directory admin can still send', async () => {
      admins.add('ada@example.com');

      const result = await service.create('ada@example.com', { type: 'TEAM', targetId: 't-gone', text: 'Hello' });

      expect(result).toEqual({ uid: 'req-1' });
      expect(findMemberByEmail).toHaveBeenCalledWith('ada@example.com');
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0] as string).toContain(
        '<a href="https://directory.example/teams/t-gone">Gone Team</a>'
      );
    });

    it('R3: returns 404 for an unknown team uid, as before', async () => {
      await expect(
        service.create('ada@example.com', { type: 'TEAM', targetId: 't-missing', text: 'Hello' })
      ).rejects.toThrow(/^Team not found$/);
      expect(rows).toHaveLength(0);
    });

    it('R4: an active team target works as today and skips the admin check', async () => {
      const result = await service.create('ada@example.com', { type: 'TEAM', targetId: 't-acme', text: 'Hello' });

      expect(result).toEqual({ uid: 'req-1' });
      expect(rows[0]).toEqual(expect.objectContaining({ type: 'TEAM', targetUid: 't-acme', telegramMessageId: '42' }));
      expect(findMemberByEmail).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('R5: a stored request still shows the team name after the team becomes INACTIVE', async () => {
      send.mockRejectedValueOnce(new Error('Telegram is down'));
      await service.create('ada@example.com', { type: 'TEAM', targetId: 't-acme', text: 'Hello' });
      expect(rows[0].telegramMessageId).toBeNull();

      teams.set('t-acme', { uid: 't-acme', name: 'Acme', status: 'INACTIVE' });
      makeDue();
      await service.retryPending();

      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[1][0] as string).toContain('<a href="https://directory.example/teams/t-acme">Acme</a>');
      expect(rows[0].telegramMessageId).toBe('42');
    });
  });

  it('keeps a failed post, retries it once, and does not post it again', async () => {
    send.mockRejectedValueOnce(new Error('network down')).mockResolvedValue('77');

    await expect(
      service.create('ada@example.com', { type: 'MEMBER', targetId: 'm-grace', text: 'Please introduce us' })
    ).resolves.toEqual({ uid: 'req-1' });

    expect(rows[0].telegramMessageId).toBeNull();
    expect(rows[0].telegramClaimedAt).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);

    makeDue();
    await service.retryPending();

    expect(send).toHaveBeenCalledTimes(2);
    expect(rows[0].telegramMessageId).toBe('77');

    await service.retryPending();

    expect(send).toHaveBeenCalledTimes(2);
  });

  it('does not post twice when two retries run together', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    send.mockImplementation(() => {
      calls += 1;
      return gate.then(() => '55');
    });
    rows.push({
      uid: 'req-seed',
      requesterUid: 'm-ada',
      type: 'MEMBER',
      targetUid: 'm-grace',
      text: 'Please introduce us',
      ...UNSENT,
      createdAt: new Date(),
    });

    const both = Promise.all([service.retryPending(), service.retryPending()]);
    await waitFor(() => calls === 1);
    for (let i = 0; i < 10; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(calls).toBe(1);

    release();
    await both;

    expect(calls).toBe(1);
    expect(rows[0].telegramMessageId).toBe('55');

    await service.retryPending();
    expect(calls).toBe(1);
  });

  it('LAB-3737: posts a long text as one shortened message with the requester, team and target links', async () => {
    await service.create('ada@example.com', { type: 'MEMBER', targetId: 'm-grace', text: '<&>'.repeat(1333) });

    expect(send).toHaveBeenCalledTimes(1);
    const text = send.mock.calls[0][0] as string;
    expect(text.length).toBeLessThanOrEqual(INTRO_REQUEST_TELEGRAM_MAX_LENGTH);
    expect(text).toContain('Requester: <a href="https://directory.example/members/m-ada">Ada Lovelace</a>');
    expect(text).toContain('Team: Filecoin, Protocol Labs');
    expect(text).toContain('Target: <a href="https://directory.example/members/m-grace">Grace Hopper</a>');
    expect(text.endsWith('… (shortened)')).toBe(true);
    expect(rows[0].telegramMessageId).toBe('42');
  });

  it('does not log the bot token when the post fails', async () => {
    send.mockRejectedValue(new Error('network down asks-bot-token'));

    await service.create('ada@example.com', { type: 'MEMBER', targetId: 'm-grace', text: 'Hello' });

    expect(errorLog).toHaveBeenCalled();
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('asks-bot-token');
    expect(JSON.stringify(errorLog.mock.calls)).toContain('[redacted]');
  });

  describe('LAB-3737 capped retries', () => {
    const MIN = 60 * 1000;
    const old = Date.now() - 24 * 60 * MIN;
    const base = { requesterUid: 'm-ada', type: 'MEMBER' as const, targetUid: 'm-grace', text: 'Hi', ...UNSENT };
    const seed = (uid: string, createdAt: Date, extra: Partial<StoredRequest> = {}) =>
      rows.push({ ...base, uid, createdAt, ...extra });
    const fail = (status?: number, retryAfterSeconds?: number, notConfigured?: boolean) =>
      send.mockRejectedValue(new IntroRequestTelegramError('failed', { status, retryAfterSeconds, notConfigured }));
    const createOne = () => service.create('ada@example.com', { type: 'MEMBER', targetId: 'm-grace', text: 'Hello' });
    const retryDue = async () => {
      makeDue();
      await service.retryPending();
    };

    it('ends a request as failed on a 400 and does not retry it', async () => {
      fail(400);
      await createOne();
      await retryDue();

      expect(rows[0]).toMatchObject({ telegramAttempts: 1, telegramClaimedAt: null, telegramRetryAt: null });
      expect(rows[0].telegramFailedAt).toBeInstanceOf(Date);
      expect(send).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(errorLog.mock.calls)).toContain('no retry after attempt 1');
    });

    it('waits 1, 5, 30 minutes and 2 hours, then fails after attempt 5', async () => {
      fail(502);
      await createOne();
      const waits: number[] = [];
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        expect(rows[0]).toMatchObject({ telegramAttempts: attempt, telegramFailedAt: null });
        waits.push(Math.round(((rows[0].telegramRetryAt as Date).getTime() - Date.now()) / MIN));
        await service.retryPending(); // not due yet
        expect(send).toHaveBeenCalledTimes(attempt);
        await retryDue();
      }
      await retryDue();

      expect(waits).toEqual([1, 5, 30, 120]);
      expect(send).toHaveBeenCalledTimes(5);
      expect(rows[0].telegramAttempts).toBe(5);
      expect(rows[0].telegramFailedAt).toBeInstanceOf(Date);
    });

    it('waits retry_after on a 429 and does not count it', async () => {
      fail(429, 7);
      await createOne();
      const wait = (rows[0].telegramRetryAt as Date).getTime() - Date.now();
      for (let i = 0; i < 6; i += 1) await retryDue();

      expect(wait).toBeGreaterThan(5000);
      expect(wait).toBeLessThanOrEqual(7000);
      expect(send).toHaveBeenCalledTimes(7);
      expect(rows[0]).toMatchObject({ telegramAttempts: 0, telegramFailedAt: null });
      send.mockResolvedValue('88');
      await retryDue();
      expect(rows[0]).toMatchObject({ telegramMessageId: '88', telegramRetryAt: null });
    });

    it('does not count an attempt when the asks bot is not configured', async () => {
      fail(undefined, undefined, true);
      await createOne();

      expect(rows[0]).toMatchObject({ telegramAttempts: 0, telegramFailedAt: null });
      expect(rows[0].telegramRetryAt).toBeInstanceOf(Date);
    });

    it('takes the oldest due rows first; failed, waiting or claimed rows do not block newer ones', async () => {
      for (let i = 0; i < 25; i += 1) {
        seed(`failed-${i}`, new Date(old + i), { telegramFailedAt: new Date(old), telegramAttempts: 1 });
        seed(`waiting-${i}`, new Date(old + i), { telegramRetryAt: new Date(Date.now() + 60 * MIN) });
        seed(`claimed-${i}`, new Date(old + i), { telegramClaimedAt: new Date(), telegramAttempts: 1 });
      }
      seed('due-newer', new Date());
      seed('due-older', new Date(old - 1));
      await service.retryPending();

      expect(send).toHaveBeenCalledTimes(2);
      expect(rows.filter((row) => row.telegramMessageId).map((row) => row.uid)).toEqual(['due-newer', 'due-older']);
      const order = prisma.introRequest.findUnique.mock.calls.map(([args]) => args.where.uid);
      expect(order.indexOf('due-older')).toBeLessThan(order.indexOf('due-newer'));
    });

    it('lets a newer request through after a full batch of old requests fails', async () => {
      for (let i = 0; i < 20; i += 1) seed(`old-${i}`, new Date(old + i));
      seed('newer', new Date());
      fail(502);
      await service.retryPending();
      expect(send).toHaveBeenCalledTimes(20);

      send.mockReset().mockResolvedValue('99');
      await service.retryPending();
      expect(send).toHaveBeenCalledTimes(1);
      expect(rows.find((row) => row.uid === 'newer')?.telegramMessageId).toBe('99');
    });

    it('reads the attempt count from the row, so a restart keeps it', async () => {
      seed('req-restart', new Date(), { telegramAttempts: 4 });
      fail(502);
      await service.retryPending();

      expect(rows[0].telegramAttempts).toBe(5);
      expect(rows[0].telegramFailedAt).toBeInstanceOf(Date);
    });

    it('fails a cut-off last attempt and retries a cut-off earlier attempt', async () => {
      const stale = new Date(Date.now() - 11 * MIN);
      seed('last-cut', new Date(old), { telegramAttempts: 5, telegramClaimedAt: stale });
      seed('second-cut', new Date(old + 1), { telegramAttempts: 2, telegramClaimedAt: stale });
      await service.retryPending();

      expect(rows[0]).toMatchObject({ telegramClaimedAt: null, telegramMessageId: null, telegramAttempts: 5 });
      expect(rows[0].telegramFailedAt).toBeInstanceOf(Date);
      expect(rows[1]).toMatchObject({ telegramMessageId: '42', telegramAttempts: 3 });
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('does not send when another worker took the claim during a slow read', async () => {
      seed('req-slow', new Date());
      const takeover = new Date(Date.now() + 5);
      prisma.introRequest.findUnique.mockImplementationOnce(async () => {
        rows[0].telegramClaimedAt = takeover;
        return { ...rows[0] };
      });
      await service.retryPending();

      expect(send).not.toHaveBeenCalled();
      expect(rows[0]).toMatchObject({ telegramClaimedAt: takeover, telegramAttempts: 1, telegramRetryAt: null });
    });

    it('does not change the row after another worker takes over the claim during the send', async () => {
      seed('req-fence', new Date());
      const takeover = new Date(Date.now() + 5);
      send.mockImplementation(async () => {
        rows[0].telegramClaimedAt = takeover;
        throw new IntroRequestTelegramError('failed', { status: 502 });
      });
      await service.retryPending();

      expect(rows[0]).toMatchObject({ telegramClaimedAt: takeover, telegramAttempts: 1, telegramRetryAt: null });
    });
  });

  function makeDue() {
    for (const row of rows) {
      if (row.telegramRetryAt) row.telegramRetryAt = new Date(Date.now() - 1);
    }
  }

  function addPerson(email: string, person: Person) {
    people.set(person.uid, person);
    emailToUid.set(email, person.uid);
  }
});

type Where = Record<string, unknown>;

/** A small Prisma `where` for the fake: AND, OR, equality, null, and lt / lte / gte. */
function matchesWhere(row: StoredRequest, where: Where): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === 'AND') return (condition as Where[]).every((clause) => matchesWhere(row, clause));
    if (key === 'OR') return (condition as Where[]).some((clause) => matchesWhere(row, clause));
    const value = (row as unknown as Record<string, unknown>)[key];
    if (condition === null) return value == null;
    if (condition instanceof Date) return value instanceof Date && value.getTime() === condition.getTime();
    if (typeof condition !== 'object') return value === condition;
    const { lt, lte, gte } = condition as Record<string, number | Date | undefined>;
    const n = Number(value);
    return (
      value != null &&
      (lt === undefined || n < Number(lt)) &&
      (lte === undefined || n <= Number(lte)) &&
      (gte === undefined || n >= Number(gte))
    );
  });
}

function applyData(row: StoredRequest, data: Record<string, unknown>): void {
  const target = row as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(data)) {
    const op = value as { increment?: number; decrement?: number } | null;
    const isOp = !!op && typeof op === 'object' && !(op instanceof Date);
    target[key] = isOp ? Number(target[key]) + (op.increment ?? 0) - (op.decrement ?? 0) : value;
  }
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('timed out');
}

describe('IntroRequestsService C3 route gate (LAB-3457)', () => {
  const input = { type: 'TEAM' as const, targetId: 'team-1', text: 'Hello, please introduce me.' };

  it('the route sends through the registered gate; `create` (the agent C5 path) never does', async () => {
    const service = new IntroRequestsService({} as any, {} as any, {} as any);
    const create = jest.spyOn(service, 'create').mockResolvedValue({ uid: 'ir_1' });

    await expect(service.createFromRoute('ada@example.com', input)).resolves.toEqual({ uid: 'ir_1' });
    expect(create).toHaveBeenCalledTimes(1);

    const gate = jest.fn(async (_email: string, _input: unknown, send: () => Promise<{ uid: string }>) => send());
    service.useRouteGate(gate);
    await service.createFromRoute('ada@example.com', input);
    expect(gate).toHaveBeenCalledWith('ada@example.com', input, expect.any(Function));
    expect(create).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenLastCalledWith('ada@example.com', input);

    gate.mockRejectedValueOnce(new Error('refused'));
    await expect(service.createFromRoute('ada@example.com', input)).rejects.toThrow('refused');
    expect(create).toHaveBeenCalledTimes(2);

    // No session: plain C3 (it answers 401 itself).
    await service.createFromRoute(undefined, input);
    expect(gate).toHaveBeenCalledTimes(2);
  });

  it('the controller uses the route', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { IntroRequestsController } = require('./intro-requests.controller');
    const service = { createFromRoute: jest.fn().mockResolvedValue({ uid: 'ir_1' }), create: jest.fn() };
    const controller = new IntroRequestsController(service);
    await controller.create({ userEmail: 'ada@example.com' }, input);
    expect(service.createFromRoute).toHaveBeenCalledWith('ada@example.com', input);
    expect(service.create).not.toHaveBeenCalled();
  });
});
