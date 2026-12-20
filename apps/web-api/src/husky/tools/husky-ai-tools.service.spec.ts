// `ai` pulls in untranspiled ESM this jest config can't parse; only its types are used here.
jest.mock('ai', () => ({}));
// demo-day.tool transitively imports DemoDaysService -> AnalyticsService -> posthog-node,
// which ships an untranspiled ESM axios build this jest config can't parse. This spec only
// needs a constructible stand-in for DI wiring, never the real class.
jest.mock('./demo-day.tool', () => ({ DemoDayTool: jest.fn() }));
jest.mock('../../analytics/service/analytics.service', () => ({ AnalyticsService: jest.fn() }));
// irl-events.tool imports PLEventGuestsService -> MembersService -> axios, same ESM problem.
jest.mock('./irl-events.tool', () => ({ IrlEventsTool: jest.fn() }));
jest.mock('../../shared/ai-provider.service', () => ({ AiProviderService: jest.fn() }));

import { CoreTool } from 'ai';
import { HuskyAiToolsService } from './husky-ai-tools.serivice';

function fakeTool(execute?: (args: any) => Promise<string>) {
  return { getTool: jest.fn().mockReturnValue({ description: 'fake', parameters: {}, execute }) };
}

function run(tool: CoreTool, args: Record<string, unknown>, options: any) {
  if (!tool.execute) {
    throw new Error('tool has no execute');
  }
  return tool.execute(args, options);
}

describe('HuskyAiToolsService.getTools', () => {
  const logger = { error: jest.fn(), info: jest.fn() };
  const options = { toolCallId: 'call-1', messages: [] };

  const irlEvents = fakeTool(async () => 'events');
  const members = fakeTool(async () => 'members');
  const teams = fakeTool(async () => {
    throw new Error('column does not exist');
  });
  const projects = fakeTool(async () => 'projects');
  const focusAreas = fakeTool(async () => 'focus areas');
  const asks = fakeTool(async () => 'asks');
  const forum = fakeTool(undefined);
  const investors = fakeTool(async () => 'investors');
  const jobOpenings = fakeTool(async () => 'job openings');
  const news = fakeTool(async () => 'news');
  const demoDay = fakeTool(async () => 'demo day teams');
  const investorDb = fakeTool(async () => 'investor db');
  const warmIntros = fakeTool(async () => 'warm intros');
  const webSearch = fakeTool(async () => 'web results');

  const service = new HuskyAiToolsService(
    logger as any,
    irlEvents as any,
    members as any,
    teams as any,
    projects as any,
    focusAreas as any,
    asks as any,
    forum as any,
    investors as any,
    jobOpenings as any,
    news as any,
    demoDay as any,
    investorDb as any,
    warmIntros as any,
    webSearch as any
  );

  beforeEach(() => jest.clearAllMocks());

  it('exposes the directory tools plus searchWeb, and passes the auth context where it matters', () => {
    const auth = { isLoggedIn: true, memberUid: 'member-1' };
    const tools = service.getTools(auth);
    expect(Object.keys(tools).sort()).toEqual(
      [
        'getAsks',
        'getFocusAreas',
        'getForumPosts',
        'getIrlEvents',
        'getInvestorProfiles',
        'getInvestorDb',
        'getWarmIntros',
        'getJobOpenings',
        'getMembers',
        'getProjects',
        'getTeams',
        'getTeamNews',
        'getDemoDayTeams',
        'searchWeb',
      ].sort()
    );
    expect(irlEvents.getTool).toHaveBeenCalledWith(auth);
    expect(members.getTool).toHaveBeenCalledWith(auth);
    expect(teams.getTool).toHaveBeenCalledWith(true);
    expect(forum.getTool).toHaveBeenCalledWith(true);
    expect(investors.getTool).toHaveBeenCalledWith(auth);
    expect(investorDb.getTool).toHaveBeenCalledWith(auth);
    expect(warmIntros.getTool).toHaveBeenCalledWith(auth);
    expect(news.getTool).toHaveBeenCalledWith(auth);
    expect(demoDay.getTool).toHaveBeenCalledWith();
    expect(jobOpenings.getTool).toHaveBeenCalledWith();
    // The web search never sees the signed-in member.
    expect(webSearch.getTool).toHaveBeenCalledWith();
  });

  it('turns a throwing tool into a tool result instead of an exception', async () => {
    const tools = service.getTools({ isLoggedIn: false });

    await expect(run(tools.getTeams, { search: 'Example' }, options)).resolves.toMatch(
      /getTeams tool is currently unavailable/
    );
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('getTeams'));
    await expect(run(tools.getMembers, {}, options)).resolves.toBe('members');
  });

  it('leaves tools without an execute function untouched', () => {
    const tools = service.getTools({ isLoggedIn: false });
    expect(tools.getForumPosts.execute).toBeUndefined();
  });
});
