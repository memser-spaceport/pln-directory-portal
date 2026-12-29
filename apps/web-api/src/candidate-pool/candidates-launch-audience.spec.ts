jest.mock('../members/members.service', () => ({ MembersService: class MembersService {} }));

import { ForbiddenException, Logger } from '@nestjs/common';
import { portfolioTeamRoleWhere } from '../intro-requests/intro-requester-where';
import { InMemoryPrisma, type InMemoryTables } from '../pl-events/fixtures/in-memory-prisma';
import { CandidatePoolService } from './candidate-pool.service';
import {
  candidatesLaunchAudienceWhere,
  candidatesLaunchMemberWhere,
  candidatesLaunchRecipientWhere,
  candidatesLaunchTeamRoleWhere,
  candidatesRoleWhere,
} from './candidates-launch-audience';
import { CandidatesLaunchAudienceService } from './candidates-launch-audience.service';

/**
 * LAB-3728: who gets the Candidates launch email and modal (`includes`: the team lead mark on a current role of a
 * selected team, and no Job Aspirant policy), who is only listed for an admin
 * (`list`: Job Aspirants with such a role), and that the Candidates page opens to those people, Directory Admins,
 * and members with `candidates.view`.
 * The real `where` runs over in-memory rows.
 */

const NOW = new Date('2026-12-21T12:00:00Z');
const YESTERDAY = new Date('2026-12-20T12:00:00Z');
const TOMORROW = new Date('2026-12-22T12:00:00Z');

/** Policy assignments as they hang on a member row. */
const policies = (...codes: string[]) => ({
  policyAssignmentsV2: codes.map((code) => ({ uid: code, policy: { code } })),
});
const ASPIRANT = policies('job_aspirant');
const FOUNDER_POLICY = policies('founder_plc_other');
const CANDIDATES_VIEW_POLICIES = new Set([
  'directory_admin_pl_internal',
  'founder_plc_plvs',
  'founder_plc_crypto',
  'founder_plc_founder_forge',
  'founder_plc_neuro',
  'founder_pln_close_contributor',
  'founder_plc_other',
  'founder_pln_other',
]);

function candidatesViewAccess(
  members: Array<{ uid: string; policyAssignmentsV2?: Array<{ policy: { code: string } }> }>
) {
  return {
    hasPermission: async (memberUid: string, permissionCode: string) => ({
      memberUid,
      permissionCode,
      allowed:
        permissionCode === 'candidates.view' &&
        Boolean(
          members
            .find((member) => member.uid === memberUid)
            ?.policyAssignmentsV2?.some(({ policy }) => CANDIDATES_VIEW_POLICIES.has(policy.code))
        ),
    }),
  };
}

type Role = { team?: string; teamLead?: boolean; role?: string | null; endDate?: Date | null };

const TEAMS = [
  { uid: 't-acme', name: 'Acme', status: 'ACTIVE', communityAffiliations: [{ title: 'PL Portfolio' }] },
  {
    uid: 't-beta',
    name: 'Beta',
    status: 'ACTIVE',
    communityAffiliations: [{ title: 'Other' }, { title: 'PL Portfolio' }],
  },
  { uid: 't-out', name: 'Outside', status: 'ACTIVE', communityAffiliations: [{ title: 'Other' }] },
  // A deleted team (LAB-3728): INACTIVE, as `GET /v1/teams/:uid` hides it. One with the Portfolio affiliation, one without.
  { uid: 't-gone', name: 'Gone', status: 'INACTIVE', communityAffiliations: [{ title: 'PL Portfolio' }] },
  { uid: 't-gone-out', name: 'Gone outside', status: 'INACTIVE', communityAffiliations: [{ title: 'Other' }] },
];

/** One member, `m`, with these roles, approved unless the test says otherwise. */
function setup(roles: Role[], member: Record<string, unknown> = {}) {
  const tables: InMemoryTables = {
    member: [{ uid: 'm', name: 'Maya', deletedAt: null, memberApproval: { state: 'APPROVED' }, ...member }],
    team: TEAMS,
    teamMemberRole: roles.map(({ team = 't-acme', ...role }) => ({
      memberUid: 'm',
      teamUid: team,
      teamLead: false,
      role: null,
      endDate: null,
      ...role,
    })),
  };
  const service = new CandidatesLaunchAudienceService(new InMemoryPrisma(tables).client() as never);
  return service;
}

