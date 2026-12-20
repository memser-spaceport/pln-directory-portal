import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ADMIN_PERMISSIONS, FORUM_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import { MemberProfileViewsService } from '../members/member-profile-views.service';
import { MembersService } from '../members/members.service';
import { TeamsService } from '../teams/teams.service';
import { ProjectsService } from '../projects/projects.service';
import { PLEventsService } from '../pl-events/pl-events.service';
import { forumTools } from './mcp-forum-tools';
import { compactMemberRow, compactTeamRow, compactProjectRow, compactEventRow } from './mcp-directory-viewer';
import { directoryTools } from './mcp-directory-tools';
import { McpActorContext, toolsForPermissions, WHOAMI_TOOL } from './mcp-tools';

function ctxFor(memberUid: string, email: string | null = 'member@example.com'): McpActorContext {
  return {
    memberUid,
    name: 'Test Member',
    email,
    permissions: new Set<string>(),
    authorizationUid: 'auth-uid',
    clientName: 'test-client',
    agentAccess: 'write' as const,
  };
}

function tool(catalog: ReturnType<typeof directoryTools>, name: string) {
  const found = catalog.find((t) => t.name === name);
  if (!found) throw new Error(`tool not found: ${name}`);
  return found;
}

describe('mcp-directory-viewer compact mappers', () => {
  const richMemberRow = {
    uid: 'member-1',
    name: 'Alice',
    email: 'alice@example.com',
    telegramHandler: '@alice',
    telegramUid: 'tg-1',
    accessLevel: 'L4',
    permissions: ['admin'],
    officeHours: 'https://cal.example/alice',
    image: { uid: 'img-1', url: 'https://img.example/alice.png' },
    location: { uid: 'loc-1', country: 'USA', city: 'NYC' },
    teamMemberRoles: [{ mainTeam: true, team: { name: 'Team Alpha' } }],
  };

  it('never passes through unlisted fields for members', () => {
    const row = compactMemberRow(richMemberRow);
    expect(Object.keys(row).sort()).toEqual(['image', 'location', 'mainTeam', 'name', 'uid'].sort());
    expect(row).not.toHaveProperty('email');
    expect(row).not.toHaveProperty('telegramHandler');
    expect(row).not.toHaveProperty('accessLevel');
    expect(row).not.toHaveProperty('permissions');
    expect(row.mainTeam).toBe('Team Alpha');
    expect(row.location).toEqual({ city: 'NYC', country: 'USA' });
  });

  it('never passes through unlisted fields for teams', () => {
    const row = compactTeamRow({
      uid: 't1',
      name: 'Team Alpha',
      shortDescription: 'desc',
      accessLevel: 'L0',
      website: 'https://team.example',
      logo: { url: 'https://img.example/team.png' },
    });
    expect(Object.keys(row).sort()).toEqual(['image', 'name', 'shortDescription', 'uid'].sort());
  });

  it('never passes through unlisted fields for projects', () => {
    const row = compactProjectRow({
      uid: 'p1',
      name: 'Project X',
      tagline: 'tagline',
      description: 'long internal description',
      contactEmail: 'internal@example.com',
      logo: { url: 'https://img.example/project.png' },
    });
    expect(Object.keys(row).sort()).toEqual(['image', 'name', 'tagline', 'uid'].sort());
  });

  it('never passes through unlisted fields for events', () => {
    const row = compactEventRow({
      uid: 'e1',
      name: 'Event X',
      slugURL: 'event-x',
      startDate: '2026-01-01',
      endDate: '2026-01-02',
      resources: [{ isPrivate: true }],
      logo: { url: 'https://img.example/event.png' },
      location: { location: 'San Francisco', timezone: 'PST' },
    });
    expect(Object.keys(row).sort()).toEqual(
      ['image', 'name', 'slugURL', 'startDate', 'endDate', 'location', 'uid'].sort()
    );
    expect(row.location).toBe('San Francisco');
  });
});

