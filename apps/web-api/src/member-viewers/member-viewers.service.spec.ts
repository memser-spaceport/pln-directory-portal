import { Prisma } from '@prisma/client';
import { MemberViewersService, type MemberViewerRow } from './member-viewers.service';

const NOW = new Date('2026-12-30T09:00:00Z');

function sqlOf(call: unknown[]): { sql: string; values: unknown[] } {
  const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
  const query = Prisma.sql(strings, ...values);
  return { sql: query.sql.replace(/\s+/g, ' '), values: query.values };
}

function setup(
  rows: MemberViewerRow[] = [],
  opts: {
    investors?: string[];
    profile?: Record<string, unknown>;
    outside?: { count: number; lastViewedAt: Date };
  } = {}
) {
  const members: Record<
    string,
    { uid: string; name: string; image: { url: string } | null; teamMemberRoles: unknown[] }
  > = {
    founder: {
      uid: 'founder',
      name: 'Fay',
      image: { url: 'https://img/fay.png' },
      teamMemberRoles: [{ id: 1, role: 'Co-Founder', roleTags: [], mainTeam: true, team: { name: 'Acme' } }],
    },
    investor: {
      uid: 'investor',
      name: 'Ivan',
      image: null,
      teamMemberRoles: [{ id: 2, role: 'Partner', roleTags: [], mainTeam: false, team: { name: 'VC' } }],
    },
    engineer: {
      uid: 'engineer',
      name: 'Eli',
      image: null,
      teamMemberRoles: [{ id: 3, role: ' Software Engineer ', roleTags: [], mainTeam: true, team: { name: 'PL' } }],
    },
    plain: { uid: 'plain', name: 'Pat', image: null, teamMemberRoles: [] },
    plain2: { uid: 'plain2', name: 'Pia', image: null, teamMemberRoles: [] },
  };
  const prisma = {
    $queryRaw: jest.fn(async (strings: TemplateStringsArray) =>
      strings.join('').includes('MemberProfileAnonViewDay')
        ? opts.outside
          ? [{ profileUid: 'alex', ...opts.outside }]
          : []
        : rows
    ),
    member: {
      findMany: jest.fn(async ({ where, select }) => {
        const uids: string[] = where.uid.in;
        if (where.AND) return uids.filter((uid) => (opts.investors ?? []).includes(uid)).map((uid) => ({ uid }));
        expect(select).toHaveProperty('teamMemberRoles');
        return uids.map((uid) => members[uid]).filter(Boolean);
      }),
      findUnique: jest.fn(async () => opts.profile ?? { bio: null, officeHours: null, _count: { skills: 0 } }),
    },
  };
  return { service: new MemberViewersService(prisma as never), prisma };
}

