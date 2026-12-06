import { Prisma } from '@prisma/client';
import {
  keepMembers,
  lastSeenDays,
  lastSeenPlan,
  lastSeenQuery,
  mergeLastSeen,
  upsertLastSeenBatch,
} from './backfill-member-last-seen.util';

const unix = (iso: string) => Date.parse(iso) / 1000;

describe('lastSeenDays', () => {
  it('lists the last 90 UTC days, oldest first, ending today in UTC', () => {
    const days = lastSeenDays(new Date('2026-12-04T15:30:00.000Z'));
    expect(days).toHaveLength(90);
    expect(days[0]).toBe('2026-09-06');
    expect(days[89]).toBe('2026-12-04');
  });
});

describe('lastSeenQuery', () => {
  it('reads one UTC day of production-site events and skips MCP events', () => {
    const query = lastSeenQuery('2026-11-20').replace(/\s+/g, ' ');
    expect(query).toContain("timestamp >= toDateTime('2026-11-20 00:00:00', 'UTC')");
    expect(query).toContain("timestamp < toDateTime('2026-11-20 00:00:00', 'UTC') + INTERVAL 1 DAY");
    expect(query).toContain("NOT startsWith(event, 'mcp-')");
    expect(query).toContain("properties.$host IN ('os.pl.xyz', 'www.plnetwork.io', 'directory.plnetwork.io', 'plnetwork.io')");
    expect(query).toContain('GROUP BY member_uid');
    expect(query).toContain('LIMIT 50000');
  });

  it('refuses a day that is not YYYY-MM-DD', () => {
    expect(() => lastSeenQuery("2026-11-20' OR 1=1 --")).toThrow('Invalid day');
  });
});

describe('mergeLastSeen', () => {
  it('keeps the later time for a member and drops a bad row', () => {
    const into = new Map();
    const first = mergeLastSeen(into, [
      ['m1', 4, unix('2026-11-20T10:00:00Z')],
      ['m2', 1, unix('2026-11-20T09:00:00Z')],
      ['', 3, unix('2026-11-20T12:00:00Z')],
    ]);
    const second = mergeLastSeen(into, [
      ['m1', 2, unix('2026-11-21T08:00:00Z')],
      ['m2', 1, unix('2026-11-19T08:00:00Z')],
    ]);
    expect(first).toEqual({ members: 2, events: 5 });
    expect(second).toEqual({ members: 2, events: 3 });
    expect(into.get('m1')?.lastSeenAt.toISOString()).toBe('2026-11-21T08:00:00.000Z');
    expect(into.get('m2')?.lastSeenAt.toISOString()).toBe('2026-11-20T09:00:00.000Z');
  });
});

describe('keepMembers', () => {
  it('keeps known members and sorts them by uid', () => {
    const row = (memberUid: string): { memberUid: string; lastSeenAt: Date } => ({
      memberUid,
      lastSeenAt: new Date('2026-11-20T10:00:00.000Z'),
    });
    expect(keepMembers([row('m2'), row('anon'), row('m1')], new Set(['m1', 'm2']))).toEqual([row('m1'), row('m2')]);
  });
});

describe('lastSeenPlan', () => {
  const at = (iso: string) => new Date(iso);

  it('sets a missing or older stamp and keeps an equal or later one', () => {
    const rows = [
      { memberUid: 'new', lastSeenAt: at('2026-12-01T00:00:00Z') },
      { memberUid: 'older', lastSeenAt: at('2026-12-02T00:00:00Z') },
      { memberUid: 'same', lastSeenAt: at('2026-12-03T00:00:00Z') },
      { memberUid: 'later', lastSeenAt: at('2026-12-01T00:00:00Z') },
    ];
    const current = new Map<string, Date | null>([
      ['older', at('2026-11-01T00:00:00Z')],
      ['same', at('2026-12-03T00:00:00Z')],
      ['later', at('2026-12-04T00:00:00Z')],
      ['null-stamp', null],
    ]);
    expect(lastSeenPlan(rows, current)).toEqual({ set: 2, kept: 2 });
  });
});

describe('upsertLastSeenBatch', () => {
  it('writes nothing for an empty batch', async () => {
    const $executeRaw = jest.fn();
    await expect(upsertLastSeenBatch({ $executeRaw }, [])).resolves.toBe(0);
    expect($executeRaw).not.toHaveBeenCalled();
  });

  it('upserts lastSeenAt with GREATEST and does not touch other activity columns', async () => {
    const $executeRaw = jest.fn<Promise<number>, [Prisma.Sql]>(async () => 2);
    const rows = [
      { memberUid: 'm1', lastSeenAt: new Date('2026-12-01T00:00:00.000Z') },
      { memberUid: 'm2', lastSeenAt: new Date('2026-12-02T00:00:00.000Z') },
    ];
    await upsertLastSeenBatch({ $executeRaw }, rows);
    const query = $executeRaw.mock.calls[0][0];
    const sql = query.strings.join('?').replace(/\s+/g, ' ');
    expect(sql).toContain('INSERT INTO "MemberActivity" ("memberUid", "lastSeenAt")');
    expect(sql).toContain('ON CONFLICT ("memberUid") DO UPDATE SET');
    expect(sql).toContain('"lastSeenAt" = GREATEST("MemberActivity"."lastSeenAt", EXCLUDED."lastSeenAt")');
    expect(sql).not.toContain('profileUpdatedAt');
    expect(sql).not.toContain('ActivationEmailSend');
    expect(query.values).toEqual(['m1', rows[0].lastSeenAt, 'm2', rows[1].lastSeenAt]);
  });
});
