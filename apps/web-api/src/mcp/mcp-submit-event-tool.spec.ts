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
  start_date: '2026-07-24T18:00:00+01:00',
  end_date: '2026-07-24T21:00:00+01:00',
  timezone: 'Europe/Lisbon',
  format: 'IN_PERSON',
  tags: ['Networking Event'],
  host_name: 'Protocol Labs',
  city: 'Lisbon',
  country: 'Portugal',
};

function setup(forumAccess: boolean) {
  const db = new InMemoryPrisma({
    member: [
      { uid: 'm-1', name: 'Ada' },
      { uid: 'm-2', name: 'Grace Hopper' },
    ],
    team: [
      { uid: 't-1', name: 'Protocol Labs' },
      { uid: 't-2', name: 'Filecoin Foundation' },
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
    await expect(tool.execute(CTX, { ...ARGS, tags: [], host_name: undefined })).rejects.toThrow(/tags: .*hostName: /);
    await expect(tool.execute(CTX, { ...ARGS, surprise: true })).rejects.toThrow();
    expect(db.all('pLEvent')).toHaveLength(0);
  });

  it.each([
    ['event_name', 'name: Required'],
    ['start_date', 'startDate: Required'],
    ['end_date', 'endDate: endDate is required'],
    ['timezone', 'timezone: timezone is required'],
    ['format', 'format: format is required'],
    ['tags', 'tags: at least one tag is required'],
    ['host_name', 'hostName: hostName is required'],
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
    const error = await tool.execute(CTX, { ...ARGS, end_date: '2026-07-24T17:00:00+01:00' }).catch((e) => e);
    expect(error.message).toBe('endDate: endDate is before startDate');
    expect(db.all('pLEvent')).toHaveLength(0);
  });

  it('LAB-3620: stores a member host and a team host as links, with the name as host name', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(false);
    const { host_name, ...rest } = ARGS;
    await tool.execute(CTX, { ...rest, host_member_uid: 'm-2' });
    await tool.execute(CTX, { ...rest, event_name: 'Team night', host_team_uid: 't-1' });
    const [byMember, byTeam] = db.all('pLEvent');
    expect(byMember.hostName).toBe('Grace Hopper');
    expect(byTeam.hostName).toBe('Protocol Labs');
    expect(db.all('pLEventAssociation')).toEqual([
      expect.objectContaining({ eventUid: byMember.uid, role: 'HOST', memberUid: 'm-2', teamUid: null }),
      expect.objectContaining({ eventUid: byTeam.uid, role: 'HOST', teamUid: 't-1', memberUid: null }),
    ]);
  });

  it('LAB-3620: refuses an unknown host member and stores nothing', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db } = setup(false);
    await expect(tool.execute(CTX, { ...ARGS, host_member_uid: 'nope' })).rejects.toThrow('Unknown member: nope');
    expect(db.all('pLEvent')).toHaveLength(0);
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
        { name: 'Doors open', start_date: '2026-07-24T17:00:00.000Z', end_date: '2026-07-24T17:30:00.000Z' },
      ],
      agenda_text: '18:00 Doors open',
      address: 'Avenida da Liberdade 10',
      registration_url: 'https://lu.ma/builders',
    });
    const [event] = db.all('pLEvent');
    expect(images.upload).toHaveBeenCalledWith(expect.objectContaining({ mimetype: 'image/png' }));
    expect(event.logoUid).toBe('img-1');
    expect(event.privateDetails.coHosts).toEqual([
      { name: 'Ana', email: 'ana@example.com', link: null },
      { name: 'Filecoin Foundation', email: null, link: null },
    ]);
    expect(JSON.stringify(event)).toContain('Doors open');
    expect(JSON.stringify(event)).toContain('https://lu.ma/builders');
    expect(db.all('pLEventAssociation')).toEqual([expect.objectContaining({ role: 'CO_HOST', teamUid: 't-2' })]);
    logo.mockRestore();
  });

  it('LAB-3620: refuses a logo link that is not public https, before any fetch', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    const { tool, db, images } = setup(false);
    await expect(tool.execute(CTX, { ...ARGS, logo_url: 'http://127.0.0.1/x.png' })).rejects.toThrow(/logo_url/);
    expect(images.upload).not.toHaveBeenCalled();
    expect(db.all('pLEvent')).toHaveLength(0);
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
