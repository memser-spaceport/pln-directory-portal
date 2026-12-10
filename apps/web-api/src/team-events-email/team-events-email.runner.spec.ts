import { Logger } from '@nestjs/common';
import { TeamEventsEmailRunResponseSchema } from 'libs/contracts/src/schema/team-events-email';
import { verifyActivationEmailStopToken } from '../activation-emails/activation-email-token.util';
import { ActivationEmailService } from '../activation-emails/activation-email.service';
import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import { TeamViewersEmailRunner } from '../team-viewers/team-viewers-email.runner';
import { TeamEventsEmailRunner } from './team-events-email.runner';
import { TeamEventsEmailService } from './team-events-email.service';

/**
 * F3 end to end over the in-memory Prisma, which evaluates the real `where` arguments: the real reads, F1's real lead
 * rule and the real `ActivationEmailService`. Only SES and PostHog are fakes.
 */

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

function setup(tables: {
  events?: Row[];
  teams?: Row[];
  members?: Row[];
  roles?: Row[];
  guests?: Row[];
  associations?: Row[];
  sends?: Row[];
}) {
  const db = new InMemoryPrisma({
    pLEvent: tables.events ?? [event('e1')],
    team: tables.teams ?? [team('acme')],
    member: tables.members ?? [member('maria')],
    teamMemberRole: tables.roles ?? [role('acme', 'maria')],
    pLEventGuest: tables.guests ?? [],
    pLEventAssociation: tables.associations ?? [],
    ...({ activationEmailSend: tables.sends ?? [] } as object),
  });
  const prisma = {
    ...db.client(),
    activationEmailSend: db.delegate('activationEmailSend'),
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(prisma),
  };
  const aws = { isEmailServiceEnabled: jest.fn(() => true), sendHtmlEmail: jest.fn().mockResolvedValue({}) };
  const analytics = { trackEvent: jest.fn().mockResolvedValue(undefined) };
  const send = new ActivationEmailService(prisma as never, aws as never, analytics as never);
  const f1 = new TeamViewersEmailRunner(prisma as never, {} as never, send, aws as never);
  const reads = new TeamEventsEmailService(prisma as never);
  const runner = new TeamEventsEmailRunner(prisma as never, reads, f1, send, aws as never);
  const mails = () => aws.sendHtmlEmail.mock.calls.map(([mail]) => ({ to: mail.to[0], subject: mail.subject }));
  return { runner, aws, analytics, mails, sends: () => db.all('activationEmailSend') };
}

const TO_MARIA = [{ to: 'maria@example.com', subject: 'Is acme going to Event e1?' }];

