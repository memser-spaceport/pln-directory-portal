import { InMemoryPrisma, type InMemoryTables } from '../pl-events/fixtures/in-memory-prisma';
import { candidatesLaunchMemberWhere, candidatesLaunchRecipientWhere } from './candidates-launch-audience';
import { CandidatesLaunchAudienceService } from './candidates-launch-audience.service';

/**
 * LAB-3728: who gets the Candidates launch email and modal (`includes`: the team lead mark on a current role of a selected
 * team) and who is only listed for an admin to mark (`list`: a founder title is enough). The real `where` runs over
 * in-memory rows.
 */

const NOW = new Date('2026-12-21T12:00:00Z');
const YESTERDAY = new Date('2026-12-20T12:00:00Z');
const TOMORROW = new Date('2026-12-22T12:00:00Z');

type Role = { team?: string; teamLead?: boolean; role?: string | null; endDate?: Date | null };

const TEAMS = [
  { uid: 't-acme', name: 'Acme', communityAffiliations: [{ title: 'PL Portfolio' }] },
  { uid: 't-beta', name: 'Beta', communityAffiliations: [{ title: 'Other' }, { title: 'PL Portfolio' }] },
  { uid: 't-out', name: 'Outside', communityAffiliations: [{ title: 'Other' }] },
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
  ])('gets the email and is listed: %s', async (_label, roles) => {
    await expect(answers(setup(roles))).resolves.toEqual([true, true]);
  });

  it.each<[string, Role[]]>([
    ['"Founder"', [{ role: 'Founder' }]],
    ['"Co-Founder"', [{ role: 'Co-Founder' }]],
    ['"cofounder"', [{ role: 'cofounder' }]],
    ['"FOUNDER"', [{ role: 'FOUNDER' }]],
    ['"CEO & co-founder"', [{ role: 'CEO & co-founder' }]],
    ['a founder role that ends tomorrow', [{ role: 'Founder', endDate: TOMORROW }]],
    ['a founder on a second team', [{ role: 'Engineer' }, { team: 't-beta', role: 'Founder' }]],
    // The mark is on a team outside the Portfolio, the founder title on a Portfolio one: only the title counts.
    [
      'a lead of an outside team who is "Founder" of a Portfolio team',
      [{ team: 't-out', teamLead: true }, { role: 'Founder' }],
    ],
    // The mark ended, the title did not.
    [
      'an ended lead role next to a current "Founder" role',
      [{ teamLead: true, endDate: YESTERDAY }, { role: 'Founder' }],
    ],
  ])('is listed but gets no email: %s', async (_label, roles) => {
    await expect(answers(setup(roles))).resolves.toEqual([true, false]);
  });

  it.each<[string, Role[]]>([
    ['a member with no lead mark and no role title', [{ role: null }]],
    ['a member with another title', [{ role: 'Founding Engineer' }]],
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
    await expect(answers(setup([{ teamLead: true }], member))).resolves.toEqual([expected, expected]);
  });

  // The in-memory rows do not follow SQL's NULL rule (`not: 'Rejected'` drops a NULL column), so pin the clause itself.
  it('keeps an empty access level with an OR in the where, as every other activation email', () => {
    expect(candidatesLaunchMemberWhere(NOW).OR).toEqual([{ accessLevel: null }, { accessLevel: { not: 'Rejected' } }]);
    expect(candidatesLaunchRecipientWhere(NOW).OR).toEqual(candidatesLaunchMemberWhere(NOW).OR);
  });

  it('is about the asked member only', async () => {
    const service = setup([{ teamLead: true }]);
    await expect(service.includes('someone-else', NOW)).resolves.toBe(false);
    await expect(service.list(NOW, ['someone-else'])).resolves.toEqual([]);
    expect((await service.list(NOW, ['someone-else', 'm'])).map((member) => member.uid)).toEqual(['m']);
  });

  it('lists a person once, with each qualifying current team, by name, and why', async () => {
    const service = setup([
      { team: 't-beta', teamLead: true, role: 'Founder & CEO' },
      { team: 't-acme', teamLead: true, role: null },
      { team: 't-out', teamLead: true, role: 'Founder' },
    ]);
    await expect(service.list(NOW)).resolves.toEqual([
      {
        uid: 'm',
        name: 'Maya',
        teams: [
          { uid: 't-acme', name: 'Acme', reasons: ['lead'], role: null },
          { uid: 't-beta', name: 'Beta', reasons: ['lead', 'founder'], role: 'Founder & CEO' },
        ],
      },
    ]);
  });
});
