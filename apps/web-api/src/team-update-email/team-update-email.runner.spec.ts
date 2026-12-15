import { Logger } from '@nestjs/common';
import { TeamUpdateEmailRunResponseSchema } from 'libs/contracts/src/schema/team-update-email';
import { verifyActivationEmailStopToken } from '../activation-emails/activation-email-token.util';
import { ActivationEmailService } from '../activation-emails/activation-email.service';
import { AddDealEmailRunner } from '../add-deal-email/add-deal-email.runner';
import { OfficeHoursEmailRunner } from '../office-hours-email/office-hours-email.runner';
import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import { TeamEventsEmailRunner } from '../team-events-email/team-events-email.runner';
import { TeamEventsEmailService } from '../team-events-email/team-events-email.service';
import { TeamViewersEmailRunner } from '../team-viewers/team-viewers-email.runner';
import { meetsF1Minimum } from '../team-viewers/team-viewers.logic';
import { TeamViewersService } from '../team-viewers/team-viewers.service';
import { TeamUpdateEmailRunner } from './team-update-email.runner';

/**
 * The "update your team" run end to end over the in-memory Prisma, which evaluates the real `where` arguments: the real
 * F2, F3 and F4 rules, F1's real lead rule and summary, and the real `ActivationEmailService`. Only the raw SQL view
 * reads, the permission lookup, SES and PostHog are fakes.
 */

