import { of, lastValueFrom } from 'rxjs';
import { LAST_SEEN_CACHE_MAX_ENTRIES } from './activation-emails.constants';
import { LastSeenInterceptor } from './last-seen.interceptor';
import { ProfileActivityService } from './profile-activity.service';

const HOUR = 60 * 60 * 1000;

/** The SQL of an `$executeRaw` tagged-template call, with `$n` for each value, and the values. */
function sqlOf(call: unknown[]): { sql: string; values: unknown[] } {
  const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
  return { sql: strings.reduce((acc, part, i) => acc + (i ? `$${i}` : '') + part, '').replace(/\s+/g, ' '), values };
}

function setup() {
  const prisma = { $executeRaw: jest.fn().mockResolvedValue(1) };
  const activity = new ProfileActivityService(prisma as never);
  return { prisma, activity };
}

describe('ProfileActivityService.seen: MemberActivity.lastSeenAt (LAB-3506)', () => {
  it('writes lastSeenAt for the member with this email, skipping one seen within the hour', async () => {
    const { prisma, activity } = setup();
    await activity.seen(' Ada@Example.com ');
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const { sql, values } = sqlOf(prisma.$executeRaw.mock.calls[0]);
    expect(sql).toContain('INSERT INTO "MemberActivity" ("memberUid", "lastSeenAt")');
    expect(sql).toContain('SELECT uid, now() FROM "Member" WHERE email = $1 AND "deletedAt" IS NULL');
    expect(sql).toContain('ON CONFLICT ("memberUid") DO UPDATE SET "lastSeenAt" = now()');
    expect(sql).toContain(
      `WHERE "MemberActivity"."lastSeenAt" IS NULL OR "MemberActivity"."lastSeenAt" < now() - interval '1 hour'`
    );
    expect(sql).not.toMatch(/UPDATE "Member"/);
    expect(values).toEqual(['ada@example.com']);
  });

  it('throttled: no database write for a second request within the hour', async () => {
    const { prisma, activity } = setup();
    const t0 = Date.now();
    await activity.seen('ada@example.com', t0);
    await activity.seen('ADA@example.com', t0 + 10 * 60 * 1000);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    await activity.seen('ada@example.com', t0 + HOUR + 1);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('throttles each member on their own', async () => {
    const { prisma, activity } = setup();
    await activity.seen('ada@example.com');
    await activity.seen('bob@example.com');
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('never throws, and tries again on the next request after a failed write', async () => {
    const { prisma, activity } = setup();
    prisma.$executeRaw.mockRejectedValueOnce(new Error('db down'));
    await expect(activity.seen('ada@example.com')).resolves.toBeUndefined();
    await activity.seen('ada@example.com');
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('keeps the throttle map capped, dropping the oldest member first', async () => {
    const { prisma, activity } = setup();
    const t0 = Date.now();
    for (let i = 0; i <= LAST_SEEN_CACHE_MAX_ENTRIES; i++) await activity.seen(`m${i}@example.com`, t0);
    const writes = prisma.$executeRaw.mock.calls.length;
    await activity.seen('m0@example.com', t0 + 1);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(writes + 1);
    await activity.seen(`m${LAST_SEEN_CACHE_MAX_ENTRIES}@example.com`, t0 + 1);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(writes + 1);
  });
});

describe('ProfileActivityService profile stamps (LAB-3506)', () => {
  it('stamps MemberActivity.profileUpdatedAt only where the editor is the member (self, not an admin on another)', async () => {
    const { prisma, activity } = setup();
    await activity.memberEdited('m1', 'Ada@example.com');
    const { sql, values } = sqlOf(prisma.$executeRaw.mock.calls[0]);
    expect(sql).toContain(
      'INSERT INTO "MemberActivity" ("memberUid", "profileUpdatedAt") SELECT uid, now() FROM "Member"'
    );
    expect(sql).toContain('WHERE uid = $1 AND lower(email) = lower($2) AND "deletedAt" IS NULL');
    expect(sql).toContain('ON CONFLICT ("memberUid") DO UPDATE SET "profileUpdatedAt" = now()');
    expect(sql).not.toMatch(/UPDATE "Member"/);
    expect(values).toEqual(['m1', 'Ada@example.com']);
    expect(sql).not.toContain('updatedAt" =');
  });

  it('does nothing without a member or an editor', async () => {
    const { prisma, activity } = setup();
    await activity.memberEdited(undefined, 'ada@example.com');
    await activity.memberEdited('m1', undefined);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('stamps TeamActivity.profileUpdatedAt only where the editor is a member of the team (not an admin off the team)', async () => {
    const { prisma, activity } = setup();
    await activity.teamEdited('t1', 'Ada@example.com');
    const { sql, values } = sqlOf(prisma.$executeRaw.mock.calls[0]);
    expect(sql).toContain(
      'INSERT INTO "TeamActivity" ("teamUid", "profileUpdatedAt") SELECT t.uid, now() FROM "Team" t'
    );
    expect(sql).toContain(
      'WHERE t.uid = $1 AND EXISTS ( SELECT 1 FROM "TeamMemberRole" r JOIN "Member" m ON m.uid = r."memberUid" ' +
        'WHERE r."teamUid" = t.uid AND lower(m.email) = lower($2) AND m."deletedAt" IS NULL )'
    );
    expect(sql).toContain('ON CONFLICT ("teamUid") DO UPDATE SET "profileUpdatedAt" = now()');
    expect(values).toEqual(['t1', 'Ada@example.com']);
  });

  it('does nothing without a team or an editor', async () => {
    const { prisma, activity } = setup();
    await activity.teamEdited(null, 'ada@example.com');
    await activity.teamEdited('t1', undefined);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('never fails the edit when the stamp fails', async () => {
    const { prisma, activity } = setup();
    prisma.$executeRaw.mockRejectedValue(new Error('db down'));
    await expect(activity.memberEdited('m1', 'ada@example.com')).resolves.toBeUndefined();
    await expect(activity.teamEdited('t1', 'ada@example.com')).resolves.toBeUndefined();
  });
});

describe('LastSeenInterceptor (LAB-3506)', () => {
  function run(request: Record<string, unknown>, seen = jest.fn().mockResolvedValue(undefined)) {
    const interceptor = new LastSeenInterceptor({ seen } as never);
    const context = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => request }),
    };
    const handle = jest.fn(() => of('response'));
    const result = interceptor.intercept(context as never, { handle });
    return { seen, handle, result };
  }

  it('marks the signed-in member of a guarded request as seen and passes the response through', async () => {
    const { seen, handle, result } = run({ userEmail: 'ada@example.com', path: '/v1/members/m1' });
    expect(seen).toHaveBeenCalledWith('ada@example.com');
    expect(handle).toHaveBeenCalledTimes(1);
    await expect(lastValueFrom(result)).resolves.toBe('response');
  });

  it('does nothing for a request no member token guard validated', () => {
    const { seen, handle } = run({ path: '/v1/members/m1' });
    expect(seen).not.toHaveBeenCalled();
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it.each([
    '/mcp',
    '/mcp/sse',
    '/v1/mcp/authorizations',
    '/v1/service/job-match/run',
    '/v1/integrations/jobs',
    '/V1/Service/x',
  ])('skips %s', (path) => {
    const { seen } = run({ userEmail: 'ada@example.com', path });
    expect(seen).not.toHaveBeenCalled();
  });

  it('does not skip a path that only starts with the same letters', () => {
    const { seen } = run({ userEmail: 'ada@example.com', path: '/v1/services-overview' });
    expect(seen).toHaveBeenCalled();
  });

  it('reads the path from originalUrl without the query when path is missing', () => {
    const { seen } = run({ userEmail: 'ada@example.com', originalUrl: '/mcp?x=1' });
    expect(seen).not.toHaveBeenCalled();
  });

  it('does not wait for the write and never fails the request when it rejects', async () => {
    let resolveWrite!: () => void;
    const seen = jest.fn(() => new Promise<void>((resolve) => (resolveWrite = resolve)));
    const { result } = run({ userEmail: 'ada@example.com', path: '/v1/members/m1' }, seen);
    await expect(lastValueFrom(result)).resolves.toBe('response');
    resolveWrite();

    const failing = jest.fn().mockRejectedValue(new Error('db down'));
    const { result: second } = run({ userEmail: 'ada@example.com', path: '/v1/members/m1' }, failing);
    await expect(lastValueFrom(second)).resolves.toBe('response');
  });

  it('ignores non-HTTP contexts', () => {
    const seen = jest.fn();
    const interceptor = new LastSeenInterceptor({ seen } as never);
    const handle = jest.fn(() => of(null));
    interceptor.intercept({ getType: () => 'rpc' } as never, { handle });
    expect(seen).not.toHaveBeenCalled();
    expect(handle).toHaveBeenCalled();
  });
});
