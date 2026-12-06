import {
  BackfillRow,
  aggregateDayRows,
  backfillDays,
  keepEligible,
  mergeViewRows,
  teamPageViewsQuery,
  teamUidFromPath,
  upsertBackfillRow,
} from './backfill-team-page-views.util';

// LAB-3507: backfill of TeamPageViewDay from PostHog $pageview events.

const unix = (iso: string) => Date.parse(iso) / 1000;

describe('teamUidFromPath', () => {
  it.each([
    ['/teams/cl1abc', 'cl1abc'],
    ['/teams/cl1abc/', 'cl1abc'],
  ])('reads the team uid of the profile page %s', (path, uid) => {
    expect(teamUidFromPath(path)).toBe(uid);
  });

  it.each(['/teams/cl1abc/applicants', '/teams/cl1abc/fundraising', '/teams/cl1abc/applicants/role-1'])(
    'reads the team uid of the subpage %s',
    (path) => {
      expect(teamUidFromPath(path)).toBe('cl1abc');
    }
  );

  it.each(['/teams', '/teams/', '/members/cl1abc', '/x/teams/cl1abc', '', null, 42])(
    'gives null for %p, which is not a team page',
    (path) => {
      expect(teamUidFromPath(path)).toBeNull();
    }
  );
});

describe('backfillDays', () => {
  it('lists the last 60 UTC days, oldest first, ending today in UTC', () => {
    // 23:30 at UTC-5 is already the next day in UTC.
    const days = backfillDays(new Date('2026-12-02T04:30:00.000Z'));
    expect(days).toHaveLength(60);
    expect(days[0]).toBe('2026-10-04');
    expect(days[59]).toBe('2026-12-02');
  });
});

describe('teamPageViewsQuery', () => {
  it('reads one UTC day of team page views with explicit UTC bounds and an explicit limit', () => {
    const query = teamPageViewsQuery('2026-11-20').replace(/\s+/g, ' ');
    expect(query).toContain("event = '$pageview'");
    expect(query).toContain("timestamp >= toDateTime('2026-11-20 00:00:00', 'UTC')");
    expect(query).toContain("timestamp < toDateTime('2026-11-20 00:00:00', 'UTC') + INTERVAL 1 DAY");
    expect(query).toContain("properties.$pathname LIKE '/teams/%'");
    expect(query).toContain('uniqExact(intDiv(toUnixTimestamp(timestamp), 10)) AS views');
    expect(query).toContain('GROUP BY path, member_uid');
    expect(query).toContain('LIMIT 50000');
  });

  it('refuses a day that is not YYYY-MM-DD', () => {
    expect(() => teamPageViewsQuery("2026-11-20' OR 1=1 --")).toThrow('Invalid day');
  });
});

describe('aggregateDayRows', () => {
  it('keeps the profile and its subpages and merges them per team and member', () => {
    const { rows, events } = aggregateDayRows('2026-11-20', [
      ['/teams/t1', 'm1', 2, 3, unix('2026-11-20T10:00:00Z')],
      ['/teams/t1/', 'm1', 1, 1, unix('2026-11-20T18:00:00Z')],
      ['/teams/t1', 'm2', 1, 2, unix('2026-11-20T09:00:00Z')],
      ['/teams/t1/applicants', 'm1', 5, 5, unix('2026-11-20T11:00:00Z')],
      ['/teams/t2', 'm1', '4', '4', String(unix('2026-11-20T12:00:00Z'))],
    ]);
    expect(rows).toEqual([
      { teamUid: 't1', memberUid: 'm1', day: '2026-11-20', views: 8, lastViewedAt: new Date('2026-11-20T18:00:00Z') },
      { teamUid: 't1', memberUid: 'm2', day: '2026-11-20', views: 1, lastViewedAt: new Date('2026-11-20T09:00:00Z') },
      { teamUid: 't2', memberUid: 'm1', day: '2026-11-20', views: 4, lastViewedAt: new Date('2026-11-20T12:00:00Z') },
    ]);
    expect(events).toBe(15);
  });

  it('drops rows without a member, without views or without a last view', () => {
    const { rows } = aggregateDayRows('2026-11-20', [
      ['/teams/t1', '', 1, 1, unix('2026-11-20T10:00:00Z')],
      ['/teams/t1', null, 1, 1, unix('2026-11-20T10:00:00Z')],
      ['/teams/t1', 'm1', 0, 0, unix('2026-11-20T10:00:00Z')],
      ['/teams/t1', 'm1', 1, 1, 'not a time'],
    ]);
    expect(rows).toEqual([]);
  });
});

describe('mergeViewRows', () => {
  it('adds views of the same team, member and day and keeps the later last view', () => {
    const earlier = {
      teamUid: 't1',
      memberUid: 'm1',
      day: '2026-11-20',
      views: 2,
      lastViewedAt: new Date('2026-11-20T10:00:00Z'),
    };
    const later = { ...earlier, views: 5, lastViewedAt: new Date('2026-11-20T18:00:00Z') };
    expect(mergeViewRows([earlier, later, { ...earlier, teamUid: 't2' }])).toEqual([
      { ...earlier, views: 7, lastViewedAt: later.lastViewedAt },
      { ...earlier, teamUid: 't2' },
    ]);
  });
});

describe('keepEligible', () => {
  it('keeps only rows whose team and member are both eligible', () => {
    const row = (teamUid: string, memberUid: string): BackfillRow => ({
      teamUid,
      memberUid,
      day: '2026-11-20',
      views: 1,
      lastViewedAt: new Date('2026-11-20T10:00:00Z'),
    });
    const kept = keepEligible(
      [row('t1', 'm1'), row('add', 'm1'), row('t1', 'anon-123'), row('deleted-team', 'm1')],
      new Set(['t1']),
      new Set(['m1'])
    );
    expect(kept).toEqual([row('t1', 'm1')]);
  });
});

describe('upsertBackfillRow', () => {
  it('upserts with GREATEST so a rerun or a live-counted day is not counted twice', async () => {
    const $executeRaw = jest.fn<Promise<number>, unknown[]>(async () => 1);
    await upsertBackfillRow(
      { $executeRaw },
      {
        teamUid: 't1',
        memberUid: 'm1',
        day: '2026-11-20',
        views: 3,
        lastViewedAt: new Date('2026-11-20T18:00:00Z'),
      }
    );
    const [strings, ...values] = $executeRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const sql = strings.join('?').replace(/\s+/g, ' ');
    expect(values).toEqual(['t1', 'm1', '2026-11-20', 3, '2026-11-20T18:00:00.000Z']);
    expect(sql).toContain('INSERT INTO "TeamPageViewDay" ("teamUid", "memberUid", "day", "views", "lastViewedAt")');
    expect(sql).toContain(`VALUES ( ?, ?, ?::date, ?::int, ?::timestamptz AT TIME ZONE 'UTC' )`);
    expect(sql).toContain('ON CONFLICT ("teamUid", "memberUid", "day")');
    expect(sql).toContain('"views" = GREATEST("TeamPageViewDay"."views", EXCLUDED."views")');
    expect(sql).toContain('"lastViewedAt" = GREATEST("TeamPageViewDay"."lastViewedAt", EXCLUDED."lastViewedAt")');
    expect(sql).not.toMatch(/"views" \+/);
  });
});