/** `[listed, gets the email and modal]` for `m`: `list` is the dry-run list, `includes` the one gate of every send. */
async function answers(service: CandidatesLaunchAudienceService): Promise<[boolean, boolean]> {
  const listed = (await service.list(NOW)).some((member) => member.uid === 'm');
  const gets = await service.includes('m', NOW);
  // Whoever gets it is always in the list; never the other way round.
  if (gets) expect(listed).toBe(true);
  return [listed, gets];
}

describe('the Candidates launch audience (LAB-3728)', () => {
  it.each<[string, Role[]]>([
    ['a lead with no role title', [{ teamLead: true, role: null }]],
    ['a lead with another title', [{ teamLead: true, role: 'CTO' }]],
    ['a lead who is also "Founder"', [{ teamLead: true, role: 'Founder' }]],
    ['a lead on a second team only', [{ role: 'Engineer' }, { team: 't-beta', teamLead: true }]],
    ['a lead role that ends tomorrow', [{ teamLead: true, endDate: TOMORROW }]],
    ['a lead of one deleted team and one live team', [{ team: 't-gone', teamLead: true }, { teamLead: true }]],
  ])('gets the email and is listed: %s', async (_label, roles) => {
    await expect(answers(setup(roles))).resolves.toEqual([true, true]);
  });

  it.each<[string, Role[]]>([
    ['a member with no lead mark and no role title', [{ role: null }]],
    ['a member with another title', [{ role: 'Founding Engineer' }]],
    ['an engineer', [{ role: 'Engineer' }]],
    ['an ended recruiter role', [{ role: 'Recruiter', endDate: YESTERDAY }]],
    ['a recruiter of a team outside the Portfolio', [{ team: 't-out', role: 'Recruiter' }]],
    ['a recruiter only on a deleted Portfolio team', [{ team: 't-gone', role: 'Recruiter' }]],
    ['an ended founder role', [{ role: 'Founder', endDate: YESTERDAY }]],
    ['an ended lead role', [{ teamLead: true, endDate: YESTERDAY }]],
    ['a founder of a team outside the Portfolio', [{ team: 't-out', role: 'Founder' }]],
    ['a lead of a team outside the Portfolio', [{ team: 't-out', teamLead: true }]],
    ['a plain Portfolio member who founded an outside team', [{ role: 'Advisor' }, { team: 't-out', role: 'Founder' }]],
    [
      'a plain Portfolio member whose founder role has ended',
      [{ role: 'Advisor' }, { team: 't-beta', role: 'Founder', endDate: YESTERDAY }],
    ],
    ['a member with no team', []],
    ['a lead only on a deleted Portfolio team', [{ team: 't-gone', teamLead: true }]],
    ['a lead only on a deleted team outside the Portfolio', [{ team: 't-gone-out', teamLead: true }]],
    ['a founder only on a deleted Portfolio team', [{ team: 't-gone', role: 'Founder' }]],
    ['a lead and founder only on a deleted Portfolio team', [{ team: 't-gone', teamLead: true, role: 'Founder' }]],
    [
      'a plain member of a live team who leads a deleted one',
      [{ role: 'Advisor' }, { team: 't-gone', teamLead: true, role: 'Founder' }],
    ],
    // A title alone, without the team lead mark, does not count.
    ['"Founder"', [{ role: 'Founder' }]],
    ['"Co-Founder"', [{ role: 'Co-Founder' }]],
    ['"cofounder"', [{ role: 'cofounder' }]],
    ['"FOUNDER"', [{ role: 'FOUNDER' }]],
    ['"CEO & co-founder"', [{ role: 'CEO & co-founder' }]],
    ['a founder role that ends tomorrow', [{ role: 'Founder', endDate: TOMORROW }]],
    // Each recruiting word, anywhere in the title, in any case.
    ['"Recruiter"', [{ role: 'Recruiter' }]],
    ['"Senior tech RECRUITING lead"', [{ role: 'Senior tech RECRUITING lead' }]],
    ['"HIRING MANAGER"', [{ role: 'HIRING MANAGER' }]],
    ['"Head of Talent"', [{ role: 'Head of Talent' }]],
    ['"tALENT partner"', [{ role: 'tALENT partner' }]],
    ['a recruiter role that ends tomorrow', [{ role: 'Recruiter', endDate: TOMORROW }]],
    ['a founder on a second team', [{ role: 'Engineer' }, { team: 't-beta', role: 'Founder' }]],
    ['a founder on a live team who leads a deleted one', [{ role: 'Founder' }, { team: 't-gone', teamLead: true }]],
    // The mark is on a team outside the Portfolio, the founder title on a Portfolio one: neither counts.
    [
      'a lead of an outside team who is "Founder" of a Portfolio team',
      [{ team: 't-out', teamLead: true }, { role: 'Founder' }],
    ],
    // The mark ended; the title, still current, does not replace it.
    [
      'an ended lead role next to a current "Founder" role',
      [{ teamLead: true, endDate: YESTERDAY }, { role: 'Founder' }],
    ],
  ])('leaves out %s', async (_label, roles) => {
    await expect(answers(setup(roles))).resolves.toEqual([false, false]);
  });

  it.each<[string, Record<string, unknown>, boolean]>([
    ['a verified member', { memberApproval: { state: 'VERIFIED' } }, true],
    // As every other activation email: only an explicit Rejected access level drops them, an empty one does not.
    ['an approved member with access level Rejected', { accessLevel: 'Rejected' }, false],
    ['an approved member with no access level', { accessLevel: null }, true],
    ['an approved member with access level L2', { accessLevel: 'L2' }, true],
    ['a pending member', { memberApproval: { state: 'PENDING' } }, false],
    ['a rejected member', { memberApproval: { state: 'REJECTED' } }, false],
    ['a member with no approval row', { memberApproval: null }, false],
    ['a deleted member', { deletedAt: YESTERDAY }, false],
    ['a service account', { isServiceAccount: true }, false],
    // Email-only reasons: the modal still shows for them.
    ['a member who opted out of activation emails', { notificationSetting: { activationEmailsEnabled: false } }, true],
    ['a member with no email', { email: null }, true],
    ['a member with an inactive email', { email: 'm@x.test', hasInactiveEmail: true }, true],
  ])('%s: %#', async (_label, member, expected) => {
    for (const role of [{ teamLead: true }, { role: 'Founder' }, { role: 'Recruiter' }]) {
      // A title without the lead mark does not count, whatever the member fields are.
      const counts = 'teamLead' in role && expected;
      await expect(answers(setup([role], member))).resolves.toEqual([counts, counts]);
    }
  });

  // The in-memory rows do not follow SQL's NULL rule (`not: 'Rejected'` drops a NULL column), so pin the clause itself.
  it('keeps an empty access level with an OR in the where, as every other activation email', () => {
    const accessLevel = [{ accessLevel: null }, { accessLevel: { not: 'Rejected' } }];
    expect(candidatesLaunchMemberWhere(NOW).AND).toEqual([
      expect.objectContaining({ OR: accessLevel }),
      candidatesLaunchAudienceWhere(NOW),
    ]);
    expect(candidatesLaunchRecipientWhere(NOW).AND).toEqual([
      expect.objectContaining({ OR: accessLevel }),
      candidatesLaunchAudienceWhere(NOW),
    ]);
  });

  it.each<[string, Role[], Record<string, unknown>]>([
    ['a recruiter with a founder policy', [{ role: 'Recruiter' }], FOUNDER_POLICY],
    ['a founder-policy member with no role', [], FOUNDER_POLICY],
    ['a founder with a founder policy', [{ role: 'Founder' }], FOUNDER_POLICY],
  ])('does not get the email and is not listed: %s', async (_label, roles, member) => {
    await expect(answers(setup(roles, member))).resolves.toEqual([false, false]);
  });

  it('is about the asked member only', async () => {
    const service = setup([{ teamLead: true }]);
    await expect(service.includes('someone-else', NOW)).resolves.toBe(false);
    await expect(service.list(NOW, ['someone-else'])).resolves.toEqual([]);
    expect((await service.list(NOW, ['someone-else', 'm'])).map((member) => member.uid)).toEqual(['m']);
  });

  it('lists a person once, with each qualifying current team, by name, and why', async () => {
    const service = setup([
      { team: 't-gone', role: 'Recruiter' },
      { team: 't-beta', teamLead: true, role: 'Founder & CEO' },
      { team: 't-acme', teamLead: true, role: null },
      { team: 't-out', teamLead: true, role: 'Founder' },
    ]);
    await expect(service.list(NOW)).resolves.toEqual([
      {
        uid: 'm',
        name: 'Maya',
        isJobAspirant: false,
        teams: [
          { uid: 't-acme', name: 'Acme', reasons: ['lead'], role: null },
          { uid: 't-beta', name: 'Beta', reasons: ['lead', 'founder'], role: 'Founder & CEO' },
        ],
      },
    ]);
  });

  it.each<[string | null, boolean, string[]]>([
    ['Recruiter', false, []],
    ['HIRING MANAGER', false, []],
    ['Head of Talent', false, []],
    ['Co-founder', false, []],
    ['Co-Founder, Hiring & Talent', false, []],
    ['Head of Talent', true, ['lead', 'recruiter']],
    ['Engineer', true, ['lead']],
  ])('lists "%s" (lead mark %s) only with the mark, and says why', async (role, teamLead, reasons) => {
    await expect(setup([{ role, teamLead }]).list(NOW)).resolves.toEqual(
      teamLead
        ? [{ uid: 'm', name: 'Maya', isJobAspirant: false, teams: [{ uid: 't-acme', name: 'Acme', reasons, role }] }]
        : []
    );
  });

  it('does not list a recruiter with a founder policy and no lead mark', async () => {
    await expect(setup([{ role: 'Recruiter' }], FOUNDER_POLICY).list(NOW)).resolves.toEqual([]);
  });

  it('does not list a founder-policy member with no role', async () => {
    await expect(setup([], FOUNDER_POLICY).list(NOW)).resolves.toEqual([]);
  });

  describe('a Job Aspirant (LAB-3743)', () => {
    it.each<[string, Role[]]>([
      ['a lead', [{ teamLead: true }]],
      ['a founder', [{ role: 'Founder' }]],
      ['a recruiter', [{ role: 'Recruiter' }]],
      ['a lead of two teams', [{ teamLead: true }, { team: 't-beta', teamLead: true }]],
    ])(
      'is listed as job-aspirant only with the mark, and gets neither the email nor the modal: %s',
      async (_label, roles) => {
        const service = setup(roles, ASPIRANT);
        const marked = roles.some(({ teamLead }) => teamLead);
        await expect(answers(service)).resolves.toEqual([marked, false]);
        expect((await service.list(NOW)).map(({ isJobAspirant }) => isJobAspirant)).toEqual(marked ? [true] : []);
      }
    );

    it('is not listed with no qualifying role', async () => {
      await expect(answers(setup([{ role: 'Engineer' }], ASPIRANT))).resolves.toEqual([false, false]);
    });

    it.each<[string, Record<string, unknown>, boolean]>([
      ['no policy assignments', policies(), true],
      ['another policy only', policies('pl_infra'), true],
      ['another policy and Job Aspirant', policies('pl_infra', 'job_aspirant'), false],
    ])('a lead with %s: %#', async (_label, member, gets) => {
      const service = setup([{ teamLead: true }], member);
      await expect(answers(service)).resolves.toEqual([true, gets]);
      expect((await service.list(NOW))[0].isJobAspirant).toBe(!gets);
    });

    // `none` keeps members with no rows; `some: { NOT }` or `every` would not mean the same.
    it('is left out by the where clause of the gate itself', () => {
      expect(candidatesLaunchRecipientWhere(NOW).AND).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ policyAssignmentsV2: { none: { policy: { code: 'job_aspirant' } } } }),
        ])
      );
    });

    it('does not list a Job Aspirant with a founder policy and no lead mark', async () => {
      const service = setup([{ role: 'Recruiter' }], policies('founder_plc_other', 'job_aspirant'));
      await expect(answers(service)).resolves.toEqual([false, false]);
    });
  });

  describe('a deleted team (status INACTIVE)', () => {
    it('is not shown for a person who also has a live team', async () => {
      const service = setup([
        { team: 't-gone', teamLead: true, role: 'Founder' },
        { team: 't-acme', teamLead: true, role: null },
        { team: 't-gone-out', teamLead: true },
      ]);
      await expect(service.list(NOW)).resolves.toEqual([
        {
          uid: 'm',
          name: 'Maya',
          isJobAspirant: false,
          teams: [{ uid: 't-acme', name: 'Acme', reasons: ['lead'], role: null }],
        },
      ]);
      await expect(service.list(NOW, ['m'])).resolves.toHaveLength(1);
    });

    it('is not in the list of a person named in memberUids', async () => {
      const service = setup([{ team: 't-gone', teamLead: true }]);
      await expect(service.list(NOW, ['m'])).resolves.toEqual([]);
    });

    // The in-memory rows must evaluate `status: { not }` and the nested `AND` for the tests above to mean anything.
    it('is evaluated by the in-memory rows, so the tests above are not vacuous', async () => {
      const client = new InMemoryPrisma({
        team: TEAMS,
        teamMemberRole: TEAMS.map((team) => ({ memberUid: 'm', teamUid: team.uid, teamLead: true, endDate: null })),
      }).client() as never as {
        team: { findMany: (args: unknown) => Promise<Array<{ uid: string }>> };
        teamMemberRole: { findMany: (args: unknown) => Promise<Array<{ teamUid: string }>> };
      };
      const live = await client.team.findMany({ where: { status: { not: 'INACTIVE' } } });
      expect(live.map((team) => team.uid)).toEqual(['t-acme', 't-beta', 't-out']);
      const roles = await client.teamMemberRole.findMany({ where: candidatesLaunchTeamRoleWhere(NOW) });
      expect(roles.map((role) => role.teamUid)).toEqual(['t-acme', 't-beta']);
    });

    it('is left out by the where clause itself, with the affiliation and the end date kept', () => {
      const team = candidatesLaunchTeamRoleWhere(NOW);
      expect(team).toEqual({
        AND: [portfolioTeamRoleWhere(NOW), { team: { status: { not: 'INACTIVE' } } }],
      });
      // Not lost through a spread: the affiliation and the end date `OR` are still in the first part.
      expect(portfolioTeamRoleWhere(NOW)).toMatchObject({
        OR: expect.any(Array),
        team: { communityAffiliations: { some: { title: 'PL Portfolio' } } },
      });
      expect(JSON.stringify(team)).toContain('PL Portfolio');
      // Every user of the rule has it: the list, the people shown and the one gate.
      expect(candidatesRoleWhere(NOW)).toEqual({ AND: [team, { teamLead: true }] });
      expect(candidatesLaunchAudienceWhere(NOW)).toEqual({
        teamMemberRoles: { some: candidatesRoleWhere(NOW) },
      });
      expect(candidatesLaunchRecipientWhere(NOW).AND).toEqual([expect.anything(), candidatesLaunchAudienceWhere(NOW)]);
      expect(candidatesLaunchMemberWhere(NOW).AND).toEqual([expect.anything(), candidatesLaunchAudienceWhere(NOW)]);
    });

    describe('the modal read', () => {
      const env = { ...process.env };
      afterEach(() => {
        process.env = { ...env };
      });
      const modal = (roles: Role[], member: Record<string, unknown> = {}) => {
        process.env.CANDIDATES_LAUNCH_MODAL_ENABLED = 'true';
        const tables: InMemoryTables = {
          member: [
            {
              uid: 'm',
              name: 'Maya',
              uiFlags: null,
              deletedAt: null,
              memberApproval: { state: 'APPROVED' },
              ...member,
            },
          ],
          team: TEAMS,
          teamMemberRole: roles.map(({ team = 't-acme', ...role }) => ({
            memberUid: 'm',
            teamUid: team,
            teamLead: false,
            role: null,
            endDate: null,
            ...role,
          })),
        };
        const prisma = new InMemoryPrisma(tables).client() as never;
        const members = tables.member as Array<{
          uid: string;
          policyAssignmentsV2?: Array<{ policy: { code: string } }>;
        }>;
        return new CandidatePoolService(
          prisma,
          {
            findMemberByEmail: async () => ({ uid: 'm', email: 'm@x.test', name: 'Maya', isDirectoryAdmin: false }),
          } as never,
          {} as never,
          new CandidatesLaunchAudienceService(prisma),
          {} as never,
          candidatesViewAccess(members) as never
        ).announcement('m@x.test');
      };

      it('does not show for a lead only on a deleted team', async () => {
        await expect(modal([{ team: 't-gone', teamLead: true }])).resolves.toEqual({ show: false });
      });

      it('shows for a lead on a deleted and a live team', async () => {
        await expect(modal([{ team: 't-gone', teamLead: true }, { teamLead: true }])).resolves.toEqual({ show: true });
      });

      // LAB-3743: the modal read goes through the same gate as the email.
      it('shows for the lead mark, not for a title alone, and not for a Job Aspirant with either', async () => {
        for (const role of [{ teamLead: true }, { role: 'Founder' }, { role: 'Recruiter' }]) {
          await expect(modal([role])).resolves.toEqual({ show: 'teamLead' in role });
          await expect(modal([role], ASPIRANT)).resolves.toEqual({ show: false });
        }
      });

      it('does not show for a recruiter with a founder policy, or for a Job Aspirant with that policy', async () => {
        await expect(modal([{ role: 'Recruiter' }], FOUNDER_POLICY)).resolves.toEqual({ show: false });
        await expect(modal([{ role: 'Recruiter' }], policies('founder_plc_other', 'job_aspirant'))).resolves.toEqual({
          show: false,
        });
      });

      it('shows for two eligible roles on two teams, and not again once they closed it', async () => {
        const two = [{ role: 'Founder' }, { team: 't-beta', teamLead: true }];
        await expect(modal(two)).resolves.toEqual({ show: true });
        const closed = { uiFlags: { candidates_announcement: true } };
        await expect(modal(two, closed)).resolves.toEqual({ show: false });
      });
    });
  });
});

