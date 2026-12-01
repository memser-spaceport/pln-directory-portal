// S3 intro drafts (LAB-3300, contract section 8). The real IntroRequestsService runs against a fake Prisma, so the
// agent and C3 share one sender rule in these tests. Same light mocks as labos-agent.spec.ts.
jest.mock('axios', () => ({ __esModule: true, default: { post: jest.fn(), isAxiosError: () => false } }));
jest.mock('../guards/user-token-validation.guard', () => ({ UserTokenValidation: class UserTokenValidation {} }));
jest.mock('../husky/husky-ai.service', () => ({ HuskyAiService: jest.fn(), LATEST_REPLY_CACHE_TIMEOUT_MS: 1_000 }));
jest.mock('../team-news/team-news-query.service', () => ({ TeamNewsQueryService: jest.fn() }));
jest.mock('../team-news/team-news-suggestions.service', () => ({ TeamNewsSuggestionsService: jest.fn() }));
jest.mock('../mcp/mcp-tool-catalog', () => ({ McpToolCatalog: jest.fn() }));
jest.mock('../access-control-v2/services/access-control-v2.service', () => ({ AccessControlV2Service: jest.fn() }));
// The service imports TeamsService as a value; its real module pulls cheerio and undici, which need ReadableStream.
jest.mock('../teams/teams.service', () => ({ TeamsService: jest.fn() }));
jest.mock('ai', () => ({ tool: (def: unknown) => def }));

import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { MCP_SCOPE_KEYS } from 'libs/contracts/src/schema/mcp-scopes';
import { LabosAgentChatRequestSchema } from 'libs/contracts/src/schema/labos-agent';
import { AISDKError, TypeValidationError } from '@ai-sdk/provider';
import { logSafeError } from '../husky/log-safe-error.util';
import { IntroRequestsService } from '../intro-requests/intro-requests.service';
import { PL_INFRA_POLICY_CODE } from '../pl-infra-members/pl-infra-members.constants';
import { PL_PORTFOLIO_COMMUNITY_AFFILIATION } from '../teams/team-affiliation.constants';
import { APP_ENV } from '../utils/constants';
import { MEMBER_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import { LabosAgentAccessService } from './labos-agent-access.service';
import { LabosAgentController } from './labos-agent.controller';
import {
  ADD_THAT_LINE,
  ADDED_CLAIM_TEXT,
  addedClaims,
  isBareAddThat,
  INTRO_DRAFT_FAILED_TEXT,
  INTRO_DRAFT_LINE,
  INTRO_NOT_ELIGIBLE_TEXT,
  profileToolsLine,
  DRAFT_LIMITS_RULE,
  INTRO_REASON_RULE,
  ownClaims,
  PAGE_NO_TARGET_ASK,
  IntroTurnTarget,
} from './labos-agent-drafts';
import { introTargetKey, LabosAgentProposalStore, ownClaimsKey } from './labos-agent-proposals';
import { introAsk, namesOtherRecipient } from './labos-agent-intro-target';
import {
  ASK_AGAIN_RULE,
  CARD_OPEN_RULE,
  LAST_ANSWER_RULES,
  LabosAgentService,
  latestReplyCacheKey,
  PASTED_TEXT_RULE,
  PASTED_WORDS_RULE,
  PREVIOUS_REPLY_RULE,
} from './labos-agent.service';
import { ASK_WHAT_LINE, DRAFT_CARD_REPLY_LINE, WHICH_REPLY_LINE } from './labos-agent-last-answer';
import * as pageContextModule from './labos-agent-page-context';

// Jest's node environment (Jest 27) has no web streams. Node 22 has them.
for (const name of ['ReadableStream', 'TransformStream', 'WritableStream'] as const) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  if (!(globalThis as any)[name]) (globalThis as any)[name] = require('stream/web')[name];
}

/** Far from today, so the role end-date checks do not depend on the clock. */
const PAST = new Date('2000-01-01T00:00:00.000Z');
const FUTURE = new Date('2999-01-01T00:00:00.000Z');
const TEXT = 'I lead fundraising at Acme. We raise a seed round and want your advice.';

type Role = { endDate: Date | null; affiliations: string[]; teamName: string };
type Person = { uid: string; name: string; email: string; deletedAt: Date | null; roles: Role[]; policies: string[] };

const portfolio = (endDate: Date | null = null): Role => ({
  endDate,
  affiliations: [PL_PORTFOLIO_COMMUNITY_AFFILIATION],
  teamName: 'Acme',
});

/** The sender fixtures: one table for the agent and for C3 (S3-R6). */
const SENDERS: Array<[string, Partial<Person>, boolean]> = [
  ['a current portfolio role', { roles: [portfolio()] }, true],
  ['a portfolio role that ends in the future', { roles: [portfolio(FUTURE)] }, true],
  ['the PL Infra policy and no role', { policies: [PL_INFRA_POLICY_CODE] }, true],
  ['an ended portfolio role', { roles: [portfolio(PAST)] }, false],
  [
    'a role on a team that is not portfolio',
    { roles: [{ endDate: null, affiliations: ['Other'], teamName: 'X' }] },
    false,
  ],
  ['another policy', { policies: ['some_other_policy'] }, false],
  ['no role and no policy', {}, false],
];

const VALID = { threadId: 'thread-1', chatId: 'chat-1', message: 'Help me write an intro request to Grace.' };
const MEMBER_CONTEXT = { page: 'intro', introTarget: { type: 'member', uid: 'm-grace' } };
/** LAB-3367 Q1, s4, t3 (Oleg): the exact fact rule, in the tool description and the card prompt. A literal, not the export. */
const DRAFT_FACTS_RULE =
  'In the draft text, facts about the member come only from the member’s messages or their LabOS profile (a tool ' +
  'result). When the member asks you to mention something about themselves, use their words. Do not add or ' +
  'strengthen experience, duration, results, roles, opinions, shared work or a vouch about the member from anywhere ' +
  'else. Facts about the target can come from the page or a tool.';
const TEAM_CONTEXT = { page: 'intro', introTarget: { type: 'team', uid: 't-acme' } };

/** `permissions` are the RBAC permissions of the sender, for example `member.search.read` for a member chip. */
function setup(
  sender: Partial<Person> = { roles: [portfolio()] },
  permissions: string[] = [],
  tools: Array<Record<string, unknown>> = []
) {
  process.env.ENVIRONMENT = APP_ENV.DEV;
  const people: Person[] = [
    { uid: 'm-ada', name: 'Ada', email: 'ada@example.com', deletedAt: null, roles: [], policies: [], ...sender },
    { uid: 'm-grace', name: 'Grace Hopper', email: 'grace@example.com', deletedAt: null, roles: [], policies: [] },
    { uid: 'm-gone', name: 'Gone', email: 'gone@example.com', deletedAt: PAST, roles: [], policies: [] },
  ];
  const teams = new Map([
    ['t-acme', { name: 'Acme Team', status: 'ACTIVE' }],
    ['t-deleted', { name: 'Deleted Team', status: 'INACTIVE' }],
  ]);

  /** Applies the C3 `requesterSelect` filters, so the real query shape decides eligibility. */
  const requester = (person: Person, select: any) => {
    const roleWhere = select.teamMemberRoles.where;
    const since: Date = roleWhere.OR[1].endDate.gte;
    const title: string = roleWhere.team.communityAffiliations.some.title;
    const code: string = select.policyAssignmentsV2.where.policy.code;
    return {
      uid: person.uid,
      name: person.name,
      teamMemberRoles: person.roles
        .filter((role) => (role.endDate === null || role.endDate >= since) && role.affiliations.includes(title))
        .map((role) => ({ mainTeam: true, team: { name: role.teamName } })),
      policyAssignmentsV2: person.policies.filter((item) => item === code).map((item) => ({ uid: `pa-${item}` })),
    };
  };
  const prisma = {
    member: {
      // Honours `where.deletedAt` as Prisma does: the code under test must ask for live members (S3-R7).
      findFirst: jest.fn(async ({ where, select }: any) => {
        const person = people.find(
          (item) =>
            (where.email ? item.email === where.email : item.uid === where.uid) &&
            (!('deletedAt' in where) || item.deletedAt === where.deletedAt)
        );
        if (!person) return null;
        if (where.email) return requester(person, select);
        // The member page row and the member chip row (memberPageRow) ask for the bio. The fixture has no profile data.
        if (select?.bio) return { uid: person.uid, name: person.name, bio: null, skills: [], teamMemberRoles: [] };
        return { name: person.name };
      }),
      findUnique: jest.fn(async ({ where }: any) => {
        const person = people.find((item) => item.email === where.email || item.uid === where.uid);
        return person ? { uid: person.uid, deletedAt: person.deletedAt } : null;
      }),
    },
    team: {
      findUnique: jest.fn(async ({ where }: any) => teams.get(where.uid) ?? null),
      // Honours `where.status.not` as Prisma does: the code under test must drop deleted teams (S3-R7).
      findFirst: jest.fn(async ({ where }: any) => {
        const team = teams.get(where.uid);
        if (!team) return null;
        if (where.status?.not !== undefined && team.status === where.status.not) return null;
        return team;
      }),
    },
    introRequest: {
      create: jest.fn(async () => ({ uid: 'req-1' })),
      // The claim finds no row, so C3 returns before the Telegram post.
      updateMany: jest.fn(async () => ({ count: 0 })),
      update: jest.fn(),
    },
  };
  const telegram = { send: jest.fn(async () => '42') };
  // LAB-3323: C3 asks MembersService whether the sender is a directory admin. No sender here is an admin.
  const introMembers = { findMemberByEmail: jest.fn(async () => null) };
  const introRequests = new IntroRequestsService(prisma as any, telegram as any, introMembers as any);
  const cache = { get: jest.fn(), set: jest.fn(), del: jest.fn() };
  const stream = { pipeTo: jest.fn(), pipeThrough: jest.fn().mockReturnThis() };
  const husky = { createContextualToolsResponse: jest.fn().mockResolvedValue(stream) };
  const service = new LabosAgentService(
    prisma as any,
    new LabosAgentAccessService({ hasPermission: jest.fn().mockResolvedValue({ allowed: false }) } as any),
    husky as any,
    { getTeamNewsItemDto: jest.fn() } as any,
    { forApp: jest.fn(() => tools) } as any,
    { getMemberAccess: jest.fn().mockResolvedValue({ effectivePermissions: permissions }) } as any,
    new LabosAgentProposalStore(cache as any),
    { adminCaps: jest.fn(async () => Object.fromEntries(MCP_SCOPE_KEYS.map((key) => [key, 'write']))) } as any,
    introRequests,
    { assertTeamVisibleToViewer: jest.fn() } as any,
    {} as any,
    // LAB-3457: every thread id here is new (no saved thread).
    { find: jest.fn().mockResolvedValue(null) } as any,
    // LAB-3358: the daily limit is not under test here.
    { take: jest.fn().mockResolvedValue(undefined) } as any
  );
  const controller = new LabosAgentController(service);
  const req = { userEmail: 'ada@example.com' };
  const res = {
    setHeader: jest.fn(),
    flushHeaders: jest.fn(),
    write: jest.fn(),
    end: jest.fn(),
    destroy: jest.fn(),
    on: jest.fn(),
    off: jest.fn(),
  };

  /** One chat turn: the model calls draft_intro with each args object, in order. */
  const turn = async (context: unknown, ...calls: Array<Record<string, unknown>>) => {
    await controller.chat({ ...VALID, context }, req, res as any);
    const options = husky.createContextualToolsResponse.mock.calls.at(-1)[3];
    const texts: string[] = [];
    for (const args of calls) texts.push(await options.extraTools.draft_intro.execute(args));
    return { texts, drafts: options.extraResponseFields.drafts as Array<Record<string, any>>, options };
  };
  return { prisma, telegram, cache, husky, service, controller, req, res, introRequests, turn, teams, people };
}

describe('LabOS agent intro drafts (LAB-3300)', () => {
  const originalEnv = process.env.ENVIRONMENT;
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => {
    process.env.ENVIRONMENT = originalEnv;
  });

  it('S3-R1: an eligible member on the intro page gets exactly 1 intro draft for the context target', async () => {
    const h = setup();
    const { texts, drafts } = await h.turn(MEMBER_CONTEXT, { type: 'member', targetUid: 'm-grace', text: TEXT });
    expect(texts[0]).toContain('Nothing is sent');
    expect(drafts).toEqual([
      {
        draftId: expect.stringMatching(/^dr_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
        kind: 'intro',
        target: { type: 'member', uid: 'm-grace', name: 'Grace Hopper' },
        text: TEXT,
        minLength: 20,
        maxLength: 3500,
        source: 'agent',
      },
    ]);
  });

  it('S3-R1: a team target gives a team draft, and a second call in the turn replaces the first', async () => {
    const h = setup();
    const { drafts } = await h.turn(
      TEAM_CONTEXT,
      { type: 'team', targetUid: 't-acme', text: TEXT },
      { type: 'team', targetUid: 't-acme', text: `${TEXT} Second version.` }
    );
    expect(drafts).toHaveLength(1);
    expect(drafts[0].target).toEqual({ type: 'team', uid: 't-acme', name: 'Acme Team' });
    expect(drafts[0].text).toBe(`${TEXT} Second version.`);
  });

  it('S3-R1: the intro page context goes to the model with the target from the database', async () => {
    const h = setup();
    const { options } = await h.turn(MEMBER_CONTEXT);
    expect(options.promptContext).toContain('Grace Hopper');
    expect(options.promptContext).toContain('draft_intro');
    expect(options.promptContext).toContain('m-grace');
  });

  it('S3-R2: draft_intro writes nothing: no IntroRequest row, no Telegram post, no cache write', async () => {
    const h = setup();
    const { drafts } = await h.turn(MEMBER_CONTEXT, { type: 'member', targetUid: 'm-grace', text: TEXT });
    expect(drafts).toHaveLength(1);
    expect(h.prisma.introRequest.create).not.toHaveBeenCalled();
    expect(h.prisma.introRequest.updateMany).not.toHaveBeenCalled();
    expect(h.prisma.introRequest.update).not.toHaveBeenCalled();
    expect(h.telegram.send).not.toHaveBeenCalled();
    expect(h.cache.set).not.toHaveBeenCalled();
    expect(h.cache.del).not.toHaveBeenCalled();
  });

  it.each([
    ['10 characters', 'x'.repeat(10), false],
    ['19 characters after trim', `   ${'x'.repeat(19)}   `, false],
    ['20 characters after trim', `   ${'x'.repeat(20)}   `, true],
    ['3500 characters', 'x'.repeat(3500), true],
    ['3501 characters', 'x'.repeat(3501), false],
    ['3600 characters', 'x'.repeat(3600), false],
  ])('S3-R3: model text of %s gives a draft only inside 20..3500, trimmed', async (_name, text, ok) => {
    const h = setup();
    const { texts, drafts } = await h.turn(MEMBER_CONTEXT, { type: 'member', targetUid: 'm-grace', text });
    if (ok) {
      expect(drafts).toHaveLength(1);
      expect(drafts[0].text).toBe(text.trim());
    } else {
      expect(drafts).toEqual([]);
      expect(texts[0]).toContain('refused');
      expect(texts[0]).toContain('20 to 3500');
    }
  });

  it.each([
    ['another uid', MEMBER_CONTEXT, { type: 'member', targetUid: 'm-other' }],
    ['the other type', MEMBER_CONTEXT, { type: 'team', targetUid: 'm-grace' }],
    ['a target on the Home page (no introTarget)', { page: 'home' }, { type: 'member', targetUid: 'm-grace' }],
    ['a target with no context', undefined, { type: 'member', targetUid: 'm-grace' }],
  ])('S3-R4: %s gives no draft', async (_name, context, args) => {
    const h = setup();
    const { texts, drafts } = await h.turn(context, { ...args, text: TEXT });
    expect(drafts).toEqual([]);
    expect(texts[0]).toContain('not the intro target of this turn');
  });

  it('S3-R4: target uid and name come from the database, not from the model', async () => {
    const h = setup();
    const { drafts } = await h.turn(MEMBER_CONTEXT, {
      type: 'member',
      targetUid: 'm-grace',
      text: TEXT,
      name: 'Model Name',
    });
    expect(drafts[0].target).toEqual({ type: 'member', uid: 'm-grace', name: 'Grace Hopper' });
  });

  it.each(SENDERS.filter(([, , eligible]) => !eligible))(
    'S3-R5: a member with %s gets drafts [] and the portfolio and PL Infra answer',
    async (_name, sender) => {
      const h = setup(sender);
      const { texts, drafts } = await h.turn(MEMBER_CONTEXT, { type: 'member', targetUid: 'm-grace', text: TEXT });
      expect(drafts).toEqual([]);
      expect(texts[0]).toBe(INTRO_NOT_ELIGIBLE_TEXT);
      expect(texts[0]).toContain('Only members of portfolio teams and PL Infra can');
    }
  );

  it.each(SENDERS)(
    'S3-R6: draft_intro and C3 give the same result for a member with %s',
    async (_name, sender, eligible) => {
      const h = setup(sender);
      const rule = jest.spyOn(h.introRequests, 'findEligibleRequester');
      const { drafts } = await h.turn(MEMBER_CONTEXT, { type: 'member', targetUid: 'm-grace', text: TEXT });
      const c3 = await h.introRequests
        .create('ada@example.com', { type: 'MEMBER', targetId: 'm-grace', text: TEXT })
        .then(
          () => true,
          (error) => {
            expect(error).toBeInstanceOf(ForbiddenException);
            return false;
          }
        );
      expect(drafts.length === 1).toBe(eligible);
      expect(c3).toBe(eligible);
      // One shared method: the tool call and C3 each call it once.
      expect(rule).toHaveBeenCalledTimes(2);
    }
  );

  it.each([
    ['an unknown member', { type: 'member', uid: 'm-missing' }],
    ['a deleted member', { type: 'member', uid: 'm-gone' }],
    ['an unknown team', { type: 'team', uid: 't-missing' }],
    ['a deleted (INACTIVE) team', { type: 'team', uid: 't-deleted' }],
    ['a team uid sent as a member', { type: 'member', uid: 't-acme' }],
  ])('S3-R7: %s returns 404 INTRO_TARGET_NOT_FOUND before the stream', async (_name, introTarget) => {
    const h = setup();
    const body = { ...VALID, context: { page: 'intro', introTarget } };
    const error = await h.controller.chat(body, h.req, h.res as any).catch((e) => e);
    expect(error).toBeInstanceOf(NotFoundException);
    expect(error.getResponse()).toEqual(expect.objectContaining({ statusCode: 404, code: 'INTRO_TARGET_NOT_FOUND' }));
    expect(h.husky.createContextualToolsResponse).not.toHaveBeenCalled();
    expect(h.res.flushHeaders).not.toHaveBeenCalled();
  });

  it('S3-R7: draft_intro refuses a team that is deleted (INACTIVE) during the turn', async () => {
    const h = setup();
    const { options } = await h.turn(TEAM_CONTEXT);
    h.teams.set('t-acme', { name: 'Acme Team', status: 'INACTIVE' });
    const text = await options.extraTools.draft_intro.execute({ type: 'team', targetUid: 't-acme', text: TEXT });
    expect(text).toContain('was not found');
    expect(options.extraResponseFields.drafts).toEqual([]);
  });

  it.each([
    ['a text that is too short', { type: 'member', targetUid: 'm-grace', text: 'short' }],
    ['another target', { type: 'member', targetUid: 'm-other', text: TEXT }],
  ])('S3-R8: a refused second call (%s) clears the first draft', async (_name, second) => {
    const h = setup();
    const { texts, drafts } = await h.turn(
      MEMBER_CONTEXT,
      { type: 'member', targetUid: 'm-grace', text: TEXT },
      second
    );
    expect(texts[0]).toContain('Nothing is sent');
    expect(texts[1]).toContain('refused');
    expect(drafts).toEqual([]);
  });

  it('S3-R8: an error gives a fixed text to the model, logs the error, and gives drafts []', async () => {
    const h = setup();
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(h.introRequests, 'findEligibleRequester').mockRejectedValue(new Error('db host 10.0.0.1 is down'));
    const { texts, drafts } = await h.turn(MEMBER_CONTEXT, { type: 'member', targetUid: 'm-grace', text: TEXT });
    expect(texts[0]).toBe(INTRO_DRAFT_FAILED_TEXT);
    expect(texts[0]).not.toContain('10.0.0.1');
    expect(drafts).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('db host 10.0.0.1 is down'));
  });

  it('S3-R8: a turn with no draft or a refused draft has drafts [] next to proposals []', async () => {
    const h = setup();
    const home = await h.turn({ page: 'home' });
    expect(home.options.extraResponseFields).toEqual({ proposals: [], drafts: [] });
    const refused = await h.turn(MEMBER_CONTEXT, { type: 'member', targetUid: 'm-grace', text: 'short' });
    expect(refused.options.extraResponseFields).toEqual({ proposals: [], drafts: [] });
  });

  it('S3-R9: a direct C3 request from a member who is not eligible still returns 403 and stores nothing', async () => {
    const h = setup({});
    const error = await h.introRequests
      .create('ada@example.com', { type: 'MEMBER', targetId: 'm-grace', text: TEXT })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(error.message).toBe('Only members of portfolio teams and PL Infra can send an intro request');
    expect(h.prisma.introRequest.create).not.toHaveBeenCalled();
    expect(h.telegram.send).not.toHaveBeenCalled();
  });

  it('S3-R9: C3 refuses a deleted (INACTIVE) team with 404 "Team not found" for a non-admin (LAB-3323)', async () => {
    const h = setup();
    const error = await h.introRequests
      .create('ada@example.com', { type: 'TEAM', targetId: 't-deleted', text: TEXT })
      .catch((e) => e);
    expect(error).toBeInstanceOf(NotFoundException);
    expect(error.message).toBe('Team not found');
    expect(h.prisma.introRequest.create).not.toHaveBeenCalled();
    expect(h.telegram.send).not.toHaveBeenCalled();
  });

  it('S3-R9: C3 still refuses a deleted member with 404', async () => {
    const h = setup();
    const error = await h.introRequests
      .create('ada@example.com', { type: 'MEMBER', targetId: 'm-gone', text: TEXT })
      .catch((e) => e);
    expect(error).toBeInstanceOf(NotFoundException);
    expect(h.prisma.introRequest.create).not.toHaveBeenCalled();
  });

  it('S3-R9: a direct C3 request from an eligible member still stores the row', async () => {
    const h = setup();
    await expect(
      h.introRequests.create('ada@example.com', { type: 'TEAM', targetId: 't-acme', text: TEXT })
    ).resolves.toEqual({ uid: 'req-1' });
    expect(h.prisma.introRequest.create).toHaveBeenCalledTimes(1);
  });
});

