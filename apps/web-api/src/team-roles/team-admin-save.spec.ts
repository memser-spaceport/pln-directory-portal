// The `ai` / `@ai-sdk/*` packages ship untranspiled ESM that this jest config can't parse; stub the module boundary.
jest.mock('ai', () => ({ generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  openai: Object.assign(jest.fn(), { responses: jest.fn(), tools: { webSearchPreview: jest.fn() } }),
}));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
// cheerio and open-graph-scraper load undici, which needs web globals the jest node environment lacks.
jest.mock('cheerio', () => ({}));
jest.mock('open-graph-scraper', () => jest.fn());
jest.mock('p-limit', () => ({ __esModule: true, default: () => (fn: () => unknown) => fn() }));

// Members first: the contract schemas import each other in a cycle.
import '../members/members.service';
import { ConflictException } from '@nestjs/common';
import { directoryCoverageTools } from '../mcp/mcp-directory-coverage-tools';
import { ParticipantsReqValidationPipe } from '../pipes/participant-request-validation.pipe';
import { TeamsController } from '../teams/teams.controller';
import { TeamsService } from '../teams/teams.service';
import {
  DATABASES,
  findMemberByEmail,
  POSTGRES,
  rolesOf,
  rolesService,
  seed,
  STORED_ROLES,
  STORED_TEAM,
  testDatabaseUrl,
} from './fixtures/team-roles-harness';

type Row = Record<string, unknown>;

/** The real controller, validation pipe, team service and roles service over one database. */
function app(prisma: any, sendHtmlEmail = jest.fn()) {
  const teams: any = Object.create(TeamsService.prototype);
  const hooks = { postUpdateActions: jest.fn() };
  Object.assign(teams, {
    prisma,
    logger: { info: jest.fn(), error: jest.fn() },
    membersService: { findMemberByEmail: (email: string) => findMemberByEmail(prisma, email) },
    teamEnrichmentService: { handleUserFieldChange: jest.fn() },
    teamsHooksService: hooks,
    notificationService: { notifyForTeamEditApproval: jest.fn() },
    teamRoles: rolesService(prisma, sendHtmlEmail).roles,
  });
  const controller: any = Object.create(TeamsController.prototype);
  Object.assign(controller, { teamsService: teams, profileActivity: { teamEdited: jest.fn() } });
  const save = (who: string, newData: Row, teamUid = 'team-1') => {
    const body = { participantType: 'TEAM', referenceUid: teamUid, uniqueIdentifier: 'Acme', newData };
    const sent = new ParticipantsReqValidationPipe().transform(JSON.parse(JSON.stringify(body)), { type: 'body' });
    return controller.updateOne(teamUid, sent, { userEmail: `${who}@example.com` });
  };
  const enrichment = { reviewEnrichment: jest.fn() };
  const tools = directoryCoverageTools({ teams, prisma, enrichment } as any);
  const callTool = async (name: string, who: string, args: Row) =>
    tools
      .find((tool) => tool.name === name)!
      .execute(
        {
          memberUid: who,
          email: `${who}@example.com`,
          permissions: new Set(who === 'staff' ? ['directory.admin.full'] : []),
        } as any,
        { teamUid: 'team-1', ...args }
      );
  const agent = (who: string, args: Row) => callTool('update_team_roster', who, args);
  return { teams, controller, save, agent, callTool, enrichment, hooks, sendHtmlEmail };
}

/** The whole team as every team form of the frontend sends it. */
const FORM = {
  name: 'Acme',
  shortDescription: 'New pitch',
  website: 'https://example.com',
  contactMethod: 'team@example.com',
  longDescription: '<p>Long</p>',
  jobReferEmail: STORED_TEAM.jobReferEmail,
};
/** A row as `TeamMembersEditMember.tsx` and `TeamMembersAdd.tsx` send it: no `teamAdmin`. */
const row = (memberUid: string, extra: Row = {}) => ({
  teamUid: 'team-1',
  memberUid,
  role: 'Engineer',
  teamLead: false,
  mainTeam: false,
  ...extra,
});

