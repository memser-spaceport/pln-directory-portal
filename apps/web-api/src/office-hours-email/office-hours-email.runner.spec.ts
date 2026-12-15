import { Logger } from '@nestjs/common';
import { directoryAdminMemberWhere } from '../members/member-directory-admin-where';
import type { MemberViewerRow } from '../member-viewers/member-viewers.service';
import { OfficeHoursEmailRunner } from './office-hours-email.runner';

const NOW = new Date('2026-12-31T09:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

type FakeRole = { teamLead?: boolean; endDate?: Date | null; teamStatus?: string };
type FakeMember = {
  uid: string;
  name?: string;
  deletedAt?: Date | null;
  accessLevel?: string | null;
  approval?: string | null;
  officeHours?: string | null;
  /** Effective permissions. Default: `oh.supply.write`. */
  permissions?: string[];
  isDirectoryAdmin?: boolean;
  /** Default: one current lead role on an ACTIVE team. */
  roles?: FakeRole[];
};

type RoleWhere = {
  teamLead: boolean;
  OR: Array<{ endDate: null | { gt: Date } }>;
  team: { status: { not: string } };
};

/** Applies the runner's own `teamMemberRoles` filter; any other key throws, so the fake never ignores a condition. */
function roleMatches(role: FakeRole, where: RoleWhere): boolean {
  const unknown = Object.keys(where).filter((key) => !['teamLead', 'OR', 'team'].includes(key));
  if (unknown.length) throw new Error(`fake teamMemberRoles: unsupported where ${unknown.join(', ')}`);
  const endDate = role.endDate ?? null;
  return (
    (role.teamLead ?? true) === where.teamLead &&
    where.OR.some((branch) =>
      branch.endDate === null ? endDate === null : endDate !== null && endDate > branch.endDate.gt
    ) &&
    (role.teamStatus ?? 'ACTIVE') !== where.team.status.not
  );
}

function setup(opts: {
  /** Different signed-in viewers per profile (one `viewerRows` row each). */
  viewers: Record<string, number>;
  members?: FakeMember[];
}) {
  const members = new Map(
    (opts.members ?? Object.keys(opts.viewers).map((uid): FakeMember => ({ uid }))).map((m) => [m.uid, m])
  );
  const memberViewers = {
    viewerRows: jest.fn(
      async (scope: string[] | null): Promise<MemberViewerRow[]> =>
        Object.entries(opts.viewers)
          .filter(([uid]) => !scope || scope.includes(uid))
          .flatMap(([profileUid, count]) =>
            // Every viewer came back several times: `views` must not count as viewers.
            Array.from({ length: count }, (_, i) => ({ profileUid, memberUid: `v${i}`, views: 9, lastViewedAt: NOW }))
          )
    ),
    outsideRows: jest.fn(async () => Object.keys(opts.viewers).map((profileUid) => ({ profileUid, count: 50 }))),
  };
  const prisma = {
    member: {
      findMany: jest.fn(async ({ where, select }) =>
        (where.uid.in as string[])
          .map((uid) => members.get(uid))
          .filter((m): m is FakeMember => Boolean(m))
          .map((m) => ({
            uid: m.uid,
            name: m.name ?? `Name ${m.uid}`,
            deletedAt: m.deletedAt ?? null,
            accessLevel: m.accessLevel ?? null,
            officeHours: m.officeHours ?? null,
            memberApproval: m.approval ? { state: m.approval } : null,
            teamMemberRoles: (m.roles ?? [{}])
              .filter((role) => roleMatches(role, select.teamMemberRoles.where))
              .map((_, i) => ({ teamUid: `t${i}` })),
          }))
      ),
      findFirst: jest.fn(async ({ where }) => {
        const { uid, ...rest } = where;
        expect(rest).toEqual(directoryAdminMemberWhere());
        return members.get(uid)?.isDirectoryAdmin ? { uid } : null;
      }),
    },
  };
  const accessControl = {
    hasPermission: jest.fn(async (uid: string, code: string) => ({
      allowed: (members.get(uid)?.permissions ?? ['oh.supply.write']).includes(code),
    })),
  };
  const runner = new OfficeHoursEmailRunner(prisma as never, memberViewers as never, accessControl as never);
  return { runner, memberViewers, accessControl };
}

const statuses = (result: Awaited<ReturnType<OfficeHoursEmailRunner['eligibility']>>) =>
  Object.fromEntries(result.map((m) => [m.memberUid, m.status]));

describe('OfficeHoursEmailRunner (LAB-3596)', () => {
  it('applies to a team lead with 2 viewers, and not to one with 1 (repeat views and visitors do not count)', async () => {
    const { runner, memberViewers } = setup({ viewers: { two: 2, one: 1 } });
    expect(await runner.eligibility(null, NOW)).toEqual([
      { memberUid: 'two', memberName: 'Name two', status: 'ran', viewerCount: 2 },
    ]);
    expect(statuses(await runner.eligibility(['two', 'one'], NOW))).toEqual({ two: 'ran', one: 'too-few-viewers' });
    expect(memberViewers.outsideRows).not.toHaveBeenCalled();
  });

  it('skips a member who has Office Hours; a blank value is no Office Hours', async () => {
    const { runner } = setup({
      viewers: { has: 5, blank: 5, none: 5 },
      members: [
        { uid: 'has', officeHours: 'https://calendly.com/has' },
        { uid: 'blank', officeHours: '  ' },
        { uid: 'none', officeHours: null },
      ],
    });
    expect(statuses(await runner.eligibility(null, NOW))).toEqual({
      has: 'has-office-hours',
      blank: 'ran',
      none: 'ran',
    });
  });

  it('takes only current leads of a live team (the F1 rule)', async () => {
    const { runner } = setup({
      viewers: { none: 5, member: 5, ended: 5, dead: 5, ending: 5, second: 5 },
      members: [
        { uid: 'none', roles: [] },
        { uid: 'member', roles: [{ teamLead: false }] },
        { uid: 'ended', roles: [{ endDate: daysAgo(1) }] },
        { uid: 'dead', roles: [{ teamStatus: 'INACTIVE' }] },
        { uid: 'ending', roles: [{ endDate: new Date(NOW.getTime() + DAY) }] },
        { uid: 'second', roles: [{ teamLead: false }, {}, {}] },
      ],
    });
    expect(statuses(await runner.eligibility(null, NOW))).toEqual({
      none: 'not-team-lead',
      member: 'not-team-lead',
      ended: 'not-team-lead',
      dead: 'not-team-lead',
      ending: 'ran',
      second: 'ran',
    });
  });

  it('skips deleted and rejected (either model) members', async () => {
    const { runner } = setup({
      viewers: { gone: 5, level: 5, approval: 5, ok: 5 },
      members: [
        { uid: 'gone', deletedAt: daysAgo(1) },
        { uid: 'level', accessLevel: 'Rejected' },
        { uid: 'approval', approval: 'REJECTED' },
        { uid: 'ok', accessLevel: 'L4', approval: 'APPROVED' },
      ],
    });
    expect(statuses(await runner.eligibility(null, NOW))).toEqual({
      gone: 'unknown-member',
      level: 'rejected',
      approval: 'rejected',
      ok: 'ran',
    });
  });

  it('skips a lead who cannot set up Office Hours; a directory admin can without the permission', async () => {
    const { runner } = setup({
      viewers: { can: 2, cannot: 2, reader: 2, admin: 2 },
      members: [
        { uid: 'can', permissions: ['oh.supply.read', 'oh.supply.write'] },
        { uid: 'cannot', permissions: [] },
        { uid: 'reader', permissions: ['oh.supply.read', 'oh.demand.write'] },
        { uid: 'admin', permissions: [], isDirectoryAdmin: true },
      ],
    });
    expect(statuses(await runner.eligibility(null, NOW))).toEqual({
      can: 'ran',
      cannot: 'no-office-hours-access',
      reader: 'no-office-hours-access',
      admin: 'ran',
    });
  });

  it('leaves out a member whose access check fails, and goes on', async () => {
    const { runner, accessControl } = setup({ viewers: { a: 2, b: 2 } });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    accessControl.hasPermission.mockRejectedValueOnce(new Error('db down'));
    expect(statuses(await runner.eligibility(null, NOW))).toEqual({ a: 'no-office-hours-access', b: 'ran' });
    expect(warn).toHaveBeenCalledWith('F4 access check for member a failed: db down');
    warn.mockRestore();
  });

  it('reads M1’s viewers of every profile, or only of the given members, each once', async () => {
    const { runner, memberViewers } = setup({ viewers: { a: 2, b: 2 } });
    expect(statuses(await runner.eligibility(null, NOW))).toEqual({ a: 'ran', b: 'ran' });
    expect(memberViewers.viewerRows).toHaveBeenLastCalledWith(null, NOW);

    const asked = await runner.eligibility(['b', 'b', 'nobody'], NOW);
    expect(memberViewers.viewerRows).toHaveBeenLastCalledWith(['b', 'nobody'], NOW);
    expect(asked).toEqual([
      { memberUid: 'b', memberName: 'Name b', status: 'ran', viewerCount: 2 },
      { memberUid: 'nobody', memberName: null, status: 'unknown-member', viewerCount: 0 },
    ]);
  });
});
