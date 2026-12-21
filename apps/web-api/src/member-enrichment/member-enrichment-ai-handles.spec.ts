jest.mock('ai', () => ({ generateText: jest.fn() }));
jest.mock('../shared/ai-provider.service', () => ({ AiProviderService: class {} }));

import { MemberEnrichmentAiService } from './member-enrichment-ai.service';

describe('MemberEnrichmentAiService.parseResponse handle shape', () => {
  const svc: any = Object.create(MemberEnrichmentAiService.prototype);
  const high = { confidence: { githubHandler: 'high', linkedinHandler: 'high' } };

  it('keeps a bare handle', () => {
    const text = JSON.stringify({ githubHandler: 'jane-smith', ...high });
    expect(svc.parseResponse(text, ['githubHandler'])).toEqual({ githubHandler: 'jane-smith' });
  });

  it('drops handles carrying markup, spaces or extra text', () => {
    const text = JSON.stringify({
      githubHandler: 'jane smith <b>click</b>',
      linkedinHandler: 'jane"onmouseover="x',
      ...high,
    });
    expect(svc.parseResponse(text, ['githubHandler', 'linkedinHandler'])).toEqual({});
  });
});