/** LAB-3743: the page and the announcement share one rule, so nobody gets an email to a page that refuses them. */
describe('who opens the Candidates page', () => {
  const GONE = 't-gone';
  /** `[roles, member fields, gets the email and the modal, teams that open the page]`; null: the page is closed. */
  const PEOPLE: Record<string, [Role[], Record<string, unknown>, boolean, string[] | null]> = {
    lead: [[{ teamLead: true }], {}, true, ['t-acme']],
    founder: [[{ role: 'Co-Founder' }], {}, false, null],
    recruiter: [[{ role: 'HIRING manager' }], {}, false, null],
    'founder of one team, lead of another': [
      [{ role: 'Founder' }, { team: 't-beta', teamLead: true }],
      {},
      true,
      // Only the led team: the reach-out email names it.
      ['t-beta'],
    ],
    'founder and recruiter roles on one team': [[{ role: 'Founder' }, { role: 'Recruiter' }], {}, false, null],
    'verified founder': [[{ role: 'Founder' }], { memberApproval: { state: 'VERIFIED' } }, false, null],
    'founder of a live and a deleted team': [
      [{ role: 'Founder' }, { team: GONE, role: 'Founder' }],
      {},
      false,
      null,
    ],
    'opted-out founder': [
      [{ role: 'Founder' }],
      { notificationSetting: { activationEmailsEnabled: false } },
      false,
      null,
    ],
    'lead of a live and a deleted team': [[{ teamLead: true }, { team: GONE, teamLead: true }], {}, true, ['t-acme']],
    'lead of a deleted team, founder of a live one': [
      [{ team: GONE, teamLead: true }, { role: 'Founder' }],
      {},
      false,
      null,
    ],
    'founders of two teams': [
      [{ role: 'Founder' }, { team: 't-beta', role: 'Founder' }],
      {},
      false,
      null,
    ],
    // The lead mark opens the page to nobody the announcement leaves out.
    'Job Aspirant lead': [[{ teamLead: true }], ASPIRANT, false, null],
    'Job Aspirant lead, founder elsewhere': [
      [{ teamLead: true }, { team: 't-beta', role: 'Founder' }],
      ASPIRANT,
      false,
      null,
    ],
    'lead of a deleted team': [[{ team: GONE, teamLead: true }], {}, false, null],
    'lead of a deleted team, engineer of a live one': [
      [{ team: GONE, teamLead: true }, { role: 'Engineer' }],
      {},
      false,
      null,
    ],
    'pending lead': [[{ teamLead: true }], { memberApproval: { state: 'PENDING' } }, false, null],
    'lead with no approval row': [[{ teamLead: true }], { memberApproval: null }, false, null],
    'lead with access level Rejected': [[{ teamLead: true }], { accessLevel: 'Rejected' }, false, null],
    'deleted lead': [[{ teamLead: true }], { deletedAt: YESTERDAY }, false, null],
    'service account lead': [[{ teamLead: true }], { isServiceAccount: true }, false, null],
    'Job Aspirant founder': [[{ role: 'Founder' }], ASPIRANT, false, null],
    'Job Aspirant recruiter': [[{ role: 'Recruiter' }], ASPIRANT, false, null],
    'founder of a deleted team': [[{ team: GONE, role: 'Founder' }], {}, false, null],
    'recruiter outside the Portfolio': [[{ team: 't-out', role: 'Recruiter' }], {}, false, null],
    'lead outside the Portfolio': [[{ team: 't-out', teamLead: true }], {}, false, null],
    'ended founder': [[{ role: 'Founder', endDate: YESTERDAY }], {}, false, null],
    'ended lead': [[{ teamLead: true, endDate: YESTERDAY }], {}, false, null],
    'pending founder': [[{ role: 'Founder' }], { memberApproval: { state: 'PENDING' } }, false, null],
    'founder with no approval row': [[{ role: 'Founder' }], { memberApproval: null }, false, null],
    'founder with access level Rejected': [[{ role: 'Founder' }], { accessLevel: 'Rejected' }, false, null],
    'service account founder': [[{ role: 'Founder' }], { isServiceAccount: true }, false, null],
    engineer: [[{ role: 'Founding Engineer' }], {}, false, null],
    'no role': [[], {}, false, null],
    'permission with no role': [[], FOUNDER_POLICY, false, []],
    'permission recruiter': [[{ role: 'Recruiter' }], FOUNDER_POLICY, false, []],
    'permission Job Aspirant': [[], policies('founder_plc_other', 'job_aspirant'), false, null],
    'pending permission': [[], { ...FOUNDER_POLICY, memberApproval: { state: 'PENDING' } }, false, null],
    'deleted permission': [[], { ...FOUNDER_POLICY, deletedAt: YESTERDAY }, false, null],
    'service account permission': [[], { ...FOUNDER_POLICY, isServiceAccount: true }, false, null],
    'permission with access level Rejected': [[], { ...FOUNDER_POLICY, accessLevel: 'Rejected' }, false, null],
    'permission lead': [[{ teamLead: true }], FOUNDER_POLICY, true, ['t-acme']],
    'investor policy': [[], policies('investor_pl'), false, null],
    // An admin gets in as an admin, with no team to filter by; the announcement still follows the role rule.
    'Directory Admin with no role': [[], { isDirectoryAdmin: true }, false, []],
    'Directory Admin who is a Job Aspirant': [[], { isDirectoryAdmin: true, ...ASPIRANT }, false, []],
    'Directory Admin who is a Job Aspirant lead': [
      [{ teamLead: true }],
      { isDirectoryAdmin: true, ...ASPIRANT },
      false,
      [],
    ],
    'Directory Admin who leads a deleted team': [
      [{ team: GONE, teamLead: true }],
      { isDirectoryAdmin: true },
      false,
      [],
    ],
    'Directory Admin who is a founder': [[{ role: 'Founder' }], { isDirectoryAdmin: true }, false, []],
  };
  const env = { ...process.env };
  beforeEach(() => {
    jest.useFakeTimers('modern').setSystemTime(NOW);
    process.env.CANDIDATES_LAUNCH_MODAL_ENABLED = 'true';
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
  });
  afterEach(() => {
    jest.useRealTimers();
    process.env = { ...env };
  });

  /** What the list reads of each Job Aspirant. */
  const POOL_FIELDS = { createdAt: YESTERDAY, customSkills: [], skills: [], experiences: [] };

  /** Everyone in one database, so a rule that forgets whose role it reads fails too. */
  function world() {
    const members = Object.entries(PEOPLE).map(([uid, [, fields]]) => ({
      uid,
      name: uid,
      email: uid,
      uiFlags: null,
      deletedAt: null,
      memberApproval: { state: 'APPROVED' },
      ...POOL_FIELDS,
      ...fields,
    }));
    const prisma = new InMemoryPrisma({
      // The pool has one aspirant whose CV they may ask for.
      member: [
        ...members,
        { uid: 'candidate', name: 'Candidate', email: 'c', deletedAt: null, ...POOL_FIELDS, ...ASPIRANT },
      ],
      team: TEAMS,
      teamMemberRole: Object.entries(PEOPLE).flatMap(([uid, [roles]]) =>
        roles.map(({ team = 't-acme', ...role }) => ({
          memberUid: uid,
          teamUid: team,
          teamLead: false,
          role: null,
          endDate: null,
          ...role,
        }))
      ),
      jobOpening: ['t-acme', GONE].map((teamUid) => ({
        uid: `job-${teamUid}`,
        roleTitle: 'Engineer',
        teamUid,
        status: 'NEW',
        inactiveAt: null,
        publishedAt: YESTERDAY,
      })),
    }).client() as never;
    const audience = new CandidatesLaunchAudienceService(prisma);
    const byEmail = async (email: string) => members.find((member) => member.uid === email) ?? null;
    const sendHtmlEmail = jest.fn().mockResolvedValue({});
    const pool = new CandidatePoolService(
      prisma,
      { findMemberByEmail: byEmail } as never,
      { sendHtmlEmail, isEmailServiceEnabled: () => true } as never,
      audience,
      {} as never,
      candidatesViewAccess(members) as never
    );
    return { audience, pool, sendHtmlEmail };
  }

  it.each(Object.entries(PEOPLE))('%s', async (uid, [, , announced, teams]) => {
    const { audience, pool } = world();
    await expect(audience.includes(uid, NOW)).resolves.toBe(announced);
    await expect(pool.announcement(uid)).resolves.toEqual({ show: announced });
    const access = await pool.access(uid);
    expect(access.canAccess).toBe(teams !== null);
    expect(access.leadTeams.map((team) => team.uid)).toEqual(teams ?? []);
    for (const team of access.leadTeams) {
      const open = team.uid === 't-beta' ? [] : [{ uid: `job-${team.uid}`, title: 'Engineer' }];
      expect(team.openRoles).toEqual(open);
    }
    // The list, the message and the CV follow the same rule. (An admin's CV access is the CV service's own.)
    const permitted =
      teams !== null &&
      Boolean(
        (PEOPLE[uid][1].policyAssignmentsV2 as Array<{ policy: { code: string } }> | undefined)?.some(({ policy }) =>
          CANDIDATES_VIEW_POLICIES.has(policy.code)
        )
      );
    await expect(pool.canViewAspirantCv(uid, 'candidate')).resolves.toBe((teams ?? []).length > 0 || permitted);
    if (teams === null) {
      await expect(pool.list(uid)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(pool.reachOut(uid, 'candidate', 'Hello')).rejects.toBeInstanceOf(ForbiddenException);
    } else {
      const { candidates, leadTeams } = await pool.list(uid);
      expect(candidates.map((candidate) => candidate.uid)).toContain('candidate');
      expect(leadTeams).toEqual(access.leadTeams);
      await expect(pool.reachOut(uid, 'candidate', 'Hello')).resolves.toEqual({ sent: true });
    }
  });

  it('opens to nobody else but the Directory Admins and candidates.view', async () => {
    const { pool } = world();
    for (const [uid, [, , , teams]] of Object.entries(PEOPLE)) {
      const { canAccess } = await pool.access(uid);
      expect([uid, canAccess]).toEqual([uid, teams !== null]);
    }
  });

  it('logs no access by a title alone, on the access check or elsewhere, since a title alone opens nothing', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { pool } = world();
    for (const uid of Object.keys(PEOPLE)) await pool.access(uid);
    expect(log.mock.calls).toEqual([]);
    log.mockClear();
    await expect(pool.list('founder')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(pool.canViewAspirantCv('founder', 'candidate')).resolves.toBe(false);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('opens to every person the announcement goes to', async () => {
    const { audience, pool } = world();
    const listed = (await audience.list(NOW)).filter((member) => !member.isJobAspirant);
    const expected = Object.entries(PEOPLE).filter(([, [, , announced]]) => announced);
    expect(listed.map((member) => member.uid).sort()).toEqual(expected.map(([uid]) => uid).sort());
    for (const { uid, teams } of listed) {
      const access = await pool.access(uid);
      expect([uid, access.canAccess]).toEqual([uid, true]);
      // A lead filters the page by the teams in the email.
      if (access.leadTeams.length > 0) {
        expect(access.leadTeams.map((team) => team.uid)).toEqual(expect.arrayContaining(teams.map((team) => team.uid)));
      }
    }
  });

  it('names the led team in the reach-out email of a person who is a founder of another', async () => {
    const { pool, sendHtmlEmail } = world();
    await pool.reachOut('founder of one team, lead of another', 'candidate', 'Hello');
    expect(sendHtmlEmail.mock.calls[0][0].subject).toContain('Beta');
  });
});
