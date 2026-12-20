// `ai` pulls in untranspiled ESM this jest config can't parse; `tool()` just needs to hand
// back its config object so `getTool()` yields something with a callable `execute`.
jest.mock('ai', () => ({ tool: (config: any) => config }));
jest.mock('../../access-control-v2/services/access-control-v2.service', () => ({ AccessControlV2Service: jest.fn() }));

import { MembersTool } from './members.tool';
import { HuskyAuthContext } from './husky-auth-context';

const CONTACTS = 'member.contacts.read';
const ADMIN = 'directory.admin.full';

type Row = Record<string, any>;

function row(uid: string, name: string, handles: Row, preferences: unknown): Row {
  return {
    uid,
    name,
    bio: null,
    email: handles.email ?? null,
    githubHandler: handles.github ?? null,
    discordHandler: handles.discord ?? null,
    twitterHandler: handles.twitter ?? null,
    linkedinHandler: handles.linkedin ?? null,
    blueskyHandler: handles.bluesky ?? null,
    telegramHandler: handles.telegram ?? null,
    preferences,
    isServiceAccount: false,
    openToWork: false,
    location: null,
    skills: [],
    teamMemberRoles: [],
    createdProjects: [],
    projectContributions: [],
    closedAsks: [],
    interactions: [],
    targetInteractions: [],
    experiences: [],
  };
}

const HIDES_ALL = {
  showEmail: false,
  showGithubHandle: false,
  showDiscord: false,
  showTelegram: false,
  showLinkedin: false,
  showTwitter: false,
  showBluesky: false,
};

const SHOWS_ALL = {
  showEmail: true,
  showGithubHandle: true,
  showDiscord: true,
  showTelegram: true,
  showLinkedin: true,
  showTwitter: true,
  showBluesky: true,
};

/** The QA case: a member who hides every contact, and one who shows them. */
const PRIVATE = row(
  'private-1',
  'Anuj Private',
  {
    email: 'anuj@hidden.example',
    github: 'anuj-gh',
    discord: 'anuj-dc',
    twitter: 'anuj-tw',
    linkedin: 'anuj-li',
    bluesky: 'anuj.bsky',
    telegram: 'anuj_tg',
  },
  HIDES_ALL
);
const PUBLIC = row(
  'public-1',
  'Paula Public',
  { email: 'paula@shown.example', github: 'paula-gh', telegram: 'paula_tg' },
  SHOWS_ALL
);

/** Evaluates the subset of Prisma `where` the tool builds, so a search can be checked end to end. */
function matches(member: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (key === 'OR') return (condition as Row[]).some((c) => matches(member, c));
    if (key === 'AND') return (condition as Row[]).every((c) => matches(member, c));
    if (key === 'memberApproval') return true;
    if (key === 'preferences') {
      const value = (condition.path as string[]).reduce(
        (acc: any, k) => (acc == null ? undefined : acc[k]),
        member.preferences
      );
      return value === condition.equals;
    }
    if (condition && typeof condition === 'object' && 'contains' in condition) {
      const value = member[key];
      return typeof value === 'string' && value.toLowerCase().includes(String(condition.contains).toLowerCase());
    }
    return member[key] === condition;
  });
}

function setup(permissions: string[] = [CONTACTS]) {
  const members = [PRIVATE, PUBLIC, { ...row('bot-1', 'Service Bot', {}, HIDES_ALL), isServiceAccount: true }];
  const findMany = jest.fn(async ({ where }: { where: Row }) => members.filter((m) => matches(m, where)));
  const getMemberAccess = jest.fn().mockResolvedValue({ effectivePermissions: permissions });
  const tool = new MembersTool(
    { info: jest.fn(), error: jest.fn() } as any,
    { member: { findMany } } as any,
    {
      getMemberAccess,
    } as any
  );
  return { tool, findMany, getMemberAccess };
}

async function run(tool: MembersTool, auth: HuskyAuthContext, args: Row = {}): Promise<string> {
  const coreTool = tool.getTool(auth);
  if (!coreTool.execute) throw new Error('tool has no execute');
  return coreTool.execute(args, { toolCallId: 'call-1', messages: [] });
}

const viewer: HuskyAuthContext = { isLoggedIn: true, memberUid: 'viewer-1', email: 'viewer@example.com' };

describe('MembersTool contact visibility (LAB-3477)', () => {
  it('lists none of the handles a member hides, and the ones another member shows', async () => {
    const { tool } = setup();

    const out = await run(tool, viewer);

    for (const handle of ['anuj-gh', 'anuj-dc', 'anuj-tw', 'anuj-li', 'anuj.bsky', 'anuj_tg', 'anuj@hidden.example']) {
      expect(out).not.toContain(handle);
    }
    expect(out).toContain('GitHub: paula-gh');
    expect(out).toContain('Telegram: paula_tg');
    expect(out).not.toContain('Service Bot');
  });

  it('lists no handles at all to a viewer without member.contacts.read', async () => {
    const { tool } = setup(['member.search.read']);

    const out = await run(tool, viewer);

    expect(out).not.toContain('paula-gh');
    expect(out).not.toContain('paula_tg');
    expect(out).toContain('Paula Public');
  });

  it('shows the member all of their own handles', async () => {
    const { tool } = setup(['member.search.read']);

    const out = await run(tool, { isLoggedIn: true, memberUid: 'private-1' });

    expect(out).toContain('GitHub: anuj-gh');
    expect(out).toContain('Telegram: anuj_tg');
    expect(out).toContain('Bluesky: anuj.bsky');
  });

  it('shows a directory admin every handle, as the member page does', async () => {
    const { tool } = setup([CONTACTS, ADMIN]);

    const out = await run(tool, viewer);

    expect(out).toContain('Discord: anuj-dc');
  });

  it('does not surface a member when the search hits only a hidden email or handle', async () => {
    const { tool } = setup();

    for (const search of ['anuj@hidden.example', 'anuj-gh', 'anuj_tg', 'anuj-li']) {
      const out = await run(tool, viewer, { search });
      expect(out).not.toContain('private-1');
    }
  });

  it('still finds a member by a handle they show, and by name', async () => {
    const { tool } = setup();

    expect(await run(tool, viewer, { search: 'paula-gh' })).toContain('public-1');
    expect(await run(tool, viewer, { search: 'Anuj' })).toContain('private-1');
  });

  it('never matches on contacts for a guest, and does not look up permissions', async () => {
    const { tool, getMemberAccess } = setup();

    const out = await run(tool, { isLoggedIn: false }, { search: 'paula@shown.example' });

    expect(out).not.toContain('public-1');
    expect(getMemberAccess).not.toHaveBeenCalled();
  });
});
