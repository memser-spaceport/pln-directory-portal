jest.mock('ai', () => ({ generateText: jest.fn() }));

import { generateText } from 'ai';
import { TeamActivityAiService, parseActivityAnswer } from './team-activity-ai.service';

const mockGenerate = generateText as jest.Mock;

const answer = (body: Record<string, unknown>) => JSON.stringify(body);

function setup(scrapingDogConfigured = true) {
  const aiProvider = {
    getModelName: jest.fn().mockReturnValue('gpt-4o'),
    getWebSearchTool: jest.fn().mockReturnValue({}),
    getResponsesModel: jest.fn().mockReturnValue('model'),
  };
  const scrapingDog = {
    isConfigured: jest.fn().mockReturnValue(scrapingDogConfigured),
    fetchCompanyProfile: jest.fn().mockResolvedValue({ kind: 'not-found' }),
  };
  const service = new TeamActivityAiService(aiProvider as any, scrapingDog as any);
  return { service, aiProvider, scrapingDog };
}

const team = (probe: any = { outcome: 'OK', httpStatus: 200, finalUrl: 'https://acme.io/', matchedPhrase: null }) => ({
  name: 'Acme',
  website: 'https://acme.io',
  linkedinHandler: 'acme',
  twitterHandler: null,
  shortDescription: 'Builds things',
  websiteProbe: probe,
});

describe('parseActivityAnswer', () => {
  it('parses a valid answer and clamps the score', () => {
    const parsed = parseActivityAnswer(
      answer({
        probabilityInactive: 140,
        summary: 'Shut down in 2025.',
        evidence: [
          {
            kind: 'OFFICIAL_ANNOUNCEMENT',
            strength: 'STRONG',
            url: 'https://acme.io/blog/bye',
            date: '2025-06-01',
            quote: 'We are shutting down',
          },
        ],
      })
    );
    expect(parsed).toEqual({
      score: 100,
      summary: 'Shut down in 2025.',
      evidence: [
        {
          kind: 'OFFICIAL_ANNOUNCEMENT',
          strength: 'STRONG',
          url: 'https://acme.io/blog/bye',
          date: '2025-06-01',
          quote: 'We are shutting down',
        },
      ],
    });
  });

  it('downgrades strong evidence without a URL', () => {
    const parsed = parseActivityAnswer(
      answer({ probabilityInactive: 97, evidence: [{ kind: 'OFFICIAL_ANNOUNCEMENT', strength: 'STRONG', url: null }] })
    );
    expect(parsed?.evidence[0].strength).toBe('WEAK');
  });

  it('downgrades a strong acquisition where the product keeps running', () => {
    const parsed = parseActivityAnswer(
      answer({
        probabilityInactive: 80,
        evidence: [
          { kind: 'ACQUISITION_OPERATING', strength: 'STRONG', url: 'https://news.example.com/acme-acquired' },
        ],
      })
    );
    expect(parsed?.evidence[0].strength).toBe('WEAK');
  });

  it('downgrades a non-http URL and maps unknown kinds to OTHER', () => {
    const parsed = parseActivityAnswer(
      answer({
        probabilityInactive: 50,
        evidence: [
          { kind: 'OFFICIAL_ANNOUNCEMENT', strength: 'STRONG', url: 'javascript:alert(1)' },
          { kind: 'RUMOUR', strength: 'WEAK', url: null, date: 'last year' },
        ],
      })
    );
    expect(parsed?.evidence[0].strength).toBe('WEAK');
    expect(parsed?.evidence[1]).toMatchObject({ kind: 'OTHER', date: null });
  });

  it('keeps a stated source date, drops a future one, and dates check-observed items without a URL today', () => {
    const parsed = parseActivityAnswer(
      answer({
        probabilityInactive: 60,
        evidence: [
          { kind: 'NEWS_REPORT', strength: 'WEAK', url: 'https://news.example.com/a', date: '2025-03-04' },
          { kind: 'NEWS_REPORT', strength: 'WEAK', url: 'https://news.example.com/b', date: '2027-01-01' },
          { kind: 'WEBSITE_DOWN', strength: 'WEAK', url: null, date: '2025-01-30' },
          { kind: 'PARKED_DOMAIN', strength: 'WEAK', url: null, date: null },
          { kind: 'WEBSITE_DOWN', strength: 'WEAK', url: 'https://status.example.com/acme', date: '2026-11-02' },
        ],
      }),
      '2026-12-09'
    );
    expect(parsed?.evidence.map((item) => item.date)).toEqual([
      '2025-03-04',
      null,
      '2026-12-09',
      '2026-12-09',
      '2026-11-02',
    ]);
  });

  it('parses a fenced answer and surrounding prose', () => {
    expect(parseActivityAnswer('```json\n{"probabilityInactive": 12, "evidence": []}\n```')?.score).toBe(12);
    expect(parseActivityAnswer('Here you go: {"probabilityInactive": 40} done')?.score).toBe(40);
  });

  it('returns null for an unusable answer', () => {
    expect(parseActivityAnswer('')).toBeNull();
    expect(parseActivityAnswer('no json here')).toBeNull();
    expect(parseActivityAnswer('{"summary": "x"}')).toBeNull();
    expect(parseActivityAnswer('{broken')).toBeNull();
  });
});

