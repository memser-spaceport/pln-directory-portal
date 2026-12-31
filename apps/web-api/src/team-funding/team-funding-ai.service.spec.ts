jest.mock('ai', () => ({ generateObject: jest.fn() }));
jest.mock('../shared/ai-provider.service', () => ({ AiProviderService: class {} }));

import { generateObject } from 'ai';
import { TeamFundingAiService } from './team-funding-ai.service';

describe('TeamFundingAiService', () => {
  it('returns no facts when there are no pages', async () => {
    const service = new TeamFundingAiService({ getResponsesModel: jest.fn() } as any);
    await expect(service.extract({ teamName: 'Acme', isFund: false, pages: [] })).resolves.toEqual({
      rounds: [],
      investments: [],
    });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it('extracts with Claude Sonnet 5.6 on Anthropic', async () => {
    const getResponsesModel = jest.fn(() => ({ modelId: 'claude-sonnet-5-6' }));
    (generateObject as jest.Mock).mockResolvedValue({ object: { rounds: [], investments: [] } });
    const service = new TeamFundingAiService({ getResponsesModel } as any);
    await service.extract({
      teamName: 'Acme',
      isFund: false,
      pages: [{ url: 'https://example.com', sourceName: 'Example', text: 'Acme raised a seed round', html: '' }],
    });
    expect(getResponsesModel).toHaveBeenCalledWith(undefined, {
      providerOverride: 'anthropic',
      modelOverride: 'claude-sonnet-5-6',
      useSearchGrounding: false,
    });
  });
});
