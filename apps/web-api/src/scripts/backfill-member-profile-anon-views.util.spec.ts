import { BackfillRow } from './backfill-member-profile-views.util';
import {
  anonymousCandidates,
  capAnonVisitors,
  upsertAnonBackfillRow,
} from './backfill-member-profile-anon-views.util';

const row = (profileUid: string, viewerUid: string, day = '2026-12-01'): BackfillRow => ({
  profileUid,
  viewerUid,
  day,
  views: 1,
  lastViewedAt: new Date(`${day}T10:00:00Z`),
});

describe('anonymousCandidates', () => {
  it('keeps a distinct id that is not a member, on a live profile', () => {
    const rows = [row('p1', 'anon-1'), row('p1', 'member-1'), row('gone', 'anon-2')];
    expect(anonymousCandidates(rows, new Set(['member-1']), new Set(['p1']))).toEqual([row('p1', 'anon-1')]);
  });
});

describe('capAnonVisitors', () => {
  it('keeps the first visitors in id order, per profile and day', () => {
    const rows = [row('p1', 'c'), row('p1', 'a'), row('p1', 'b'), row('p2', 'z')];
    expect(capAnonVisitors(rows, 2).map((item) => `${item.profileUid}:${item.viewerUid}`).sort()).toEqual([
      'p1:a',
      'p1:b',
      'p2:z',
    ]);
  });
});

describe('upsertAnonBackfillRow', () => {
  it('upserts on the hashed visitor and keeps the larger count', async () => {
    const executeRaw = jest.fn(async () => 1);
    await upsertAnonBackfillRow(
      { $executeRaw: executeRaw as never },
      {
        profileUid: 'p1',
        visitorHash: 'abc',
        day: '2026-12-01',
        views: 2,
        lastViewedAt: new Date('2026-12-01T10:00:00Z'),
      }
    );
    const [strings] = executeRaw.mock.calls[0] as unknown as [TemplateStringsArray];
    const sql = strings.join('?').replace(/\s+/g, ' ');
    expect(sql).toContain('INSERT INTO "MemberProfileAnonViewDay"');
    expect(sql).toContain('ON CONFLICT ("profileUid", "visitorHash", "day")');
    expect(sql).toContain('GREATEST("MemberProfileAnonViewDay"."views", EXCLUDED."views")');
  });
});