describe('TeamActivityAiService', () => {
  beforeEach(() => mockGenerate.mockReset());

  it('returns the normalized score with usage and model', async () => {
    const { service } = setup();
    mockGenerate.mockResolvedValue({
      text: answer({ probabilityInactive: 20, summary: 'Active', evidence: [] }),
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
    });

    const result = await service.score(team());

    expect(result).toMatchObject({ score: 20, summary: 'Active', evidence: [], model: 'gpt-4o' });
    expect(result?.usage).toMatchObject({ inputTokens: 100, outputTokens: 20, aiModel: 'gpt-4o' });
    expect(mockGenerate.mock.calls[0][0].prompt).toContain('Our website check today: OK (HTTP 200)');
    expect(mockGenerate.mock.calls[0][0].prompt).toMatch(/^Today: \d{4}-\d{2}-\d{2}$/m);
  });

  it('returns null when the provider throws', async () => {
    const { service } = setup();
    mockGenerate.mockRejectedValue(new Error('rate limited'));
    expect(await service.score(team())).toBeNull();
  });

  it('returns null for an unparseable answer', async () => {
    const { service } = setup();
    mockGenerate.mockResolvedValue({ text: 'I cannot help', usage: undefined });
    expect(await service.score(team())).toBeNull();
  });

  it('does not call ScrapingDog when the website looks fine', async () => {
    const { service, scrapingDog } = setup();
    mockGenerate.mockResolvedValue({ text: answer({ probabilityInactive: 10 }) });
    await service.score(team());
    expect(scrapingDog.fetchCompanyProfile).not.toHaveBeenCalled();
  });

  it('adds LinkedIn context once for a suspicious website', async () => {
    const { service, scrapingDog } = setup();
    scrapingDog.fetchCompanyProfile.mockResolvedValue({
      kind: 'ok',
      profile: {
        tagline: 'Acme (acquired by BigCo)',
        about: 'We joined BigCo.',
        companySize: '2-10 employees',
        employeeCount: null,
      },
    });
    mockGenerate.mockResolvedValue({ text: answer({ probabilityInactive: 70 }) });

    await service.score(
      team({ outcome: 'PARKED', httpStatus: 200, finalUrl: 'https://acme.io/', matchedPhrase: 'buy this domain' })
    );

    expect(scrapingDog.fetchCompanyProfile).toHaveBeenCalledTimes(1);
    expect(scrapingDog.fetchCompanyProfile).toHaveBeenCalledWith('acme');
    expect(mockGenerate.mock.calls[0][0].prompt).toContain('Tagline: Acme (acquired by BigCo)');
  });

  it('skips ScrapingDog silently when it is not configured', async () => {
    const { service, scrapingDog } = setup(false);
    mockGenerate.mockResolvedValue({ text: answer({ probabilityInactive: 70 }) });
    await service.score(team({ outcome: 'HTTP_GONE', httpStatus: 404, finalUrl: null, matchedPhrase: null }));
    expect(scrapingDog.fetchCompanyProfile).not.toHaveBeenCalled();
  });

  it('tells the model when the LinkedIn page is gone', async () => {
    const { service } = setup();
    mockGenerate.mockResolvedValue({ text: answer({ probabilityInactive: 70 }) });
    await service.score(team({ outcome: 'DNS_FAILURE', httpStatus: null, finalUrl: null, matchedPhrase: null }));
    expect(mockGenerate.mock.calls[0][0].prompt).toContain('LinkedIn company page was not found');
  });
});
