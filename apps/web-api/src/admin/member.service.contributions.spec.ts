// The `ai` / `@ai-sdk/*` packages ship untranspiled ESM that this jest config can't parse.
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
import { MemberService } from './member.service';

describe('MemberService.updateProjectContributions', () => {
  it('saves only the columns of an edited contribution', async () => {
    const update = jest.fn().mockResolvedValue({});
    const service: MemberService = Object.create(MemberService.prototype);
    const stored = { uid: 'c1', memberUid: 'm1', projectUid: 'p1', role: 'Dev' };

    await service.updateProjectContributions(
      { projectContributions: [{ ...stored, role: 'Lead', label: 'x' }] },
      { projectContributions: [stored] },
      'm1',
      { projectContribution: { update } } as any
    );

    expect(update.mock.calls).toEqual([[{ where: { uid: 'c1' }, data: { ...stored, role: 'Lead' } }]]);
  });
});
