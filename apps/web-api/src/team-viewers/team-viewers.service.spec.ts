import { Prisma } from '@prisma/client';
import { isDeepStrictEqual } from 'util';
import { directoryAdminMemberWhere } from '../members/member-directory-admin-where';
import { investorMemberWhere } from '../members/member-investor-where';
import { directoryVisibleMemberWhere } from '../members/member-visibility';
import { countedViewerWhere, TeamViewersService, type TeamViewerRow } from './team-viewers.service';

const NOW = new Date('2026-12-02T12:00:00Z');

type FakeMember = {
  uid: string;
  name: string;
  image: { url: string } | null;
  teamMemberRoles: Array<{
    id: number;
    role: string | null;
    roleTags: string[];
    mainTeam: boolean;
    team: { name: string };
  }>;
};

function setup(
  opts: {
    rows?: TeamViewerRow[];
    /** Acme's signed-out visitors (LAB-3556). */
    outside?: { count: number; lastViewedAt: Date };
    members?: FakeMember[];
    hidden?: string[];
    admins?: string[];
    investors?: string[];
    currentRoles?: Array<{ teamUid: string; memberUid: string }>;
    focusAreas?: number;
    currentMembers?: string[];
    upcomingGuests?: number;
    activeDeals?: number;
    openSubmissions?: number;
    team?: { uid: string; name: string; status: string; logo: { url: string } | null } | null;
  } = {}
) {
  const sql: Prisma.Sql[] = [];
  const members = opts.members ?? [];
  const prisma = {
    $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      sql.push(Prisma.sql(strings, ...values));
      if (strings.join('').includes('TeamPageAnonViewDay')) {
        return opts.outside ? [{ teamUid: 'acme', ...opts.outside }] : [];
      }
      return opts.rows ?? [];
    }),
    member: {
      findMany: jest.fn(async ({ where }) => {
        const uids: string[] = where.uid.in;
        const rule = where.AND?.[0];
        if (rule && isDeepStrictEqual(rule, countedViewerWhere())) {
          const left = [...(opts.hidden ?? []), ...(opts.admins ?? [])];
          return uids.filter((uid) => !left.includes(uid)).map((uid) => ({ uid }));
        }
        if (rule && isDeepStrictEqual(rule, investorMemberWhere())) {
          return uids.filter((uid) => (opts.investors ?? []).includes(uid)).map((uid) => ({ uid }));
        }
        if (rule) throw new Error('unexpected member filter');
        return members.filter((member) => uids.includes(member.uid));
      }),
    },
    team: { findUnique: jest.fn(async () => opts.team ?? null) },
    teamFocusArea: { count: jest.fn(async () => opts.focusAreas ?? 0) },
    teamMemberRole: {
      findMany: jest.fn(async () => (opts.currentMembers ?? []).map((memberUid) => ({ memberUid }))),
      findFirst: jest.fn(async ({ where }) =>
        (opts.currentRoles ?? []).some((r) => r.teamUid === where.teamUid && r.memberUid === where.memberUid)
          ? { id: 1 }
          : null
      ),
    },
    pLEventGuest: { count: jest.fn(async () => opts.upcomingGuests ?? 0) },
    deal: { count: jest.fn(async () => opts.activeDeals ?? 0) },
    dealSubmission: { count: jest.fn(async () => opts.openSubmissions ?? 0) },
  };
  return { prisma, sql, service: new TeamViewersService(prisma as never) };
}

const member = (uid: string, name: string, roles: FakeMember['teamMemberRoles'] = []): FakeMember => ({
  uid,
  name,
  image: { url: `https://img/${uid}.png` },
  teamMemberRoles: roles,
});
const row = (memberUid: string, views: number, lastViewedAt: string): TeamViewerRow => ({
  teamUid: 'acme',
  memberUid,
  views,
  lastViewedAt: new Date(lastViewedAt),
});
const ACME = { uid: 'acme', name: 'Acme', logoUrl: null };