describe('directoryTools get_member permission parity', () => {
  const members = {
    searchMembers: jest.fn(),
    findOne: jest.fn(),
    findMemberByEmail: jest.fn(),
  } as unknown as MembersService;
  const teams = {} as unknown as TeamsService;
  const projects = {} as unknown as ProjectsService;
  const events = {} as unknown as PLEventsService;
  const catalog = directoryTools(members, teams, projects, events);

  beforeEach(() => jest.clearAllMocks());

  it('omits jobSearchStatus when actor views another member (non-admin)', async () => {
    (members.findOne as jest.Mock).mockResolvedValue({ uid: 'other-member', jobSearchStatus: 'ACTIVELY_LOOKING' });
    (members.findMemberByEmail as jest.Mock).mockResolvedValue({ uid: 'actor-1', isDirectoryAdmin: false });

    const result = await tool(catalog, 'get_member').execute(ctxFor('actor-1'), { uid: 'other-member' });

    expect(result).not.toHaveProperty('jobSearchStatus');
  });

  it('includes jobSearchStatus when actor views self', async () => {
    (members.findOne as jest.Mock).mockResolvedValue({ uid: 'actor-1', jobSearchStatus: 'ACTIVELY_LOOKING' });

    const result = await tool(catalog, 'get_member').execute(ctxFor('actor-1'), { uid: 'actor-1' });

    expect(result.jobSearchStatus).toBe('actively-looking');
    expect(members.findMemberByEmail).not.toHaveBeenCalled();
  });

  it('hides a service account from another member', async () => {
    (members.findOne as jest.Mock).mockResolvedValue({ uid: 'bot-1', isServiceAccount: true, name: 'Bot' });

    await expect(tool(catalog, 'get_member').execute(ctxFor('actor-1'), { uid: 'bot-1' })).rejects.toBeInstanceOf(
      NotFoundException
    );
  });

  it('returns a service account to itself and to a directory admin', async () => {
    (members.findOne as jest.Mock).mockResolvedValue({ uid: 'bot-1', isServiceAccount: true, name: 'Bot' });

    await expect(tool(catalog, 'get_member').execute(ctxFor('bot-1'), { uid: 'bot-1' })).resolves.toMatchObject({
      uid: 'bot-1',
    });
    await expect(
      tool(catalog, 'get_member').execute(
        { ...ctxFor('admin-1'), permissions: new Set([ADMIN_PERMISSIONS.DIRECTORY_FULL]) },
        { uid: 'bot-1' }
      )
    ).resolves.toMatchObject({ uid: 'bot-1' });
  });

  it('includes jobSearchStatus when actor is a directory admin viewing another member', async () => {
    (members.findOne as jest.Mock).mockResolvedValue({ uid: 'other-member', jobSearchStatus: 'NOT_LOOKING' });
    (members.findMemberByEmail as jest.Mock).mockResolvedValue({ uid: 'actor-1', isDirectoryAdmin: true });

    const result = await tool(catalog, 'get_member').execute(ctxFor('actor-1'), { uid: 'other-member' });

    expect(result.jobSearchStatus).toBe('not-looking');
  });

  it('hides soft-deleted and non-visible pending members from other viewers', async () => {
    (members.findMemberByEmail as jest.Mock).mockResolvedValue({ uid: 'actor-1', isDirectoryAdmin: false });
    (members.findOne as jest.Mock).mockResolvedValue({
      uid: 'deleted-1',
      deletedAt: new Date(),
      memberState: 'APPROVED',
    });

    await expect(tool(catalog, 'get_member').execute(ctxFor('actor-1'), { uid: 'deleted-1' })).rejects.toBeInstanceOf(
      NotFoundException
    );

    (members.findOne as jest.Mock).mockResolvedValue({
      uid: 'pending-1',
      deletedAt: null,
      memberState: 'PENDING',
      effectivePermissions: [],
    });

    await expect(tool(catalog, 'get_member').execute(ctxFor('actor-1'), { uid: 'pending-1' })).rejects.toBeInstanceOf(
      NotFoundException
    );
  });

  it('strips admin-only fields for approved members viewed by others', async () => {
    (members.findMemberByEmail as jest.Mock).mockResolvedValue({ uid: 'actor-1', isDirectoryAdmin: false });
    (members.findOne as jest.Mock).mockResolvedValue({
      uid: 'approved-1',
      name: 'Approved Member',
      deletedAt: null,
      deletionReason: null,
      memberState: 'APPROVED',
      roles: [{ code: 'MEMBER' }],
      policies: [{ code: 'P1' }],
      permissions: [{ code: 'perm' }],
      effectivePermissions: [{ code: 'perm' }],
    });

    const result = await tool(catalog, 'get_member').execute(ctxFor('actor-1'), { uid: 'approved-1' });

    expect(result).toMatchObject({ uid: 'approved-1', name: 'Approved Member', isDirectoryVisible: true });
    expect(result).not.toHaveProperty('memberState');
    expect(result).not.toHaveProperty('roles');
    expect(result).not.toHaveProperty('policies');
    expect(result).not.toHaveProperty('permissions');
    expect(result).not.toHaveProperty('effectivePermissions');
    expect(result).not.toHaveProperty('deletedAt');
    expect(result).not.toHaveProperty('deletionReason');
  });
});