describe('MemberViewersService (LAB-3547)', () => {
  it('reads 30 days of live profiles, without own views and deleted or rejected viewers, one row per viewer', async () => {
    const { service, prisma } = setup();
    await service.viewerRows(['alex'], NOW);
    const { sql, values } = sqlOf(prisma.$queryRaw.mock.calls[0]);
    expect(values).toEqual(['2026-12-01', 'alex']);
    expect(sql).toContain('FROM "MemberProfileViewDay" v');
    expect(sql).toContain('v."day" >= ?::date');
    expect(sql).toContain('JOIN "Member" p ON p."uid" = v."profileUid" AND p."deletedAt" IS NULL');
    expect(sql).toContain(
      'JOIN "Member" m ON m."uid" = v."viewerUid" AND m."deletedAt" IS NULL AND m."accessLevel" IS DISTINCT FROM \'Rejected\''
    );
    expect(sql).toContain('v."viewerUid" <> v."profileUid"');
    expect(sql).toContain('a."memberUid" = v."viewerUid" AND a."state" = \'REJECTED\'');
    expect(sql).toContain('AND v."profileUid" IN (?)');
    expect(sql).toContain('GROUP BY v."profileUid", v."viewerUid"');
    // R7: no directory-admin, visibility or PL Infra filter.
    expect(sql).not.toMatch(/isDirectoryAdmin|PolicyAssignment|Permission/);
  });

  it('words viewers with no known role as "member(s)", not "other" (F1 keeps "other")', async () => {
    const at = new Date('2026-12-20T10:00:00Z');
    const row = (memberUid: string): MemberViewerRow => ({ profileUid: 'alex', memberUid, views: 1, lastViewedAt: at });
    const one = await setup([row('founder'), row('plain')]).service.summary({ uid: 'alex', name: 'Alex' }, NOW);
    expect(one.roleMixLabel).toBe('1 founder · 1 member');
    const two = await setup([row('plain'), row('plain2'), row('engineer')]).service.summary(
      { uid: 'alex', name: 'Alex' },
      NOW
    );
    expect(two.roleMixLabel).toBe('2 members · 1 engineer');
  });

  it('reads every profile without a scope and nothing for an empty scope', async () => {
    const { service, prisma } = setup();
    await service.viewerRows(null, NOW);
    expect(sqlOf(prisma.$queryRaw.mock.calls[0]).sql).not.toContain('"profileUid" IN');
    await expect(service.viewerRows([], NOW)).resolves.toEqual([]);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('builds the summary: latest view first, role mix and label, investors, missing fields', async () => {
    const at = (iso: string) => new Date(iso);
    const { service } = setup(
      [
        { profileUid: 'alex', memberUid: 'founder', views: 1, lastViewedAt: at('2026-12-20T10:00:00Z') },
        { profileUid: 'alex', memberUid: 'investor', views: 3, lastViewedAt: at('2026-12-29T10:00:00Z') },
        { profileUid: 'alex', memberUid: 'engineer', views: 2, lastViewedAt: at('2026-12-25T10:00:00Z') },
      ],
      { investors: ['investor'], profile: { bio: '<p>Hi</p>', officeHours: '', _count: { skills: 0 } } }
    );
    const summary = await service.summary({ uid: 'alex', name: 'Alex' }, NOW);
    expect(summary.viewers.map((v) => v.memberUid)).toEqual(['investor', 'engineer', 'founder']);
    expect(summary.viewers[1]).toEqual({
      memberUid: 'engineer',
      name: 'Eli',
      imageUrl: null,
      roleTitle: 'Software Engineer',
      teamName: 'PL',
      isInvestor: false,
      views: 2,
      lastViewedAt: '2026-12-25T10:00:00.000Z',
    });
    expect(summary.total).toBe(3);
    expect(summary.investorCount).toBe(1);
    expect(summary.roleMix).toEqual([
      { role: 'investor', count: 1 },
      { role: 'founder', count: 1 },
      { role: 'engineer', count: 1 },
    ]);
    expect(summary.roleMixLabel).toBe('1 investor · 1 founder · 1 engineer');
    expect(summary.missing).toEqual(['skills', 'officeHours']);
    expect(service.toResponse(summary)).toEqual(
      expect.objectContaining({ member: { uid: 'alex', name: 'Alex' }, windowDays: 30, total: 3 })
    );
    expect(service.toResponse(summary)).not.toHaveProperty('investorCount');
  });

  it('shows 0 viewers and an empty label for a profile nobody viewed', async () => {
    const { service } = setup([], { profile: { bio: 'Hi', officeHours: 'x', _count: { skills: 1 } } });
    const summary = await service.summary({ uid: 'alex', name: 'Alex' }, NOW);
    expect(summary).toEqual(
      expect.objectContaining({ total: 0, viewers: [], roleMix: [], roleMixLabel: '', missing: [], investorCount: 0 })
    );
  });

  describe('visitors outside the network (LAB-3555)', () => {
    const row = (memberUid: string): MemberViewerRow => ({
      profileUid: 'alex',
      memberUid,
      views: 1,
      lastViewedAt: new Date('2026-12-28T10:00:00Z'),
    });

    it('counts distinct visitor hashes of the window on live profiles, one row per profile', async () => {
      const { service, prisma } = setup();
      await service.outsideRows(['alex'], NOW);
      const { sql, values } = sqlOf(prisma.$queryRaw.mock.calls[0]);
      expect(values).toEqual(['2026-12-01', 'alex']);
      expect(sql).toContain('FROM "MemberProfileAnonViewDay" v');
      expect(sql).toContain('COUNT(DISTINCT v."visitorHash")::int AS "count"');
      expect(sql).toContain('v."day" >= ?::date');
      expect(sql).toContain('JOIN "Member" p ON p."uid" = v."profileUid" AND p."deletedAt" IS NULL');
      expect(sql).toContain('GROUP BY v."profileUid"');
      await expect(service.outsideRows([], NOW)).resolves.toEqual([]);
    });

    it('adds the visitors to the total and the label, and keeps viewers to signed-in members', async () => {
      const lastViewedAt = new Date('2026-12-29T08:00:00Z');
      const { service, prisma } = setup([row('founder'), row('plain')], { outside: { count: 12, lastViewedAt } });
      const summary = await service.summary({ uid: 'alex', name: 'Alex' }, NOW);
      expect(prisma.$queryRaw.mock.calls.map((call) => sqlOf(call).values)).toEqual([
        ['2026-12-01', 'alex'],
        ['2026-12-01', 'alex'],
      ]);
      expect(summary.total).toBe(14);
      expect(summary.viewers).toHaveLength(2);
      expect(summary.outsideNetwork).toEqual({ count: 12, lastViewedAt: lastViewedAt.toISOString() });
      expect(summary.roleMixLabel).toBe('1 founder · 1 member · 12 outside the network');
      expect(service.toResponse(summary).outsideNetwork).toEqual(summary.outsideNetwork);
    });

    it('labels a profile with only visitors "N outside the network", and keeps today\'s shape with none', async () => {
      const only = await setup([], { outside: { count: 3, lastViewedAt: NOW } }).service.summary(
        { uid: 'alex', name: 'Alex' },
        NOW
      );
      expect(only.total).toBe(3);
      expect(only.roleMixLabel).toBe('3 outside the network');

      const none = await setup([row('founder')]).service.summary({ uid: 'alex', name: 'Alex' }, NOW);
      expect(none.total).toBe(1);
      expect(none.outsideNetwork).toEqual({ count: 0, lastViewedAt: null });
      expect(none.roleMixLabel).toBe('1 founder');
    });
  });
});
