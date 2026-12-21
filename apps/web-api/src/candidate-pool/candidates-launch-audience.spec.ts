import { InMemoryPrisma, type InMemoryTables } from '../pl-events/fixtures/in-memory-prisma';
import { CandidatesLaunchAudienceService } from './candidates-launch-audience.service';

/** LAB-3728: who gets the Candidates launch email and modal. The real `where` runs over in-memory rows. */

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

/** Whether `m` is in, asserted to be the same answer from both functions. */
async function isIn(service: CandidatesLaunchAudienceService): Promise<boolean> {
  const one = await service.includes('m', NOW);
  expect((await service.list(NOW)).map((member) => member.uid)).toEqual(one ? ['m'] : []);
  return one;
}

describe('the Candidates launch audience (LAB-3728)', () => {
  it.each<[string, Role[]]>([
    ['a lead with no role title', [{ teamLead: true, role: null }]],
    ['a lead with another title', [{ teamLead: true, role: 'CTO' }]],
    ['"Founder"', [{ role: 'Founder' }]],
    ['"Co-Founder"', [{ role: 'Co-Founder' }]],
    ['"cofounder"', [{ role: 'cofounder' }]],
    ['"FOUNDER"', [{ role: 'FOUNDER' }]],
    ['"CEO & co-founder"', [{ role: 'CEO & co-founder' }]],
    ['a founder role that ends tomorrow', [{ role: 'Founder', endDate: TOMORROW }]],
    ['a founder on a second team', [{ role: 'Engineer' }, { team: 't-beta', role: 'Founder' }]],
  ])('has %s of a Portfolio team', async (_label, roles) => {
    await expect(isIn(setup(roles))).resolves.toBe(true);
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
    await expect(isIn(setup(roles))).resolves.toBe(false);
  });

  it.each<[string, Record<string, unknown>, boolean]>([
    ['a verified member', { memberApproval: { state: 'VERIFIED' } }, true],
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
    await expect(isIn(setup([{ teamLead: true }], member))).resolves.toBe(expected);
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
