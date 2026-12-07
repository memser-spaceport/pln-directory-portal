import {
  BackfillRow,
  aggregateDayRows,
  backfillDays,
  keepEligible,
  memberProfileViewsQuery,
  profileUidFromPath,
  upsertBackfillRow,
} from './backfill-member-profile-views.util';

// LAB-3546: backfill of MemberProfileViewDay from PostHog $pageview events.

const unix = (iso: string) => Date.parse(iso) / 1000;

describe('profileUidFromPath', () => {
  it.each([
    ['/members/cl1abc', 'cl1abc'],
    ['/members/cl1abc/', 'cl1abc'],
  ])('reads the member uid of %s', (path, uid) => {
    expect(profileUidFromPath(path)).toBe(uid);
  });

  it.each(['/members', '/members/', '/members/cl1abc/settings', '/teams/cl1abc', '', null, 42])(
    'gives null for %p, which is not a profile page',
    (path) => {
      expect(profileUidFromPath(path)).toBeNull();
    }
  );
});

describe('backfillDays', () => {
  it('lists the last 30 UTC days, oldest first, ending today in UTC', () => {
    const days = backfillDays(new Date('2026-12-07T23:30:00Z'));
    expect(days).toHaveLength(30);
    expect(days[0]).toBe('2026-11-08');
    expect(days[29]).toBe('2026-12-07');
  });
});

describe('memberProfileViewsQuery', () => {
  it('reads one UTC day of profile pageviews', () => {
    const q = memberProfileViewsQuery('2026-12-01');
    expect(q).toContain("toDateTime('2026-12-01 00:00:00', 'UTC')");
    expect(q).toContain('/members/');
  });

  it('rejects a malformed day', () => {
    expect(() => memberProfileViewsQuery("2026-12-01'; DROP")).toThrow('Invalid day');
  });
});

describe('aggregateDayRows', () => {
  it('merges the trailing-slash path, adds views and keeps the latest view', () => {
    const { rows, events } = aggregateDayRows('2026-12-01', [
      ['/members/p1', 'v1', 2, 3, unix('2026-12-01T10:00:00Z')],
      ['/members/p1/', 'v1', 1, 1, unix('2026-12-01T12:00:00Z')],
    ]);
    expect(events).toBe(4);
    expect(rows).toEqual([
      {
        profileUid: 'p1',
        viewerUid: 'v1',
        day: '2026-12-01',
        views: 3,
        lastViewedAt: new Date('2026-12-01T12:00:00Z'),
      },
    ]);
  });

  it("drops a viewer's own profile, anonymous rows, subpages and bad numbers", () => {
    const { rows } = aggregateDayRows('2026-12-01', [
      ['/members/p1', 'p1', 1, 1, unix('2026-12-01T10:00:00Z')],
      ['/members/p1', '', 1, 1, unix('2026-12-01T10:00:00Z')],
      ['/members/p1/settings', 'v1', 1, 1, unix('2026-12-01T10:00:00Z')],
      ['/members/p1', 'v1', 0, 1, unix('2026-12-01T10:00:00Z')],
    ]);
    expect(rows).toEqual([]);
  });
});

describe('keepEligible', () => {
  const row = (profileUid: string, viewerUid: string): BackfillRow => ({
    profileUid,
    viewerUid,
    day: '2026-12-01',
    views: 1,
    lastViewedAt: new Date('2026-12-01T10:00:00Z'),
  });

  it('keeps only rows whose profile and viewer are both eligible', () => {
    const rows = [row('p1', 'v1'), row('p2', 'v1'), row('p1', 'v2')];
    expect(keepEligible(rows, new Set(['p1']), new Set(['v1']))).toEqual([row('p1', 'v1')]);
  });
});

describe('upsertBackfillRow', () => {
  it('upserts keeping the larger views and the later last view, so a rerun changes nothing', async () => {
    const executeRaw = jest.fn(async () => 1);
    await upsertBackfillRow(
      { $executeRaw: executeRaw as never },
      { profileUid: 'p1', viewerUid: 'v1', day: '2026-12-01', views: 2, lastViewedAt: new Date('2026-12-01T10:00:00Z') }
    );
    const [strings] = executeRaw.mock.calls[0] as unknown as [TemplateStringsArray];
    const sql = strings.join('?').replace(/\s+/g, ' ');
    expect(sql).toContain('ON CONFLICT ("profileUid", "viewerUid", "day")');
    expect(sql).toContain('GREATEST("MemberProfileViewDay"."views", EXCLUDED."views")');
    expect(sql).toContain('GREATEST("MemberProfileViewDay"."lastViewedAt", EXCLUDED."lastViewedAt")');
  });
});