/** What a person can do to a member of the team, and the roles after it. */
const ACTIONS: Record<string, { row: Row; agent: Row; after: Record<string, string | undefined> }> = {
  'add a member': {
    row: row('new', { status: 'Add' }),
    agent: { action: 'add', memberUid: 'new' },
    after: { new: 'member' },
  },
  'add a lead': {
    row: row('new', { status: 'Add', teamLead: true }),
    agent: { action: 'add', memberUid: 'new', teamLead: true },
    after: { new: 'lead' },
  },
  'add a team admin': {
    row: row('new', { status: 'Add', teamAdmin: true }),
    agent: { action: 'add', memberUid: 'new', teamAdmin: true },
    after: { new: 'admin' },
  },
  "edit a member's title": {
    row: row('member', { status: 'Update', role: 'Designer' }),
    agent: { action: 'update', memberUid: 'member', role: 'Designer' },
    after: {},
  },
  'remove a member': {
    row: row('member', { status: 'Delete' }),
    agent: { action: 'remove', memberUid: 'member' },
    after: { member: undefined },
  },
  'make a member a lead': {
    row: row('member', { status: 'Update', teamLead: true }),
    agent: { action: 'update', memberUid: 'member', teamLead: true },
    after: { member: 'lead' },
  },
  'make a member a team admin': {
    row: row('member', { status: 'Update', teamAdmin: true }),
    agent: { action: 'update', memberUid: 'member', teamAdmin: true },
    after: { member: 'admin' },
  },
  "edit a lead's title": {
    row: row('lead2', { status: 'Update', teamLead: true, role: 'CEO' }),
    agent: { action: 'update', memberUid: 'lead2', role: 'CEO' },
    after: {},
  },
  'lower a lead': {
    row: row('lead2', { status: 'Update' }),
    agent: { action: 'update', memberUid: 'lead2', teamLead: false },
    after: { lead2: 'member' },
  },
  'remove a lead': {
    row: row('lead2', { status: 'Delete', teamLead: true }),
    agent: { action: 'remove', memberUid: 'lead2' },
    after: { lead2: undefined },
  },
  "edit another team admin's title": {
    row: row('admin2', { status: 'Update', role: 'COO' }),
    agent: { action: 'update', memberUid: 'admin2', role: 'COO' },
    after: {},
  },
  'lower another team admin': {
    row: row('admin2', { status: 'Update', teamAdmin: false }),
    agent: { action: 'update', memberUid: 'admin2', teamAdmin: false },
    after: { admin2: 'member' },
  },
  'remove another team admin': {
    row: row('admin2', { status: 'Delete' }),
    agent: { action: 'remove', memberUid: 'admin2' },
    after: { admin2: undefined },
  },
  'make a team admin a lead': {
    row: row('admin', { status: 'Update', teamLead: true }),
    agent: { action: 'update', memberUid: 'admin', teamLead: true },
    after: { admin: 'lead' },
  },
  'make a lead a team admin': {
    row: row('lead2', { status: 'Update', teamAdmin: true }),
    agent: { action: 'update', memberUid: 'lead2', teamAdmin: true },
    after: { lead2: 'admin' },
  },
};
const OPEN_TO_TEAM_ADMIN = [
  'add a member',
  'add a team admin',
  "edit a member's title",
  'remove a member',
  'make a member a team admin',
];
const ALL = Object.keys(ACTIONS);
const actorTable = ['staff', 'lead', 'admin', 'member', 'ended', 'ended-lead', 'other-lead', 'new'].flatMap((actor) =>
  ALL.map((action): [string, string, boolean] => [
    actor,
    action,
    actor === 'staff' || actor === 'lead' || (actor === 'admin' && OPEN_TO_TEAM_ADMIN.includes(action)),
  ])
);

const status = (promise: Promise<unknown>): Promise<number> =>
  promise.then(
    () => 200,
    (error) => error.getStatus?.() ?? Promise.reject(error)
  );

const after = (changes: Record<string, string | undefined>) =>
  Object.fromEntries(Object.entries({ ...STORED_ROLES, ...changes }).filter(([, role]) => role !== undefined));