describe('LabOS agent intro draft answer (LAB-3362 D4)', () => {
  const originalEnv = process.env.ENVIRONMENT;
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => {
    process.env.ENVIRONMENT = originalEnv;
  });

  it('gives the stream one short answer line while the turn has a draft', async () => {
    const h = setup();
    const { options } = await h.turn(MEMBER_CONTEXT);
    expect(options.answerLine()).toBeUndefined();

    await options.extraTools.draft_intro.execute({ type: 'member', targetUid: 'm-grace', text: TEXT });
    expect(options.answerLine()).toBe(INTRO_DRAFT_LINE);
    expect(INTRO_DRAFT_LINE).toBe('Here is a draft intro. Edit it in the card, then send.');

    // A refused second call removes the draft, so the model text streams again.
    await options.extraTools.draft_intro.execute({ type: 'member', targetUid: 'm-other', text: TEXT });
    expect(options.answerLine()).toBeUndefined();
  });

  it('LAB-3367 Q1: a new intro draft gets the exact fact rule', async () => {
    const h = setup();
    const { options } = await h.turn(MEMBER_CONTEXT);
    expect(options.extraTools.draft_intro.description).toContain(DRAFT_FACTS_RULE);
  });

  it.each([
    [
      ['get_my_profile', 'list_my_experiences'],
      'To read the member’s own LabOS profile, you can call get_my_profile or list_my_experiences.',
    ],
    [['get_my_profile'], 'To read the member’s own LabOS profile, you can call get_my_profile.'],
  ])('LAB-3367 t3: with the read tools %j, the description names them', async (names, line) => {
    const defs = names.map((name) => ({ name, description: name, inputSchema: {}, execute: jest.fn() }));
    jest.spyOn(LabosAgentService.prototype as any, 'tools').mockResolvedValue(defs);
    const h = setup();
    const { options } = await h.turn(MEMBER_CONTEXT);
    expect(options.extraTools.draft_intro.description).toContain(line);
    expect(options.extraTools.draft_intro.description).toContain(DRAFT_FACTS_RULE);
  });

  it.each([[[]], [['search_members']]])(
    'LAB-3367 t3: with the tools %j and no profile read tool, the description names none',
    async (names) => {
      const defs = names.map((name) => ({ name, description: name, inputSchema: {}, execute: jest.fn() }));
      jest.spyOn(LabosAgentService.prototype as any, 'tools').mockResolvedValue(defs);
      const h = setup();
      const { options } = await h.turn(MEMBER_CONTEXT);
      const description: string = options.extraTools.draft_intro.description;
      expect(description).not.toMatch(/get_my_profile|list_my_experiences|search_members/);
      // Mutant: no "you can call ." with an empty tool list.
      expect(description).not.toContain('you can call');
      expect(description).not.toContain('LabOS profile, ');
      expect(description).toContain(DRAFT_FACTS_RULE);
    }
  );

  // LAB-3367 G8 (Oleg): the exact limit lines, so a change of the text shows in review.
  // LAB-3367 G8 final round: only the member's words or profile facts, keep concrete details, ask for a reason.
  const G8_LIMITS =
    'When a fact is not given, leave it out. A short draft is correct. ' +
    'Use only the words of the member and the facts of their LabOS profile. ' +
    'Do not add experience, work, skills, an intent or a reason that the member did not give. ' +
    'To know a member, a team or a project is not experience with it. ' +
    'Keep each concrete detail in the words of the member. ' +
    'Do not make it more general. ' +
    'For a new draft: if the member gave no reason for the intro, make no draft and ask the member for the reason. ' +
    'For a request such as "make it more convincing", only reorder or reword the facts of the current text. ' +
    'Add no new fact.';

  it('LAB-3367 G8: the draft_intro description and the card prompt give the draft limits', async () => {
    const h = setup();
    const { options } = await h.turn(MEMBER_CONTEXT);
    expect(DRAFT_LIMITS_RULE).toBe(G8_LIMITS);
    const description: string = options.extraTools.draft_intro.description;
    expect(description).toContain(`${DRAFT_FACTS_RULE} ${G8_LIMITS}`);
    expect(description).toContain('and why (only a reason that the member gave)');
  });

  it('LAB-3367 G8: with get_my_profile, the model calls it before the first draft', () => {
    expect(profileToolsLine(['get_my_profile'])).toContain('Call get_my_profile before the first draft.');
    expect(profileToolsLine(['get_my_profile', 'list_my_experiences'])).toContain(
      'Call get_my_profile before the first draft.'
    );
    expect(profileToolsLine(['list_my_experiences'])).not.toContain('get_my_profile');
  });

  it('LAB-3367 t3: profileToolsLine gives no text for no profile read tool', () => {
    expect(profileToolsLine([])).toBe('');
    expect(profileToolsLine(['search_members'])).toBe('');
  });

  it('tells the model not to repeat the draft text in the answer', async () => {
    const h = setup();
    const { texts, options } = await h.turn(MEMBER_CONTEXT, { type: 'member', targetUid: 'm-grace', text: TEXT });

    expect(options.extraTools.draft_intro.description).toContain('Do not write the draft text in the answer');
    expect(texts[0]).toContain('Do not repeat the draft text.');
    expect(texts[0]).toContain(`Write only this line as the answer: "${INTRO_DRAFT_LINE}"`);
    expect(texts[0]).not.toContain(TEXT);
  });

  it('keeps the model text for a refusal', async () => {
    const h = setup({});
    const { texts, options } = await h.turn(MEMBER_CONTEXT, { type: 'member', targetUid: 'm-grace', text: TEXT });

    expect(texts[0]).toBe(INTRO_NOT_ELIGIBLE_TEXT);
    expect(options.answerLine()).toBeUndefined();
  });
});

