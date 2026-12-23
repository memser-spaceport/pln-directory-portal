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
import { MemberExperiencesService } from './member-experiences.service';

describe('MemberExperiencesService.update', () => {
  it('saves only the columns of an edited experience', async () => {
    const update = jest.fn().mockResolvedValue({ uid: 'e1', memberUid: 'm1' });
    const service: any = Object.create(MemberExperiencesService.prototype);
    Object.assign(service, {
      cacheService: { reset: jest.fn() },
      eventEmitter: { emit: jest.fn() },
      prisma: { $transaction: (run: any) => run({ memberExperience: { update } }) },
    });
    const sent = { title: 'Engineer', company: 'Acme', endDate: null, isCurrent: true };

    await service.update('e1', { ...sent, label: 'x' }, 'member@example.com');

    expect(update).toHaveBeenCalledWith({
      where: { uid: 'e1' },
      data: { ...sent, userUpdatedAt: expect.any(Date), isModifiedByUser: true },
    });
  });
});