describe('directoryTools get_member contact visibility (LAB-3477)', () => {
  const members = {
    searchMembers: jest.fn(),
    findOne: jest.fn(),
    findMemberByEmail: jest.fn().mockResolvedValue({ uid: 'actor-1', isDirectoryAdmin: false }),
  } as unknown as MembersService;
  const catalog = directoryTools(
    members,
    {} as unknown as TeamsService,
    {} as unknown as ProjectsService,
    {} as unknown as PLEventsService
  );
  const target = {
    uid: 'other-member',
    name: 'Other',
    email: 'other@hidden.example',
    githubHandler: 'other-gh',
    telegramHandler: 'other_tg',
    telegramUid: '987',
    twitterHandler: 'other-tw',
    linkedinHandler: 'other-li',
    linkedinProfile: { linkedinHandler: 'other-li' },
    preferences: {
      showEmail: false,
      showGithubHandle: false,
      showTelegram: false,
      showLinkedin: false,
      showTwitter: true,
    },
  };
  const withPermissions = (memberUid: string, permissions: string[]) => ({
    ...ctxFor(memberUid),
    permissions: new Set(permissions),
  });

  beforeEach(() => (members.findOne as jest.Mock).mockResolvedValue({ ...target }));

  it('nulls the contact fields the member hides and keeps the ones they show', async () => {
    const result = await tool(catalog, 'get_member').execute(withPermissions('actor-1', ['member.contacts.read']), {
      uid: 'other-member',
    });

    expect(result).toMatchObject({
      email: null,
      githubHandler: null,
      telegramHandler: null,
      telegramUid: null,
      linkedinHandler: null,
      linkedinProfile: null,
      twitterHandler: 'other-tw',
    });
  });

  it('nulls every contact when the saved settings have no show* keys, as the member page does', async () => {
    (members.findOne as jest.Mock).mockResolvedValue({ ...target, preferences: { showForumBanner: false } });

    const result = await tool(catalog, 'get_member').execute(withPermissions('actor-1', ['member.contacts.read']), {
      uid: 'other-member',
    });

    expect(result).toMatchObject({ email: null, githubHandler: null, twitterHandler: null, linkedinHandler: null });
  });

  it('returns no contacts to a member without member.contacts.read', async () => {
    const result = await tool(catalog, 'get_member').execute(withPermissions('actor-1', []), { uid: 'other-member' });

    expect(result.twitterHandler).toBeNull();
  });

  it('returns every field to the member themselves', async () => {
    (members.findOne as jest.Mock).mockResolvedValue({ ...target, uid: 'actor-1' });

    const result = await tool(catalog, 'get_member').execute(withPermissions('actor-1', []), { uid: 'actor-1' });

    expect(result).toMatchObject({ email: 'other@hidden.example', githubHandler: 'other-gh', telegramUid: '987' });
  });
});

describe('directoryTools get_team permission parity', () => {
  const members = {} as unknown as MembersService;
  const teams = { searchTeams: jest.fn(), findTeamByUid: jest.fn() } as unknown as TeamsService;
  const projects = {} as unknown as ProjectsService;
  const events = {} as unknown as PLEventsService;
  const catalog = directoryTools(members, teams, projects, events);

  it('throws ForbiddenException for an L0 team when the actor is not a member/admin, same as REST', async () => {
    (teams.findTeamByUid as jest.Mock).mockRejectedValue(new ForbiddenException('Team is inactive'));

    await expect(tool(catalog, 'get_team').execute(ctxFor('actor-1', null), { uid: 'l0-team' })).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(teams.findTeamByUid).toHaveBeenCalledWith('l0-team', undefined);
  });
});

describe('directoryTools get_project respects isDeleted', () => {
  const members = {} as unknown as MembersService;
  const teams = {} as unknown as TeamsService;
  const projects = { searchProjects: jest.fn(), getProjectByUid: jest.fn() } as unknown as ProjectsService;
  const events = {} as unknown as PLEventsService;
  const catalog = directoryTools(members, teams, projects, events);

  it('throws NotFoundException for a soft-deleted project, same as REST', async () => {
    (projects.getProjectByUid as jest.Mock).mockResolvedValue({ uid: 'p1', isDeleted: true });

    await expect(tool(catalog, 'get_project').execute(ctxFor('actor-1'), { uid: 'p1' })).rejects.toBeInstanceOf(
      NotFoundException
    );
  });
});