describe('LabOS agent C1 introDraft (LAB-3362, contract change 4, section 11)', () => {
  const originalEnv = process.env.ENVIRONMENT;
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => {
    process.env.ENVIRONMENT = originalEnv;
  });

  /** The card text with the member's edits. It must reach the prompt and nothing else. */
  const CARD_TEXT = 'Card-text-7f3a: I lead fundraising at Acme. We raise a seed round and want your advice soon.';
  const SHORT = 'I lead fundraising at Acme and want your advice on our seed round.';
  const GRACE = { type: 'member' as const, uid: 'm-grace' };
  const SHORTER = { ...VALID, message: 'Make it shorter.' };

  async function chat(h: ReturnType<typeof setup>, body: Record<string, unknown>) {
    await h.controller.chat(body as any, h.req, h.res as any);
    return h.husky.createContextualToolsResponse.mock.calls.at(-1)[3];
  }

  it('C4-R1: the schema accepts a valid introDraft and rejects an extra key, an empty text and 3501 characters', () => {
    const parse = (introDraft: unknown) => LabosAgentChatRequestSchema.safeParse({ ...VALID, introDraft });

    const ok = parse({ target: GRACE, text: `  ${CARD_TEXT}  ` });
    expect(ok.success && ok.data.introDraft).toEqual({ target: GRACE, text: CARD_TEXT });
    expect(parse({ target: { type: 'team', uid: 't-acme' }, text: 'x' }).success).toBe(true);
    expect(parse({ target: GRACE, text: 'x'.repeat(3500) }).success).toBe(true);
    expect(LabosAgentChatRequestSchema.safeParse(VALID).success).toBe(true);

    expect(parse({ target: GRACE, text: CARD_TEXT, draftId: 'dr_1' }).success).toBe(false);
    expect(parse({ target: { ...GRACE, name: 'Grace Hopper' }, text: CARD_TEXT }).success).toBe(false);
    expect(parse({ target: GRACE, text: '   ' }).success).toBe(false);
    expect(parse({ target: GRACE, text: 'x'.repeat(3501) }).success).toBe(false);
    expect(parse({ target: { type: 'project', uid: 'p-1' }, text: CARD_TEXT }).success).toBe(false);
    expect(parse({ text: CARD_TEXT }).success).toBe(false);
  });

  it('accepts and strips extra keys from context.introTarget', () => {
    const result = LabosAgentChatRequestSchema.safeParse({
      ...VALID,
      context: { page: 'intro', introTarget: { ...GRACE, extra: true } },
    });
    expect(result.success && result.data.context?.introTarget).toEqual(GRACE);
  });

  it.each([
    ['an unknown member', { type: 'member', uid: 'm-missing' }],
    ['a deleted member', { type: 'member', uid: 'm-gone' }],
    ['a deleted (INACTIVE) team', { type: 'team', uid: 't-deleted' }],
  ])(
    'C4-R2: %s as the introDraft target returns 404 INTRO_TARGET_NOT_FOUND before the stream',
    async (_name, target) => {
      const h = setup();
      const error = await h.controller
        .chat({ ...SHORTER, introDraft: { target, text: CARD_TEXT } } as any, h.req, h.res as any)
        .catch((e) => e);
      expect(error).toBeInstanceOf(NotFoundException);
      expect(error.getResponse()).toEqual(expect.objectContaining({ statusCode: 404, code: 'INTRO_TARGET_NOT_FOUND' }));
      expect(h.husky.createContextualToolsResponse).not.toHaveBeenCalled();
      expect(h.res.flushHeaders).not.toHaveBeenCalled();
    }
  );

  it('C4-R3: "make it shorter" with introDraft and no context gives 1 new draft, and the model input has the card text', async () => {
    const h = setup();
    const options = await chat(h, { ...SHORTER, introDraft: { target: GRACE, text: CARD_TEXT } });

    expect(options.promptContext).toContain(JSON.stringify(CARD_TEXT));
    expect(options.promptContext).toContain('call draft_intro with type "member" and targetUid "m-grace"');
    const result = await options.extraTools.draft_intro.execute({ type: 'member', targetUid: 'm-grace', text: SHORT });

    expect(result).toContain(INTRO_DRAFT_LINE);
    expect(options.extraResponseFields.drafts).toHaveLength(1);
    expect(options.extraResponseFields.drafts[0]).toEqual(
      expect.objectContaining({ target: { type: 'member', uid: 'm-grace', name: 'Grace Hopper' }, text: SHORT })
    );
    expect(options.answerLine()).toBe(INTRO_DRAFT_LINE);
  });

  it('LAB-3367 G8: the card prompt gives the draft limits after the fact rule', async () => {
    const options = await chat(setup(), {
      ...VALID,
      message: 'make it more convincing',
      introDraft: { target: GRACE, text: CARD_TEXT },
    });
    expect(options.promptContext).toContain(`${DRAFT_FACTS_RULE} ${DRAFT_LIMITS_RULE}`);
  });

  it('C4-R3: introDraft works next to another page context, and the target is checked again', async () => {
    const h = setup();
    const options = await chat(h, {
      ...SHORTER,
      context: { page: 'home' },
      introDraft: { target: GRACE, text: CARD_TEXT },
    });

    expect(options.promptContext).toContain('Home');
    expect(options.promptContext).toContain(JSON.stringify(CARD_TEXT));
    // Only the card target is a target of the turn, not another member.
    expect(
      await options.extraTools.draft_intro.execute({ type: 'member', targetUid: 'm-other', text: SHORT })
    ).toContain('not the intro target of this turn');
    expect(options.extraResponseFields.drafts).toEqual([]);
  });

  const BRIEF_REVISION =
    'If the member makes a brief revision request such as "make it shorter" and does not ask to change your last ' +
    'answer, revise this draft.';
  const PAGE_OR_CHIPS =
    'This rule applies also when the page or the items added to the message point to another member or team.';
  const NAME_IN_EDIT =
    'A member or team name in the revision, such as "mention that I know Acme Team", is part of the new text. ' +
    'It does not change the target.';
  const FACTS_ONLY =
    'In a revision, keep the facts of the current text: the member may have typed them. ' + DRAFT_FACTS_RULE;
  // LAB-3367 k1: the exact text from the review, in place of four card sentences that repeated LAST_ANSWER_RULES.
  const LAST_ANSWER_WINS =
    'If the member asks to change your last answer, the rules for your last answer apply, and they win over this draft.';
  const BRIEF_NOT_LAST_ANSWER = 'A brief revision request that does not name your last answer revises this draft.';
  const DIFFERENT_ITEM =
    'If the member asks for a different draft or asks to change other content instead, follow that request. ' +
    'Do not use this draft text for that request. ' +
    'Example: "write the intro to Acme Team instead" with Acme Team in the items added to the message.';
  const NAME_ONLY =
    'A draft for a different member or team needs a target of this turn: the page, the items added to the message ' +
    'or this card. ' +
    'If the member gives only a name, and that member or team is not a target of this turn, do not call ' +
    'draft_intro for it. Ask the member to @mention that member or team in the message.';
  const RULES = [
    BRIEF_REVISION,
    PAGE_OR_CHIPS,
    NAME_IN_EDIT,
    FACTS_ONLY,
    LAST_ANSWER_WINS,
    BRIEF_NOT_LAST_ANSWER,
    DIFFERENT_ITEM,
    NAME_ONLY,
  ];
  const ACME = { type: 'team' as const, uid: 't-acme' };
  const draftFor = (target: { type: string; uid: string; name: string }) =>
    expect.objectContaining({ target, text: SHORT });

  it('LAB-3367 R2: "Make it shorter." revises this draft, also next to another page target', async () => {
    const h = setup();
    const options = await chat(h, {
      ...SHORTER,
      context: TEAM_CONTEXT,
      introDraft: { target: GRACE, text: CARD_TEXT },
    });

    for (const rule of RULES) expect(options.promptContext).toContain(rule);
    expect(options.promptContext).toContain('call draft_intro with type "member" and targetUid "m-grace"');
    expect(
      await options.extraTools.draft_intro.execute({ type: 'member', targetUid: 'm-grace', text: SHORT })
    ).toContain(INTRO_DRAFT_LINE);
    expect(options.extraResponseFields.drafts).toEqual([draftFor({ ...GRACE, name: 'Grace Hopper' })]);
  });

  it('LAB-3367 R2: "Make it shorter." revises this draft, also next to a member mention chip', async () => {
    const h = setup(undefined, [MEMBER_PERMISSIONS.SEARCH_READ]);
    const options = await chat(h, {
      ...SHORTER,
      mentions: [{ type: 'member', uid: 'm-grace' }],
      introDraft: { target: ACME, text: CARD_TEXT },
    });

    // The chip is still a permitted target of the turn, but the rule sends the brief revision to the card.
    expect(options.promptContext).toContain('Item 1 (member)');
    expect(options.promptContext).toContain('call draft_intro with type "member" and targetUid "m-grace"');
    expect(options.promptContext).toContain(BRIEF_REVISION);
    expect(options.promptContext).toContain(PAGE_OR_CHIPS);
    expect(options.promptContext).toContain('call draft_intro with type "team" and targetUid "t-acme"');
    expect(await options.extraTools.draft_intro.execute({ type: 'team', targetUid: 't-acme', text: SHORT })).toContain(
      INTRO_DRAFT_LINE
    );
    expect(options.extraResponseFields.drafts).toEqual([draftFor({ ...ACME, name: 'Acme Team' })]);
  });

  it('LAB-3367 R4: an edit that names a team is new text for this draft, and the target stays', async () => {
    const h = setup();
    const options = await chat(h, {
      ...VALID,
      message: 'Mention that I know Acme Team.',
      context: TEAM_CONTEXT,
      introDraft: { target: GRACE, text: CARD_TEXT },
    });

    expect(options.promptContext).toContain(NAME_IN_EDIT);
    await options.extraTools.draft_intro.execute({ type: 'member', targetUid: 'm-grace', text: SHORT });
    expect(options.extraResponseFields.drafts).toEqual([draftFor({ ...GRACE, name: 'Grace Hopper' })]);
  });

  it('LAB-3367 R3: a request for a different draft instead keeps the page target as a permitted target', async () => {
    const h = setup();
    const options = await chat(h, {
      ...VALID,
      message: 'Write the intro to Acme Team instead.',
      context: TEAM_CONTEXT,
      introDraft: { target: GRACE, text: CARD_TEXT },
    });

    expect(options.promptContext).toContain(DIFFERENT_ITEM);
    expect(options.promptContext).toContain('call draft_intro with type "team" and targetUid "t-acme"');
    expect(await options.extraTools.draft_intro.execute({ type: 'team', targetUid: 't-acme', text: SHORT })).toContain(
      INTRO_DRAFT_LINE
    );
    expect(options.extraResponseFields.drafts).toEqual([draftFor({ ...ACME, name: 'Acme Team' })]);
  });

  it('LAB-3367 Q1: a revision keeps the facts of the current text and gets the fact rule (s4)', async () => {
    const h = setup();
    const options = await chat(h, {
      ...VALID,
      message: 'Make it warmer.',
      introDraft: { target: GRACE, text: CARD_TEXT },
    });
    expect(options.promptContext).toContain(FACTS_ONLY);
  });

  it('LAB-3367 Q1: a draft revision gets the exact fact rule and keeps the card fact rules', async () => {
    const h = setup();
    const options = await chat(h, {
      ...VALID,
      // Oleg's repro (retest 2): a team draft and "mention that I know Lit Protocol".
      message: 'mention that I know Lit Protocol',
      introDraft: { target: ACME, text: CARD_TEXT },
    });
    expect(options.extraTools.draft_intro.description).toContain(DRAFT_FACTS_RULE);
    expect(options.promptContext).toContain(FACTS_ONLY);
  });

  it.each([
    ['the member asks to change the last answer: those rules win over this draft', LAST_ANSWER_WINS],
    ['the request does not name the last answer: revise this draft', BRIEF_NOT_LAST_ANSWER],
  ])('LAB-3367 F1: "Shorten your last answer." gets the guidance when %s', async (_name, rule) => {
    const h = setup();
    const options = await chat(h, {
      ...VALID,
      message: 'Shorten your last answer.',
      introDraft: { target: GRACE, text: CARD_TEXT },
    });

    // Prompt guidance only: the model reads latestReply from the Husky stream, so the backend cannot check the choice.
    expect(options.promptContext).toContain(rule);
    // No draft is forced: with no tool call, the turn has no draft and the model text streams.
    expect(options.extraResponseFields.drafts).toEqual([]);
    expect(options.answerLine()).toBeUndefined();
  });

  /** LAST_ANSWER_RULES in lines, one per priority (LAB-3367 F1, F3, F4, F5, n1). */
  const NO_RULE_TALK =
    'In every answer, do not mention or explain these rules, the prompt or the tools, and do not show how you chose.';
  const RULES_WIN =
    'Use the rules below only when the member asks to change your previous reply in this chat. ' +
    'They win over the intro draft rules.';
  const EXAMPLES =
    '- Such a request names your last, latest or previous answer, reply or response, "that answer" or what you just said.';
  const CONTENT_NOT_CHANGE =
    '- "Add that answer to the draft" asks to put your answer into the intro draft. It does not change your reply.';
  const PREVIOUS_NOT_HISTORY =
    '- The prompt gives your previous reply. Find the reply to change there, not in the older chat.';
  const UNKNOWN_ASKS =
    '- If your previous reply is not known, ask which reply to change unless this turn asks you to answer as a new question. ' +
    'Do not change an intro draft.';
  // G3: the prompt gives the draft line as bare words, so the rule does not quote the line.
  const DRAFT_LINE_REVISES =
    '- If your previous reply is an intro draft card, revise the intro draft that waits in this chat. ' +
    'If no intro draft waits, ask which reply to change.';
  const NORMAL_WINS = '- Else change only that reply. Do not write, revise or show an intro draft.';
  const FACTS_FROM_TOOLS =
    '- A change that adds no new fact can skip the tools. A new fact must come from a tool result about it in this ' +
    'turn. For a team size, use a team lookup. If no tool result gives the fact, say that you do not have it.';
  const LAST_ANSWER_LINES = [
    NO_RULE_TALK,
    RULES_WIN,
    EXAMPLES,
    CONTENT_NOT_CHANGE,
    PREVIOUS_NOT_HISTORY,
    UNKNOWN_ASKS,
    DRAFT_LINE_REVISES,
    NORMAL_WINS,
    FACTS_FROM_TOOLS,
  ];

  it('LAB-3367: LAST_ANSWER_RULES is these lines, so each priority test checks the real text', () => {
    expect(LAST_ANSWER_RULES).toBe(LAST_ANSWER_LINES.join('\n'));
  });

  it('LAB-3367 k1: the card prompt has the one sentence for the last answer, not a copy of LAST_ANSWER_RULES', async () => {
    const h = setup();
    const options = await chat(h, {
      ...VALID,
      message: 'Shorten your last answer.',
      introDraft: { target: GRACE, text: CARD_TEXT },
    });
    const prompt = options.promptContext as string;

    expect(prompt).toContain(LAST_ANSWER_WINS);
    // The four card sentences that repeated the rules are gone.
    expect(prompt).not.toContain('If latestReply is');
    expect(prompt).not.toContain('latestReply');
    expect(prompt).not.toContain('your last answer is this draft');
    // k2, k7: the rules go only to answerInstructions (the system message of the answer calls), never the context.
    expect(prompt).not.toContain(LAST_ANSWER_RULES);
    expect(options.answerInstructions).toBe(LAST_ANSWER_RULES);
    // The rules are fixed text, with no card text and no member data.
    expect(options.answerInstructions).not.toContain(CARD_TEXT);
    expect(options.answerInstructions).not.toContain('Grace');
    // Prompt guidance only: no draft is forced.
    expect(options.extraResponseFields.drafts).toEqual([]);
    expect(options.answerLine()).toBeUndefined();
  });

  it('LAB-3367 k1: R2 keeps a brief revision and an earlier answer as content apart from a last-answer change', async () => {
    const h = setup();
    const options = await chat(h, {
      ...VALID,
      message: 'Add that answer to the draft.',
      introDraft: { target: GRACE, text: CARD_TEXT },
    });
    expect(options.promptContext).toContain(BRIEF_REVISION);
    // k1: the guard is only in the system rules. The card has no extra sentence for it, so the Q1 fact rules stay.
    expect(options.promptContext).not.toContain('add that answer to the draft');
    expect(options.promptContext).toContain(FACTS_ONLY);
    expect(options.answerInstructions).toContain(CONTENT_NOT_CHANGE);
    // A real change of the answer still goes to the rules.
    expect(options.answerInstructions).toContain(RULES_WIN);
    expect(
      await options.extraTools.draft_intro.execute({ type: 'member', targetUid: 'm-grace', text: SHORT })
    ).toContain(INTRO_DRAFT_LINE);
    expect(options.extraResponseFields.drafts).toEqual([draftFor({ ...GRACE, name: 'Grace Hopper' })]);
  });

  it.each([
    ['"your previous answer"', 'Shorten your previous answer.'],
    ['"your last response"', 'Shorten your last response.'],
    ['"that answer"', 'Make that answer shorter.'],
    ['"your last reply"', 'Shorten your last reply.'],
  ])('LAB-3367 k4: %s is covered by the last-answer rules', async (_name, message) => {
    const h = setup();
    const options = await chat(h, { ...VALID, message, introDraft: { target: GRACE, text: CARD_TEXT } });
    expect(options.answerInstructions).toContain(EXAMPLES);
    expect(options.answerInstructions).toContain(NORMAL_WINS);
  });

  it('LAB-3367 F5: the rules name no prompt field, no tool, no heading and no shared prompt rule', () => {
    for (const word of ['latestReply', 'chatHistory', 'pageContext', 'draft_intro', 'answerInstructions', '##']) {
      expect(LAST_ANSWER_RULES).not.toContain(word);
    }
    expect(LAST_ANSWER_RULES).not.toContain('Always call at least one tool');
    expect(LAST_ANSWER_RULES).not.toContain('unknown');
    // o4: the F5 line is the first line, outside the list for a change, so it holds for every answer.
    expect(LAST_ANSWER_RULES.split('\n')[0]).toBe(NO_RULE_TALK);
    // F4: the draft line with no card still asks which reply.
    expect(LAST_ANSWER_RULES).toContain(DRAFT_LINE_REVISES);
  });

  it('LAB-3367 n1: a pure edit can skip the tools, but a new fact needs a tool result, else the answer says so', () => {
    expect(LAST_ANSWER_RULES).toContain(FACTS_FROM_TOOLS);
    expect(LAST_ANSWER_RULES).not.toContain('needs no tool call');
    expect(LAST_ANSWER_RULES).toContain('For a team size, use a team lookup.');
  });

  it.each([
    ['no context', {}],
    ['a page context', { context: TEAM_CONTEXT }],
  ])(
    'LAB-3367 F4: with no card (%s), the last-answer rules still apply, and no card text is in the prompt',
    async (_name, extra) => {
      const h = setup();
      const options = await chat(h, { ...VALID, message: 'Shorten your last answer.', ...extra });

      expect(options.answerInstructions).toBe(LAST_ANSWER_RULES);
      expect(options.promptContext).not.toContain('An intro draft card waits');
      expect(options.promptContext).not.toContain(BRIEF_REVISION);
      expect(options.promptContext).not.toContain(LAST_ANSWER_WINS);
      expect(options.extraResponseFields.drafts).toEqual([]);
    }
  );

  it('LAB-3367: other questions and a brief revision keep their rules next to the last-answer rules', async () => {
    const h = setup();
    const question = await chat(h, { ...VALID, message: 'What is new in LabOS?' });
    expect(question.answerInstructions).toBe(LAST_ANSWER_RULES);
    expect(question.promptContext ?? '').not.toContain('An intro draft card waits');

    const brief = await chat(h, { ...SHORTER, context: TEAM_CONTEXT, introDraft: { target: GRACE, text: CARD_TEXT } });
    for (const rule of RULES) expect(brief.promptContext).toContain(rule);
    expect(brief.answerInstructions).toBe(LAST_ANSWER_RULES);
  });

  describe('LAB-3367 F1, F3, K3: the code gate for an explicit last-answer request with a card', () => {
    const NORMAL = 'Lit Protocol is a key management network. It gives programmable signing.';
    const card = { introDraft: { target: GRACE, text: CARD_TEXT } };

    async function turnFor(message: string, latestReply: string, extra: Record<string, unknown> = card) {
      const h = setup();
      const options = await chat(h, { ...VALID, message, ...extra });
      return { options, turn: options.latestReplyTurn(latestReply) };
    }

    it.each([
      ['Shorten your last answer.'],
      ['add the team size to your last answer'],
      ['Shorten your previous reply.'],
      ['Rewrite YOUR  LATEST\nRESPONSE in one line.'],
      ['Shorten your last answers.'],
      // o3: a negated draft word does not point to the draft.
      ['shorten your last answer, not the draft'],
      ['Shorten your last answer but don’t change the draft.'],
      ["Shorten your last answer and don't touch the Draft."],
      ['Shorten your previous answer and leave the intro as it is.'],
      ['Rewrite your last reply, keep the card.'],
      ['Shorten your last answer without the draft.'],
      // o5: what you said or wrote.
      ['what you just said, make it shorter'],
      ['Shorten what you wrote.'],
    ])('"%s" after a normal answer: no draft tool and no card text for the turn', async (message) => {
      const { options, turn } = await turnFor(message, NORMAL);

      expect(turn.extraTools).not.toHaveProperty('draft_intro');
      const others = Object.fromEntries(Object.entries(options.extraTools).filter(([name]) => name !== 'draft_intro'));
      expect(turn.extraTools).toEqual(others);
      expect(turn.promptContext ?? '').not.toContain(CARD_TEXT);
      expect(turn.promptContext ?? '').not.toContain('An intro draft card waits');
      expect(turn).toHaveProperty('answerLine', undefined);
      expect(turn).not.toHaveProperty('fixedAnswer');
      // The card text stays in the default options. Only this turn drops it.
      expect(options.promptContext).toContain(CARD_TEXT);
    });

    it.each([
      ['an unknown reply (first turn, Stop or a cache failure)', ''],
      ['a blank reply', '  \n'],
      ['the fixed answer (K3)', WHICH_REPLY_LINE],
    ])('after %s: the fixed answer, no draft tool and no card text', async (_name, latestReply) => {
      const { turn } = await turnFor('Shorten your last answer.', latestReply, { ...card, context: TEAM_CONTEXT });
      // LAB-3367 w1: the fixed answer runs no model call. The intro page context (the intro intent) does not go.
      expect(turn.promptContext ?? '').not.toContain('wants to request an intro');
      expect(turn.fixedAnswer).toBe(WHICH_REPLY_LINE);
      expect(turn.extraTools).not.toHaveProperty('draft_intro');
      expect(turn.promptContext ?? '').not.toContain(CARD_TEXT);
      expect(turn).toHaveProperty('answerLine', undefined);
    });

    it('o3: after Stop, a message with no change word goes to the model, with no draft tool and no card text', async () => {
      const { turn } = await turnFor('Your last answer did not load. What is new in LabOS?', '');
      expect(turn).not.toHaveProperty('fixedAnswer');
      expect(turn.extraTools).not.toHaveProperty('draft_intro');
      expect(turn.promptContext ?? '').not.toContain(CARD_TEXT);
      expect(turn).toHaveProperty('answerLine', undefined);
    });

    it.each([
      ['a normal answer', NORMAL],
      ['an unknown reply', ''],
      ['the real draft line', INTRO_DRAFT_LINE],
    ])('item 4: after %s, a pasted text gets no draft tool and no card text', async (_name, latestReply) => {
      const { options, turn } = await turnFor(
        'shorten this: We build open tools for research teams and we want to meet more labs.',
        latestReply
      );
      expect(options.extraTools).toHaveProperty('draft_intro');
      expect(turn.extraTools).not.toHaveProperty('draft_intro');
      expect(turn.promptContext ?? '').not.toContain(CARD_TEXT);
      expect(turn.promptContext ?? '').not.toContain('An intro draft card waits');
      expect(turn).toHaveProperty('answerLine', undefined);
      expect(turn).not.toHaveProperty('fixedAnswer');
    });

    it.each([
      ['edit this: add my PS to it'],
      ['fix this: the name is wrong, it is Grace'],
      ['rewrite this: more friendly'],
    ])('t2: "%s" keeps the draft tool and the card', async (message) => {
      for (const reply of [NORMAL, INTRO_DRAFT_LINE]) {
        const { options, turn } = await turnFor(message, reply);
        expect(turn).toEqual({});
        expect(options.extraTools).toHaveProperty('draft_intro');
        expect(options.promptContext).toContain(CARD_TEXT);
      }
    });

    it('item 4: "shorten this draft: ..." keeps the draft tool and the card', async () => {
      const { options, turn } = await turnFor('shorten this draft: keep the part about Lit', INTRO_DRAFT_LINE);
      expect(turn).toEqual({});
      expect(options.extraTools).toHaveProperty('draft_intro');
      expect(options.promptContext).toContain(CARD_TEXT);
    });

    it('the fixed answer gives the full recovery request, not an open question', () => {
      expect(WHICH_REPLY_LINE).toBe(
        'I cannot tell which reply to change, so I changed nothing. To change the intro draft, say “make the draft shorter”.'
      );
    });

    it('keeps every other tool, and drops only draft_intro', async () => {
      const def = { name: 'list_news', description: 'News.', inputSchema: {}, execute: jest.fn() };
      jest.spyOn(LabosAgentService.prototype as any, 'tools').mockResolvedValue([def]);
      const { options, turn } = await turnFor('Shorten your last answer.', NORMAL);
      expect(Object.keys(options.extraTools).sort()).toEqual(['draft_intro', 'list_news']);
      expect(Object.keys(turn.extraTools)).toEqual(['list_news']);
      expect(turn.extraTools.list_news).toBe(options.extraTools.list_news);
    });

    it.each([
      ['F4: a member page that is also the card target', { context: { page: 'member', memberUid: 'm-grace' } }],
      ['a team page', { context: { page: 'team', teamUid: 't-acme' } }],
      ['the intro page', { context: TEAM_CONTEXT }],
      ['a member mention', { mentions: [{ type: 'member', uid: 'm-grace' }] }],
    ])('o1: on %s, the turn has no text that names draft_intro', async (_name, extra) => {
      const h = setup(undefined, [MEMBER_PERMISSIONS.SEARCH_READ]);
      jest.spyOn(pageContextModule, 'teamPagePrompt').mockResolvedValue('Team page.');
      const options = await chat(h, { ...VALID, message: 'Shorten your last answer.', ...card, ...extra });
      expect(options.promptContext).toContain('draft_intro');
      for (const latestReply of [NORMAL, '']) {
        const turn = options.latestReplyTurn(latestReply);
        expect(turn.promptContext ?? '').not.toContain('draft_intro');
        expect(turn.promptContext ?? '').not.toContain(CARD_TEXT);
        expect(turn.extraTools).not.toHaveProperty('draft_intro');
      }
    });

    describe('LAB-3367 G (Oleg QA p1795618192018809)', () => {
      const lines = (turn: { answerInstructions?: string }) => (turn.answerInstructions ?? '').split('\n');

      it('G1: an answer edit drops the page context, but keeps the mentions', async () => {
        const h = setup(undefined, [MEMBER_PERMISSIONS.SEARCH_READ]);
        jest.spyOn(pageContextModule, 'teamPagePrompt').mockResolvedValue('Team page Acme.');
        const extra = { context: { page: 'team', teamUid: 't-acme' } };
        const options = await chat(h, { ...VALID, message: 'Shorten your last answer.', ...card, ...extra });
        expect(options.promptContext).toContain('Team page Acme.');
        expect(options.latestReplyTurn(NORMAL).promptContext ?? '').not.toContain('Team page Acme.');
      });

      it.each([['this team'], ['this member'], ['this story'], ['this job'], ['this page']])(
        'G1: "%s" in the message keeps the page context',
        async (words) => {
          const h = setup(undefined, [MEMBER_PERMISSIONS.SEARCH_READ]);
          jest.spyOn(pageContextModule, 'teamPagePrompt').mockResolvedValue('Team page Acme.');
          const message = `Shorten your last answer about ${words}.`;
          const options = await chat(h, { ...VALID, message, ...card, context: { page: 'team', teamUid: 't-acme' } });
          expect(options.latestReplyTurn(NORMAL).promptContext).toContain('Team page Acme.');
        }
      );

      it('G1, G4: a change of a known reply gets the card line and "Change only the text in Previous reply."', async () => {
        const { turn } = await turnFor('Shorten your last answer.', NORMAL);
        expect(lines(turn)).toEqual([...LAST_ANSWER_RULES.split('\n'), CARD_OPEN_RULE, PREVIOUS_REPLY_RULE]);
        expect(PREVIOUS_REPLY_RULE).toBe('Change only the text in Previous reply.');
        expect(CARD_OPEN_RULE).toBe(
          'An intro draft card is open in the chat. This request is not about it. Do not say that there is no draft.'
        );
        expect(turn).not.toHaveProperty('omitLatestReply');
      });

      it('G1: a pasted text gets only the colon rule, also after a known reply', async () => {
        for (const reply of [NORMAL, '', INTRO_DRAFT_LINE]) {
          const { turn } = await turnFor('shorten this: We build open tools for research teams.', reply);
          expect(lines(turn).slice(-3)).toEqual([CARD_OPEN_RULE, PASTED_TEXT_RULE, PASTED_WORDS_RULE]);
          expect(turn.answerInstructions).not.toContain(PREVIOUS_REPLY_RULE);
          expect(turn).not.toHaveProperty('omitLatestReply');
        }
        expect(PASTED_TEXT_RULE).toBe(
          'Change only the text after the colon in the question. Write only the changed text.'
        );
      });

      it('G4: a question about the last answer with no change word gets the card line only', async () => {
        const { turn } = await turnFor('keep the draft, what was your last answer about?', NORMAL);
        expect(lines(turn).slice(-1)).toEqual([CARD_OPEN_RULE]);
      });

      it('G7: an unknown reply and a failure word: no Previous reply line, answer as a new question', async () => {
        for (const reply of ['', WHICH_REPLY_LINE]) {
          const { turn } = await turnFor('Your last answer did not load. What is new in LabOS?', reply);
          expect(turn.omitLatestReply).toBe(true);
          expect(lines(turn).slice(-2)).toEqual([CARD_OPEN_RULE, ASK_AGAIN_RULE]);
          expect(turn).not.toHaveProperty('fixedAnswer');
        }
        expect(ASK_AGAIN_RULE).toContain('Answer the message as a new question with the tools.');
      });

      it('G7: also with no card, the turn omits the Previous reply line', async () => {
        const h = setup();
        const options = await chat(h, { ...VALID, message: 'your last answer was cut off, tell me about Lit again' });
        const turn = options.latestReplyTurn('');
        expect(turn.omitLatestReply).toBe(true);
        expect(lines(turn).slice(-1)).toEqual([ASK_AGAIN_RULE]);
        expect(options.latestReplyTurn(NORMAL)).toEqual({});
      });

      it('G7: a known reply keeps the Previous reply line', async () => {
        const { turn } = await turnFor('Your last answer was cut off. Shorten it.', NORMAL);
        expect(turn).not.toHaveProperty('omitLatestReply');
      });

      it('G3: the options give the bare words for the draft line', async () => {
        const { options } = await turnFor('Shorten your last answer.', NORMAL);
        expect(options.reservedReplyLabel).toBe('an intro draft card');
        expect(options.reservedReply).toBe(INTRO_DRAFT_LINE);
      });

      it('v1: straight after the draft, "keep the draft and shorten your last answer" gets the fixed line', async () => {
        const { turn } = await turnFor('keep the draft and shorten your last answer', INTRO_DRAFT_LINE);
        expect(turn.fixedAnswer).toBe(WHICH_REPLY_LINE);
        expect(turn.extraTools).not.toHaveProperty('draft_intro');
        expect(turn.promptContext ?? '').not.toContain(CARD_TEXT);
      });
    });

    describe('LAB-3367 final QA (Oleg p1795624672059359)', () => {
      const TEAM_PAGE = { context: { page: 'team', teamUid: 't-acme' } };
      const MEMBER_PAGE = { context: { page: 'member', memberUid: 'm-grace' } };
      const lines = (turn: { answerInstructions?: string }) => (turn.answerInstructions ?? '').split('\n');
      const W1_EXACT = 'If the message does not say what to answer, ask what to answer. Do not use an older request.';
      async function teamTurn(message: string, latestReply: string, extra: Record<string, unknown>) {
        const h = setup(undefined, [MEMBER_PERMISSIONS.SEARCH_READ]);
        jest.spyOn(pageContextModule, 'teamPagePrompt').mockResolvedValue('Team page Acme.');
        const options = await chat(h, { ...VALID, message, ...extra });
        return { options, turn: options.latestReplyTurn(latestReply) };
      }
      const noDraftText = (turn: { promptContext?: string; extraTools: Record<string, unknown> }) => {
        expect(turn.extraTools).not.toHaveProperty('draft_intro');
        expect(turn.promptContext ?? '').not.toContain('draft_intro');
        expect(turn.promptContext ?? '').not.toContain(CARD_TEXT);
        expect(turn.promptContext ?? '').not.toContain('wants to request an intro');
      };

      it('w1: ASK_AGAIN_RULE has the exact sentence, the topic rule and no draft', () => {
        expect(ASK_AGAIN_RULE).toContain(W1_EXACT);
        expect(ASK_AGAIN_RULE).toContain('When the message names a topic, answer only that topic.');
        expect(ASK_AGAIN_RULE).toContain('Do not write an intro draft.');
      });

      it.each([
        ['the member page with a card', { ...card, ...MEMBER_PAGE }],
        ['the member page with no card', MEMBER_PAGE],
        ['the intro page with a card', { ...card, context: TEAM_CONTEXT }],
        ['the intro page with no card', { context: TEAM_CONTEXT }],
        ['no page and no card', {}],
      ])('w1a: on %s, Stop and "tell me about Lit Protocol again" answer only Lit', async (_name, extra) => {
        for (const reply of ['', WHICH_REPLY_LINE, ASK_WHAT_LINE]) {
          const message = 'your last answer was cut off, tell me about Lit Protocol again';
          const { turn } = await teamTurn(message, reply, extra);
          expect(turn).not.toHaveProperty('fixedAnswer');
          expect(turn).toMatchObject({ omitLatestReply: true, omitHistory: true, answerLine: undefined });
          expect(lines(turn)).toContain(ASK_AGAIN_RULE);
          noDraftText(turn);
        }
      });

      it.each([
        ['your last answer failed, try again'],
        ['your last answer was cut off, continue'],
        ['Your last answer did not load. Please try again.'],
        ['what you said got cut off, go on'],
      ])('w1b: "%s" asks what to answer, with no model call and no draft, with or without a card', async (message) => {
        for (const extra of [{ ...card, ...MEMBER_PAGE }, MEMBER_PAGE, { context: TEAM_CONTEXT }, {}]) {
          for (const reply of ['', WHICH_REPLY_LINE, ASK_WHAT_LINE]) {
            const { turn } = await teamTurn(message, reply, extra);
            expect(turn.fixedAnswer).toBe(ASK_WHAT_LINE);
            expect(turn).toMatchObject({ omitLatestReply: true, omitHistory: true });
            noDraftText(turn);
          }
        }
        expect(ASK_WHAT_LINE).toBe(
          'I do not know what you asked before, so I did not answer. Please tell me what to answer.'
        );
      });

      it('w1: after a known reply, the recovery path does not apply', async () => {
        const { turn } = await teamTurn('your last answer failed, try again', NORMAL, MEMBER_PAGE);
        expect(turn).toEqual({});
      });

      it.each([
        ['with a card', card],
        ['with no card', {}],
      ])('w2: "shorten this: ... this team ..." %s gets no page context and no draft tool', async (_name, extra) => {
        const message = 'shorten this: Our lab helps this team ship faster. We build tools.';
        const { turn } = await teamTurn(message, NORMAL, { ...extra, ...TEAM_PAGE });
        expect(turn.promptContext ?? '').not.toContain('Team page Acme.');
        expect(turn.promptContext ?? '').not.toContain('t-acme');
        expect(lines(turn).slice(-2)).toEqual([PASTED_TEXT_RULE, PASTED_WORDS_RULE]);
        expect(turn).not.toHaveProperty('fixedAnswer');
        noDraftText(turn);
        // The message text goes to the model as the member wrote it: no name in place of "this team".
        expect(PASTED_WORDS_RULE).toBe(
          'Keep the words of the member in the text, also words such as "this team". Do not put a name in their place.'
        );
      });

      it.each([
        'company',
        'org',
        'organization',
        'project',
        'person',
        'profile',
        'article',
        'role',
        'position',
        'opening',
      ])('w3: "this %s" keeps the page context, "the %s" does not', async (noun) => {
        const kept = await teamTurn(`Shorten your last answer about this ${noun}.`, NORMAL, { ...card, ...TEAM_PAGE });
        expect(kept.turn.promptContext).toContain('Team page Acme.');
        const dropped = await teamTurn(`Shorten your last answer about the ${noun}.`, NORMAL, {
          ...card,
          ...TEAM_PAGE,
        });
        expect(dropped.turn.promptContext ?? '').not.toContain('Team page Acme.');
      });

      it('item 4: straight after a draft, "keep the draft, what was your last answer about?" gets the card line', async () => {
        const { turn } = await turnFor('keep the draft, what was your last answer about?', INTRO_DRAFT_LINE);
        expect(turn.fixedAnswer).toBe(DRAFT_CARD_REPLY_LINE);
        expect(DRAFT_CARD_REPLY_LINE).toBe(
          'My last answer was the intro draft in the card. I did not change it. To change it, say “make the draft shorter”.'
        );
        expect(DRAFT_CARD_REPLY_LINE).not.toMatch(/profile/i);
        noDraftText(turn);
        // v1 stays: an edit right after the draft gets the which line.
        const edit = await turnFor('keep the draft and shorten your last answer', INTRO_DRAFT_LINE);
        expect(edit.turn.fixedAnswer).toBe(WHICH_REPLY_LINE);
      });

      it.each([
        ['the team page', TEAM_PAGE],
        ['the member page', MEMBER_PAGE],
        ['the intro page ("Ask the agent")', { context: TEAM_CONTEXT }],
        ['a mention', { mentions: [{ type: 'member', uid: 'm-grace' }] }],
      ])('G8: on %s, the intro hint asks for a missing reason', async (_name, extra) => {
        const { options } = await teamTurn('Draft an intro request to this team', NORMAL, extra);
        expect(options.promptContext).toContain(INTRO_REASON_RULE);
        expect(options.extraTools.draft_intro.description).toContain(DRAFT_LIMITS_RULE);
        expect(INTRO_REASON_RULE).toBe(
          'If the member gave no reason for the intro, make no draft and ask the member for the reason.'
        );
      });
    });

    it('after the real draft line: no change, so the draft revision still works', async () => {
      const { options, turn } = await turnFor('Shorten your last answer.', INTRO_DRAFT_LINE);
      expect(turn).toEqual({});
      expect(options.extraTools).toHaveProperty('draft_intro');
    });

    it.each([
      ['F5 repro: "add that answer to the draft"', 'add that answer to the draft'],
      ['a named draft target', 'Add your last answer to the draft.'],
      ['a named intro target', 'Put your previous answer into the intro.'],
      // o3: card, introduction and plurals name the draft too, in any letter case.
      ['a named card', 'add your last answer to the card'],
      ['a named introduction', 'put your previous answer into the introduction'],
      ['a plural draft word', 'Use your last answer in both DRAFTS.'],
      ['"include" with a named intro', 'Include your latest response in the Intro.'],
      ['"make the draft shorter"', 'make the draft shorter'],
      ['"shorten the intro"', 'shorten the intro'],
      ['no "your" (a boundary of the check)', 'Shorten last answer.'],
      ['an implicit brief revision', 'Make it shorter.'],
      ['"that answer" (prompt rules only)', 'Make that answer shorter.'],
      ['a name only', 'Write the intro to Grace instead.'],
      ['no whole-word match', 'Shorten yourlast answer.'],
    ])('%s after a normal answer: no change', async (_name, message) => {
      const { options, turn } = await turnFor(message, NORMAL);
      expect(turn).toEqual({});
      expect(options.extraTools).toHaveProperty('draft_intro');
    });

    it('F4: with no card, no change, also for an unknown reply', async () => {
      expect((await turnFor('Shorten your last answer.', '', {})).turn).toEqual({});
      expect((await turnFor('Shorten your last answer.', NORMAL, {})).turn).toEqual({});
    });

    it('model text that is only the draft line is not stored as a draft turn', async () => {
      const { options } = await turnFor('Shorten your last answer.', NORMAL);
      expect(options.reservedReply).toBe(INTRO_DRAFT_LINE);
      // t7b, t1: the other forms of the line, and the answer when no text is left.
      expect(options.reservedReplyForms).toEqual([
        'Here’s a draft intro. Edit it in the card, then send.',
        "Here's a draft intro. Edit it in the card, then send.",
      ]);
      expect(options.emptyReplyLine).toBe('I did not change anything. Please say it again in other words.');
    });

    it('the fixed question has no prompt field, rule or member text', () => {
      expect(WHICH_REPLY_LINE).not.toMatch(/latestReply|unknown|draft_intro|Grace|Card-text/);
    });
  });

  it('LAB-3367 F2: a new draft to a permitted mentioned member works', async () => {
    const h = setup(undefined, [MEMBER_PERMISSIONS.SEARCH_READ]);
    const options = await chat(h, {
      ...VALID,
      message: 'Write the intro to Grace instead.',
      mentions: [{ type: 'member', uid: 'm-grace' }],
      introDraft: { target: ACME, text: CARD_TEXT },
    });

    expect(options.promptContext).toContain(DIFFERENT_ITEM);
    expect(options.promptContext).toContain('call draft_intro with type "member" and targetUid "m-grace"');
    await options.extraTools.draft_intro.execute({ type: 'member', targetUid: 'm-grace', text: SHORT });
    expect(options.extraResponseFields.drafts).toEqual([draftFor({ ...GRACE, name: 'Grace Hopper' })]);
  });

  it('LAB-3367 R4: an edit with a mention chip keeps the card target', async () => {
    const h = setup(undefined, [MEMBER_PERMISSIONS.SEARCH_READ]);
    const options = await chat(h, {
      ...VALID,
      message: 'Mention that I know Grace.',
      mentions: [{ type: 'member', uid: 'm-grace' }],
      introDraft: { target: ACME, text: CARD_TEXT },
    });

    expect(options.promptContext).toContain(NAME_IN_EDIT);
    await options.extraTools.draft_intro.execute({ type: 'team', targetUid: 't-acme', text: SHORT });
    expect(options.extraResponseFields.drafts).toEqual([draftFor({ ...ACME, name: 'Acme Team' })]);
  });

  it('LAB-3367 F2: a switch by name only gets the @mention rule, and adds no target', async () => {
    const h = setup();
    const options = await chat(h, {
      ...VALID,
      message: 'Write the intro to Linus instead.',
      introDraft: { target: GRACE, text: CARD_TEXT },
    });

    expect(options.promptContext).toContain(NAME_ONLY);
    // The only target of the turn is the card. A name gives no new target, so draft_intro refuses another uid.
    const refusal = await options.extraTools.draft_intro.execute({ type: 'member', targetUid: 'm-ada', text: SHORT });
    expect(refusal).toContain('not the intro target of this turn');
    // h5: the refusal also suggests an @mention. The tool description does not change.
    expect(refusal).toContain('Ask the member to @mention the member or team in the message');
    expect(options.extraTools.draft_intro.description).not.toContain('@mention');
    expect(options.extraResponseFields.drafts).toEqual([]);
  });

  it('LAB-3367 h3: the latest reply key is scoped to the signed-in member and the thread', async () => {
    const h = setup();
    const options = await chat(h, { ...SHORTER, introDraft: { target: GRACE, text: CARD_TEXT } });

    expect(options.latestReplyKey).toBe(latestReplyCacheKey('m-ada', 'thread-1'));
    // The env prefix of the proposal keys, so environments that share a Redis do not collide.
    expect(options.latestReplyKey).toBe(`${APP_ENV.DEV}:labos-agent:latest-reply:["m-ada","thread-1"]`);
    // Not the raw thread ID, and not the Husky summary key.
    expect(options.latestReplyKey).not.toBe('thread-1');
    expect(options.latestReplyKey).not.toBe('thread-1:summary');
  });

  it('LAB-3367 h3: the key of another member in the same thread is different, and IDs cannot collide', () => {
    expect(latestReplyCacheKey('m-ada', 'thread-1')).not.toBe(latestReplyCacheKey('m-grace', 'thread-1'));
    const env = process.env.ENVIRONMENT;
    process.env.ENVIRONMENT = 'feature-a';
    const featureA = latestReplyCacheKey('m-ada', 'thread-1');
    process.env.ENVIRONMENT = 'feature-b';
    expect(latestReplyCacheKey('m-ada', 'thread-1')).not.toBe(featureA);
    process.env.ENVIRONMENT = env;
    expect(latestReplyCacheKey('a:b', 'c')).not.toBe(latestReplyCacheKey('a', 'b:c'));
    expect(latestReplyCacheKey('a","b', 'c')).not.toBe(latestReplyCacheKey('a', 'b","c'));
    // A lone surrogate is a valid C1 threadId. JSON.stringify does not throw for it.
    expect(() => latestReplyCacheKey('m-ada', '\ud800')).not.toThrow();
  });

  it.each([
    ['no context', {}],
    ['the Home page', { context: { page: 'home' } }],
    ['a member page', { context: { page: 'member', memberUid: 'm-grace' } }],
    ['a member mention chip', { mentions: [{ type: 'member', uid: 'm-grace' }] }],
    ['the intro page', { context: MEMBER_CONTEXT }],
  ])('LAB-3367: with no introDraft, %s gives no revision rule and no card text', async (_name, extra) => {
    const h = setup(undefined, [MEMBER_PERMISSIONS.SEARCH_READ]);
    const options = await chat(h, { ...SHORTER, ...extra });
    for (const text of [...RULES, CARD_TEXT, 'An intro draft card waits']) {
      expect(options.promptContext ?? '').not.toContain(text);
    }
  });

  it('C4-R4: a turn with no introDraft has no draft text in the prompt context', async () => {
    const h = setup();
    const withCard = await chat(h, { ...SHORTER, introDraft: { target: GRACE, text: CARD_TEXT } });
    const noContext = await chat(h, SHORTER);
    const introPage = await chat(h, { ...SHORTER, context: MEMBER_CONTEXT });

    expect(withCard.promptContext).toContain(CARD_TEXT);
    for (const options of [noContext, introPage]) {
      expect(options.promptContext).not.toContain(CARD_TEXT);
      expect(options.promptContext).not.toContain('An intro draft card waits');
    }
  });

  it('C4-R5: the backend writes no cache key and no log line with the draft text', async () => {
    const h = setup();
    const logs = ['log', 'error', 'warn', 'debug', 'verbose'].map((level) =>
      jest.spyOn(Logger.prototype, level as 'log').mockImplementation(() => undefined)
    );
    const consoleSpies = ['log', 'error', 'warn', 'info', 'debug'].map((level) =>
      jest.spyOn(console, level as 'log').mockImplementation(() => undefined)
    );

    const options = await chat(h, { ...SHORTER, introDraft: { target: GRACE, text: CARD_TEXT } });
    await options.extraTools.draft_intro.execute({ type: 'member', targetUid: 'm-grace', text: SHORT });
    jest.spyOn(h.introRequests, 'findEligibleRequester').mockRejectedValueOnce(new Error('db down'));
    await options.extraTools.draft_intro.execute({ type: 'member', targetUid: 'm-grace', text: SHORT });

    const written = JSON.stringify([
      h.cache.set.mock.calls,
      ...logs.map((spy) => spy.mock.calls.map((call) => call.map(String))),
      ...consoleSpies.map((spy) => spy.mock.calls.map((call) => call.map(String))),
    ]);
    expect(written).not.toContain('Card-text-7f3a');
    expect(Object.keys(h.husky)).toEqual(['createContextualToolsResponse']);
  });

  it('C4-R6: the intro line shows only when drafts has a card, and a refused draft gives no line', async () => {
    const eligible = setup();
    const ok = await chat(eligible, { ...SHORTER, introDraft: { target: GRACE, text: CARD_TEXT } });
    expect(ok.answerLine()).toBeUndefined();
    await ok.extraTools.draft_intro.execute({ type: 'member', targetUid: 'm-grace', text: SHORT });
    expect(ok.answerLine()).toBe(INTRO_DRAFT_LINE);
    await ok.extraTools.draft_intro.execute({ type: 'member', targetUid: 'm-grace', text: 'too short' });
    expect(ok.answerLine()).toBeUndefined();

    const notEligible = setup({});
    const refused = await chat(notEligible, { ...SHORTER, introDraft: { target: GRACE, text: CARD_TEXT } });
    expect(await refused.extraTools.draft_intro.execute({ type: 'member', targetUid: 'm-grace', text: SHORT })).toBe(
      INTRO_NOT_ELIGIBLE_TEXT
    );
    expect(refused.extraResponseFields.drafts).toEqual([]);
    expect(refused.answerLine()).toBeUndefined();
  });
});

