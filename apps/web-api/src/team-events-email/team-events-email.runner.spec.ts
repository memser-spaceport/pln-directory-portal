import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import { TeamEventsEmailRunner } from './team-events-email.runner';
import { TeamEventsEmailService } from './team-events-email.service';

/** The F3 rule over the in-memory Prisma, which evaluates the real `where` arguments of the real reads. */

const NOW = new Date('2026-12-11T09:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const inDays = (days: number) => new Date(NOW.getTime() + days * DAY);

type Row = Record<string, unknown>;

const event = (uid: string, over: Row = {}): Row => ({
  uid,
  name: `Event ${uid}`,
  startDate: inDays(10),
  endDate: inDays(12),
  timezone: 'UTC',
  format: 'IN_PERSON',
  tags: [],
  venueAddress: null,
  locationUid: 'loc',
  location: { location: 'Lisbon, Portugal', timezone: null },
  pLEventLocationAssociation: null,
  ...over,
});

const team = (uid: string, over: Row = {}): Row => ({
  uid,
  name: uid,
  status: 'ACTIVE',
  accessLevel: 'L1',
  location: 'Lisbon',
  locations: ['Lisbon'],
  teamFocusAreas: [],
  ...over,
});

const member = (uid: string, over: Row = {}): Row => ({
  uid,
  name: `${uid} Person`,
  email: `${uid}@example.com`,
  deletedAt: null,
  accessLevel: 'L4',
  memberApproval: { state: 'APPROVED' },
  notificationSetting: null,
  activity: null,
  ...over,
});

const role = (teamUid: string, memberUid: string, over: Row = {}): Row => ({
  teamUid,
  memberUid,
  teamLead: true,
  endDate: null,
  ...over,
});

const going = (memberUid: string, eventUid: string, over: Row = {}): Row => ({
  memberUid,
  eventUid,
  showOnProfile: true,
  ...over,
});

type Tables = { events?: Row[]; teams?: Row[]; roles?: Row[]; guests?: Row[]; associations?: Row[] };

function setup(tables: Tables) {
  const db = new InMemoryPrisma({
    pLEvent: tables.events ?? [event('e1')],
    team: tables.teams ?? [team('acme')],
    member: [member('maria'), member('bob')],
    teamMemberRole: tables.roles ?? [role('acme', 'maria'), role('acme', 'bob', { teamLead: false })],
    pLEventGuest: tables.guests ?? [],
    pLEventAssociation: tables.associations ?? [],
  });
  return new TeamEventsEmailRunner(new TeamEventsEmailService(db.client() as never));
}

/** Each checked team's first failed check; null when the rule applies. */
const failed = async (rule: TeamEventsEmailRunner, teamUids: string[] | null = null) =>
  Object.fromEntries([...(await rule.eligibility(teamUids, NOW))].map(([uid, entry]) => [uid, entry.failed]));

describe('TeamEventsEmailRunner (LAB-3599)', () => {
  describe('which events match', () => {
    it('applies to a team in the event’s city, with the matching event', async () => {
      const acme = (await setup({}).eligibility(null, NOW)).get('acme');
      expect(acme).toEqual({
        team: expect.objectContaining({ uid: 'acme', name: 'acme' }),
        matches: [{ event: expect.objectContaining({ uid: 'e1' }), matchedBy: 'city', place: 'Lisbon' }],
        failed: null,
      });
    });

    it('applies to a team with a focus area of the event', async () => {
      const rule = setup({
        events: [event('e1', { tags: ['FA3'], location: { location: 'Berlin', timezone: null } })],
        teams: [
          team('acme', {
            location: null,
            locations: [],
            teamFocusAreas: [{ focusArea: { title: 'Robotics' }, ancestorArea: { title: 'AI & Robotics' } }],
          }),
        ],
      });
      const acme = (await rule.eligibility(null, NOW)).get('acme');
      expect(acme?.failed).toBeNull();
      expect(acme?.matches.map(({ matchedBy }) => matchedBy)).toEqual(['focus-area']);
    });

    it('gives every matching event, the soonest first', async () => {
      const events = [3, 1, 2].map((day) => event(`e${day}`, { startDate: inDays(day), endDate: inDays(day + 1) }));
      const acme = (await setup({ events }).eligibility(null, NOW)).get('acme');
      expect(acme?.matches.map((match) => match.event.uid)).toEqual(['e1', 'e2', 'e3']);
    });

    it.each([
      ['exactly 30 days out', { startDate: inDays(30), endDate: inDays(31) }, null],
      ['31 days out', { startDate: inDays(31), endDate: inDays(32) }, 'no-matching-events'],
      [
        'a moment past 30 days',
        { startDate: new Date(inDays(30).getTime() + 1), endDate: inDays(32) },
        'no-matching-events',
      ],
      ['already started', { startDate: inDays(-1), endDate: inDays(2) }, 'no-matching-events'],
      ['waiting for approval', { status: 'PENDING' }, 'no-matching-events'],
      ['deleted', { isDeleted: true }, 'no-matching-events'],
      [
        'without a gathering, so nobody can be going',
        { locationUid: null, venueAddress: 'Lisbon' },
        'no-matching-events',
      ],
    ])('an event %s: %j gives %s', async (_label, over, expected) => {
      expect(await failed(setup({ events: [event('e1', over)] }))).toEqual({ acme: expected });
    });
  });

  describe('a team that lists an upcoming event', () => {
    const far = event('far', { startDate: inDays(90), endDate: inDays(91) });

    it('is out when a current member is going to an event that has not ended', async () => {
      const rule = setup({ events: [event('e1'), far], guests: [going('bob', 'far')] });
      expect(await failed(rule)).toEqual({ acme: 'lists-events' });
    });

    it('is out when the team hosts one, though nobody is marked as going', async () => {
      const rule = setup({ associations: [{ eventUid: 'e1', teamUid: 'acme', role: 'HOST' }] });
      expect(await failed(rule)).toEqual({ acme: 'lists-events' });
    });

    const ended = event('old', { startDate: inDays(-9), endDate: inDays(-8) });
    it.each<[string, Tables]>([
      ['it ended', { events: [event('e1'), ended], guests: [going('bob', 'old')] }],
      ['the member hides it from the profile', { guests: [going('bob', 'e1', { showOnProfile: false })] }],
      ['it is deleted', { events: [event('e1'), { ...far, isDeleted: true }], guests: [going('bob', 'far')] }],
      [
        'the member left the team',
        {
          roles: [role('acme', 'maria'), role('acme', 'bob', { teamLead: false, endDate: inDays(-1) })],
          guests: [going('bob', 'e1')],
        },
      ],
      [
        'the event it hosts is deleted',
        {
          events: [event('e1'), { ...far, isDeleted: true }],
          associations: [{ eventUid: 'far', teamUid: 'acme', role: 'HOST' }],
        },
      ],
      [
        'the event it hosts waits for approval',
        {
          events: [event('e1'), { ...far, status: 'PENDING' }],
          associations: [{ eventUid: 'far', teamUid: 'acme', role: 'HOST' }],
        },
      ],
      [
        'it is an event the team hosted in the past',
        { events: [event('e1'), ended], associations: [{ eventUid: 'old', teamUid: 'acme', role: 'HOST' }] },
      ],
    ])('is still in when %s', async (_label, tables) => {
      expect(await failed(setup(tables))).toEqual({ acme: null });
    });
  });

  it('is only for public teams; no access level counts as public', async () => {
    const rule = setup({
      teams: [team('hidden', { accessLevel: 'L0' }), team('none', { accessLevel: null })],
      associations: [{ eventUid: 'e1', teamUid: 'hidden', role: 'HOST' }],
    });
    expect(await failed(rule)).toEqual({ hidden: 'team-not-public', none: null });
  });

  it('checks only the given teams, and leaves out one that is INACTIVE or does not exist', async () => {
    const rule = setup({
      teams: [
        team('acme'),
        team('beta'),
        team('porto', { location: 'Porto', locations: ['Porto'] }),
        team('gone', { status: 'INACTIVE' }),
      ],
    });
    expect(await failed(rule, ['acme', 'porto', 'gone', 'ghost'])).toEqual({
      acme: null,
      porto: 'no-matching-events',
    });
  });
});