describe.each(DATABASES)('Team Admin on a team save, $name (LAB-3814)', ({ open }) => {
  let db: ReturnType<typeof open>;
  let prisma: any;
  let run: ReturnType<typeof app>;

  beforeAll(() => {
    db = open();
  });
  beforeEach(async () => {
    prisma = db.prisma;
    await seed(prisma);
    run = app(prisma);
  });
  afterAll(() => db.close());

  const team = () => prisma.team.findUnique({ where: { uid: 'team-1' } });

  describe('who may change whom', () => {
    it.each(actorTable)('PUT team: %s, %s: %s', async (actor, action, allowed) => {
      const { row: sent, after: changes } = ACTIONS[action];
      expect(await status(run.save(actor, { ...FORM, teamMemberRoles: [sent] }))).toBe(allowed ? 200 : 403);
      expect(await rolesOf(prisma)).toEqual(allowed ? after(changes) : STORED_ROLES);
      // A refused save changes nothing, not only the roles.
      expect((await team()).shortDescription).toBe(allowed ? 'New pitch' : 'Old pitch');
      expect(run.hooks.postUpdateActions).toHaveBeenCalledTimes(allowed ? 1 : 0);
    });

    it.each(actorTable)('MCP update_team_roster: %s, %s: %s', async (actor, action, allowed) => {
      const { agent, after: changes } = ACTIONS[action];
      expect(await status(run.agent(actor, agent))).toBe(allowed ? 200 : 403);
      expect(await rolesOf(prisma)).toEqual(allowed ? after(changes) : STORED_ROLES);
    });

    it.each([
      ['their title', { role: 'Boss' }],
      ['a lead mark', { teamLead: true }],
      ['no admin mark', { teamAdmin: false }],
    ])('a team admin cannot send %s for themselves', async (_label, extra) => {
      const own = row('admin', { status: 'Update', ...extra });
      expect(await status(run.save('admin', { ...FORM, teamMemberRoles: [own] }))).toBe(403);
      expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
    });

    it('one refused row stops the allowed ones and the rest of the save', async () => {
      const rows = [row('new', { status: 'Add' }), row('member', { status: 'Update', teamLead: true })];
      expect(await status(run.save('admin', { ...FORM, teamMemberRoles: rows }))).toBe(403);
      expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
      expect((await team()).shortDescription).toBe('Old pitch');
    });

    it('decides by the stored marks, not by the sent ones', async () => {
      const lie = row('lead2', { status: 'Delete', teamLead: false, teamAdmin: false });
      expect(await status(run.save('admin', { ...FORM, teamMemberRoles: [lie] }))).toBe(403);
      expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
    });

    it('a team admin made by a team admin can make the next one, and nobody but a lead can undo it', async () => {
      const give = (memberUid: string) => row(memberUid, { status: 'Update', teamAdmin: true });
      const take = row('member', { status: 'Update', teamLead: false, teamAdmin: false });
      expect(await status(run.save('admin', { ...FORM, teamMemberRoles: [give('member')] }))).toBe(200);
      expect(await status(run.save('member', { ...FORM, teamMemberRoles: [give('member2')] }))).toBe(200);
      expect(await status(run.save('admin', { ...FORM, teamMemberRoles: [take] }))).toBe(403);
      expect(await rolesOf(prisma)).toEqual(after({ member: 'admin', member2: 'admin' }));
      expect(await status(run.save('lead', { ...FORM, teamMemberRoles: [take] }))).toBe(200);
      expect(await rolesOf(prisma)).toEqual(after({ member2: 'admin' }));
    });
  });

  describe('the frontend that knows only the lead mark', () => {
    /** Every member of the team; a status only on the changed row. */
    const everyone = (changed: Row) =>
      Object.entries(STORED_ROLES).map(([uid, role]) =>
        uid === changed.memberUid ? row(uid, changed) : row(uid, { teamLead: role === 'lead' })
      );

    it("keeps a team admin when a lead edits that person's title", async () => {
      const rows = everyone({ memberUid: 'admin', role: 'COO', status: 'Update' });
      await run.save('lead', { ...FORM, teamMemberRoles: rows });
      expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
      const [saved] = await prisma.teamMemberRole.findMany({ where: { teamUid: 'team-1', memberUid: 'admin' } });
      expect(saved.role).toBe('COO');
    });

    it('makes a team admin a lead without the second mark', async () => {
      const rows = everyone({ memberUid: 'admin', teamLead: true, status: 'Update' });
      await run.save('lead', { ...FORM, teamMemberRoles: rows });
      expect(await rolesOf(prisma)).toEqual(after({ admin: 'lead' }));
    });

    it('lets a team admin add a member while every other row goes along', async () => {
      const rows = [...everyone({}), row('new', { status: 'Add' })];
      await run.save('admin', { ...FORM, teamMemberRoles: rows });
      expect(await rolesOf(prisma)).toEqual(after({ new: 'member' }));
    });

    // The rows of LAB-3742 as the web form sends them: both marks on the changed row, none for a team admin elsewhere.
    it.each<[string, Row, Record<string, string>]>([
      ['a member', { memberUid: 'member', status: 'Update', teamLead: false, teamAdmin: true }, { member: 'admin' }],
      ['a new person', { memberUid: 'new', status: 'Add', teamLead: false, teamAdmin: true }, { new: 'admin' }],
      ['nobody', { memberUid: 'member', status: 'Update', teamLead: false, teamAdmin: false }, {}],
    ])('lets a team admin make %s a team admin while every other row goes along', async (_label, sent, changes) => {
      const rows = everyone(sent);
      if (sent.memberUid === 'new') rows.push(row('new', sent));
      expect(await status(run.save('admin', { ...FORM, teamMemberRoles: rows }))).toBe(200);
      expect(await rolesOf(prisma)).toEqual(after(changes));
    });

    it('lets a team admin save a form without member rows', async () => {
      await run.save('admin', FORM);
      expect((await team()).shortDescription).toBe('New pitch');
    });
  });

  describe('rows that are out of date', () => {
    const CHANGED = "The team's members have changed. Reload the page and try again.";

    it.each<[string, Row]>([
      ['an edit of someone who left', row('new', { status: 'Update' })],
      ['an add of someone already on the team', row('member', { status: 'Add' })],
    ])('answers 409 for %s, and stores nothing', async (_label, stale) => {
      for (const who of ['staff', 'lead', 'admin']) {
        const rows = [row('member2', { status: 'Delete' }), stale];
        const error = await run.save(who, { ...FORM, teamMemberRoles: rows }).catch((e: unknown) => e);
        expect([error.getStatus?.(), error.message]).toEqual([409, CHANGED]);
        expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
        expect((await team()).shortDescription).toBe('Old pitch');
      }
    });

    it('a person who may not send the row still gets 403', async () => {
      const stale = row('new', { status: 'Update', teamLead: true });
      expect(await status(run.save('admin', { ...FORM, teamMemberRoles: [stale] }))).toBe(403);
      expect(await status(run.save('member', { ...FORM, teamMemberRoles: [row('new', { status: 'Update' })] }))).toBe(
        403
      );
    });

    it('a removal of someone already gone passes', async () => {
      const gone = row('new', { status: 'Delete' });
      expect(await status(run.save('lead', { ...FORM, teamMemberRoles: [gone] }))).toBe(200);
      expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
      expect((await team()).shortDescription).toBe('New pitch');
    });
  });

  describe('malformed rows', () => {
    it.each<[string, Row[]]>([
      ['both marks', [row('member', { status: 'Update', teamLead: true, teamAdmin: true })]],
      ['a member twice', [row('member', { status: 'Update' }), row('member', { status: 'Delete' })]],
      ['a mark that is not a boolean', [row('member', { status: 'Update', teamAdmin: 'yes' })]],
      ['no member', [row('', { status: 'Update' })]],
    ])('answers 400 for %s', async (_label, rows) => {
      expect(await status(run.save('lead', { ...FORM, teamMemberRoles: rows }))).toBe(400);
      expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
      expect((await team()).shortDescription).toBe('Old pitch');
    });

    it('writes only the known fields of a row', async () => {
      const sent = row('member', { status: 'Update', id: 999, endDate: '2020-01-01T00:00:00.000Z', role: 'Designer' });
      await run.save('lead', { ...FORM, teamMemberRoles: [sent] });
      const [saved] = await prisma.teamMemberRole.findMany({ where: { teamUid: 'team-1', memberUid: 'member' } });
      expect(saved).toMatchObject({ role: 'Designer', endDate: null });
      expect(saved.id).not.toBe(999);
    });
  });

  describe('what a team admin cannot change on the team', () => {
    it.each<[string, Row]>([
      ['another address', { jobReferEmail: 'me@example.com' }],
      ['no address', { jobReferEmail: '' }],
      ['another copy address', { jobReferCcEmails: ['a@example.com', 'me@example.com'] }],
      ['one more copy address', { jobReferCcEmails: ['a@example.com', 'b@example.com', 'me@example.com'] }],
      ['no copy addresses', { jobReferCcEmails: [] }],
    ])('refuses %s for the applications, and lets a lead save it', async (_label, change) => {
      expect(await status(run.save('admin', { ...FORM, ...change }))).toBe(403);
      expect(await team()).toMatchObject(STORED_TEAM);
      expect(await status(run.save('lead', { ...FORM, ...change }))).toBe(200);
      expect(await team()).not.toMatchObject(STORED_TEAM);
    });

    it.each<[string, Row]>([
      ['the stored values', { jobReferCcEmails: STORED_TEAM.jobReferCcEmails }],
      [
        'another letter case and spaces',
        { jobReferEmail: ' Jobs@Example.com ', jobReferCcEmails: ['A@example.com', 'B@example.com'] },
      ],
      ['another order and a repeat', { jobReferCcEmails: ['b@example.com', 'a@example.com', 'B@example.com'] }],
      ['nothing', { jobReferEmail: undefined }],
    ])('saves the team when the addresses are %s', async (_label, same) => {
      expect(await status(run.save('admin', { ...FORM, ...same }))).toBe(200);
      expect(await team()).toMatchObject({ ...STORED_TEAM, shortDescription: 'New pitch' });
    });

    it.each<[string, Row]>([
      ['null', { jobReferEmail: null, jobReferCcEmails: null }],
      ['empty', { jobReferEmail: '', jobReferCcEmails: [] }],
    ])('takes %s as no change when the team has no addresses', async (_label, none) => {
      await prisma.team.update({ where: { uid: 'team-1' }, data: { jobReferEmail: null, jobReferCcEmails: [] } });
      expect(await status(run.save('admin', { ...FORM, ...none }))).toBe(200);
      expect((await team()).shortDescription).toBe('New pitch');
    });

    it('leaves the status, tier, priority and PL friend mark as they are', async () => {
      await run.save('admin', { ...FORM, status: 'INACTIVE', tier: 4, priority: 1, plnFriend: true });
      expect(await team()).toMatchObject({ ...STORED_TEAM, shortDescription: 'New pitch' });
    });
  });

  describe('what only a directory admin changes on the team', () => {
    const ADMIN_FIELDS = { status: 'INACTIVE', tier: 4, priority: 1, plnFriend: true, airtableRecId: 'rec1' };
    const { status, tier, priority, plnFriend } = STORED_TEAM;
    const kept = { status, tier, priority, plnFriend };

    it('a lead saves the rest of the form, and these fields stay', async () => {
      await run.save('lead', { ...FORM, ...ADMIN_FIELDS, jobReferEmail: 'new@example.com' });
      const saved = await team();
      expect(saved).toMatchObject({ ...kept, shortDescription: 'New pitch', jobReferEmail: 'new@example.com' });
      expect(saved).toMatchObject({ website: FORM.website, contactMethod: FORM.contactMethod });
      expect(saved.airtableRecId ?? null).toBeNull();
    });

    it.each<Row>([{ status: 'INACTIVE' }, { tier: 4 }, { priority: 1 }, { plnFriend: true }])(
      'a lead sends %j',
      async (field) => {
        await run.save('lead', { ...FORM, ...field });
        expect(await team()).toMatchObject({ ...kept, shortDescription: 'New pitch' });
      }
    );

    // Settings > Teams sends false when the form does not show the switch.
    it('a form without the friend switch does not take the mark away', async () => {
      await run.save('staff', { ...FORM, plnFriend: true });
      await run.save('lead', { ...FORM, plnFriend: false });
      expect((await team()).plnFriend).toBe(true);
    });

    // A section of the team page sends the whole loaded team: an old copy must not undo what an admin set meanwhile.
    it('a lead whose page is older than the change of an admin', async () => {
      await run.save('staff', { ...FORM, status: 'INACTIVE', priority: 1 });
      await run.save('lead', { ...FORM, shortDescription: 'By the lead', status: 'ACTIVE', priority: 3 });
      expect(await team()).toMatchObject({ status: 'INACTIVE', priority: 1, shortDescription: 'By the lead' });
    });

    it('a directory admin sets them all', async () => {
      await run.save('staff', { ...FORM, ...ADMIN_FIELDS });
      expect(await team()).toMatchObject(ADMIN_FIELDS);
    });
  });

  it.each(['lead', 'staff'])('a team save by %s with another participantType is a 400', async (who) => {
    const newData = { ...FORM, email: 'team@example.com', dateFounded: 5 };
    const body = { participantType: 'MEMBER', referenceUid: 'team-1', uniqueIdentifier: 'Acme', newData };
    const sent = new ParticipantsReqValidationPipe().transform(body, { type: 'body' } as any);
    const refused = run.controller.updateOne('team-1', sent, { userEmail: `${who}@example.com` });
    await expect(refused).rejects.toMatchObject({ status: 400, message: 'participantType must be TEAM' });
    expect(await team()).toMatchObject(STORED_TEAM);
    expect(run.hooks.postUpdateActions).not.toHaveBeenCalled();
  });

  describe('PATCH profile-update', () => {
    const patch = (who: string, body: Row) =>
      run.controller.memberSelfUpdate('team-1', body, { userEmail: `${who}@example.com` });

    it.each([
      ['lead', true],
      ['admin', true],
      ['staff', true],
      ['member', false],
      ['ended', false],
      ['ended-lead', false],
      ['other-lead', false],
    ])('%s sets the website: %s', async (who, allowed) => {
      await patch(who, { website: 'https://new.example.com' });
      expect((await team()).website ?? null).toBe(allowed ? 'https://new.example.com' : null);
    });

    it.each(['member', 'admin', 'lead'])(
      'marks in the body do nothing for %s, and a title keeps the role',
      async (who) => {
        await patch(who, { role: 'Designer', teamLead: true, teamAdmin: true });
        expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
      }
    );

    it('joining a team this way gives an ordinary member', async () => {
      await patch('new', { role: 'Designer', teamLead: true, teamAdmin: true });
      expect(await rolesOf(prisma)).toEqual(after({ new: 'member' }));
    });
  });

  describe('a team admin who gives the role by hand', () => {
    const give = (memberUid: string, extra: Row = {}) =>
      row(memberUid, { status: memberUid === 'new' ? 'Add' : 'Update', teamAdmin: true, ...extra });
    const save = (who: string, ...teamMemberRoles: Row[]) => run.save(who, { ...FORM, teamMemberRoles });
    const refused = (promise: Promise<unknown>) =>
      promise.then(
        () => [200],
        (error) => [error.getStatus?.(), error.message]
      );
    const approval = (memberUid: string, state: string) =>
      prisma.memberApproval.updateMany({ where: { memberUid }, data: { state } });
    const NOT_APPROVED = 'Only an approved team admin can make a member a team admin, and only an approved member';
    const CHANGED = "The team's members have changed. Reload the page and try again.";

    it.each([
      ['PENDING', 'admin', 'member'],
      ['REJECTED', 'admin', 'member'],
      ['PENDING', 'member', 'member'],
      ['REJECTED', 'member', 'member'],
      ['PENDING', 'new', 'new'],
    ])('is refused while the approval is %s for %s, and %s keeps their role', async (state, who, memberUid) => {
      await approval(who, state);
      expect(await refused(save('admin', give(memberUid)))).toEqual([403, NOT_APPROVED]);
      const action = memberUid === 'new' ? 'add' : 'update';
      expect(await refused(run.agent('admin', { action, memberUid, teamAdmin: true }))).toEqual([403, NOT_APPROVED]);
      expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
      expect((await team()).shortDescription).toBe('Old pitch');
      // The rest of what they may do stays.
      const ordinary = row(memberUid, { status: memberUid === 'new' ? 'Add' : 'Update', role: 'Designer' });
      expect(await status(save('admin', ordinary))).toBe(200);
    });

    it('is refused for a deleted member', async () => {
      await prisma.member.update({ where: { uid: 'member' }, data: { deletedAt: new Date() } });
      expect(await refused(save('admin', give('member')))).toEqual([403, NOT_APPROVED]);
    });

    it.each(['lead', 'staff'])('%s gives it without that check', async (who) => {
      for (const uid of [who, 'member']) await approval(uid, 'PENDING');
      expect(await status(save(who, give('member')))).toBe(200);
      expect(await rolesOf(prisma)).toEqual(after({ member: 'admin' }));
    });

    it('answers 409 when the member has the role already, and stores nothing', async () => {
      for (const sent of [give('admin2'), give('admin2', { status: 'Add' }), give('admin2', { teamLead: false })]) {
        expect(await refused(save('admin', sent))).toEqual([409, CHANGED]);
      }
      expect(await refused(run.agent('admin', { action: 'update', memberUid: 'admin2', teamAdmin: true }))).toEqual([
        409,
        CHANGED,
      ]);
      expect((await team()).shortDescription).toBe('Old pitch');
      expect(await status(save('lead', give('admin2')))).toBe(200);
      expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
    });

    it.each<[string, Row[]]>([
      ['their own row', [give('admin')]],
      ['a lead', [give('lead2')]],
      ['a refused row beside it', [give('admin2'), row('lead2', { status: 'Delete' })]],
      ['someone whose role has ended', [give('ended')]],
    ])('still answers 403 for %s', async (_label, rows) => {
      expect(await refused(save('admin', ...rows))).toEqual([
        403,
        'Only a team lead or a directory admin can change roles',
      ]);
      expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
    });
  });

  describe('someone whose role on the team has ended (LAB-3818)', () => {
    const stored = (memberUid: string) =>
      prisma.teamMemberRole.findUnique({ where: { memberUid_teamUid: { memberUid, teamUid: 'team-1' } } });
    const add = (memberUid: string, marks: Row = {}) => row(memberUid, { status: 'Add', role: 'Advisor', ...marks });

    it.each(['staff', 'lead'])('%s adds them again, with the role that was sent', async (actor) => {
      const teamMemberRoles = [add('ended'), add('ended-lead', { teamLead: true })];
      expect(await status(run.save(actor, { ...FORM, teamMemberRoles }))).toBe(200);
      expect(await rolesOf(prisma)).toEqual(after({ ended: 'member', 'ended-lead': 'lead' }));
      expect(await stored('ended')).toMatchObject({ role: 'Advisor', endDate: null, teamAdmin: false });
      expect(await status(run.save('ended-lead', { ...FORM, shortDescription: 'By the lead' }))).toBe(200);
    });

    it('a mark that was not sent does not come back', async () => {
      await run.save('lead', { ...FORM, teamMemberRoles: [add('ended-lead')] });
      expect(await rolesOf(prisma)).toEqual(after({ 'ended-lead': 'member' }));
    });

    it('they can come back as a Team Admin', async () => {
      const teamMemberRoles = [add('ended-lead', { teamAdmin: true })];
      expect(await status(run.save('lead', { ...FORM, teamMemberRoles }))).toBe(200);
      expect(await rolesOf(prisma)).toEqual(after({ 'ended-lead': 'admin' }));
    });

    it('MCP update_team_roster adds them again', async () => {
      await run.agent('lead', { action: 'add', memberUid: 'ended-lead', teamLead: true });
      expect(await rolesOf(prisma)).toEqual(after({ 'ended-lead': 'lead' }));
    });

    it.each([
      ['ended-lead', 403],
      ['ended', 403],
    ])('a team admin does not add %s again: %s', async (memberUid, expected) => {
      expect(await status(run.save('admin', { ...FORM, teamMemberRoles: [add(memberUid)] }))).toBe(expected);
      expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
    });

    it('a team admin does not add a former ordinary member again', async () => {
      const where = { memberUid_teamUid: { memberUid: 'member', teamUid: 'team-1' } };
      await prisma.teamMemberRole.update({ where, data: { endDate: new Date('2026-01-01') } });
      const sent = { ...FORM, teamMemberRoles: [add('member')] };
      expect(await status(run.save('admin', sent))).toBe(409);
      expect(await status(run.agent('admin', { action: 'add', memberUid: 'member' }))).toBe(409);
      for (const action of ['Add', 'Update']) {
        const teamMemberRoles = [{ ...add('member', { teamAdmin: true }), status: action }];
        expect(await status(run.save('admin', { ...FORM, teamMemberRoles }))).toBe(409);
      }
      expect((await stored('member')).endDate).toEqual(new Date('2026-01-01'));
    });

    const update = (memberUid: string, marks: Row = {}) => ({ ...add(memberUid, marks), status: 'Update' });

    it.each([
      ['staff', 'ended-lead', { teamLead: true }, 'lead'],
      ['lead', 'ended-lead', { teamLead: true }, 'lead'],
      ['lead', 'ended', { teamLead: true }, 'lead'],
      ['lead', 'ended', { teamAdmin: true }, 'admin'],
      ['lead', 'ended-lead', { teamLead: false, teamAdmin: true }, 'admin'],
    ])('an edit by %s that gives %s a mark %j brings them back', async (actor, memberUid, marks, role) => {
      const teamMemberRoles = [update(memberUid, marks)];
      expect(await status(run.save(actor, { ...FORM, teamMemberRoles }))).toBe(200);
      expect(await rolesOf(prisma)).toEqual(after({ [memberUid]: role }));
      expect(await stored(memberUid)).toMatchObject({ role: 'Advisor', endDate: null });
      expect(await status(run.save(memberUid, { ...FORM, shortDescription: 'By them' }))).toBe(200);
    });

    it.each([{}, { teamLead: false, teamAdmin: false }])('an edit with no mark %j does not', async (marks) => {
      const teamMemberRoles = [update('ended-lead', marks), update('ended', marks)];
      expect(await status(run.save('staff', { ...FORM, teamMemberRoles }))).toBe(200);
      for (const memberUid of ['ended-lead', 'ended']) {
        expect(await stored(memberUid)).toMatchObject({ role: 'Advisor', endDate: new Date('2026-01-01') });
      }
    });

    it('a team admin does not bring them back with an edit', async () => {
      const teamMemberRoles = [update('ended', { teamAdmin: true })];
      expect(await status(run.save('admin', { ...FORM, teamMemberRoles }))).toBe(403);
      expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
    });

    it('a mark for someone whose role ends later keeps that date', async () => {
      const endDate = new Date('2099-01-01');
      const where = { memberUid_teamUid: { memberUid: 'member', teamUid: 'team-1' } };
      await prisma.teamMemberRole.update({ where, data: { endDate } });
      await run.save('lead', { ...FORM, teamMemberRoles: [update('member', { teamLead: true })] });
      expect(await stored('member')).toMatchObject({ teamLead: true, endDate });
    });

    it('someone who is on the team is still a 409', async () => {
      expect(await status(run.save('lead', { ...FORM, teamMemberRoles: [add('member')] }))).toBe(409);
    });
  });

  it.each([
    ['lead', 200],
    ['admin', 200],
    ['member', 403],
    ['ended', 403],
    ['ended-lead', 403],
    ['staff', 403],
  ])('PATCH enrichment-review by %s: %s', async (who, expected) => {
    const enrichment = { reviewEnrichment: jest.fn() };
    Object.assign(run.controller, {
      membersService: run.teams.membersService,
      teamEnrichmentService: enrichment,
    });
    const request = { userEmail: `${who}@example.com` };
    expect(await status(run.controller.reviewEnrichment('team-1', { status: 'Reviewed' }, request))).toBe(expected);
    expect(enrichment.reviewEnrichment).toHaveBeenCalledTimes(expected === 200 ? 1 : 0);
  });

  const EDITORS: [string, number][] = [
    ['lead', 200],
    ['admin', 200],
    ['member', 403],
    ['ended', 403],
    ['ended-lead', 403],
    ['other-admin', 403],
    ['new', 403],
  ];
  /** `other-admin` is `new` as a Team Admin of team-2. */
  const caller = async (who: string) => {
    if (who !== 'other-admin') return who;
    await prisma.teamMemberRole.create({ data: { memberUid: 'new', teamUid: 'team-2', teamAdmin: true } });
    return 'new';
  };

  it.each(EDITORS)('MCP update_team_fund_profile by %s: %s', async (who, expected) => {
    const args = { teamUid: 'team-1', isFund: true };
    expect(await status(run.callTool('update_team_fund_profile', await caller(who), args))).toBe(expected);
    expect(!!(await team()).isFund).toBe(expected === 200);
  });

  it.each(EDITORS)('MCP review_team_enrichment by %s: %s', async (who, expected) => {
    const args = { teamUid: 'team-1', status: 'Reviewed' };
    expect(await status(run.callTool('review_team_enrichment', await caller(who), args))).toBe(expected);
    expect(run.enrichment.reviewEnrichment).toHaveBeenCalledTimes(expected === 200 ? 1 : 0);
  });
});