/** As `InvalidToolArgumentsError` in ai 4.0.19 (dist/index.js): the cause message, with the args, is in `message`. */
function invalidToolArgsError(toolName: string, toolArgs: string, cause: { message: string }) {
  return Object.assign(
    new AISDKError({
      name: 'AI_InvalidToolArgumentsError',
      message: `Invalid arguments for tool ${toolName}: ${cause.message}`,
      cause,
    }),
    { toolName, toolArgs }
  );
}

describe('draft_intro invalid arguments (LAB-3362, Oleg 1795251083.950879)', () => {
  const SECRET = 'Secret-draft-5e1f: I lead fundraising at Acme and want your advice soon.';

  async function draftTool() {
    const h = setup();
    await h.controller.chat({ ...VALID, context: MEMBER_CONTEXT } as any, h.req, h.res as any);
    return h.husky.createContextualToolsResponse.mock.calls.at(-1)[3].extraTools.draft_intro;
  }

  it('an invalid type gives an AI SDK error with the text in its message, and the log form has no text', async () => {
    const args = { type: 'person', targetUid: 'm-grace', text: SECRET };
    const parsed = (await draftTool()).parameters.safeParse(args);
    expect(parsed.success).toBe(false);

    // As the AI SDK does when the model sends bad tool args.
    const error = invalidToolArgsError(
      'draft_intro',
      JSON.stringify(args),
      TypeValidationError.wrap({ value: args, cause: parsed.error })
    );
    expect(error.message).toContain(SECRET);

    expect(logSafeError(error, ['draft_intro'])).toBe(
      '{"name":"AI_InvalidToolArgumentsError","toolName":"draft_intro"}'
    );
    expect(logSafeError(error.cause)).toBe('{"name":"AI_TypeValidationError"}');
  });

  it('an extra field is dropped from the args and does not reach execute', async () => {
    const parsed = (await draftTool()).parameters.safeParse({
      type: 'member',
      targetUid: 'm-grace',
      text: 'I lead fundraising at Acme and want your advice.',
      note: SECRET,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty('note');
    expect(JSON.stringify(parsed.data)).not.toContain('Secret-draft-5e1f');
  });
});

describe('LAB-3367 B2, B3, B4 (Oleg live QA on 8fcac6ca)', () => {
  afterEach(() => jest.restoreAllMocks());

  // Fake targets only: a member page (Grace Hopper) and a team chip (Acme Team).
  const PAGE = { context: { page: 'member', memberUid: 'm-grace' } };
  const ASK = { ...PAGE, message: 'Draft an intro to this team', mentions: [{ type: 'team', uid: 't-acme' }] };
  const REASON = { ...PAGE, message: 'I want feedback on our roadmap.' };
  const ACME = { type: 'team' as const, uid: 't-acme' };
  const GRACE_REF = { type: 'member', uid: 'm-grace' };
  const CARD =
    'Hi, I lead fundraising at Acme. I mentored three teams last year. I want your advice on our seed round.';
  const REFUSED = 'not the intro target of this turn';

  const KYLE = { type: 'member', uid: 'm-kyle' };
  const draftArgs = (target: { type: string; uid: string }, text = CARD) => ({
    type: target.type,
    targetUid: target.uid,
    text,
  });

  /** A Map cache, so the kept target works across turns. `reads` are the MCP read tools of the member. */
  function withCache(reads: Array<Record<string, unknown>> = []) {
    const h = setup(undefined, [MEMBER_PERMISSIONS.SEARCH_READ], reads);
    const store = new Map<string, unknown>();
    h.cache.get.mockImplementation(async (key: string) => store.get(key));
    h.cache.set.mockImplementation(async (key: string, value: unknown) => void store.set(key, value));
    h.cache.del.mockImplementation(async (key: string) => (store.delete(key) ? 1 : 0));
    h.teams.set('t-beta', { name: 'Beta', status: 'ACTIVE' });
    jest
      .spyOn(pageContextModule, 'teamPageRow')
      .mockImplementation(async (_teams, _prisma, uid) => ({ uid, name: 'Team', shortDescription: null }));
    return { ...h, store };
  }
  type Harness = ReturnType<typeof withCache>;

  /** One C1 turn. The model calls `draft_intro` with each item of `drafts`. `stop` cancels the turn before its end. */
  async function chat(
    h: Harness,
    body: Record<string, unknown>,
    opts: { latestReply?: string; drafts?: Array<Record<string, unknown>>; stop?: boolean } = {}
  ) {
    const texts: string[] = [];
    let turn: any;
    h.husky.createContextualToolsResponse.mockImplementationOnce(async (...args: any[]) => {
      const options = args[3];
      turn = options.latestReplyTurn(opts.latestReply ?? '');
      return new ReadableStream({
        async start(controller) {
          for (const args of opts.drafts ?? []) texts.push(await options.extraTools.draft_intro.execute(args));
          if (!opts.stop) return controller.close();
          const onClose = h.res.on.mock.calls.filter(([name]: any[]) => name === 'close').at(-1)[1];
          onClose();
        },
      });
    });
    await h.controller.chat({ ...VALID, ...body } as any, h.req, h.res as any);
    const options = h.husky.createContextualToolsResponse.mock.calls.at(-1)[3];
    return { options, turn, texts, prompt: options.promptContext as string };
  }

  const draft = (options: any, target: { type: string; uid: string }, text = CARD) =>
    options.extraTools.draft_intro.execute(draftArgs(target, text));
  /** The targets that `draft_intro` takes in the turn. */
  const targets = async (options: any) => {
    const out: string[] = [];
    for (const target of [GRACE_REF, KYLE, ACME, { type: 'team', uid: 't-beta' }]) {
      if (!(await draft(options, target)).includes(REFUSED)) out.push(target.uid);
    }
    return out;
  };
  const pending = (h: Harness) => h.store.get(introTargetKey('m-ada', 'thread-1'));
  /** The kept Acme Team of an ask on the page of Grace, and the same after a message that is not clear. */
  const KEPT = { targets: [ACME], page: JSON.stringify(PAGE.context) };
  const KEPT_BOTH = { ...KEPT, both: true };
  const NOT_PAGE = 'It is the intro target of this turn, not the page.';

  it('B3: the chip wins, and the reason in the next turn drafts to the team, not to the page member', async () => {
    const h = withCache();
    const first = await chat(h, ASK);
    expect(first.prompt).toContain('call draft_intro with type "team" and targetUid "t-acme"');
    expect(first.prompt).not.toContain('targetUid "m-grace"');
    expect(await targets(first.options)).toEqual(['t-acme']);
    // Uids only: no name and no message text.
    expect(h.cache.set.mock.calls[0]).toEqual([
      introTargetKey('m-ada', 'thread-1'),
      { targets: [ACME], page: JSON.stringify(PAGE.context) },
      { ttl: 600 },
    ]);

    const { options, prompt, texts } = await chat(h, REASON, { drafts: [draftArgs(GRACE_REF), draftArgs(ACME)] });
    expect(prompt).toContain('the member asked for an intro to this team');
    expect(prompt).not.toContain('targetUid "m-grace"');
    expect(texts[0]).toContain(REFUSED);
    expect(texts[1]).toContain('is ready for Acme Team');
    expect(options.extraResponseFields.drafts[0].target.uid).toBe('t-acme');
    // The draft went out, so the kept target is gone and the page is the target again.
    expect(h.store.size).toBe(0);
    expect(await targets((await chat(h, REASON)).options)).toEqual(['m-grace']);
  });

  it.each([
    'Feedback on our roadmap',
    'Yes, I want feedback on our roadmap',
    "I'm interested in their SDK",
    'I mentored three teams last year and want feedback on our roadmap.',
    'I build an open-source grants dashboard and want to ask how teams integrate it.',
    'Partnership',
    'Reason: co-funding a grants round',
    'I want to know how they find their grantees',
    'We would like to see if our SDK fits their stack',
    "I'm looking for people to pilot it",
    'Хочу обсудить грант',
    'I want an intro to them because we build the same thing',
    'I want an intro to Acme because we build the same thing',
    'I want an intro to their CTO about storage',
  ])('X1: the reason "%s" keeps the team as the only target', async (message) => {
    const h = withCache();
    await chat(h, ASK);
    expect(await targets((await chat(h, { ...PAGE, message })).options)).toEqual(['t-acme']);
    expect(pending(h)).toEqual(KEPT);
  });

  it.each(['ok', 'What does this team do?', 'try again', 'Make it short please', 'What is new in LabOS?'])(
    'X1: after "%s" in between, the reason still has only the team',
    async (message) => {
      const h = withCache();
      await chat(h, ASK);
      const between = await chat(h, { ...PAGE, message });
      expect(between.prompt).toContain('If the message is about something else, answer it and make no draft.');
      expect(await targets((await chat(h, REASON)).options)).toEqual(['t-acme']);
    }
  );

  it('X1: a Stop in the reason turn keeps the target, also when the model had made the draft', async () => {
    const h = withCache();
    await chat(h, ASK);
    const stopped = await chat(h, REASON, { drafts: [draftArgs(ACME)], stop: true });
    expect(stopped.texts[0]).toContain('is ready for Acme Team');
    expect(h.res.destroy).toHaveBeenCalled();
    expect(await targets((await chat(h, REASON)).options)).toEqual(['t-acme']);
  });

  it('X1: a draft that a second call removed keeps the target', async () => {
    const h = withCache();
    await chat(h, ASK);
    await chat(h, REASON, { drafts: [draftArgs(ACME), draftArgs(GRACE_REF)] });
    expect(pending(h)).toEqual(KEPT);
  });

  it('X1: a draft in the turn of the ask leaves no kept target', async () => {
    const h = withCache();
    await chat(h, { ...ASK, message: 'Draft an intro to this team. I want feedback.' }, { drafts: [draftArgs(ACME)] });
    expect(h.store.size).toBe(0);
  });

  it('X1: the same chip again, and a chip that the reason only mentions, keep the team and never the page', async () => {
    const h = withCache();
    h.people.push({
      uid: 'm-kyle',
      name: 'Kyle Weiss',
      email: 'k@example.com',
      deletedAt: null,
      roles: [],
      policies: [],
    });
    await chat(h, ASK);
    expect(await targets((await chat(h, { ...ASK, message: 'Feedback on our roadmap' })).options)).toEqual(['t-acme']);
    const mentioned = await chat(h, { ...PAGE, message: '@Kyle Weiss told me about them', mentions: [KYLE] });
    expect(await targets(mentioned.options)).toEqual(['m-kyle', 't-acme']);
    expect(pending(h)).toEqual(KEPT);
  });

  it('X1: with a card for the page member, the reason has the team and the card, and the card keeps its revision', async () => {
    const h = withCache();
    const introDraft = { target: GRACE_REF, text: CARD };
    await chat(h, { ...ASK, introDraft });
    const shorter = await chat(
      h,
      { ...PAGE, introDraft, message: 'make it shorter' },
      { drafts: [draftArgs(GRACE_REF)] }
    );
    expect(shorter.texts[0]).toContain('is ready for Grace Hopper');
    const reason = await chat(h, { ...REASON, introDraft }, { drafts: [draftArgs(ACME)] });
    expect(reason.texts[0]).toContain('is ready for Acme Team');
    expect(h.store.size).toBe(0);
  });

  it('X1: a card for the kept target ends the request, also when the clear failed', async () => {
    const h = withCache();
    await chat(h, ASK);
    h.cache.del.mockRejectedValueOnce(new Error('redis down'));
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await chat(h, REASON, { drafts: [draftArgs(ACME)] });
    expect(pending(h)).toBeDefined();
    const card = await chat(h, { ...PAGE, message: 'make it shorter', introDraft: { target: ACME, text: CARD } });
    expect(card.prompt).not.toContain('Earlier in this chat');
    expect(await targets(card.options)).toEqual(['m-grace', 't-acme']);
    expect(pending(h)).toBeUndefined();
  });

  it.each([
    'Draft an intro to this member',
    'Draft an intro to Grace Hopper instead',
    'an intro to Grace instead',
    'I want an intro to her too',
    'I would like an intro to the member on this page',
  ])('R1: "%s" makes the page the target and drops the team', async (message) => {
    const h = withCache();
    await chat(h, ASK);
    const { options, prompt } = await chat(h, { ...PAGE, message });
    expect(prompt).toContain('targetUid "m-grace"');
    expect(prompt).not.toContain('t-acme');
    expect(await targets(options)).toEqual(['m-grace']);
    expect(h.store.size).toBe(0);
    expect((await chat(h, REASON)).prompt).not.toContain('t-acme');
  });

  it.each([
    'find storage teams',
    'I want to find storage teams',
    'I want to find teams to pilot our SDK',
    'an intro to Dana instead',
    'I want an intro to Grace Kim',
    'Draft an intro for Gitcoin',
    'I want an intro to another team',
    'I want to stop, no intro',
    'forget it',
    'never mind',
  ])('R1, D1: "%s" has no target in this turn, then the team and the page', async (message) => {
    const h = withCache();
    await chat(h, ASK);
    const { options, prompt } = await chat(h, { ...PAGE, message });
    expect(prompt).not.toContain('draft_intro');
    expect(await targets(options)).toEqual([]);
    expect(pending(h)).toEqual(KEPT_BOTH);
    const reason = await chat(h, REASON);
    expect(reason.prompt).toContain('The page is also an intro target.');
    expect(reason.prompt).not.toContain(NOT_PAGE);
    expect(await targets(reason.options)).toEqual(['m-grace', 't-acme']);
  });

  it.each([
    "Don't forget that I mentored three teams",
    'I have no intro deck, but I want feedback',
    'I was introduced to Dana last year and want feedback',
    'Never mind the length, I want feedback on our roadmap',
  ])('X1: "%s" is no cancel and no other recipient', async (message) => {
    const h = withCache();
    await chat(h, ASK);
    expect(await targets((await chat(h, { ...PAGE, message })).options)).toEqual(['t-acme']);
  });

  it.each([
    'I want to ask Grace about our roadmap',
    'Grace told me about them',
    'To Grace, not the team',
    "I don't want an intro to Grace, I want feedback",
    'I want this member instead',
    'She told me about them',
    'the member instead',
    'Not the team, the person. I want feedback',
    'Actually, the page member',
    'no, for the member',
    'that person, please',
    'the other person',
    'I was introduced to Grace last year and want feedback',
    'the page instead',
    'Switch it to an intro to Grace',
    "an intro to Grace's team",
    "Draft an intro to Grace Hopper's team",
  ])('R1: "%s" names the page in another way, so both stay until a draft', async (message) => {
    const h = withCache();
    await chat(h, ASK);
    const { options, prompt } = await chat(h, { ...PAGE, message });
    expect(prompt).toContain('The page is also an intro target.');
    expect(prompt).toContain('targetUid "m-grace"');
    expect(await targets(options)).toEqual(['m-grace', 't-acme']);
    expect(await targets((await chat(h, REASON)).options)).toEqual(['m-grace', 't-acme']);
    await chat(h, REASON, { drafts: [draftArgs(GRACE_REF)] });
    expect(h.store.size).toBe(0);
  });

  it.each([
    ['another team page', { page: 'team', teamUid: 't-beta' }, ['t-beta']],
    ['Home', { page: 'home' }, []],
    ['no page', undefined, []],
    ['the intro page', MEMBER_CONTEXT, ['m-grace']],
  ])(
    'R1, D1: on %s the kept team is not used, and back on the page both are targets',
    async (_name, context, expected) => {
      const h = withCache();
      await chat(h, ASK);
      const { options, prompt } = await chat(h, { context, message: 'I want an intro to this company' });
      expect(prompt).not.toContain('t-acme');
      expect(await targets(options)).toEqual(expected);
      expect(pending(h)).toEqual(KEPT_BOTH);
      expect(await targets((await chat(h, REASON)).options)).toEqual(['m-grace', 't-acme']);
    }
  );

  it.each([{ context: { page: 'home' } }, {}])(
    'D1: an ask with %j and the reason on a member page has both targets, but not on the intro page',
    async (start) => {
      const h = withCache();
      const first = await chat(h, { ...start, message: 'Draft an intro to this team', mentions: [ACME] });
      expect(await targets(first.options)).toEqual(['t-acme']);
      expect(await targets((await chat(h, { ...REASON, context: MEMBER_CONTEXT })).options)).toEqual(['m-grace']);
      const reason = await chat(h, REASON);
      expect(reason.prompt).not.toContain(NOT_PAGE);
      expect(await targets(reason.options)).toEqual(['m-grace', 't-acme']);
      // A request for the page ends it.
      expect(await targets((await chat(h, { ...PAGE, message: 'Draft an intro to this member' })).options)).toEqual([
        'm-grace',
      ]);
      expect(h.store.size).toBe(0);
    }
  );

  it('B3: another thread or member does not get the kept target', async () => {
    const h = withCache();
    await chat(h, ASK);
    expect((await chat(h, { ...REASON, threadId: 'thread-2' })).prompt).not.toContain('t-acme');
    expect(introTargetKey('m-ada', 'thread-1')).not.toBe(introTargetKey('m-grace', 'thread-1'));
    expect([...h.store.keys()]).toEqual([introTargetKey('m-ada', 'thread-1')]);
  });

  it('B3: a deleted team and a bad stored value are not used', async () => {
    const h = withCache();
    await chat(h, ASK);
    h.teams.set('t-acme', { name: 'Acme Team', status: 'INACTIVE' });
    expect(await targets((await chat(h, REASON)).options)).toEqual(['m-grace']);
    h.teams.set('t-acme', { name: 'Acme Team', status: 'ACTIVE' });
    const page = JSON.stringify(PAGE.context);
    for (const bad of [{ ...ACME, page }, { targets: [{ type: 'other', uid: 't-acme' }], page }, { targets: [ACME] }]) {
      h.store.set(introTargetKey('m-ada', 'thread-1'), bad);
      expect(await targets((await chat(h, REASON)).options)).toEqual(['m-grace']);
    }
  });

  it('B3: a cache failure keeps the chip target of this turn, and loses only the next turn', async () => {
    const h = withCache();
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    h.cache.get.mockRejectedValue(new Error('redis down SECRET'));
    h.cache.set.mockRejectedValue(new Error('redis down SECRET'));
    expect(await targets((await chat(h, ASK)).options)).toEqual(['t-acme']);
    expect(await targets((await chat(h, REASON)).options)).toEqual(['m-grace']);
    expect(JSON.stringify(log.mock.calls)).not.toContain('SECRET');
  });

  it('B3, B4: a hung Redis does not hold a turn: each step waits at most the 1 second limit', async () => {
    const h = withCache();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    expect((h.service as any).threadCacheTimeoutMs).toBe(1_000);
    (h.service as any).threadCacheTimeoutMs = 20;
    const hang = () => new Promise<never>(() => undefined);
    h.cache.get.mockImplementation(hang);
    h.cache.set.mockImplementation(hang);
    h.cache.del.mockImplementation(hang);
    expect(await targets((await chat(h, ASK, { drafts: [draftArgs(ACME)] })).options)).toEqual(['t-acme']);
    const introDraft = { target: ACME, text: CARD };
    const claim = `${CARD} I have hands-on experience with IPFS.`;
    const own = { ...PAGE, introDraft, message: 'I have experience with IPFS.' };
    expect((await chat(h, own, { drafts: [draftArgs(ACME, claim)] })).texts).toEqual([ADDED_CLAIM_TEXT]);
    // The read works, but the clear hangs.
    h.cache.get.mockImplementation(async (key: string) =>
      key === introTargetKey('m-ada', 'thread-1') ? KEPT : undefined
    );
    const page = { ...PAGE, message: 'Draft an intro to this member' };
    expect(await targets((await chat(h, page)).options)).toEqual(['m-grace']);
  });

  describe('X2: only a chip right after "intro to", or a type word, is the recipient', () => {
    const MEMBER_PAGE = { context: { page: 'member', memberUid: 'm-grace' }, mentions: [ACME] };
    const TEAM_PAGE = { context: { page: 'team', teamUid: 't-acme' }, mentions: [KYLE] };
    const h2 = () => {
      const h = withCache();
      h.people.push({
        uid: 'm-kyle',
        name: 'Kyle Weiss',
        email: 'k@example.com',
        deletedAt: null,
        roles: [],
        policies: [],
      });
      return h;
    };

    const R_TEAM = { context: TEAM_PAGE.context, message: 'I want feedback on our roadmap.' };
    const WRONG = 'the member asked for an intro to this';

    /** The page is the recipient: both are targets now (as with no rule), nothing is kept, and the reason has the page. */
    it.each([
      'Draft an intro to this team, @Kyle Weiss told me about it',
      'Draft an intro to this company, @Kyle Weiss told me about it',
      'Draft an intro to this org and mention that @Kyle Weiss suggested it',
      'Draft an intro to the team. I met @Kyle Weiss at the summit',
      'Thanks for the intro to @Kyle Weiss. Now draft an intro to this team',
      'I was introduced to @Kyle Weiss last week. Draft an intro to this team.',
      'I already have an intro to @Kyle Weiss, now draft one to this team',
      'Someone introduced me to @Kyle Weiss, so draft an intro request for Acme Team',
      "@Kyle Weiss gave me an intro to this team's founder. Draft an intro to this team",
      'Thanks for the intro to @Kyle Weiss',
      'mention that I was introduced to @Kyle Weiss at the summit',
      'I got an intro to @Kyle Weiss',
      'Did you send the intro to @Kyle Weiss?',
    ])('team page, "%s": the chip is not chosen and not kept', async (message) => {
      const h = h2();
      const { options, prompt } = await chat(h, { ...TEAM_PAGE, message });
      expect(prompt).toContain('targetUid "t-acme"');
      expect(await targets(options)).toEqual(['m-kyle', 't-acme']);
      expect(h.store.size).toBe(0);
      expect(await targets((await chat(h, R_TEAM)).options)).toEqual(['t-acme']);
    });

    it.each([
      'Draft an intro to her, I work at @Acme Team',
      'Draft an intro to Grace, mention that I work at @Acme Team',
      'Draft an intro to this profile, I work at @Acme Team',
      'Draft an intro to Grace. I work at this team, @Acme Team',
      'Draft an intro. I work at @Acme Team and want feedback on our roadmap',
      'Draft an intro. I lead this team and want feedback',
      'Draft an intro for her, I built this team',
      'Draft an intro, this team is mine: @Acme Team',
      'Draft an intro for Grace. I love this team',
      'I got an intro to @Acme Team, now draft an intro to this member',
      'I was introduced to @Acme Team. Draft an intro to Grace about it',
    ])('member page, "%s": the chip is not chosen and not kept', async (message) => {
      const h = h2();
      const { options, prompt } = await chat(h, { ...MEMBER_PAGE, message });
      expect(prompt).toContain('targetUid "m-grace"');
      expect(await targets(options)).toEqual(['m-grace', 't-acme']);
      expect(h.store.size).toBe(0);
      expect(await targets((await chat(h, REASON)).options)).toEqual(['m-grace']);
    });

    /** D1: not clear, so this turn and the reason turn have both, and no line says that the member chose the chip. */
    it.each([
      'Draft an intro to them, mention that I know @Kyle Weiss',
      'Draft an intro. I want feedback on our roadmap and @Kyle Weiss sent me',
      'Help me write an intro request here. I know @Kyle Weiss.',
      'Draft an intro, this person sent me: @Kyle Weiss',
      'Draft an intro for me, this member told me to ask: @Kyle Weiss',
      'Draft an intro to @Kyle Weiss and this team',
      "Draft an intro to @Kyle Weiss's team",
      'Draft an intro to @Kyle Weiss. The intro to this team can wait',
      'Draft an intro to @Kyle Weiss, I like the intro to this org',
      'Draft an intro to @Kyle Weiss, as short as my intro to Dana',
      'He can give me an intro to @Kyle Weiss',
      'Kyle offered to introduce me to @Kyle Weiss',
      'An intro to @Kyle Weiss went well, so write an intro',
    ])('D1, team page, "%s": both, also in the reason turn', async (message) => {
      const h = h2();
      const ask = await chat(h, { ...TEAM_PAGE, message });
      expect(await targets(ask.options)).toEqual(['m-kyle', 't-acme']);
      expect(ask.prompt).not.toContain('Earlier in this chat');
      const reason = await chat(h, R_TEAM);
      expect(await targets(reason.options)).toEqual(['m-kyle', 't-acme']);
      expect(reason.prompt).not.toContain(WRONG);
      expect(reason.prompt).toContain('or that message only mentions it');
      expect(reason.prompt).toContain('targetUid "t-acme"');
      await chat(h, R_TEAM, { drafts: [draftArgs(ACME)] });
      expect(h.store.size).toBe(0);
    });

    it.each([
      'Draft an intro for @Acme Team',
      'Draft an intro with @Acme Team',
      'I want an intro with @Acme Team',
      'Draft an intro',
      'Draft an intro to someone at @Acme Team',
      'Draft an intro to the founders of @Acme Team',
      'Draft an intro to this startup',
      'Draft an intro for @Acme Team and this member',
      'Draft an intro to @Acme Team, this member told me about it',
      'Connect me with this team',
      'I want to be introduced to @Acme Team',
      'Can I have an intro for @Acme Team?',
      'Draft an intro, I work with this team',
      'Introduce this team to Grace',
      'Draft an intro request for this team',
      'I want an intro with this team',
      'Intro to @Acme Team please',
      'Draft an intro to the team',
      'Draft an intro to @Acme Team, Grace Hopper told me about it',
      'Draft an intro to @Acme Team. Grace sent me',
      'Draft an intro to @Acme Team. She sent me',
      'Draft an intro to this team and say hi',
      'Draft an intro to @Acme Team, or someone else',
      'Draft an intro to this team. I do not want a long text',
      "Draft an intro to this team. I can't find a contact",
      "I don't want an intro to Grace, draft an intro to @Acme Team",
      'Sure, I want an intro to @Acme Team',
      'I want an intro to @Acme Team',
      "Draft an intro to this member's team",
      "Draft an intro to Grace's team @Acme Team",
      'I want an intro with @Acme Team, I built the project they fund',
      'Draft an intro for @Acme Team. I lead my team and want feedback',
    ])('D1, member page, "%s": both, also in the reason turn', async (message) => {
      const h = h2();
      expect(await targets((await chat(h, { ...MEMBER_PAGE, message })).options)).toEqual(['m-grace', 't-acme']);
      const reason = await chat(h, REASON);
      expect(await targets(reason.options)).toEqual(['m-grace', 't-acme']);
      expect(reason.prompt).not.toContain(WRONG);
    });

    it('R1: with a kept team on another team page, "the team" is not clear and "this team" is the page', async () => {
      const context = { page: 'team', teamUid: 't-beta' };
      const ask = { context, message: 'Draft an intro to @Acme Team', mentions: [ACME] };
      const h = h2();
      await chat(h, ask);
      const the = await chat(h, { context, message: 'I want an intro to the team' });
      expect(await targets(the.options)).toEqual(['t-acme', 't-beta']);
      const page = await chat(h, { context, message: 'I want an intro to this team' });
      expect(await targets(page.options)).toEqual(['t-beta']);
      expect(h.store.size).toBe(0);
    });

    it.each(['Draft an intro for @Kyle Weiss', 'Draft an intro here instead. @Kyle Weiss sent me'])(
      'D1: with a kept team, the unclear ask "%s" adds its chip and the page',
      async (message) => {
        const h = h2();
        await chat(h, ASK);
        const all = ['m-grace', 'm-kyle', 't-acme'];
        expect(await targets((await chat(h, { ...PAGE, message, mentions: [KYLE] })).options)).toEqual(all);
        const reason = await chat(h, REASON);
        expect(await targets(reason.options)).toEqual(all);
        expect(reason.prompt).toContain('or the page');
        expect(reason.prompt).not.toContain(WRONG);
      }
    );

    it('D1: an unclear ask on another page replaces the kept target, and a draft there ends it', async () => {
      const h = h2();
      await chat(h, ASK);
      const context = { page: 'team', teamUid: 't-beta' };
      await chat(h, { context, message: 'Draft an intro for @Kyle Weiss', mentions: [KYLE] });
      const reason = { context, message: 'I want feedback on our roadmap.' };
      expect(await targets((await chat(h, reason)).options)).toEqual(['m-kyle', 't-beta']);
    });

    /** Round 23: the chip is only mentioned, or the recipient is not clear. Each of these chose the chip before. */
    it.each([
      ['Grace', 'Kyle Weiss', 'Ask Grace to make an intro to @Kyle Weiss'],
      ['Grace', 'Kyle Weiss', 'Write her a message to ask for an intro to @Kyle Weiss'],
      ['Grace', 'Kyle Weiss', 'Draft an intro that asks her to make an intro to @Kyle Weiss'],
      ['Grace', 'Kyle Weiss', 'Help me ask Grace to give me an intro to @Kyle Weiss'],
      ['Grace', 'Kyle Weiss', 'I want her to give me an intro to @Kyle Weiss'],
      ['Grace', 'Kyle Weiss', 'I want Grace to make an intro to @Kyle Weiss'],
      ['Grace', 'Kyle Weiss', 'Draft an intro. I want an intro to @Kyle Weiss from her'],
      ['Grace', 'Kyle Weiss', 'Write to Grace, I want an intro to @Kyle Weiss'],
      ['Grace', 'Kyle Weiss', 'Could Grace make an intro to @Kyle Weiss? Draft a message to her'],
      ['Grace', 'Kyle Weiss', 'Draft a message to Grace: please introduce me to @Kyle Weiss'],
      ['Grace', 'Acme Team', 'Draft an intro for this team to Grace'],
      ['Grace', 'Acme Team', 'Write an intro for this team to her'],
      ['Grace', 'Acme Team', 'Draft an intro for this company to Grace Hopper'],
      ['Grace', 'Acme Team', 'Draft an intro for this project to share with Grace'],
      ['Grace', 'Acme Team', 'Draft an intro for the team I run'],
      ['Grace', 'Acme Team', 'Draft an intro for the company I work at, @Acme Team'],
      ['Grace', 'Acme Team', 'Introduce this team, @Acme Team, to Grace'],
      ['Grace', 'Acme Team', 'Draft an intro with the project details'],
      ['Grace', 'Acme Team', 'Draft an intro with this project as the topic'],
      ['Grace', 'Acme Team', 'Write an intro with the company name in it'],
      ['Grace', 'Acme Team', 'Write an intro message with this team as the reason'],
      ['Grace', 'Acme Team', 'Draft an intro with the team name'],
      ['Grace', 'Acme Team', 'Draft an intro for the project'],
      ['Grace', 'Acme Team', 'Draft an intro with this team in mind'],
      ['Gitcoin', 'Kyle Weiss', 'Ask Gitcoin to make an intro to @Kyle Weiss'],
      ['Gitcoin', 'Kyle Weiss', 'Ask them to make an intro to @Kyle Weiss'],
      ['Gitcoin', 'Kyle Weiss', 'Write to the team to ask for an intro to @Kyle Weiss'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro with this person in cc'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro with the profile of @Kyle Weiss'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro with this person as a reference'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro for the person in charge, @Kyle Weiss sent me'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to the person in charge of grants, @Kyle Weiss sent me'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to the person who runs grants. I know @Kyle Weiss'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to the person @Kyle Weiss told me about'],
      ['Gitcoin', 'Kyle Weiss', 'I need an intro to the person leading partnerships; @Kyle Weiss suggested it'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to that person at Gitcoin, @Kyle Weiss knows them'],
      ['Gitcoin', 'Kyle Weiss', "I don't want to send an intro to @Kyle Weiss"],
      ['Gitcoin', 'Kyle Weiss', 'I do not want you to draft an intro to @Kyle Weiss'],
      ['Gitcoin', 'Kyle Weiss', 'No need to draft an intro to @Kyle Weiss, I know them'],
      ['Gitcoin', 'Kyle Weiss', 'Rather than draft an intro to @Kyle Weiss, write to Gitcoin'],
      ['Gitcoin', 'Kyle Weiss', 'Should I send an intro to @Kyle Weiss or to Gitcoin?'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to @Kyle Weiss or Gitcoin'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to @Kyle Weiss. No wait, to Gitcoin'],
      ['Gitcoin', 'Kyle Weiss', 'I asked you to draft an intro to @Kyle Weiss, now do Gitcoin'],
      ['Gitcoin', 'Kyle Weiss', 'Intro to @Kyle Weiss is done, now Gitcoin'],
      ['Gitcoin', 'Kyle Weiss', 'My plan was to send an intro to @Kyle Weiss. Now I prefer Gitcoin'],
      ['Grace', 'Kyle Weiss', 'mention that I would like an intro to @Kyle Weiss'],
      ['Grace', 'Kyle Weiss', 'add that I want an intro to @Kyle Weiss'],
      ['Grace', 'Kyle Weiss', 'I want an intro to @Kyle Weiss'],
      ['Grace', 'Kyle Weiss', 'To get an intro to @Kyle Weiss'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to @Kyle Weiss at Gitcoin'],
      // Round 24: a correction in the same message, or the chip only as the source.
      ['Grace', 'Acme Team', 'Draft an intro to this team. I work at @Acme Team'],
      ['Grace', 'Acme Team', 'Draft an intro to this company. I lead @Acme Team'],
      ['Grace', 'Acme Team', 'Draft an intro to this company. @Acme Team told me about it'],
      ['Grace', 'Acme Team', 'Draft an intro to this team; @Acme Team sent me'],
      ['Grace', 'Acme Team', 'Draft an intro to this org because @Acme Team works with them'],
      ['Grace', 'Acme Team', 'Draft an intro to this project. We at @Acme Team want feedback'],
      ['Grace', 'Acme Team', 'Draft an intro to this team about a pilot with @Acme Team'],
      ['Grace', 'Acme Team', 'Introduce me to this team. My team is @Acme Team'],
      ['Grace', 'Acme Team', 'Draft an intro to this team - I run @Acme Team'],
      ['Grace', 'Acme Team', 'Draft an intro to this company, I work at @Acme Team'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to this person. @Kyle Weiss sent me'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to this member. @Kyle Weiss told me about them'],
      ['Gitcoin', 'Kyle Weiss', 'Introduce me to this person because @Kyle Weiss knows them'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to this person about what @Kyle Weiss told me'],
      ['Grace', 'Acme Team', 'Draft an intro to this team. Wait, to Dana'],
      ['Grace', 'Acme Team', 'Draft an intro to this team. I mean the member'],
      ['Grace', 'Acme Team', 'Draft an intro to this team. Sorry, the person on the page'],
      ['Grace', 'Acme Team', 'Draft an intro to @Acme Team. Actually the member'],
      ['Grace', 'Acme Team', 'Draft an intro to this team; rather the profile owner'],
      ['Grace', 'Acme Team', 'Draft an intro to @Acme Team? Or the person?'],
      ['Grace', 'Acme Team', 'Draft an intro to this team. Oops, I meant the page'],
      ['Grace', 'Acme Team', 'Draft an intro to @Acme Team, then one for the member'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to @Kyle Weiss. Wait, to Dana'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to @Kyle Weiss. I mean the team'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to @Kyle Weiss? Or the team?'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to @Kyle Weiss, through the team'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to @Kyle Weiss. They can introduce me'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to @Kyle Weiss. Wait, the company'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to @Kyle Weiss. Wait, them'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to @Kyle Weiss; first ask the team'],
      ['Grace', 'Acme Team', 'Draft an intro to this team. I want the member instead'],
      ['Grace', 'Acme Team', 'Draft an intro to this team. I want the person, rather'],
      ['Grace', 'Acme Team', 'Draft an intro to @Acme Team. I would like the member too'],
      ['Grace', 'Acme Team', 'Draft an intro to this team please, or the person'],
      ['Grace', 'Acme Team', 'Draft an intro to @Acme Team. I want to write to the person first'],
      ['Grace', 'Acme Team', 'Draft an intro to this team. I want both'],
      ['Grace', 'Acme Team', 'Draft an intro to this team because the member told me about it'],
      ['Grace', 'Acme Team', 'Draft an intro to @Acme Team. The member told me about it'],
      ['Grace', 'Acme Team', 'Draft an intro to @Acme Team. I met the person at a summit'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to @Kyle Weiss. I want the team instead'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to @Kyle Weiss. I would like the team too'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to @Kyle Weiss. Sorry, the team'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to this member. I meant the company'],
      ['Gitcoin', 'Kyle Weiss', 'Draft an intro to @Kyle Weiss because the team told me to'],
      ['Grace', 'Acme Team', 'Draft an intro to this team. I want feedback. Wait, to Dana'],
      ['Grace', 'Acme Team', 'Draft an intro to this team. I want feedback; or write to Dana'],
      ['Grace', 'Acme Team', 'Draft an intro to this team because I want feedback\nWait, to Dana'],
      ['Grace', 'Acme Team', 'Draft an intro to this team. I want Dana instead'],
      ['Grace', 'Acme Team', 'Draft an intro to this team. I need the other one'],
      ['Grace', 'Acme Team', 'Draft an intro to this team. I want feedback for @Zeta'],
      ['Grace', 'Acme Team', 'Draft an intro to this team because I work at Acme Team'],
      ['Grace', 'Acme Team', 'Draft an intro to this team I want to meet'],
      ['Grace', 'Acme Team', 'Draft an intro to this team please, or to Dana'],
      ['Grace', 'Acme Team', 'Draft an intro to this team, thanks to that person'],
      ['Grace', 'Acme Team', 'Draft an intro to this team about the other member'],
      ['Grace', 'Acme Team', 'Draft an intro to @Acme Team. I have experience with IPFS'],
      ['Grace', 'Acme Team', 'Draft an intro to @Acme Team. I lead my team'],
      ['Grace', 'Acme Team', "Draft an intro to this team's founder"],
    ])('X2 strict: on the page of %s, the chip %s is not chosen by "%s"', (pageName, chipName, message) => {
      const page: IntroTurnTarget =
        pageName === 'Grace'
          ? { type: 'member', uid: 'm-grace', name: 'Grace Hopper' }
          : { type: 'team', uid: 't-gitcoin', name: 'Gitcoin' };
      const chip: IntroTurnTarget =
        chipName === 'Acme Team'
          ? { type: 'team', uid: 't-acme', name: chipName }
          : { type: 'member', uid: 'm-kyle', name: chipName };
      expect(introAsk(message, [chip], page)).toBe('unclear');
    });

    it.each([
      ['Kyle Weiss', 'Draft an intro to this person. @Kyle Weiss sent me'],
      ['Acme Team', 'Draft an intro to this team. I work at @Acme Team'],
      ['Acme Team', 'Draft an intro to this company. I lead @Acme Team'],
    ])('X2 strict: with no page, the chip %s is not chosen by "%s"', (name, message) => {
      const chip: IntroTurnTarget = { type: name === 'Acme Team' ? 'team' : 'member', uid: 'u-1', name };
      expect(introAsk(message, [chip], undefined)).toBe('unclear');
    });

    /** Retest 7, chat 15: the chip of an unclear ask is not kept on Home, or when the ask names another recipient. */
    it('B7: on Home, "Draft an intro to Dana. @Kyle Weiss knows her" keeps nothing, so the reason has no target', async () => {
      const h = h2();
      const home = { context: { page: 'home' } };
      const ask = await chat(h, {
        ...home,
        message: 'Draft an intro to Dana. @Kyle Weiss knows her',
        mentions: [KYLE],
      });
      expect(await targets(ask.options)).toEqual(['m-kyle']);
      expect(h.store.size).toBe(0);
      const reason = await chat(h, { ...home, message: 'I want feedback on our roadmap.' });
      expect(await targets(reason.options)).toEqual([]);
      expect(reason.prompt).not.toContain('m-kyle');
      // An unclear ask on Home with no other name keeps nothing either.
      await chat(h, { ...home, message: 'Draft an intro for @Kyle Weiss', mentions: [KYLE] });
      expect(h.store.size).toBe(0);
      // A chosen chip on Home is kept, but a later unclear chip on Home is not added to it.
      await chat(h, { ...home, message: 'Draft an intro to @Acme Team', mentions: [ACME] });
      await chat(h, { ...home, message: 'Draft an intro for @Kyle Weiss', mentions: [KYLE] });
      expect(await targets((await chat(h, { ...home, message: 'I want feedback on our roadmap.' })).options)).toEqual([
        't-acme',
      ]);
    });

    it('B7: on a team page, "Draft an intro to Dana. @Kyle Weiss knows her" does not keep Kyle', async () => {
      const h = h2();
      const ask = await chat(h, { ...TEAM_PAGE, message: 'Draft an intro to Dana. @Kyle Weiss knows her' });
      expect(await targets(ask.options)).toEqual(['m-kyle', 't-acme']);
      expect(h.store.size).toBe(0);
      const reason = await chat(h, R_TEAM);
      expect(await targets(reason.options)).toEqual(['t-acme']);
      expect(reason.prompt).not.toContain('m-kyle');
    });

    it('B7: with a kept team, the ask for Dana keeps the team and the page, not the mentioned chip', async () => {
      const h = h2();
      await chat(h, ASK);
      const dana = await chat(h, {
        ...PAGE,
        message: 'Draft an intro to Dana, @Kyle Weiss knows her',
        mentions: [KYLE],
      });
      expect(await targets(dana.options)).toEqual(['m-grace', 'm-kyle', 't-acme']);
      // This turn is as before: the chip is not clear.
      expect(dana.prompt).toContain('the member asked for an intro and added');
      const reason = await chat(h, REASON);
      expect(await targets(reason.options)).toEqual(['m-grace', 't-acme']);
      expect(reason.prompt).not.toContain('m-kyle');
      // The kept team was chosen by the strict rule, and the page is a target too.
      expect(reason.prompt).toContain('asked for an intro to this team');
      expect(reason.prompt).toContain('The page is also an intro target.');
    });

    it('B7: namesOtherRecipient reads only the recipient of a request', () => {
      const grace: IntroTurnTarget = { type: 'member', uid: 'm-grace', name: 'Grace Hopper' };
      const kyle: IntroTurnTarget = { type: 'member', uid: 'm-kyle', name: 'Kyle Weiss' };
      const acme: IntroTurnTarget = { type: 'team', uid: 't-acme', name: 'Acme Team' };
      expect(namesOtherRecipient('Draft an intro to Dana. @Kyle Weiss knows her', [kyle], undefined)).toBe(true);
      expect(namesOtherRecipient('Draft an intro to someone else, @Kyle Weiss knows them', [kyle], grace)).toBe(true);
      expect(namesOtherRecipient('Draft an intro to this team, @Kyle Weiss sent me', [kyle], grace)).toBe(true);
      expect(namesOtherRecipient('Draft an intro for @Kyle Weiss', [kyle], grace)).toBe(false);
      expect(namesOtherRecipient('Draft an intro to Grace, I know @Kyle Weiss', [kyle], grace)).toBe(false);
      expect(namesOtherRecipient("Draft an intro to this member's team", [acme], grace)).toBe(false);
      expect(namesOtherRecipient('Draft an intro to this company', [acme], grace)).toBe(false);
      expect(namesOtherRecipient('Draft an intro to @Kyle Weiss, as short as my intro to Dana', [kyle], grace)).toBe(
        false
      );
    });

    it('X2: a correction in the same message keeps both, and the reason turn too', async () => {
      const h = h2();
      const ask = { ...PAGE, message: 'Draft an intro to @Acme Team. Actually the member', mentions: [ACME] };
      const first = await chat(h, ask);
      expect(await targets(first.options)).toEqual(['m-grace', 't-acme']);
      expect(first.prompt).not.toContain(WRONG);
      const reason = await chat(h, REASON);
      expect(await targets(reason.options)).toEqual(['m-grace', 't-acme']);
      expect(reason.prompt).not.toContain(WRONG);
    });

    it('X2 strict: a name that shares words with the page, and two chips', () => {
      const member = (uid: string, name: string): IntroTurnTarget => ({ type: 'member', uid, name });
      const team = (uid: string, name: string): IntroTurnTarget => ({ type: 'team', uid, name });
      const kim = member('m-kim', 'Grace Kim');
      const grace = member('m-grace', 'Grace Hopper');
      expect(introAsk('Draft an intro to @Grace Kim', [kim], grace)).toBe(kim);
      expect(introAsk('Draft an intro to @Grace Kim. Grace sent me', [kim], grace)).toBe('unclear');
      const acme = team('t-1', 'Acme');
      const acmeTeam = team('t-2', 'Acme Team');
      expect(introAsk('Draft an intro to @Acme Team', [acme, acmeTeam], grace)).toBe(acmeTeam);
      expect(introAsk('Draft an intro to @Acme Team', [acmeTeam], acme)).toBe(acmeTeam);
      expect(introAsk('Draft an intro to @Acme, not the page', [acme], team('t-3', 'Acme Labs'))).toBe('unclear');
      expect(introAsk('Draft an intro to @Acme. Acme Labs sent me', [acme], team('t-3', 'Acme Labs'))).toBe('unclear');
      // Two chips of the type, the same name, or two recipients.
      expect(introAsk('Draft an intro to this team', [acme, acmeTeam], grace)).toBe('unclear');
      expect(introAsk('Draft an intro to @Acme', [acme, team('t-4', 'Acme')], grace)).toBe('unclear');
      expect(introAsk('Draft an intro to @Acme, @Grace Kim and me', [acme, kim], undefined)).toBe('unclear');
      expect(introAsk('Draft an intro to @Acme', [acme], undefined)).toBe(acme);
    });

    it('D1: with a waiting card, only a request with a recipient is an ask', async () => {
      const h = h2();
      const introDraft = { target: GRACE_REF, text: CARD };
      await chat(h, { ...MEMBER_PAGE, introDraft, message: 'make the intro mention @Acme Team' });
      expect(h.store.size).toBe(0);
      await chat(h, { ...MEMBER_PAGE, introDraft, message: 'Draft an intro for @Acme Team' });
      expect(pending(h)).toEqual({ ...KEPT_BOTH, unclear: true });
    });

    it('a card for one of the kept targets ends the request', async () => {
      const h = h2();
      await chat(h, { ...PAGE, message: 'Draft an intro', mentions: [ACME, KYLE] });
      expect(pending(h)).toMatchObject({ targets: [ACME, KYLE], unclear: true });
      await chat(h, { ...PAGE, message: 'make it shorter', introDraft: { target: KYLE, text: CARD } });
      expect(h.store.size).toBe(0);
    });

    it.each([
      'Draft an intro to this team',
      'Draft an intro to this team. I want feedback on our roadmap.',
      'Draft an intro to this team because we build the same thing',
      'Draft an intro to this team @Acme Team . I want feedback',
      'Draft an intro to this company',
      'Draft an intro to this team, about our roadmap',
      'Draft an intro to this team - I need help with v1.2 of our SDK!',
      "Draft an intro to this team please. We'd like feedback, docs and a pilot",
      'Draft an intro to this team\nI want feedback',
      'Draft an intro to @Acme Team ?',
      'Draft an intro to @Acme Team',
      'Draft an intro to the @Acme Team',
      'Draft an intro to acme team please',
      'Draft an intro request to @Acme Team. I want feedback.',
      'Hi, please write me a short intro to @Acme Team, I want feedback',
      'Can you draft an intro to this team?',
      'Help me write an intro to this team',
      'I want to request an intro to @Acme Team',
      "I'd like an intro to this team",
      'Make an intro to this team about our roadmap',
      'Introduce me to this team',
      'Can you introduce us to @Acme Team?',
    ])('member page, "%s": only the team chip', async (message) => {
      const h = h2();
      expect(await targets((await chat(h, { ...MEMBER_PAGE, message })).options)).toEqual(['t-acme']);
      expect(pending(h)).toEqual(KEPT);
    });

    it('"this team" on a team page is the page, and the intro page keeps its own target', async () => {
      const samePage = { context: { page: 'team', teamUid: 't-beta' }, mentions: [ACME] };
      const same = await chat(h2(), { ...samePage, message: 'Draft an intro to this team, I work at @Acme Team' });
      expect(await targets(same.options)).toEqual(['t-acme', 't-beta']);
      const named = await chat(h2(), { ...samePage, message: 'Draft an intro to @Acme Team' });
      expect(await targets(named.options)).toEqual(['t-acme']);
      const h = h2();
      const intro = await chat(h, {
        context: MEMBER_CONTEXT,
        mentions: [ACME],
        message: 'Draft an intro to @Acme Team',
      });
      expect(await targets(intro.options)).toEqual(['m-grace', 't-acme']);
      expect(h.store.size).toBe(0);
    });

    it('two chips: the one after "intro to" is the recipient, also without the hint of the other; two named chips stay', async () => {
      const body = { ...PAGE, mentions: [ACME, KYLE] };
      const one = await chat(h2(), { ...body, message: 'Draft an intro to @Acme Team. I want feedback' });
      expect(await targets(one.options)).toEqual(['t-acme']);
      expect(one.prompt).not.toContain('targetUid "m-kyle"');
      const known = await chat(h2(), { ...body, message: 'Draft an intro to @Acme Team, I know @Kyle Weiss' });
      expect(await targets(known.options)).toEqual(['m-grace', 'm-kyle', 't-acme']);
      const two = await chat(h2(), { ...body, message: 'Draft an intro to @Acme Team and @Kyle Weiss' });
      expect(await targets(two.options)).toEqual(['m-grace', 'm-kyle', 't-acme']);
    });
  });

  it.each(['add that to the draft', 'Add that.', 'put it in the intro please'])(
    'B2: "%s" right after the draft line keeps the card and quotes no rule',
    async (message) => {
      const introDraft = { target: ACME, text: CARD };
      const { turn } = await chat(withCache(), { message, introDraft }, { latestReply: INTRO_DRAFT_LINE });
      expect(turn.fixedAnswer).toBe(ADD_THAT_LINE);
      expect(turn.extraTools).not.toHaveProperty('draft_intro');
      // R2: true also when the draft never had the fact.
      expect(ADD_THAT_LINE).toBe('I did not change the draft. To add a new detail, write the detail in your message.');
    }
  );

  it('B2: after a normal answer, it goes to the model with the earlier-message rule', async () => {
    const body = { message: 'add that to the draft', introDraft: { target: ACME, text: CARD } };
    const { turn, prompt } = await chat(withCache(), body, { latestReply: 'Do you want me to add it?' });
    expect(turn).toEqual({});
    expect(prompt).toContain(
      'A fact from an earlier message of the member in this chat is in the words of the member.'
    );
    expect(prompt).toContain('When the member says "add that", keep that fact in the draft.');
    expect(isBareAddThat('add that answer to the draft')).toBe(false);
    expect(isBareAddThat('add that I mentored three teams')).toBe(false);
  });

  const CLAIM = `${CARD} So I have some hands-on experience in the grants space.`;
  it.each(['make it more convincing', 'I mentored three teams last year.'])(
    'B4: "%s" with a new claim is refused, and the card does not change',
    async (message) => {
      const { options } = await chat(withCache(), { message, introDraft: { target: ACME, text: CARD } });
      expect(await draft(options, ACME, CLAIM)).toBe(ADDED_CLAIM_TEXT);
      expect(options.extraResponseFields.drafts).toEqual([]);
      expect(await draft(options, ACME, `${CARD} It would mean a lot to us.`)).toContain('is ready');
    }
  );

  const CARD_TURN = { introDraft: { target: ACME, text: CARD } };
  const FACT = 'I have hands-on experience with IPFS.';
  const revise = (text: string) => ({ drafts: [draftArgs(ACME, `${CARD} ${text}`)] });

  it('B4: an own fact from an earlier message goes in with "add that", also told before the first draft', async () => {
    const h = withCache();
    await chat(h, { ...PAGE, message: `Hi. ${FACT} What is new?` });
    expect([...h.store.entries()]).toEqual([[ownClaimsKey('m-ada', 'thread-1'), [FACT]]]);
    const added = await chat(h, { ...CARD_TURN, message: 'add that to the draft' }, revise(FACT));
    expect(added.texts[0]).toContain('is ready for Acme Team');
    // Only this fact: not another claim, not a stronger one, not another topic.
    for (const text of [
      'I have hands-on experience in the grants space.',
      'I have ten years of hands-on experience with IPFS.',
      'I am an expert in IPFS.',
      'I have hands-on experience with IPFS and grants.',
    ]) {
      expect((await chat(h, { ...CARD_TURN, message: 'make it more convincing' }, revise(text))).texts).toEqual([
        ADDED_CLAIM_TEXT,
      ]);
    }
    // Another thread has no such fact.
    const other = { ...CARD_TURN, threadId: 'thread-2', message: 'add that to the draft' };
    expect((await chat(h, other, revise(FACT))).texts).toEqual([ADDED_CLAIM_TEXT]);
  });

  it('B4: a fact of the LabOS profile is allowed, and a claim that the profile does not have is refused', async () => {
    const bio = '<p>Grants expert with ten years of experience in fundraising.</p><p>Based in Lisbon.</p>';
    const profile = { name: 'get_my_profile', execute: jest.fn(async () => ({ uid: 'm-ada', bio, skills: ['Rust'] })) };
    const jobs = {
      name: 'list_my_experiences',
      execute: jest.fn(async () => ({
        experiences: [{ title: 'Seasoned Operator', company: 'Beta Labs', endDate: null }],
      })),
    };
    const h = withCache([profile, jobs]);
    const use = (text: string) => chat(h, { ...CARD_TURN, message: 'use my profile' }, revise(text));
    expect((await use('I have ten years of experience in fundraising.')).texts[0]).toContain('is ready');
    expect((await use('I was a seasoned operator at Beta Labs.')).texts[0]).toContain('is ready');
    expect((await use('I have twenty years of experience in fundraising.')).texts).toEqual([ADDED_CLAIM_TEXT]);
    expect((await use('I have experience in Lisbon.')).texts).toEqual([ADDED_CLAIM_TEXT]);
    // The check reads the profile of the session member, and only for a new claim.
    expect(profile.execute.mock.calls[0]).toEqual([expect.objectContaining({ memberUid: 'm-ada' }), {}]);
    profile.execute.mockClear();
    expect((await use('Thanks a lot.')).texts[0]).toContain('is ready');
    expect(profile.execute).not.toHaveBeenCalled();
    // A failed read gives no facts.
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    profile.execute.mockRejectedValueOnce(new Error('db down'));
    expect((await use('I have ten years of experience in fundraising.')).texts).toEqual([ADDED_CLAIM_TEXT]);
  });

  it.each([
    ['I have hands on experience with IPFS', true],
    ["I'm experienced with IPFS.", true],
    ['My background in grants is long.', true],
    ['10 years of experience in fundraising', true],
    ['I have experience with your SDK.', true],
    ['Do I have experience with IPFS?', false],
    ['I have no experience with IPFS.', false],
    ["I don't have experience with IPFS.", false],
    ['Remove that I have experience with IPFS.', false],
    ['I want to talk to a grants expert.', false],
    ['They have hands-on experience with IPFS.', false],
    ['I have a question for your experts.', false],
    ['Make me sound like I have experience.', false],
    ['I mentored three teams last year.', false],
  ])('B4: "%s" is an own claim: %s', (message, own) => {
    expect(ownClaims(message)).toEqual(own ? [message] : []);
  });

  it('B4: a message with no own claim writes nothing, and an agent text is never an own fact', async () => {
    const h = withCache();
    await chat(h, { message: 'What is new?' }, { latestReply: FACT });
    expect(h.cache.set).not.toHaveBeenCalled();
    const { texts } = await chat(h, { ...CARD_TURN, message: 'add that to the draft' }, revise(FACT));
    expect(texts).toEqual([ADDED_CLAIM_TEXT]);
  });

  it('B4: a claim in the card or in the message stays allowed, and a first draft does not change', () => {
    expect(addedClaims(CLAIM, CLAIM, 'make it more convincing')).toEqual([]);
    expect(addedClaims(CLAIM, CARD, 'mention my hands-on experience in grants')).toEqual([]);
    expect(addedClaims(CLAIM, undefined, 'make it more convincing')).toEqual([]);
    expect(addedClaims(CLAIM, CARD, 'make it more convincing')).toEqual(['hands-on', 'experience']);
  });
});

describe('LAB-3457 QA1: an intro ask with no target on the full page asks for an @mention, never a profile', () => {
  // The texts the panel had before LAB-3457 QA1. The panel keeps them word for word.
  const PANEL_LINE = 'When there is no target, ask the member to open "Ask the agent" from the member or team profile.';
  const PANEL_REFUSAL =
    'The draft was refused: the target is not the intro target of this turn. Make no draft. ' +
    'Ask the member to @mention the member or team in the message, ' +
    'or to open "Ask the agent" from the profile of the member or team.';
  const NAME_ONLY = 'Draft an intro to Grace Hopper. I want her feedback on our identity product roadmap.';
  afterEach(() => jest.restoreAllMocks());

  /** One C1 turn through the controller. The scripted model calls draft_intro with each args object, in order. */
  async function turn(body: Record<string, unknown>, ...calls: Array<Record<string, unknown>>) {
    // A member chip needs search access (S6), as in the other mention tests.
    const h = setup(undefined, [MEMBER_PERMISSIONS.SEARCH_READ]);
    await h.controller.chat({ ...VALID, message: NAME_ONLY, ...body }, h.req, h.res as any);
    const options = h.husky.createContextualToolsResponse.mock.calls.at(-1)[3];
    const texts: string[] = [];
    for (const args of calls) texts.push(await options.extraTools.draft_intro.execute(args));
    return {
      description: options.extraTools.draft_intro.description as string,
      texts,
      drafts: options.extraResponseFields.drafts as Array<Record<string, any>>,
    };
  }
  const grace = { type: 'member', targetUid: 'm-grace', text: TEXT };

  it('C1 surface: page, panel or absent; any other value is 400 before the stream', async () => {
    for (const surface of ['page', 'panel', undefined]) {
      expect(LabosAgentChatRequestSchema.safeParse({ ...VALID, surface }).success).toBe(true);
    }
    const h = setup();
    await expect(h.controller.chat({ ...VALID, surface: 'profile' }, h.req, h.res as any)).rejects.toMatchObject({
      status: 400,
    });
    expect(h.husky.createContextualToolsResponse).not.toHaveBeenCalled();
  });

  it('page, name alone: the tool says to type @ and pick the member, and never names a profile', async () => {
    const { description } = await turn({ surface: 'page' });
    expect(description).toContain(`When there is no target: ${PAGE_NO_TARGET_ASK}`);
    expect(description).toContain('type @ in the message and pick the member or team');
    expect(description).not.toContain('Ask the agent');
    expect(description).not.toMatch(/open[^.]*profile/i);
    expect(description).toContain('Do not send them to a profile page.');
  });

  it('page, name alone: a draft for a member who is not a target is refused with the @ line only', async () => {
    const { texts, drafts } = await turn({ surface: 'page' }, grace);
    expect(drafts).toEqual([]);
    expect(texts[0]).toBe(
      `The draft was refused: the target is not the intro target of this turn. Make no draft. ${PAGE_NO_TARGET_ASK}`
    );
    expect(texts[0]).not.toContain('Ask the agent');
  });

  it('page with an @mention chip: the draft is made at once, as before', async () => {
    const { texts, drafts } = await turn({ surface: 'page', mentions: [{ type: 'member', uid: 'm-grace' }] }, grace);
    expect(texts[0]).toContain('Nothing is sent');
    expect(drafts).toEqual([
      expect.objectContaining({ target: { type: 'member', uid: 'm-grace', name: 'Grace Hopper' } }),
    ]);
  });

  it.each([
    ['surface panel', { surface: 'panel' }],
    ['no surface (an older client)', {}],
    ['the panel on a profile page', { surface: 'panel', context: { page: 'member', memberUid: 'm-grace' } }],
  ])('%s: the texts are unchanged', async (_name, body) => {
    const { description, texts } = await turn(body, { ...grace, targetUid: 'm-other' });
    expect(description).toContain(`Make one draft for one target. ${PANEL_LINE}`);
    expect(description).not.toContain(PAGE_NO_TARGET_ASK);
    expect(texts[0]).toBe(PANEL_REFUSAL);
  });
});