describe('TeamEventsEmailRunner (LAB-3599)', () => {
  const env = { ...process.env };
  let logged: string[];
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
    process.env.WEB_API_BASE_URL = 'https://api.example.com';
    process.env.ACTIVATION_EMAIL_TOKEN_SECRET = 'test-secret';
    process.env.ACTIVATION_EMAIL_DRY_RUN = 'false';
    process.env.LABOS_EMAIL = 'labos@example.com';
    delete process.env.ACTIVATION_F3_TEAM_UIDS;
    logged = [];
    jest.spyOn(Logger.prototype, 'log').mockImplementation((message) => void logged.push(String(message)));
  });
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  describe('which events match', () => {
    it('sends F3 to the lead of a team in the event’s city, records and tracks it, and copies nobody', async () => {
      const { runner, aws, analytics, mails, sends } = setup({});
      const result = await runner.run({}, NOW);
      expect(mails()).toEqual(TO_MARIA);
      expect(aws.sendHtmlEmail.mock.calls[0][0].bcc).toEqual([]);
      expect(sends()).toEqual([
        expect.objectContaining({ memberUid: 'maria', kind: 'team-events', teamUid: 'acme', sentAt: NOW }),
      ]);
      expect(analytics.trackEvent).toHaveBeenCalledWith({
        name: 'activation-email-sent',
        distinctId: 'maria',
        properties: { kind: 'team-events', teamUid: 'acme', eventCount: 1, shownCount: 1, cityMatchCount: 1 },
      });
      expect(result).toEqual({
        mode: 'send',
        teams: [
          {
            teamUid: 'acme',
            teamName: 'acme',
            status: 'ran',
            events: [{ uid: 'e1', name: 'Event e1', startDate: '2026-12-21T09:00:00.000Z', matchedBy: 'city' }],
            recipients: [{ memberUid: 'maria', status: 'sent' }],
          },
        ],
      });
    });

    it('sends F3 for an event in one of the team’s focus areas', async () => {
      const { runner, mails } = setup({
        events: [event('e1', { tags: ['FA3'], location: { location: 'Berlin', timezone: null } })],
        teams: [
          team('acme', {
            location: null,
            locations: [],
            teamFocusAreas: [{ focusArea: { title: 'Robotics' }, ancestorArea: { title: 'AI & Robotics' } }],
          }),
        ],
      });
      await runner.run({}, NOW);
      expect(mails()).toEqual(TO_MARIA);
    });

    it.each([
      ['exactly 30 days out', { startDate: inDays(30), endDate: inDays(31) }, 1],
      ['31 days out', { startDate: inDays(31), endDate: inDays(32) }, 0],
      ['a moment past 30 days', { startDate: new Date(inDays(30).getTime() + 1), endDate: inDays(32) }, 0],
      ['already started', { startDate: inDays(-1), endDate: inDays(2) }, 0],
      ['waiting for approval', { status: 'PENDING' }, 0],
      ['deleted', { isDeleted: true }, 0],
      ['without a gathering, so nobody can be going', { locationUid: null, venueAddress: 'Lisbon' }, 0],
    ])('an event %s: %j', async (_label, over, emails) => {
      const { runner, mails } = setup({ events: [event('e1', over)] });
      await runner.run({}, NOW);
      expect(mails()).toHaveLength(emails);
    });

    it('needs no attendance, and reads no team when no event is near', async () => {
      const { runner, mails } = setup({ events: [] });
      await expect(runner.run({}, NOW)).resolves.toEqual({ mode: 'send', teams: [] });
      expect(mails()).toEqual([]);
    });
  });

  describe('a team that lists an upcoming event', () => {
    const teammate = {
      members: [member('maria'), member('bob')],
      roles: [role('acme', 'maria'), role('acme', 'bob', { teamLead: false })],
    };
    const far = event('far', { startDate: inDays(90), endDate: inDays(91) });

    it('does not get F3 when a current member is going to an event that has not ended', async () => {
      const { runner, mails } = setup({ ...teammate, events: [event('e1'), far], guests: [going('bob', 'far')] });
      await runner.run({}, NOW);
      expect(mails()).toEqual([]);
      const { runner: again } = setup({ ...teammate, events: [event('e1'), far], guests: [going('bob', 'far')] });
      const report = await again.run({ teamUids: ['acme'] }, NOW);
      expect(report.teams[0]).toEqual(expect.objectContaining({ status: 'lists-events', recipients: [] }));
    });

    it('does not get F3 when the team hosts one, though nobody is marked as going', async () => {
      const { runner, mails } = setup({ associations: [{ eventUid: 'e1', teamUid: 'acme', role: 'HOST' }] });
      await runner.run({}, NOW);
      expect(mails()).toEqual([]);
    });

    const ended = event('old', { startDate: inDays(-9), endDate: inDays(-8) });
    it.each<[string, Parameters<typeof setup>[0]]>([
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
    ])('still gets F3 when %s', async (_label, tables) => {
      const { runner, mails } = setup({ ...teammate, ...tables });
      await runner.run({}, NOW);
      expect(mails()).toEqual(TO_MARIA);
    });
  });

  describe('who gets it: the F1 lead rule', () => {
    it('a lead who used LabOS today and edited their profile yesterday still gets it', async () => {
      const activity = { lastSeenAt: NOW, profileUpdatedAt: inDays(-1) };
      const { runner, mails } = setup({ members: [member('maria', { activity })] });
      await runner.run({}, NOW);
      expect(mails()).toEqual(TO_MARIA);
    });

    it.each<[string, Parameters<typeof setup>[0]]>([
      ['a member who is not a lead', { roles: [role('acme', 'maria', { teamLead: false })] }],
      ['a lead whose role ended', { roles: [role('acme', 'maria', { endDate: inDays(-1) })] }],
      ['a deleted lead', { members: [member('maria', { deletedAt: NOW })] }],
      ['a lead with access level Rejected', { members: [member('maria', { accessLevel: 'Rejected' })] }],
      ['a lead with approval REJECTED', { members: [member('maria', { memberApproval: { state: 'REJECTED' } })] }],
      ['a lead of an INACTIVE team', { teams: [team('acme', { status: 'INACTIVE' })] }],
    ])('not %s', async (_label, tables) => {
      const { runner, mails } = setup(tables);
      await runner.run({}, NOW);
      expect(mails()).toEqual([]);
    });
  });

  describe('only public teams', () => {
    it('skips an L0 team with team-not-public, sends about the others, and logs how many', async () => {
      const { runner, mails } = setup({
        teams: [team('acme', { accessLevel: 'L0' }), team('beta')],
        members: [member('maria'), member('bob')],
        roles: [role('acme', 'maria'), role('beta', 'bob')],
      });
      const result = await runner.run({}, NOW);
      expect(mails()).toEqual([{ to: 'bob@example.com', subject: 'Is beta going to Event e1?' }]);
      expect(result.teams.map((item) => [item.teamUid, item.status, item.recipients.length])).toEqual([
        ['acme', 'team-not-public', 0],
        ['beta', 'ran', 1],
      ]);
      expect(logged).toContain(
        'F3 run: 1 events, 2 teams with a match, team-not-public=1, lists-events=0, 1 left, 1 leads; sent=1'
      );
    });

    it('sends about a team with no access level', async () => {
      const { runner, mails } = setup({ teams: [team('acme', { accessLevel: null })] });
      await runner.run({}, NOW);
      expect(mails()).toEqual(TO_MARIA);
    });
  });

  describe('the send rules', () => {
    const sent = (kind: string, teamUid: string | null, sentAt: string): Row => ({
      uid: `${kind}-${sentAt}`,
      memberUid: 'maria',
      kind,
      teamUid,
      sentAt: new Date(sentAt),
    });

    it('skips the same lead and team on the 29th UTC date before today, sends on the 30th', async () => {
      const inside = setup({ sends: [sent('team-events', 'acme', '2026-11-12T00:00:00Z')] });
      const result = await inside.runner.run({}, NOW);
      expect(inside.mails()).toEqual([]);
      expect(result.teams[0].recipients).toEqual([{ memberUid: 'maria', status: 'skipped', reason: 'cap' }]);

      const outside = setup({ sends: [sent('team-events', 'acme', '2026-11-11T23:59:59Z')] });
      await outside.runner.run({}, NOW);
      expect(outside.mails()).toEqual(TO_MARIA);
    });

    it('does not count an F3 to another lead of the team, or another kind about it', async () => {
      const { runner, mails } = setup({
        sends: [
          { ...sent('team-events', 'acme', '2026-12-01T09:00:00Z'), memberUid: 'bob' },
          sent('team-viewers', 'acme', '2026-12-01T09:00:00Z'),
        ],
      });
      await runner.run({}, NOW);
      expect(mails()).toEqual(TO_MARIA);
    });

    const two = {
      teams: [team('acme'), team('beta')],
      roles: [role('acme', 'maria'), role('beta', 'maria')],
    };

    it('skips a lead who got another activation email two days ago with cap, and tries no other team', async () => {
      const { runner, mails } = setup({ ...two, sends: [sent('member-viewers', null, '2026-12-09T09:00:00Z')] });
      const result = await runner.run({}, NOW);
      expect(mails()).toEqual([]);
      expect(result.teams.map((item) => item.recipients)).toEqual([
        [{ memberUid: 'maria', status: 'skipped', reason: 'cap' }],
        [{ memberUid: 'maria', status: 'not-sent' }],
      ]);
    });

    it.each(['2026-12-01T09:00:00Z', '2026-11-12T00:00:00Z'])(
      'sends about the next team when the first one was mailed on %s',
      async (sentAt) => {
        const { runner, mails } = setup({ ...two, sends: [sent('team-events', 'acme', sentAt)] });
        await runner.run({}, NOW);
        expect(mails()).toEqual([{ to: 'maria@example.com', subject: 'Is beta going to Event e1?' }]);
      }
    );

    it('sends one email to a lead of two teams, about the one with a city match', async () => {
      const neuro = [{ focusArea: { title: 'Neurotech' }, ancestorArea: { title: 'Neurotech' } }];
      const { runner, mails } = setup({
        ...two,
        events: [event('e1'), event('soon', { tags: ['FA4'], startDate: inDays(2), location: null })],
        teams: [team('acme', { location: null, locations: [], teamFocusAreas: neuro }), team('beta')],
      });
      await runner.run({}, NOW);
      expect(mails()).toEqual([{ to: 'maria@example.com', subject: 'Is beta going to Event e1?' }]);
    });

    it('a failed send for one lead does not stop the others', async () => {
      const { runner, aws } = setup({
        members: [member('maria'), member('zed')],
        roles: [role('acme', 'maria'), role('acme', 'zed')],
      });
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      aws.sendHtmlEmail.mockRejectedValueOnce(new Error('SES down'));
      const result = await runner.run({}, NOW);
      expect(result.teams[0].recipients.map((item) => item.status)).toEqual(['failed', 'sent']);
    });
  });

  it('greets the lead by name, shows 3 of 4 events and tracks both counts', async () => {
    const events = [1, 2, 3, 4].map((day) => event(`e${day}`, { startDate: inDays(day), endDate: inDays(day + 1) }));
    const { runner, aws, analytics } = setup({ events });
    await runner.run({}, NOW);
    const { text } = aws.sendHtmlEmail.mock.calls[0][0];
    expect(text).toContain('Hi maria,');
    expect(text.match(/Mark as going/g)).toHaveLength(3);
    expect(analytics.trackEvent.mock.calls[0][0].properties).toEqual(
      expect.objectContaining({ eventCount: 4, shownCount: 3, cityMatchCount: 4 })
    );
  });

  it('a dry run logs the lead, the team and the events, and sends and records nothing', async () => {
    delete process.env.ACTIVATION_EMAIL_DRY_RUN;
    const { runner, mails, sends } = setup({});
    const result = await runner.run({}, NOW);
    expect(result.mode).toBe('dry-run');
    expect(mails()).toEqual([]);
    expect(sends()).toEqual([]);
    expect(logged).toContain('F3 dry-run member maria, team acme "acme", events: e1 "Event e1" (city)');
  });

  it('looks only at ACTIVATION_F3_TEAM_UIDS when it is set; the service route ignores it', async () => {
    process.env.ACTIVATION_F3_TEAM_UIDS = 'beta';
    const { runner, mails } = setup({});
    await runner.run({}, NOW);
    expect(mails()).toEqual([]);
    await runner.run({ teamUids: ['acme'] }, NOW);
    expect(mails()).toEqual(TO_MARIA);
  });

  it('renders for QA without sending, with a working Unsubscribe link, and reports why a team does not run', async () => {
    const { runner, mails, sends } = setup({
      teams: [team('acme'), team('porto', { location: 'Porto', locations: ['Porto'] }), team('empty')],
      associations: [{ eventUid: 'e1', teamUid: 'acme', role: 'HOST' }],
    });
    const uids = ['acme', 'porto', 'empty', 'ghost'];
    const result = TeamEventsEmailRunResponseSchema.parse(await runner.run({ teamUids: uids, renderOnly: true }, NOW));
    expect(result.mode).toBe('render');
    expect(result.teams.map((item) => [item.teamUid, item.status, Boolean(item.email)])).toEqual([
      ['acme', 'lists-events', true],
      ['porto', 'no-matching-events', false],
      ['empty', 'no-leads', true],
      ['ghost', 'unknown-team', false],
    ]);
    expect(result.teams[0].recipients).toEqual([{ memberUid: 'maria', status: 'rendered' }]);
    const html = result.teams[0].email?.html ?? '';
    const token = decodeURIComponent(/settings\/email\/stop\?token=([^&"]+)/.exec(html)?.[1] ?? '');
    expect(verifyActivationEmailStopToken(token, NOW.getTime())).toEqual(
      expect.objectContaining({ memberUid: 'maria' })
    );
    expect(mails()).toEqual([]);
    expect(sends()).toEqual([]);
  });
});