describe.each(DATABASES)('an open request for Team Admin, $name (LAB-3815)', ({ open }) => {
  let db: ReturnType<typeof open>;
  let run: ReturnType<typeof app>;
  let requestUid: string;

  beforeAll(() => {
    db = open();
  });
  beforeEach(async () => {
    process.env.TEAM_ADMIN_REQUEST_EMAILS_ENABLED = 'true';
    process.env.WEB_UI_BASE_URL = 'https://web.example.com';
    await seed(db.prisma);
    run = app(db.prisma);
    requestUid = (await db.prisma.teamAdminRequest.create({ data: { teamUid: 'team-1', memberUid: 'member' } })).uid;
  });
  afterAll(async () => {
    delete process.env.TEAM_ADMIN_REQUEST_EMAILS_ENABLED;
    await db.close();
  });

  const give = ACTIONS['make a member a team admin'];
  const paths = (['lead', 'admin', 'staff'] as const).flatMap((who): [string, string, () => Promise<unknown>][] => [
    ['a team save', who, () => run.save(who, { ...FORM, teamMemberRoles: [give.row] })],
    ['the roster tool', who, () => run.agent(who, give.agent)],
  ]);

  it.each(paths)('%s of %s approves it, with one email', async (_, who, act) => {
    await act();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const stored = await db.prisma.teamAdminRequest.findUnique({ where: { uid: requestUid } });
    expect(stored).toMatchObject({ status: 'APPROVED', decidedByUid: who });
    expect(run.sendHtmlEmail.mock.calls.map(([email]) => email.to)).toEqual([['member@example.com']]);
  });

  it.each(['admin', 'member'])('a team admin gives the role while %s is not approved: not answered', async (uid) => {
    await db.prisma.memberApproval.updateMany({ where: { memberUid: uid }, data: { state: 'REJECTED' } });
    expect(await status(run.save('admin', { ...FORM, teamMemberRoles: [give.row] }))).toBe(403);
    const { status: stored } = await db.prisma.teamAdminRequest.findUnique({ where: { uid: requestUid } });
    expect(stored).not.toBe('APPROVED');
    expect(run.sendHtmlEmail).not.toHaveBeenCalled();
  });

  it('a refused save leaves it open', async () => {
    expect(await status(run.save('member2', { ...FORM, teamMemberRoles: [give.row] }))).toBe(403);
    const stored = await db.prisma.teamAdminRequest.findUnique({ where: { uid: requestUid } });
    expect(stored.status).toBe('OPEN');
    expect(run.sendHtmlEmail).not.toHaveBeenCalled();
  });
});

