// The helper modules the tool imports pull in services whose module graph jest cannot load; they are stubbed, as in
// mcp-write-tools.spec.ts. The tool and PLEventWriteService are real.
jest.mock('../team-news/team-news.service', () => ({ TeamNewsService: jest.fn() }));
jest.mock('../team-news/team-news-query.service', () => ({ TeamNewsQueryService: jest.fn() }));
jest.mock('../members/members.service', () => ({ MembersService: jest.fn() }));
jest.mock('../members/members.hooks.service', () => ({ MembersHooksService: jest.fn() }));
jest.mock('../members/investor-profile.service', () => ({ InvestorProfileService: jest.fn() }));
jest.mock('../notification-settings/notification-settings.service', () => ({ NotificationSettingsService: jest.fn() }));
jest.mock('../pl-events/pl-event-guests.service', () => ({ PLEventGuestsService: jest.fn() }));
jest.mock('../pl-events/pl-event-locations.service', () => ({ PLEventLocationsService: jest.fn() }));
jest.mock('../teams/teams.service', () => ({ TeamsService: jest.fn() }));
jest.mock('../projects/projects.service', () => ({ ProjectsService: jest.fn() }));
jest.mock('../team-enrichment/team-enrichment.service', () => ({ TeamEnrichmentService: jest.fn() }));
jest.mock('../shared/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../shared/log.service', () => ({ LogService: class {} }));
jest.mock('../utils/cache/cache.service', () => ({ CacheService: class {} }));
jest.mock('../pl-events/push/irl-gathering-push-candidates.service', () => ({
  IrlGatheringPushCandidatesService: class {},
}));
jest.mock('../access-control-v2/services/access-control-v2.service', () => ({ AccessControlV2Service: class {} }));

import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import { PLEventWriteService } from '../pl-events/pl-event-write.service';
import { submitEventTool } from './mcp-event-submit-tool';
import { McpActorContext } from './mcp-tools';

const CTX: McpActorContext = {
  memberUid: 'm-1',
  name: 'Ada',
  email: 'ada@example.com',
  permissions: new Set(),
  authorizationUid: 'auth-1',
  clientName: 'Claude Code',
  agentAccess: 'write',
};

const ARGS = {
  event_name: 'Lisbon Builders Night',
  start_date: '2027-07-24T18:00:00+01:00',
  end_date: '2027-07-24T21:00:00+01:00',
  timezone: 'Europe/Lisbon',
  format: 'IN_PERSON',
  tags: ['Networking Event'],
  host_name: 'Protocol Labs',
  city: 'Lisbon',
  country: 'Portugal',
};

function setup(forumAccess: boolean) {
  const db = new InMemoryPrisma({
    // Visible members and teams, as the form's host suggestions read them (LAB-3655).
    member: [
      { uid: 'm-1', name: 'Ada', isServiceAccount: false, deletedAt: null, memberApproval: { state: 'APPROVED' } },
      {
        uid: 'm-2',
        name: 'Grace Hopper',
        isServiceAccount: false,
        deletedAt: null,
        memberApproval: { state: 'APPROVED' },
      },
    ],
    team: [
      { uid: 't-1', name: 'Protocol Labs', status: 'ACTIVE', accessLevel: 'L1' },
      { uid: 't-2', name: 'Filecoin Foundation', status: 'ACTIVE', accessLevel: 'L1' },
    ],
    image: [{ uid: 'img-1' }],
  });
  const images = { upload: jest.fn(async () => ({ image: { uid: 'img-1', url: 'https://cdn/logo.png' } })) };
  const eventsService = { submitPLEvent: jest.fn(async () => ({ event_id: 'remote-1' })) };
  const eventWrite = new PLEventWriteService(
    db.client() as any,
    { info: jest.fn(), error: jest.fn() } as any,
    { reset: jest.fn() } as any,
    { refreshCandidatesForEvents: jest.fn(async () => undefined) } as any,
    { hasPermission: jest.fn(async () => ({ allowed: forumAccess })) } as any
  );
  const tool = submitEventTool({
    events: eventsService as any,
    eventWrite,
    prisma: db.client() as any,
    images: images as any,
  });
  return { tool, db, eventsService, images };
}