describe('directoryTools get_event', () => {
  const members = {} as unknown as MembersService;
  const teams = {} as unknown as TeamsService;
  const projects = {} as unknown as ProjectsService;
  const events = { searchPLEvents: jest.fn(), getPLEventForViewer: jest.fn() } as unknown as PLEventsService;
  const catalog = directoryTools(members, teams, projects, events);

  it('applies guest telegram preference hiding via getPLEventForViewer as an authenticated viewer', async () => {
    const eventWithGuests = {
      uid: 'event-1',
      eventGuests: [
        { telegramId: 'tg-1', member: { telegramHandler: '@guest', preferences: { showTelegram: false } } },
      ],
    };
    (events.getPLEventForViewer as jest.Mock).mockResolvedValue(eventWithGuests);

    const result = await tool(catalog, 'get_event').execute(ctxFor('actor-1'), { uid: 'event-1' });

    expect(events.getPLEventForViewer).toHaveBeenCalledWith('event-1', { isUserLoggedIn: true });
    expect(result).toBe(eventWithGuests);
  });
});

describe('forum read tool visibility', () => {
  const members = {} as unknown as MembersService;
  const teams = {} as unknown as TeamsService;
  const projects = {} as unknown as ProjectsService;
  const events = {} as unknown as PLEventsService;
  const catalog = [WHOAMI_TOOL, ...directoryTools(members, teams, projects, events), ...forumTools({} as any)];

  it('hides forum tools without forum.read', () => {
    const visible = toolsForPermissions(new Set<string>(), catalog).map((t) => t.name);
    expect(visible).not.toContain('search_forum_threads');
    expect(visible).not.toContain('get_forum_thread');
    expect(visible).toContain('search_members');
    expect(visible).toContain('whoami');
  });

  it('exposes forum tools with forum.read', () => {
    const visible = toolsForPermissions(new Set([FORUM_PERMISSIONS.READ]), catalog).map((t) => t.name);
    expect(visible).toContain('search_forum_threads');
    expect(visible).toContain('get_forum_thread');
  });
});

describe('directoryTools search tools return whitelisted compact rows', () => {
  it('search_members never returns email/telegram/accessLevel/permissions', async () => {
    const members = {
      searchMembers: jest.fn().mockResolvedValue({
        members: [
          {
            uid: 'm1',
            name: 'Alice',
            email: 'alice@example.com',
            telegramHandler: '@alice',
            accessLevel: 'L4',
            permissions: ['admin'],
          },
        ],
      }),
    } as unknown as MembersService;
    const catalog = directoryTools(members, {} as any, {} as any, {} as any);

    const result = await tool(catalog, 'search_members').execute(ctxFor('actor-1'), { q: 'alice' });
    const results = result.results as Record<string, unknown>[];

    expect(results).toHaveLength(1);
    const row = results[0];
    expect(row).not.toHaveProperty('email');
    expect(row).not.toHaveProperty('telegramHandler');
    expect(row).not.toHaveProperty('accessLevel');
    expect(row).not.toHaveProperty('permissions');
  });
});