(testDatabaseUrl() ? describe : describe.skip).each(POSTGRES)('two people at once, $name (LAB-3814)', ({ open }) => {
  let db: ReturnType<typeof open>;
  let run: ReturnType<typeof app>;

  beforeAll(() => {
    db = open();
  });
  beforeEach(async () => {
    await seed(db.prisma);
    run = app(db.prisma);
  });
  afterAll(() => db.close());

  it.each<[string, Row]>([
    ['remove a member', row('member', { status: 'Delete' })],
    ['make a member a team admin', row('member', { status: 'Update', teamAdmin: true })],
  ])('a team admin who is lowered while their save waits is refused: %s', async (_label, sent) => {
    const roles = rolesService(db.prisma).roles;
    let waiting: Promise<number> | undefined;
    await db.prisma.$transaction(async (tx: any) => {
      await roles.lockTeam(tx, 'team-1');
      waiting = status(run.save('admin', { ...FORM, teamMemberRoles: [sent] }));
      await new Promise((resolve) => setTimeout(resolve, 300));
      await tx.teamMemberRole.updateMany({ where: { memberUid: 'admin' }, data: { teamAdmin: false } });
    });
    expect(await waiting).toBe(403);
    expect(await rolesOf(db.prisma)).toEqual(after({ admin: 'member' }));
  });

  it('two team admins who give one member the role: the second gets 409', async () => {
    const roles = rolesService(db.prisma).roles;
    const give = { ...FORM, teamMemberRoles: [row('member', { status: 'Update', teamAdmin: true })] };
    let saves: Promise<number>[] = [];
    // Both wait for the team and go on one after the other.
    await db.prisma.$transaction(async (tx: any) => {
      await roles.lockTeam(tx, 'team-1');
      saves = ['admin', 'admin2'].map((who) => status(run.save(who, give)));
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect((await Promise.all(saves)).sort()).toEqual([200, 409]);
    expect(await rolesOf(db.prisma)).toEqual(after({ member: 'admin' }));
  });

  it('team saves, roster changes and profile updates of one team never deadlock', async () => {
    // Everyone writes the role row of lead2 and the team row.
    const jobs = Array.from({ length: 12 }, (_, index) => index).flatMap((index) => {
      const sent = row('lead2', { status: 'Update', teamLead: true, role: `A${index}` });
      const own = { role: `C${index}`, website: `https://${index}.example.com` };
      return [
        run.save('lead', { ...FORM, teamMemberRoles: [sent] }),
        run.agent('lead', { action: 'update', memberUid: 'lead2', role: `B${index}` }),
        run.controller.memberSelfUpdate('team-1', own, { userEmail: 'lead2@example.com' }),
        run.save('admin', FORM),
      ];
    });
    const failed = (await Promise.allSettled(jobs)).filter((result) => result.status === 'rejected');
    expect(failed).toEqual([]);
  });
});

describe.each(DATABASES)('a member who leaves between the plan and the write, $name (LAB-3815)', ({ open }) => {
  let db: ReturnType<typeof open>;

  beforeAll(() => {
    db = open();
  });
  beforeEach(() => seed(db.prisma));
  afterAll(() => db.close());

  it('answers a clean 409 and writes nothing, not a 500', async () => {
    const roles = rolesService(db.prisma).roles;
    const actor = { uid: 'lead', isDirectoryAdmin: false };
    // The lead gives both members the admin mark in one save.
    const changes = [
      { ...row('member2', { teamAdmin: true }), action: 'Update' },
      { ...row('member', { teamAdmin: true }), action: 'Update' },
    ];
    // Plan reads while both members are on the team.
    const plan = await db.prisma.$transaction((tx: any) =>
      roles.planRoleChanges({ tx, teamUid: 'team-1', actor, changes })
    );
    // The member removes themselves from their own profile before the write lands.
    await db.prisma.teamMemberRole.deleteMany({ where: { teamUid: 'team-1', memberUid: 'member' } });
    // Writing the plan now finds the row gone: a clean 409, as the decision road gives.
    await expect(db.prisma.$transaction((tx: any) => roles.applyRoleChanges(tx, plan))).rejects.toBeInstanceOf(
      ConflictException
    );
    // The save was atomic: member2 was not quietly promoted.
    expect(await rolesOf(db.prisma)).toEqual(after({ member: undefined }));
  });
});