describe('MCP submit_event (LAB-3325)', () => {
  const flag = process.env.EVENTS_LOCAL_SUBMIT_ENABLED;
  afterEach(() => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = flag;
  });

  it('stores a local event with the caller as submitter and does not call the events service', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db, eventsService } = setup(false);

    const result: any = await tool.execute(CTX, { ...ARGS });

    const [event] = db.all('pLEvent');
    expect(event).toMatchObject({
      name: 'Lisbon Builders Night',
      submitterUid: 'm-1',
      status: 'PENDING',
      format: 'IN_PERSON',
      tags: ['Networking Event'],
      hostName: 'Protocol Labs',
      timezone: 'Europe/Lisbon',
    });
    expect(event.locationUid).toBeTruthy();
    expect(result).toEqual({
      submitted: true,
      published: false,
      message: 'The event waits for admin approval. It shows in My Submissions with its status.',
      event: { uid: event.uid, status: 'PENDING', event_name: 'Lisbon Builders Night' },
    });
    expect(eventsService.submitPLEvent).not.toHaveBeenCalled();
  });

  it('publishes a forum member at once', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(true);
    const result: any = await tool.execute(CTX, { ...ARGS });
    expect(result.published).toBe(true);
    expect(db.all('pLEvent')[0].status).toBe('APPROVED');
  });

  it('refuses a submission that lacks what the form requires, and stores nothing', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(true);
    await expect(tool.execute(CTX, { ...ARGS, tags: [], host_name: undefined })).rejects.toThrow(/tags: .*host_name: /);
    await expect(tool.execute(CTX, { ...ARGS, surprise: true })).rejects.toThrow();
    expect(db.all('pLEvent')).toHaveLength(0);
  });

  it.each([
    ['event_name', 'event_name: is required'],
    ['start_date', 'start_date: is required'],
    ['end_date', 'end_date: end_date is required'],
    ['timezone', 'timezone: timezone is required'],
    ['format', 'format: format is required'],
    ['tags', 'tags: at least one tag is required'],
    ['host_name', 'host_name: host_name is required'],
  ])('LAB-3620: a missing %s gets the form error and stores nothing', async (field, message) => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(true);
    const args: Record<string, unknown> = { ...ARGS };
    delete args[field];
    await expect(tool.execute(CTX, args)).rejects.toThrow(message);
    expect(db.all('pLEvent')).toHaveLength(0);
  });

  it('LAB-3620: an end before the start gets the form error', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(true);
    const error = await tool.execute(CTX, { ...ARGS, end_date: '2027-07-24T17:00:00+01:00' }).catch((e) => e);
    expect(error.message).toBe('end_date: end_date is before start_date');
    expect(db.all('pLEvent')).toHaveLength(0);
  });

  it('LAB-3690: stores a member host and a team host as links, the way the form stores a picked host', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(false);
    const { host_name, ...rest } = ARGS;
    await tool.execute(CTX, { ...rest, host_member_uid: 'm-2' });
    await tool.execute(CTX, { ...rest, event_name: 'Team night', host_team_uid: 't-1' });
    const [byMember, byTeam] = db.all('pLEvent');
    expect(byMember.hostName).toBe('Grace Hopper');
    expect(byMember.privateDetails.hostLink).toEqual({ kind: 'member', uid: 'm-2', name: 'Grace Hopper' });
    expect(byTeam.hostName).toBe('Protocol Labs');
    expect(byTeam.privateDetails.hostLink).toEqual({ kind: 'team', uid: 't-1', name: 'Protocol Labs' });
    expect(db.all('pLEventAssociation')).toEqual([
      expect.objectContaining({ eventUid: byMember.uid, role: 'HOST', memberUid: 'm-2', fromHostName: true }),
    ]);
  });

  it("LAB-3685: refuses a host name that is not the linked member's name, and stores nothing", async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(false);
    const error = await tool
      .execute(CTX, { ...ARGS, host_name: 'Protocol Labs Official', host_member_uid: 'm-2' })
      .catch((e) => e);
    expect(error.message).toBe(
      'host_name: the member\'s name is "Grace Hopper"; leave host_name out or send that name'
    );
    await tool.execute(CTX, { ...ARGS, host_name: 'grace hopper', host_member_uid: 'm-2' });
    expect(db.all('pLEvent')).toEqual([expect.objectContaining({ hostName: 'Grace Hopper' })]);
  });

  it('LAB-3690: refuses a host or a co-host that names both a member and a team', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(false);
    await expect(tool.execute(CTX, { ...ARGS, host_member_uid: 'm-2', host_team_uid: 't-1' })).rejects.toThrow(
      'host_member_uid: send host_member_uid or host_team_uid, not both'
    );
    await expect(
      tool.execute(CTX, { ...ARGS, co_hosts: [{ name: 'Both', member_uid: 'm-2', team_uid: 't-1' }] })
    ).rejects.toThrow('co_hosts[0]: send member_uid or team_uid, not both');
    expect(db.all('pLEvent')).toHaveLength(0);
  });

  it('LAB-3620: refuses an unknown host member and stores nothing', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(false);
    await expect(tool.execute(CTX, { ...ARGS, host_member_uid: 'nope' })).rejects.toThrow(
      'host_member_uid: Unknown member: nope'
    );
    await expect(tool.execute(CTX, { ...ARGS, co_hosts: [{ team_uid: 'nope' }] })).rejects.toThrow(
      'co_hosts[0].team_uid: Unknown team: nope'
    );
    expect(db.all('pLEvent')).toHaveLength(0);
  });

  it.each([
    ['a far end', { end_date: '9999-12-31T12:00:00Z' }, 'end_date: an event lasts at most 366 days'],
    [
      'a past event',
      { start_date: '2019-03-05T10:00:00Z', end_date: '2019-03-05T12:00:00Z' },
      'end_date: the event is over; submit events that have not ended yet',
    ],
    ['a zero-length event', { end_date: '2027-07-24T18:00:00+01:00' }, 'end_date: the event must end after it starts'],
    [
      'an offset of another zone',
      { start_date: '2027-07-24T18:00:00+09:00', end_date: '2027-07-24T21:00:00+09:00' },
      'start_date: the offset +09:00 is not the offset of Europe/Lisbon on that day (+01:00)',
    ],
  ])('LAB-3686: refuses %s and stores nothing', async (_case, dates, message) => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(true);
    await expect(tool.execute(CTX, { ...ARGS, ...dates })).rejects.toThrow(message);
    expect(db.all('pLEvent')).toHaveLength(0);
  });

  it("LAB-3686: reads a time with no offset as a time in the event's zone", async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(true);
    await tool.execute(CTX, { ...ARGS, start_date: '2027-07-24T18:00', end_date: '2027-07-24T21:00:00' });
    expect(db.all('pLEvent')[0].startDate.toISOString()).toBe('2027-07-24T17:00:00.000Z');
  });

  it.each([
    [
      'a session that ends before it starts',
      [{ name: 'Backwards', start_date: '2027-07-24T19:00:00+01:00', end_date: '2027-07-24T18:30:00+01:00' }],
      'agenda_sessions[0].end_date: a session must end after it starts',
    ],
    [
      'a session outside the event',
      [{ name: 'Next year', start_date: '2030-01-01T10:00:00Z', end_date: '2030-01-01T11:00:00Z' }],
      "agenda_sessions[0]: a session must be inside the event's start and end",
    ],
    [
      'a session with no date',
      [{ name: 'Garbage', start_date: 'tomorrow', end_date: 'later' }],
      'agenda_sessions[0].start_date: expected an ISO date-time with an offset',
    ],
  ])('LAB-3688: refuses %s', async (_case, sessions, message) => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(true);
    await expect(tool.execute(CTX, { ...ARGS, agenda_sessions: sessions })).rejects.toThrow(message);
    expect(db.all('pLEvent')).toHaveLength(0);
  });

  it('LAB-3689: refuses more than ten tags and keeps one tag per spelling', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(true);
    const many = Array.from({ length: 11 }, (_, index) => `t${index}`);
    await expect(tool.execute(CTX, { ...ARGS, tags: many })).rejects.toThrow('tags: send at most 10 tags');
    await tool.execute(CTX, { ...ARGS, tags: ['QA', 'qa', 'Qa', 'Web3'] });
    expect(db.all('pLEvent')[0].tags).toEqual(['QA', 'Web3']);
  });

  it('LAB-3691: refuses markup in plain-text fields', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(true);
    const error = await tool
      .execute(CTX, {
        ...ARGS,
        event_name: '<img src=x onerror=alert(1)> Night',
        tags: ['<svg onload=alert(1)>'],
        agenda_text: '<iframe src="javascript:alert(3)"></iframe>',
        contact_infos: { 'evil<b>': ['x'] },
      })
      .catch((e) => e);
    expect(error.message).toContain('event_name: HTML is not allowed here');
    expect(error.message).toContain('tags[0]: HTML is not allowed here');
    expect(error.message).toContain('agenda_text: HTML is not allowed here');
    expect(error.message).toContain('contact_infos.evil<b>: expected a platform name');
    await tool.execute(CTX, { ...ARGS, event_name: 'R&D night: AI <3 builders' });
    expect(db.all('pLEvent')[0].name).toBe('R&D night: AI <3 builders');
    await tool.execute(CTX, {
      ...ARGS,
      event_name: 'Agenda night',
      agenda_text: '18:00 Ana <ana@example.com>, join at <https://lu.ma/x>',
    });
    expect(db.all('pLEvent')).toHaveLength(2);
  });

  it('LAB-3687: the same submission again returns the first event and stores nothing new', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(true);
    const first: any = await tool.execute(CTX, { ...ARGS });
    const again: any = await tool.execute(CTX, { ...ARGS, event_name: 'lisbon builders night' });
    expect(db.all('pLEvent')).toHaveLength(1);
    expect(again).toMatchObject({ submitted: false, already_submitted: true, event: { uid: first.event.uid } });
    await tool.execute(CTX, {
      ...ARGS,
      start_date: '2027-07-25T18:00:00+01:00',
      end_date: '2027-07-25T21:00:00+01:00',
    });
    expect(db.all('pLEvent')).toHaveLength(2);

    // The same name and time in another city, or with another host, is another event.
    await tool.execute(CTX, { ...ARGS, city: 'Porto' });
    await tool.execute(CTX, { ...ARGS, host_name: 'Filecoin Foundation' });
    expect(db.all('pLEvent')).toHaveLength(4);
  });

  it('LAB-3620: stores two co-hosts, a logo and an agenda', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db, images } = setup(false);
    const logo = jest
      .spyOn(require('./mcp-forum-image-tools'), 'fetchForumImage')
      .mockResolvedValue(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
    await tool.execute(CTX, {
      ...ARGS,
      co_hosts: [{ name: 'Ana', email: 'ana@example.com' }, { team_uid: 't-2' }],
      logo_url: 'https://example.com/logo.png',
      agenda_sessions: [
        { name: 'Doors open', start_date: '2027-07-24T17:00:00.000Z', end_date: '2027-07-24T17:30:00.000Z' },
      ],
      agenda_text: '18:00 Doors open',
      address: 'Avenida da Liberdade 10',
      registration_url: 'https://lu.ma/builders',
    });
    const [event] = db.all('pLEvent');
    expect(images.upload).toHaveBeenCalledWith(expect.objectContaining({ mimetype: 'image/png' }));
    expect(event.logoUid).toBe('img-1');
    expect(event.privateDetails.coHosts).toEqual([
      { name: 'Ana', email: 'ana@example.com', link: null, emailMatch: null },
      { name: 'Filecoin Foundation', email: null, link: { kind: 'team', uid: 't-2' }, emailMatch: null },
    ]);
    expect(JSON.stringify(event)).toContain('Doors open');
    expect(JSON.stringify(event)).toContain('https://lu.ma/builders');
    logo.mockRestore();
  });

  it('LAB-3620: refuses a logo link that is not public https, before any fetch', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db, images } = setup(false);
    await expect(tool.execute(CTX, { ...ARGS, logo_url: 'http://127.0.0.1/x.png' })).rejects.toThrow(/logo_url/);
    expect(images.upload).not.toHaveBeenCalled();
    expect(db.all('pLEvent')).toHaveLength(0);
  });

  describe('host_email (LAB-3755)', () => {
    /** The tool with a member who shows their email; `forumAccess` gives the caller every permission. */
    const withJane = (permitted: boolean) => {
      process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
      const ctx = setup(permitted);
      ctx.db.all('member').push({
        uid: 'm-jane',
        name: 'Jane Doe',
        email: 'jane@example.org',
        preferences: { showEmail: true },
        isServiceAccount: false,
        deletedAt: null,
        memberApproval: { state: 'APPROVED' },
      });
      ctx.db.all('team')[0].contactMethod = 'events@pl.xyz';
      const links = () => ctx.db.all('pLEventAssociation').map((row) => `${row.role}:${row.memberUid}`);
      return { ...ctx, links };
    };
    const args = (email: string) => ({
      ...ARGS,
      host_name: 'Janie Doe',
      host_email: email,
      co_hosts: [{ name: 'Janie Doe', email }],
    });

    it('links the member as host and co-host for a caller who may look the email up', async () => {
      const { tool, links } = withJane(true);
      await tool.execute(CTX, args('jane@example.org'));
      expect(links().sort()).toEqual(['CO_HOST:m-jane', 'HOST:m-jane']);
    });

    it('for another caller a known and an unknown address give the same answer and link nobody', async () => {
      const answers: string[] = [];
      for (const email of ['jane@example.org', 'nobody@example.org']) {
        const { tool, links } = withJane(false);
        const result: any = await tool.execute(CTX, args(email));
        answers.push(JSON.stringify(result).split(result.event.uid).join('<uid>'));
        expect(links()).toEqual([]);
      }
      expect(answers[0]).toBe(answers[1]);
    });

    it("stores a team's contact email as the team, for any caller", async () => {
      const { tool, db } = withJane(false);
      await tool.execute(CTX, { ...ARGS, host_name: 'Protocol Labs Events', host_email: 'events@pl.xyz' });
      expect(db.all('pLEvent')[0].privateDetails.hostEmailMatch).toMatchObject({ kind: 'team', uid: 't-1' });
    });
  });

  it('still sends the event to the events service while the flag is off', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'false';
    const { tool, db, eventsService } = setup(true);
    const result: any = await tool.execute(CTX, { ...ARGS });
    expect(eventsService.submitPLEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event_name: 'Lisbon Builders Night',
        address_info: { city: 'Lisbon', country: 'Portugal' },
      }),
      'ada@example.com'
    );
    expect(result).toEqual({ submitted: true, event: { event_id: 'remote-1' } });
    expect(db.all('pLEvent')).toHaveLength(0);
  });
});