const NOW = new Date('2026-12-14T14:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const inDays = (days: number) => new Date(NOW.getTime() + days * DAY);

type Row = Record<string, unknown>;

/** A team with every to-do row: a product and no deal, Lisbon (where the event is), no focus area. */
const team = (uid: string, over: Row = {}): Row => ({
  uid,
  name: uid,
  shortDescription: null,
  status: 'ACTIVE',
  accessLevel: 'L1',
  location: 'Lisbon',
  locations: ['Lisbon'],
  teamFocusAreas: [],
  maintainingProjects: [{ uid: `p-${uid}`, isDeleted: false }],
  ...over,
});
const FOCUS = [{ id: 1, focusArea: { title: 'Storage' }, ancestorArea: { title: 'Storage' } }];
/** Nothing to do for this team. */
const done = (uid: string, over: Row = {}) =>
  team(uid, { location: null, locations: [], teamFocusAreas: FOCUS, maintainingProjects: [], ...over });
const member = (uid: string, over: Row = {}): Row => ({
  uid,
  name: `${uid[0].toUpperCase()}${uid.slice(1)} Person`,
  email: `${uid}@example.com`,
  deletedAt: null,
  accessLevel: 'L4',
  officeHours: 'https://cal.com/x',
  memberApproval: { state: 'APPROVED' },
  notificationSetting: null,
  activity: null,
  image: null,
  ...over,
});
const role = (teamUid: string, memberUid: string, over: Row = {}): Row => ({
  id: 1,
  teamUid,
  memberUid,
  teamLead: true,
  mainTeam: true,
  role: 'CEO',
  roleTags: [],
  endDate: null,
  ...over,
});
const event = (uid: string, over: Row = {}): Row => ({
  uid,
  name: 'FIL Dev Summit',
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
const sentRow = (memberUid: string, teamUid: string, sentAt: Date, kind = 'team-update'): Row => ({
  uid: `s-${memberUid}-${teamUid}`,
  memberUid,
  teamUid,
  kind,
  sentAt,
});

type Views = { signedIn: number; outside?: number };

function setup(
  tables: {
    teams?: Row[];
    members?: Row[];
    roles?: Row[];
    events?: Row[];
    deals?: Row[];
    sends?: Row[];
    /** By team uid. Default: 2 signed-in viewers for every team, the least that gets an email. */
    views?: Record<string, Views>;
    /** Different signed-in viewers of a member's own profile. */
    profileViews?: Record<string, number>;
    /** Members with `oh.supply.write`. Default: everyone. */
    canSetUpOfficeHours?: string[];
  } = {}
) {
  const viewers = Array.from({ length: 9 }, (_, i) => member(`viewer${i}`, { teamMemberRoles: [] }));
  const teams = tables.teams ?? [team('acme')];
  const db = new InMemoryPrisma({
    team: teams,
    member: [...(tables.members ?? [member('maria')]), ...viewers],
    teamMemberRole: tables.roles ?? [role('acme', 'maria')],
    pLEvent: tables.events ?? [event('e1')],
    deal: tables.deals ?? [],
    activationEmailSend: tables.sends ?? [],
  });
  const prisma = {
    ...db.client(),
    teamFocusArea: { count: async () => 0 },
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(prisma),
  };
  const aws = { isEmailServiceEnabled: jest.fn(() => true), sendHtmlEmail: jest.fn().mockResolvedValue({}) };
  const analytics = { trackEvent: jest.fn().mockResolvedValue(undefined) };
  const send = new ActivationEmailService(prisma as never, aws as never, analytics as never);

  const views = Object.entries(
    tables.views ?? Object.fromEntries(teams.map(({ uid }): [string, Views] => [String(uid), { signedIn: 2 }]))
  );
  const inScope = (uids: string[] | null) => views.filter(([uid]) => !uids || uids.includes(uid));
  const teamViewers = new TeamViewersService(prisma as never);
  jest
    .spyOn(teamViewers, 'viewerRows')
    .mockImplementation(async (uids) =>
      inScope(uids).flatMap(([teamUid, { signedIn }]) =>
        Array.from({ length: signedIn }, (_, i) => ({ teamUid, memberUid: `viewer${i}`, views: 7, lastViewedAt: NOW }))
      )
    );
  jest
    .spyOn(teamViewers, 'outsideRows')
    .mockImplementation(async (uids) =>
      inScope(uids).flatMap(([teamUid, { outside }]) =>
        outside ? [{ teamUid, count: outside, lastViewedAt: NOW }] : []
      )
    );
  const memberViewers = {
    viewerRows: jest.fn(async (uids: string[] | null) =>
      Object.entries(tables.profileViews ?? {})
        .filter(([uid]) => !uids || uids.includes(uid))
        .flatMap(([profileUid, count]) =>
          Array.from({ length: count }, (_, i) => ({
            profileUid,
            memberUid: `viewer${i}`,
            views: 7,
            lastViewedAt: NOW,
          }))
        )
    ),
  };
  const accessControl = {
    hasPermission: jest.fn(async (uid: string) => ({ allowed: (tables.canSetUpOfficeHours ?? [uid]).includes(uid) })),
  };
  const f1 = new TeamViewersEmailRunner(prisma as never, teamViewers, send, aws as never);
  const runner = new TeamUpdateEmailRunner(
    prisma as never,
    teamViewers,
    f1,
    new AddDealEmailRunner(prisma as never),
    new TeamEventsEmailRunner(new TeamEventsEmailService(prisma as never)),
    new OfficeHoursEmailRunner(prisma as never, memberViewers as never, accessControl as never),
    send,
    aws as never
  );
  const mails = () => aws.sendHtmlEmail.mock.calls.map(([mail]) => `${mail.to[0]}: ${mail.subject}`);
  return { runner, send, aws, analytics, mails, sends: () => db.all('activationEmailSend') };
}

type Result = Awaited<ReturnType<TeamUpdateEmailRunner['run']>>;
const statuses = (result: Result) => Object.fromEntries(result.teams.map((entry) => [entry.teamUid, entry.status]));
const recipients = (result: Result) =>
  Object.fromEntries(
    result.teams.map((entry) => [
      entry.teamUid,
      entry.recipients.map((r) => `${r.memberUid} ${r.status}${r.reason ? `:${r.reason}` : ''} [${r.rows.join(', ')}]`),
    ])
  );

describe('TeamUpdateEmailRunner (LAB-3606)', () => {
  const env = { ...process.env };
  let logged: string[];
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
    process.env.WEB_API_BASE_URL = 'https://api.example.com';
    process.env.ACTIVATION_EMAIL_TOKEN_SECRET = 'test-secret';
    process.env.ACTIVATION_EMAIL_DRY_RUN = 'false';
    process.env.LABOS_EMAIL = 'labos@example.com';
    delete process.env.ACTIVATION_TEAM_UPDATE_TEAM_UIDS;
    delete process.env.TEAM_VIEWERS_PAGE_ENABLED;
    logged = [];
    jest.spyOn(Logger.prototype, 'log').mockImplementation((message) => void logged.push(String(message)));
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  const TWO_LEADS = {
    members: [member('maria'), member('bo')],
    roles: [role('acme', 'maria'), role('acme', 'bo')],
  };

  describe('what the email shows', () => {
    it('AC1: 5 viewers (3 signed in), no deal, no event, no focus area: every lead gets the views block and 3 rows', async () => {
      const { runner, aws, sends } = setup({ ...TWO_LEADS, views: { acme: { signedIn: 3, outside: 2 } } });
      const result = await runner.run({ teamUids: ['acme'], renderOnly: true }, NOW);
      expect(TeamUpdateEmailRunResponseSchema.parse(result)).toEqual(result);
      expect(result.mode).toBe('render');
      expect(result.teams).toEqual([
        expect.objectContaining({
          teamUid: 'acme',
          teamName: 'acme',
          status: 'ran',
          viewerCount: 5,
          signedInViewerCount: 3,
          viewsBlock: true,
        }),
      ]);
      expect(recipients(result)).toEqual({
        acme: ['maria rendered [focus-areas, deal, events]', 'bo rendered [focus-areas, deal, events]'],
      });
      for (const { email } of result.teams[0].recipients) {
        expect(email?.subject).toBe('5 people viewed acme in the last 2 weeks');
        expect(email?.text).toContain('5 viewers in the last 2 weeks\n3 other · 2 outside the network');
        expect(email?.text).toContain('Add a deal for network teams');
        expect(email?.text).toContain('FIL Dev Summit is in Lisbon on Dec 24–26.');
        expect(email?.text).toContain('Add focus areas');
        expect(email?.text).not.toContain('Set up Office Hours');
      }
      // Nothing is sent or recorded, and each lead has their own working stop link.
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
      expect(sends()).toEqual([]);
      const tokens = result.teams[0].recipients.map(({ email }) =>
        decodeURIComponent(/stop\?token=([^&"]+)/.exec(email?.html ?? '')?.[1] ?? '')
      );
      expect(tokens.map((token) => verifyActivationEmailStopToken(token, NOW.getTime())?.memberUid)).toEqual([
        'maria',
        'bo',
      ]);
    });

    it.each([
      ['2 signed in, no visitors', { signedIn: 2 }, true],
      ['3 signed in, no visitors (F1 skips it)', { signedIn: 3 }, true],
      ['2 signed in and 50 visitors', { signedIn: 2, outside: 50 }, true],
      ['1 signed in and 50 visitors', { signedIn: 1, outside: 50 }, false],
      ['only visitors', { signedIn: 0, outside: 50 }, false],
      ['no viewers', { signedIn: 0 }, false],
    ])('needs 2 signed-in viewers, whatever the visitors: %s', async (_label, views: Views, sent) => {
      const { runner, mails, sends } = setup({ teams: [done('acme')], ...TWO_LEADS, views: { acme: views } });
      const result = await runner.run({}, NOW);
      expect(TeamUpdateEmailRunResponseSchema.parse(result)).toEqual(result);
      expect(result.teams[0]).toMatchObject({
        status: sent ? 'ran' : 'too-few-viewers',
        viewerCount: views.signedIn + (views.outside ?? 0),
        signedInViewerCount: views.signedIn,
        viewsBlock: sent,
      });
      const count = views.signedIn + (views.outside ?? 0);
      expect(mails()).toEqual(
        sent
          ? [
              `maria@example.com: ${count} people viewed acme in the last 2 weeks`,
              `bo@example.com: ${count} people viewed acme in the last 2 weeks`,
            ]
          : []
      );
      expect(sends()).toHaveLength(sent ? 2 : 0);
      // No lead of a team below the rule is listed, as for an L0 team.
      if (!sent) expect(recipients(result)).toEqual({ acme: [] });
    });

    it('is not F1’s minimum: 3 signed-in viewers send this email and not F1', () => {
      expect(meetsF1Minimum(3, 0)).toBe(false);
    });

    it('1 signed-in viewer and many visitors: too-few-viewers, also when rendering, though every row applies', async () => {
      const { runner } = setup({ ...TWO_LEADS, views: { acme: { signedIn: 1, outside: 20 } } });
      const rendered = await runner.run({ teamUids: ['acme'], renderOnly: true }, NOW);
      expect(rendered.teams).toEqual([
        {
          teamUid: 'acme',
          teamName: 'acme',
          status: 'too-few-viewers',
          viewerCount: 21,
          signedInViewerCount: 1,
          viewsBlock: false,
          recipients: [],
        },
      ]);
    });

    it('checks the viewers after unknown-team and hidden-team, and before the leads', async () => {
      const { runner } = setup({
        teams: [team('hidden', { accessLevel: 'L0' }), team('few'), team('nolead')],
        roles: [],
        views: { hidden: { signedIn: 0 }, few: { signedIn: 1 }, nolead: { signedIn: 2 } },
      });
      const result = await runner.run({ teamUids: ['gone', 'hidden', 'few', 'nolead'] }, NOW);
      expect(statuses(result)).toEqual({
        gone: 'unknown-team',
        hidden: 'hidden-team',
        few: 'too-few-viewers',
        nolead: 'no-leads',
      });
    });

    it.each([
      ['deal', { maintainingProjects: [{ uid: 'p', isDeleted: false }] }],
      ['events', { location: 'Lisbon' }],
      ['focus-areas', { teamFocusAreas: [] }],
    ])('each row follows its own rule: %s', async (key, over) => {
      const { runner, mails } = setup({ teams: [done('acme', over)] });
      expect(recipients(await runner.run({}, NOW))).toEqual({ acme: [`maria sent [${key}]`] });
      expect(mails()).toEqual(['maria@example.com: 2 people viewed acme in the last 2 weeks']);
    });

    it('leaves out a row whose rule fails: a listed deal, no event in 30 days, a focus area', async () => {
      const deal = setup({ deals: [{ uid: 'd', vendorTeamUid: 'acme', status: 'ACTIVE' }] });
      expect(recipients(await deal.runner.run({}, NOW))).toEqual({ acme: ['maria sent [focus-areas, events]'] });
      const far = setup({ events: [event('e1', { startDate: inDays(31), endDate: inDays(32) })] });
      expect(recipients(await far.runner.run({}, NOW))).toEqual({ acme: ['maria sent [focus-areas, deal]'] });
      const focus = setup({ teams: [team('acme', { teamFocusAreas: FOCUS })] });
      expect(recipients(await focus.runner.run({}, NOW))).toEqual({ acme: ['maria sent [deal, events]'] });
    });

    it('names the team’s first matching event', async () => {
      const { runner } = setup({
        events: [event('late', { name: 'Late', startDate: inDays(20), endDate: inDays(20) }), event('e1')],
      });
      const result = await runner.run({ teamUids: ['acme'], renderOnly: true }, NOW);
      expect(result.teams[0].recipients[0].email?.text).toContain('FIL Dev Summit is in Lisbon on Dec 24–26.');
      expect(result.teams[0].recipients[0].email?.text).not.toContain('Late');
    });

    it('AC3: only the lead without Office Hours, with 2+ profile viewers and the permission, has that row', async () => {
      const uids = ['maria', 'has', 'one', 'denied'];
      const { runner } = setup({
        members: uids.map((uid) => member(uid, { officeHours: uid === 'has' ? 'https://cal.com/x' : null })),
        roles: uids.map((uid) => role('acme', uid)),
        profileViews: { maria: 2, has: 5, one: 1, denied: 5 },
        canSetUpOfficeHours: ['maria', 'has', 'one'],
      });
      for (const options of [{ teamUids: ['acme'], renderOnly: true }, {}]) {
        const result = await runner.run(options, NOW);
        expect(result.teams[0].recipients.map(({ memberUid, rows }) => [memberUid, rows])).toEqual([
          ['maria', ['focus-areas', 'office-hours', 'deal', 'events']],
          ['has', ['focus-areas', 'deal', 'events']],
          ['one', ['focus-areas', 'deal', 'events']],
          ['denied', ['focus-areas', 'deal', 'events']],
        ]);
        if (options.renderOnly) {
          const text = result.teams[0].recipients[0].email?.text;
          expect(text).toContain('Set up Office Hours. 2 members viewed your profile this month.');
          expect(text).toContain('https://ui.example.com/members/maria?');
        }
      }
    });
  });

  describe('who gets it', () => {
    it('AC4: a team with enough viewers and no row still gets the email, with the views block only', async () => {
      const { runner, mails } = setup({ teams: [done('acme')], ...TWO_LEADS, views: { acme: { signedIn: 2 } } });
      const result = await runner.run({}, NOW);
      expect(statuses(result)).toEqual({ acme: 'ran' });
      expect(recipients(result)).toEqual({ acme: ['maria sent []', 'bo sent []'] });
      expect(mails()).toEqual([
        'maria@example.com: 2 people viewed acme in the last 2 weeks',
        'bo@example.com: 2 people viewed acme in the last 2 weeks',
      ]);
      const rendered = await runner.run({ teamUids: ['acme'], renderOnly: true }, NOW);
      const text = rendered.teams[0].recipients[0].email?.text;
      expect(text).toContain('2 viewers in the last 2 weeks\n2 other\n\nKeep your team profile up to date: ');
      expect(text).not.toContain('Ways to keep');
    });

    it('the Office Hours row is per lead: two leads of a team can get different emails', async () => {
      const { runner } = setup({
        teams: [done('acme')],
        members: [member('maria', { officeHours: null }), member('bo')],
        roles: TWO_LEADS.roles,
        profileViews: { maria: 3 },
      });
      const result = await runner.run({}, NOW);
      expect(statuses(result)).toEqual({ acme: 'ran' });
      expect(recipients(result)).toEqual({ acme: ['maria sent [office-hours]', 'bo sent []'] });
    });

    it('takes F1’s leads of live teams only', async () => {
      const { runner, mails } = setup({
        teams: [team('acme'), team('gone', { status: 'INACTIVE' }), team('empty')],
        members: [member('maria'), member('past'), member('plain'), member('rejected', { accessLevel: 'Rejected' })],
        roles: [
          role('acme', 'maria'),
          role('acme', 'past', { endDate: inDays(-1) }),
          role('acme', 'plain', { teamLead: false }),
          role('acme', 'rejected'),
          role('gone', 'maria'),
        ],
      });
      const result = await runner.run({ teamUids: ['acme', 'gone', 'empty', 'nobody', 'acme'] }, NOW);
      expect(statuses(result)).toEqual({
        acme: 'ran',
        gone: 'unknown-team',
        empty: 'no-leads',
        nobody: 'unknown-team',
      });
      expect(result.teams).toHaveLength(4);
      expect(mails()).toEqual(['maria@example.com: 2 people viewed acme in the last 2 weeks']);
    });

    it('sends nothing about an L0 team, whatever it could show: its page is a 404 for a signed-out lead', async () => {
      const { runner, mails, sends } = setup({
        teams: [team('acme', { accessLevel: 'L0' }), team('beta')],
        roles: [role('acme', 'maria'), role('beta', 'maria')],
        views: { acme: { signedIn: 9 }, beta: { signedIn: 2 } },
      });
      const rendered = await runner.run({ teamUids: ['acme', 'beta'], renderOnly: true }, NOW);
      const expected = { acme: 'hidden-team', beta: 'ran' };
      expect(TeamUpdateEmailRunResponseSchema.parse(rendered)).toEqual(rendered);
      expect(statuses(rendered)).toEqual(expected);
      expect(recipients(rendered).acme).toEqual([]);
      const result = await runner.run({}, NOW);
      expect(statuses(result)).toEqual(expected);
      expect(recipients(result).acme).toEqual([]);
      // The lead still gets the email about their other team.
      expect(mails()).toEqual(['maria@example.com: 2 people viewed beta in the last 2 weeks']);
      expect(sends()).toHaveLength(1);
    });

    it('sends only to approved leads, as M1: not PENDING, not REJECTED, not without an approval row', async () => {
      const members = [
        member('maria'),
        member('verified', { memberApproval: { state: 'VERIFIED' } }),
        member('pending', { memberApproval: { state: 'PENDING' } }),
        member('none', { memberApproval: null }),
        member('rejected', { memberApproval: { state: 'REJECTED' } }),
      ];
      const { runner, mails } = setup({
        teams: [team('acme'), team('beta')],
        members,
        roles: [...members.map(({ uid }) => role('acme', String(uid))), role('beta', 'pending')],
      });
      const rendered = await runner.run({ teamUids: ['acme', 'beta'], renderOnly: true }, NOW);
      expect(TeamUpdateEmailRunResponseSchema.parse(rendered)).toEqual(rendered);
      expect(rendered.teams[0].recipients.filter((r) => r.email).map((r) => r.memberUid)).toEqual([
        'maria',
        'verified',
      ]);
      const result = await runner.run({}, NOW);
      expect(statuses(result)).toEqual({ acme: 'ran', beta: 'no-leads' });
      expect(recipients(result)).toEqual({
        acme: [
          'pending not-approved []',
          'none not-approved []',
          'maria sent [focus-areas, deal, events]',
          'verified sent [focus-areas, deal, events]',
        ],
        beta: ['pending not-approved []'],
      });
      expect(mails().map((mail) => mail.split(':')[0])).toEqual(['maria@example.com', 'verified@example.com']);
    });

    it('the cron takes every live team, or only ACTIVATION_TEAM_UPDATE_TEAM_UIDS; the route ignores that list', async () => {
      const tables = {
        teams: [team('acme'), team('beta')],
        members: [member('maria'), member('bo')],
        roles: [role('acme', 'maria'), role('beta', 'bo')],
      };
      expect(statuses(await setup(tables).runner.run({}, NOW))).toEqual({ acme: 'ran', beta: 'ran' });
      process.env.ACTIVATION_TEAM_UPDATE_TEAM_UIDS = 'beta';
      expect(statuses(await setup(tables).runner.run({}, NOW))).toEqual({ beta: 'ran' });
      expect(statuses(await setup(tables).runner.run({ teamUids: ['acme'] }, NOW))).toEqual({ acme: 'ran' });
    });
  });

  describe('one email per lead', () => {
    const lead = (...teams: string[]) => ({ roles: teams.map((uid) => role(uid, 'maria')) });

    it('AC5: about the team with more rows, not the one with more viewers or the first name', async () => {
      const { runner, mails } = setup({
        teams: [done('acme'), team('beta')],
        ...lead('acme', 'beta'),
        views: { acme: { signedIn: 9 }, beta: { signedIn: 2 } },
      });
      const result = await runner.run({}, NOW);
      expect(mails()).toEqual(['maria@example.com: 2 people viewed beta in the last 2 weeks']);
      expect(recipients(result)).toEqual({
        acme: ['maria not-sent:other-team []'],
        beta: ['maria sent [focus-areas, deal, events]'],
      });
    });

    it('never picks a team below the viewer rule, whatever its rows', async () => {
      const { runner, mails } = setup({
        teams: [done('acme'), team('beta')],
        ...lead('acme', 'beta'),
        views: { acme: { signedIn: 2 }, beta: { signedIn: 1, outside: 50 } },
      });
      const result = await runner.run({}, NOW);
      expect(mails()).toEqual(['maria@example.com: 2 people viewed acme in the last 2 weeks']);
      expect(statuses(result)).toEqual({ acme: 'ran', beta: 'too-few-viewers' });
      expect(recipients(result)).toEqual({ acme: ['maria sent []'], beta: [] });
    });

    it('then the most viewers, with signed-out visitors counted up to F1’s cap, then the team name', async () => {
      const teams = [team('acme'), team('beta')];
      const viewers = setup({
        teams,
        ...lead('acme', 'beta'),
        views: { acme: { signedIn: 4, outside: 50 }, beta: { signedIn: 7 } },
      });
      await viewers.runner.run({}, NOW);
      expect(viewers.mails()).toEqual(['maria@example.com: 7 people viewed beta in the last 2 weeks']);
      const tie = setup({ teams: [...teams].reverse(), ...lead('beta', 'acme') });
      await tie.runner.run({}, NOW);
      expect(tie.mails()).toEqual(['maria@example.com: 2 people viewed acme in the last 2 weeks']);
    });

    it('a lead mailed 10 days ago about one team gets nothing about another one', async () => {
      const { runner, mails, sends } = setup({
        teams: [done('acme', { teamFocusAreas: [] }), team('beta')],
        ...lead('acme', 'beta'),
        sends: [sentRow('maria', 'acme', inDays(-10))],
      });
      expect(recipients(await runner.run({}, NOW))).toEqual({
        acme: ['maria not-sent:other-team [focus-areas]'],
        beta: ['maria skipped:cap [focus-areas, deal, events]'],
      });
      expect(mails()).toEqual([]);
      expect(sends()).toHaveLength(1);
    });

    describe('10 weekly runs for a lead of two qualifying teams', () => {
      /** Monday 14:00 UTC is this email's slot and Wednesday 09:00 UTC is M1's. The weeks in which each one was sent. */
      const weeks = async (m1Due: boolean) => {
        const { runner, send, sends } = setup({
          teams: [done('acme', { teamFocusAreas: [] }), done('beta', { teamFocusAreas: [] })],
          ...lead('acme', 'beta'),
        });
        const monday = NOW.getTime();
        const wednesday = new Date('2026-12-16T09:00:00Z').getTime();
        for (let week = 0; week < 10; week++) {
          await runner.run({}, new Date(monday + week * 7 * DAY));
          if (!m1Due) continue;
          await send.send(
            {
              memberUid: 'maria',
              kind: 'member-viewers',
              notSeenSince: null,
              profilePrompt: true,
              subject: 'M1',
              preheader: '',
              html: () => '',
              text: () => '',
            },
            new Date(wednesday + week * 7 * DAY)
          );
        }
        const sent = (kind: string) =>
          sends()
            .filter((row) => row.kind === kind)
            .map((row) => Math.floor(((row.sentAt as Date).getTime() - monday) / (7 * DAY)) + 1);
        return { update: sent('team-update'), m1: sent('member-viewers') };
      };

      it('every second week when no other email is due', async () => {
        expect(await weeks(false)).toEqual({ update: [1, 3, 5, 7, 9], m1: [] });
      });

      it('M1 goes out in a week between, and the gap after it moves this email by one week', async () => {
        expect(await weeks(true)).toEqual({ update: [1, 4, 6, 9], m1: [2, 7] });
      });
    });

    it('the window is 14 UTC dates, per lead, and only this email starts it', async () => {
      // 13 dates ago blocks; 14 dates ago, 1 minute short of 14 x 24 h, does not (a weekly cron must not slip).
      const on = (sentAt: Date, over: Row = {}) =>
        setup({ sends: [{ ...sentRow('maria', 'acme', sentAt), ...over }] }).runner.run({}, NOW);
      expect(recipients(await on(new Date('2026-12-01T00:00:00Z'))).acme[0]).toContain('skipped:cap');
      expect(recipients(await on(new Date('2026-11-30T14:01:00Z'))).acme[0]).toContain('maria sent');
      expect(recipients(await on(inDays(-10), { memberUid: 'bo' })).acme[0]).toContain('maria sent');
      expect(recipients(await on(inDays(-10), { kind: 'team-viewers' })).acme[0]).toContain('maria sent');
    });

    it('a skip is about the person: no other team is tried', async () => {
      const { runner, mails } = setup({
        teams: [team('acme'), team('beta')],
        ...lead('acme', 'beta'),
        sends: [sentRow('maria', 'zeta', inDays(-3), 'new-roles')],
      });
      expect(recipients(await runner.run({}, NOW))).toEqual({
        acme: ['maria skipped:cap [focus-areas, deal, events]'],
        beta: ['maria not-sent:other-team [focus-areas, deal, events]'],
      });
      expect(mails()).toEqual([]);
    });
  });

  describe('the send', () => {
    it('goes through the shared send: recorded, tracked, copied to LABOS_EMAIL, and no pause after a visit or an edit', async () => {
      const { runner, aws, analytics, sends } = setup({
        members: [member('maria', { activity: { lastSeenAt: inDays(-1), profileUpdatedAt: inDays(-1) } })],
        views: { acme: { signedIn: 3, outside: 2 } },
      });
      const result = await runner.run({}, NOW);
      expect(result.mode).toBe('send');
      expect(TeamUpdateEmailRunResponseSchema.parse(result)).toEqual(result);
      expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(1);
      expect(aws.sendHtmlEmail.mock.calls[0][0]).toMatchObject({
        to: ['maria@example.com'],
        bcc: ['labos@example.com'],
        subject: '5 people viewed acme in the last 2 weeks',
      });
      expect(sends()).toEqual([
        expect.objectContaining({ memberUid: 'maria', teamUid: 'acme', kind: 'team-update', sentAt: NOW }),
      ]);
      expect(analytics.trackEvent).toHaveBeenCalledWith({
        name: 'activation-email-sent',
        distinctId: 'maria',
        properties: {
          kind: 'team-update',
          teamUid: 'acme',
          viewerCount: 5,
          rows: ['focus-areas', 'deal', 'events'],
        },
      });
    });

    it('is a dry run by default: logged, not sent, not recorded', async () => {
      delete process.env.ACTIVATION_EMAIL_DRY_RUN;
      const { runner, aws, sends } = setup();
      const result = await runner.run({}, NOW);
      expect(result.mode).toBe('dry-run');
      expect(recipients(result)).toEqual({ acme: ['maria dry-run [focus-areas, deal, events]'] });
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
      expect(sends()).toEqual([]);
      expect(logged).toContain(
        'team-update lead maria about team acme: dry-run, viewers: 2, rows: focus-areas, deal, events'
      );
    });

    it('a failure for one lead does not stop the others', async () => {
      const { runner, aws } = setup(TWO_LEADS);
      aws.sendHtmlEmail.mockRejectedValueOnce(new Error('ses down'));
      expect(recipients(await runner.run({}, NOW)).acme.map((line) => line.split(' [')[0])).toEqual([
        'maria failed',
        'bo sent',
      ]);
    });

    it('loads Inter 700, for its bold titles', async () => {
      const result = await setup().runner.run({ teamUids: ['acme'], renderOnly: true }, NOW);
      expect(result.teams[0].recipients[0].email?.html).toContain('css2?family=Inter:wght@400;500;600;700&amp;family=');
    });

    it('has no "See who viewed" link while the viewers page is off', async () => {
      const tables = { views: { acme: { signedIn: 4 } } };
      const render = async () =>
        (await setup(tables).runner.run({ teamUids: ['acme'], renderOnly: true }, NOW)).teams[0].recipients[0].email;
      expect((await render())?.text).toContain('See who viewed acme: https://ui.example.com/teams/acme/viewers?');
      process.env.TEAM_VIEWERS_PAGE_ENABLED = 'false';
      const off = await render();
      expect(off?.text).not.toContain('See who viewed');
      expect(off?.html).not.toContain('/viewers');
    });
  });
});
