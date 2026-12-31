import {
  adminTeamUids,
  leadingTeamUids,
  opensTeamRight,
  TeamRight,
  teamStanding,
  userHasTeamRight,
} from './team-rights';

const FUTURE = new Date('2099-01-01');
const PAST = new Date('2020-01-01');

describe('team rights (LAB-3814)', () => {
  // right, lead, team admin, member
  it.each<[TeamRight, boolean, boolean, boolean]>([
    ['editTeam', true, true, false],
    ['manageMembers', true, true, false],
    ['manageAttendance', true, true, false],
    ['manageJobs', true, true, false],
    ['changeRoles', true, false, false],
    ['makeTeamAdmin', true, true, false],
    ['setApplicantEmail', true, false, false],
  ])('%s: lead %s, team admin %s, member %s', (right, lead, admin, member) => {
    expect([opensTeamRight('lead', right), opensTeamRight('admin', right), opensTeamRight('member', right)]).toEqual([
      lead,
      admin,
      member,
    ]);
    expect(opensTeamRight(null, right)).toBe(false);
    expect(userHasTeamRight({ isDirectoryAdmin: true }, 'team-1', right)).toBe(true);
    expect(userHasTeamRight({ leadingTeams: ['team-1'] }, 'team-1', right)).toBe(lead);
    expect(userHasTeamRight({ adminTeams: ['team-1'] }, 'team-1', right)).toBe(admin);
    expect(userHasTeamRight({ leadingTeams: ['team-2'], adminTeams: ['team-2'] }, 'team-1', right)).toBe(false);
    expect(userHasTeamRight(null, 'team-1', right)).toBe(false);
  });

  it.each([
    ['no row', null, null],
    ['a lead', { teamLead: true }, 'lead'],
    ['a lead whose role ends later', { teamLead: true, endDate: FUTURE }, 'lead'],
    ['a lead whose role ended', { teamLead: true, endDate: PAST }, null],
    ['a team admin', { teamLead: false, teamAdmin: true }, 'admin'],
    ['a team admin whose role ends later', { teamAdmin: true, endDate: FUTURE }, 'admin'],
    ['a team admin whose role ended', { teamAdmin: true, endDate: PAST }, null],
    ['a member', { teamLead: false, teamAdmin: false, endDate: null }, 'member'],
    ['a former member', { endDate: PAST }, null],
  ])('reads the role of %s', (_label, row, expected) => {
    expect(teamStanding(row)).toBe(expected);
  });

  it('lists the teams a member leads now', () => {
    const rows = [
      { teamUid: 'led', teamLead: true, endDate: null },
      { teamUid: 'led-until-later', teamLead: true, endDate: FUTURE },
      { teamUid: 'led-before', teamLead: true, endDate: PAST },
      { teamUid: 'administered', teamAdmin: true },
    ];
    expect(leadingTeamUids(rows)).toEqual(['led', 'led-until-later']);
    expect(leadingTeamUids(undefined)).toEqual([]);
  });

  it('lists the teams a member administers, without the ones they lead or left', () => {
    const rows = [
      { teamUid: 'led', teamLead: true, teamAdmin: false },
      { teamUid: 'administered', teamLead: false, teamAdmin: true },
      { teamUid: 'left', teamLead: false, teamAdmin: true, endDate: PAST },
      { teamUid: 'plain', teamLead: false, teamAdmin: false },
    ];
    expect(adminTeamUids(rows)).toEqual(['administered']);
    expect(adminTeamUids(undefined)).toEqual([]);
  });
});