describe('directoryTools profile views', () => {
  const memberViews = { recordViews: jest.fn(async () => undefined) };
  const teamViews = { recordViews: jest.fn(async () => undefined) };
  const members = {
    searchMembers: jest.fn(),
    findOne: jest.fn(),
    findMemberByEmail: jest.fn().mockResolvedValue({ uid: 'ada', isDirectoryAdmin: false }),
  } as unknown as MembersService;
  const teams = {
    searchTeams: jest.fn(),
    findTeamByUid: jest.fn(),
  } as unknown as TeamsService;
  const projects = {
    searchProjects: jest.fn(),
    getProjectByUid: jest.fn(),
  } as unknown as ProjectsService;
  const events = {
    searchPLEvents: jest.fn(),
    getPLEventForViewer: jest.fn(),
  } as unknown as PLEventsService;
  const catalog = directoryTools(members, teams, projects, events, memberViews, teamViews);

  beforeEach(() => {
    jest.clearAllMocks();
    memberViews.recordViews.mockResolvedValue(undefined);
    teamViews.recordViews.mockResolvedValue(undefined);
    (members.findMemberByEmail as jest.Mock).mockResolvedValue({ uid: 'ada', isDirectoryAdmin: false });
  });

  it('records a full member lookup', async () => {
    (members.findOne as jest.Mock).mockResolvedValue({ uid: 'bea' });

    const result = await tool(catalog, 'get_member').execute(ctxFor('ada', 'ada@example.com'), { uid: 'bea' });

    expect(result).toMatchObject({ uid: 'bea' });
    expect(memberViews.recordViews).toHaveBeenCalledWith('ada@example.com', ['bea']);
    expect(teamViews.recordViews).not.toHaveBeenCalled();
  });

  it('records each member search result and nothing for an empty search', async () => {
    (members.searchMembers as jest.Mock).mockResolvedValue({ members: [{ uid: 'bea' }, { uid: 'cy' }] });
    await tool(catalog, 'search_members').execute(ctxFor('ada', 'ada@example.com'), { q: 'b' });
    expect(memberViews.recordViews).toHaveBeenCalledWith('ada@example.com', ['bea', 'cy']);

    memberViews.recordViews.mockClear();
    (members.searchMembers as jest.Mock).mockResolvedValue({ members: [] });
    const empty = await tool(catalog, 'search_members').execute(ctxFor('ada', 'ada@example.com'), { q: 'none' });
    expect(empty.results).toEqual([]);
    expect(memberViews.recordViews).not.toHaveBeenCalled();
  });

  it('still returns the member when the view write throws', async () => {
    (members.findOne as jest.Mock).mockResolvedValue({ uid: 'bea' });
    memberViews.recordViews.mockRejectedValue(new Error('db down'));

    const result = await tool(catalog, 'get_member').execute(ctxFor('ada', 'ada@example.com'), { uid: 'bea' });

    expect(result).toMatchObject({ uid: 'bea' });
  });

  it('does not record a lookup that found no member', async () => {
    (members.findOne as jest.Mock).mockRejectedValue(new NotFoundException('missing'));

    await expect(tool(catalog, 'get_member').execute(ctxFor('ada'), { uid: 'missing' })).rejects.toBeInstanceOf(
      NotFoundException
    );
    expect(memberViews.recordViews).not.toHaveBeenCalled();
  });

  it('records a full team lookup and each team search result', async () => {
    (teams.findTeamByUid as jest.Mock).mockResolvedValue({ uid: 'acme', name: 'Acme' });
    await tool(catalog, 'get_team').execute(ctxFor('ada', 'ada@example.com'), { uid: 'acme' });
    expect(teamViews.recordViews).toHaveBeenCalledWith('ada@example.com', ['acme']);

    (teams.searchTeams as jest.Mock).mockResolvedValue({ teams: [] });
    await tool(catalog, 'search_teams').execute(ctxFor('ada', 'ada@example.com'), { q: 'none' });
    expect(teamViews.recordViews).toHaveBeenCalledTimes(1);

    (teams.searchTeams as jest.Mock).mockResolvedValue({ teams: [{ uid: 'acme' }, { uid: 'beta' }] });
    await tool(catalog, 'search_teams').execute(ctxFor('ada', 'ada@example.com'), { q: 'a' });
    expect(teamViews.recordViews).toHaveBeenCalledWith('ada@example.com', ['acme', 'beta']);
  });

  it('does not record a project or event lookup', async () => {
    (projects.getProjectByUid as jest.Mock).mockResolvedValue({ uid: 'p1', isDeleted: false });
    (projects.searchProjects as jest.Mock).mockResolvedValue({ projects: [{ uid: 'p1' }] });
    (events.getPLEventForViewer as jest.Mock).mockResolvedValue({ uid: 'e1' });
    (events.searchPLEvents as jest.Mock).mockResolvedValue({ events: [{ uid: 'e1' }] });

    await tool(catalog, 'get_project').execute(ctxFor('ada'), { uid: 'p1' });
    await tool(catalog, 'search_projects').execute(ctxFor('ada'), { q: 'p' });
    await tool(catalog, 'get_event').execute(ctxFor('ada'), { uid: 'e1' });
    await tool(catalog, 'search_events').execute(ctxFor('ada'), { q: 'e' });

    expect(memberViews.recordViews).not.toHaveBeenCalled();
    expect(teamViews.recordViews).not.toHaveBeenCalled();
  });

  it("writes no row when the lookup is the connected member's own profile", async () => {
    const prisma = {
      member: {
        findUnique: jest.fn(async () => ({ uid: 'ada', deletedAt: null, accessLevel: 'L4' })),
      },
      $executeRaw: jest.fn(async () => 1),
    };
    const selfMembers = {
      findOne: jest.fn(async () => ({ uid: 'ada' })),
      findMemberByEmail: jest.fn(),
      searchMembers: jest.fn(),
    } as unknown as MembersService;
    const selfCatalog = directoryTools(
      selfMembers,
      {} as TeamsService,
      {} as ProjectsService,
      {} as PLEventsService,
      new MemberProfileViewsService(prisma as never)
    );

    const result = await tool(selfCatalog, 'get_member').execute(ctxFor('ada', 'ada@example.com'), { uid: 'ada' });

    expect(result).toMatchObject({ uid: 'ada' });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});