describe('TeamViewersService (LAB-3504)', () => {
  describe('viewerRows', () => {
    it('reads the window and the exclusions in one SQL statement, for the given teams', async () => {
      const { service, sql } = setup();
      await service.viewerRows(['acme', 'beta'], NOW);
      expect(sql).toHaveLength(1);
      const text = sql[0].text.replace(/\s+/g, ' ');
      expect(text).toContain('FROM "TeamPageViewDay" v');
      expect(text).toContain(`t."status" <> 'INACTIVE'`);
      expect(text).toContain(`m."deletedAt" IS NULL AND m."accessLevel" IS DISTINCT FROM 'Rejected'`);
      expect(text).toContain('v."day" >= $1::date');
      expect(text).toContain('AND v."teamUid" IN ($2,$3)');
      expect(text).toContain(
        'NOT EXISTS ( SELECT 1 FROM "TeamMemberRole" r WHERE r."teamUid" = v."teamUid" AND r."memberUid" = v."memberUid" )'
      );
      expect(text).not.toContain('PolicyAssignment');
      expect(text).toContain('GROUP BY v."teamUid", v."memberUid"');
      expect(sql[0].values).toEqual(['2026-10-04', 'acme', 'beta']);
    });

    it('reads every team without a team filter', async () => {
      const { service, sql } = setup();
      await service.viewerRows(null, NOW);
      expect(sql[0].text).not.toContain('"teamUid" IN');
      expect(sql[0].values).toEqual(['2026-10-04']);
    });

    it('drops viewers the directory does not show', async () => {
      const { service } = setup({
        rows: [row('m1', 1, '2026-12-01T10:00:00Z'), row('hidden', 4, '2026-12-01T11:00:00Z')],
        hidden: ['hidden'],
      });
      await expect(service.viewerRows(['acme'], NOW)).resolves.toEqual([row('m1', 1, '2026-12-01T10:00:00Z')]);
    });

    it('counts only directory-visible members who are not directory admins (LAB-3534 R3)', () => {
      expect(countedViewerWhere()).toEqual({
        AND: [directoryVisibleMemberWhere(), { NOT: directoryAdminMemberWhere() }],
      });
    });

    it('drops directory admins, so they add nothing to the count, the role mix or the investor count', async () => {
      const { service } = setup({
        rows: [
          row('m1', 1, '2026-12-01T10:00:00Z'),
          row('admin', 3, '2026-12-01T11:00:00Z'),
          row('m2', 1, '2026-12-01T12:00:00Z'),
        ],
        admins: ['admin'],
        investors: ['admin'],
        members: [member('m1', 'One'), member('m2', 'Two'), member('admin', 'Admin')],
      });
      await expect(service.viewerRows(['acme'], NOW)).resolves.toEqual([
        row('m1', 1, '2026-12-01T10:00:00Z'),
        row('m2', 1, '2026-12-01T12:00:00Z'),
      ]);
      const summary = await service.summary(ACME, NOW);
      expect(summary.total).toBe(2);
      expect(summary.investorCount).toBe(0);
      expect(summary.viewers.map((viewer) => viewer.memberUid)).toEqual(['m2', 'm1']);
      expect(summary.roleMix.reduce((sum, entry) => sum + entry.count, 0)).toBe(2);
    });

    it('leaves out every member with any role row on the team, leads and ended roles included', async () => {
      const { service, sql } = setup();
      await service.viewerRows(['acme'], NOW);
      const text = sql[0].text.replace(/\s+/g, ' ');
      const sameTeam = /NOT EXISTS \( SELECT 1 FROM "TeamMemberRole" r WHERE ([^)]*) \)/.exec(text)?.[1] ?? '';
      expect(sameTeam).toBe('r."teamUid" = v."teamUid" AND r."memberUid" = v."memberUid"');
    });

    it('reads nothing for an empty team list', async () => {
      const { service, prisma } = setup();
      await expect(service.viewerRows([], NOW)).resolves.toEqual([]);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });
  });

  describe('isCurrentTeamMember (LAB-3534 R4)', () => {
    it('is true for a current role on the team, lead or not, by the team profile rule', async () => {
      const { service, prisma } = setup({ currentRoles: [{ teamUid: 'acme', memberUid: 'm1' }] });
      await expect(service.isCurrentTeamMember('acme', 'm1', NOW)).resolves.toBe(true);
      expect(prisma.teamMemberRole.findFirst).toHaveBeenCalledWith({
        where: { teamUid: 'acme', OR: [{ endDate: null }, { endDate: { gt: NOW } }], memberUid: 'm1' },
        select: { id: true },
      });
    });

    it('is false with no current role on that team', async () => {
      const { service } = setup({ currentRoles: [{ teamUid: 'other', memberUid: 'm1' }] });
      await expect(service.isCurrentTeamMember('acme', 'm1', NOW)).resolves.toBe(false);
    });
  });

  describe('liveTeam', () => {
    it('returns a live team and null for an INACTIVE or unknown one', async () => {
      expect(
        await setup({
          team: { uid: 'acme', name: 'Acme', status: 'ACTIVE', logo: { url: 'https://logo' } },
        }).service.liveTeam('acme')
      ).toEqual({ uid: 'acme', name: 'Acme', logoUrl: 'https://logo' });
      expect(
        await setup({ team: { uid: 'acme', name: 'Acme', status: 'INACTIVE', logo: null } }).service.liveTeam('acme')
      ).toBeNull();
      expect(await setup({ team: null }).service.liveTeam('acme')).toBeNull();
    });
  });

  describe('summary', () => {
    const viewers = (extra: Parameters<typeof setup>[0] = {}) =>
      setup({
        ...extra,
        rows: [
          row('wei', 1, '2026-11-20T10:00:00Z'),
          row('daniel', 2, '2026-11-30T10:00:00Z'),
          row('sara', 1, '2026-11-26T10:00:00Z'),
        ],
        members: [
          member('daniel', 'Daniel Okoye', [
            { id: 1, role: 'Partner', roleTags: [], mainTeam: true, team: { name: 'Placeholder VC' } },
          ]),
          member('sara', 'Sara Lindqvist', [
            { id: 2, role: 'Founder', roleTags: [], mainTeam: false, team: { name: 'Fleek' } },
          ]),
          member('wei', 'Wei Zhang', [
            { id: 3, role: 'Advisor', roleTags: [], mainTeam: false, team: { name: 'Other' } },
            { id: 4, role: 'Protocol Engineer', roleTags: [], mainTeam: true, team: { name: 'Filecoin Foundation' } },
          ]),
        ],
        investors: ['daniel'],
        focusAreas: 0,
        currentMembers: [],
      });

    it('lists the viewers, latest view first, with the primary role and the investor flag', async () => {
      const summary = await viewers().service.summary(ACME, NOW);
      expect(summary.viewers).toEqual([
        {
          memberUid: 'daniel',
          name: 'Daniel Okoye',
          imageUrl: 'https://img/daniel.png',
          roleTitle: 'Partner',
          teamName: 'Placeholder VC',
          isInvestor: true,
          views: 2,
          lastViewedAt: '2026-11-30T10:00:00.000Z',
        },
        expect.objectContaining({ memberUid: 'sara', roleTitle: 'Founder', teamName: 'Fleek', isInvestor: false }),
        expect.objectContaining({ memberUid: 'wei', roleTitle: 'Protocol Engineer', teamName: 'Filecoin Foundation' }),
      ]);
      expect(summary.total).toBe(3);
      expect(summary.investorCount).toBe(1);
      expect(summary.roleMix).toEqual([
        { role: 'investor', count: 1 },
        { role: 'founder', count: 1 },
        { role: 'engineer', count: 1 },
      ]);
      expect(summary.roleMixLabel).toBe('1 investor · 1 founder · 1 engineer');
      expect(summary.missing).toEqual(['focusAreas', 'events', 'deals']);
    });

    it('answers the page with windowDays 60 and no investorCount', async () => {
      const { service } = viewers();
      const response = service.toResponse(await service.summary(ACME, NOW));
      expect(response.windowDays).toBe(60);
      expect(response).not.toHaveProperty('investorCount');
      expect(Object.keys(response).sort()).toEqual(
        ['missing', 'outsideNetwork', 'roleMix', 'roleMixLabel', 'team', 'total', 'viewers', 'windowDays'].sort()
      );
    });

    it('has an empty label and list for a team nobody viewed', async () => {
      const summary = await setup().service.summary(ACME, NOW);
      expect(summary).toEqual(expect.objectContaining({ total: 0, roleMix: [], roleMixLabel: '', viewers: [] }));
    });

    describe('visitors outside the network (LAB-3556)', () => {
      it('adds the visitors to the total and the label, and keeps viewers to signed-in members', async () => {
        const lastViewedAt = new Date('2026-12-01T08:00:00Z');
        const { service, sql } = viewers({ outside: { count: 12, lastViewedAt } });
        const summary = await service.summary(ACME, NOW);
        expect(sql.map((query) => query.values)).toEqual([
          ['2026-10-04', 'acme'],
          ['2026-10-04', 'acme'],
        ]);
        expect(summary.total).toBe(15);
        expect(summary.viewers).toHaveLength(3);
        expect(summary.investorCount).toBe(1);
        expect(summary.roleMix).toHaveLength(3);
        expect(summary.outsideNetwork).toEqual({ count: 12, lastViewedAt: '2026-12-01T08:00:00.000Z' });
        expect(summary.roleMixLabel).toBe('1 investor · 1 founder · 1 engineer · 12 outside the network');
        expect(service.toResponse(summary)).toEqual(
          expect.objectContaining({ total: 15, outsideNetwork: summary.outsideNetwork })
        );
      });

      it('keeps "1 other" for a signed-in member with no known role', async () => {
        const { service } = setup({
          rows: [row('ann', 1, '2026-11-20T10:00:00Z')],
          members: [member('ann', 'Ann')],
          outside: { count: 1, lastViewedAt: NOW },
        });
        const summary = await service.summary(ACME, NOW);
        expect(summary.roleMixLabel).toBe('1 other · 1 outside the network');
        expect(summary.total).toBe(2);
      });

      it('labels a team with only visitors "N outside the network", and keeps today\'s shape with none', async () => {
        const only = await setup({ outside: { count: 3, lastViewedAt: NOW } }).service.summary(ACME, NOW);
        expect(only).toEqual(
          expect.objectContaining({ total: 3, roleMix: [], roleMixLabel: '3 outside the network', viewers: [] })
        );

        const none = await viewers().service.summary(ACME, NOW);
        expect(none.total).toBe(3);
        expect(none.outsideNetwork).toEqual({ count: 0, lastViewedAt: null });
        expect(none.roleMixLabel).toBe('1 investor · 1 founder · 1 engineer');
      });
    });
  });

  describe('outsideRows (LAB-3556)', () => {
    it('counts distinct visitor hashes of the window on live teams, one row per team', async () => {
      const { service, sql } = setup();
      await service.outsideRows(['acme', 'beta'], NOW);
      expect(sql).toHaveLength(1);
      const text = sql[0].text.replace(/\s+/g, ' ');
      expect(text).toContain('FROM "TeamPageAnonViewDay" v');
      expect(text).toContain('COUNT(DISTINCT v."visitorHash")::int AS "count"');
      expect(text).toContain('MAX(v."lastViewedAt") AS "lastViewedAt"');
      expect(text).toContain(`JOIN "Team" t ON t."uid" = v."teamUid" AND t."status" <> 'INACTIVE'`);
      expect(text).toContain('v."day" >= $1::date');
      expect(text).toContain('AND v."teamUid" IN ($2,$3)');
      expect(text).toContain('GROUP BY v."teamUid"');
      expect(sql[0].values).toEqual(['2026-10-04', 'acme', 'beta']);
    });

    it('reads every team without a team filter, and nothing for an empty list', async () => {
      const { service, sql } = setup();
      await service.outsideRows(null, NOW);
      expect(sql[0].text).not.toContain('"teamUid" IN');
      expect(sql[0].values).toEqual(['2026-10-04']);
      await expect(service.outsideRows([], NOW)).resolves.toEqual([]);
      expect(sql).toHaveLength(1);
    });
  });

  describe('missingFields', () => {
    it('is empty when the team has focus areas, an upcoming event and an active deal', async () => {
      const { service } = setup({ focusAreas: 2, currentMembers: ['m1'], upcomingGuests: 1, activeDeals: 1 });
      await expect(service.missingFields('acme', NOW)).resolves.toEqual([]);
    });

    it('counts a deal submission waiting for review as a deal', async () => {
      const { service, prisma } = setup({
        focusAreas: 1,
        currentMembers: ['m1'],
        upcomingGuests: 1,
        openSubmissions: 1,
      });
      await expect(service.missingFields('acme', NOW)).resolves.toEqual([]);
      expect(prisma.dealSubmission.count).toHaveBeenCalledWith({
        where: { status: 'OPEN', OR: [{ vendorTeamUid: 'acme' }, { authorTeamUid: 'acme' }] },
      });
      expect(prisma.deal.count).toHaveBeenCalledWith({ where: { vendorTeamUid: 'acme', status: 'ACTIVE' } });
    });

    it('lists events when no current member is going to an upcoming event', async () => {
      const { service, prisma } = setup({
        focusAreas: 1,
        currentMembers: ['m1', 'm2'],
        upcomingGuests: 0,
        activeDeals: 1,
      });
      await expect(service.missingFields('acme', NOW)).resolves.toEqual(['events']);
      expect(prisma.teamMemberRole.findMany).toHaveBeenCalledWith({
        where: { teamUid: 'acme', OR: [{ endDate: null }, { endDate: { gt: NOW } }] },
        select: { memberUid: true },
      });
      expect(prisma.pLEventGuest.count).toHaveBeenCalledWith({
        where: expect.objectContaining({
          memberUid: { in: ['m1', 'm2'] },
          showOnProfile: true,
          event: { status: 'APPROVED', isDeleted: false, endDate: { gt: NOW } },
        }),
      });
    });

    it('lists events for a team with no current member without asking for guests', async () => {
      const { service, prisma } = setup({ focusAreas: 1, currentMembers: [], activeDeals: 1 });
      await expect(service.missingFields('acme', NOW)).resolves.toEqual(['events']);
      expect(prisma.pLEventGuest.count).not.toHaveBeenCalled();
    });
  });
});
