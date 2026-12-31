import {
  acceptExtractedRound,
  isNoisyFundingNews,
  isPublicHttpUrl,
  keepFundingNewsCandidate,
} from './team-funding-verification';

describe('team funding verification', () => {
  it('rejects a fact without a public source URL', () => {
    expect(isPublicHttpUrl('')).toBe(false);
    expect(isPublicHttpUrl('ftp://example.com/round')).toBe(false);
    expect(
      acceptExtractedRound(
        {
          status: 'CLOSED',
          stage: 'Seed',
          announcedAt: '2026-11-01',
          amountUsd: 1000000,
          sourceUrl: 'not-a-url',
          sourceName: 'Unknown',
          investorNames: [],
        },
        'Acme',
        'Acme raised a seed round'
      )
    ).toBe(false);
  });

  it('rejects noisy FUNDING news such as newsletters, grants, and product notes', () => {
    expect(
      isNoisyFundingNews({
        title: 'Weekly newsletter: funding news',
        summary: 'This week in grants',
        sourceUrl: 'https://example.com/newsletter',
      })
    ).toBe(true);
    expect(
      keepFundingNewsCandidate({
        uid: 'n1',
        eventType: 'FUNDING',
        title: 'Acme receives a research grant',
        summary: 'The grant supports the lab',
        sourceUrl: 'https://example.com/grant',
      })
    ).toBe(false);
    expect(
      keepFundingNewsCandidate({
        uid: 'n2',
        eventType: 'FUNDING',
        title: 'Product launch notes',
        summary: 'The product is now available',
        sourceUrl: 'https://example.com/product',
      })
    ).toBe(false);
  });

  it('keeps a FUNDING news item that describes a real raise', () => {
    expect(
      keepFundingNewsCandidate({
        uid: 'n3',
        eventType: 'FUNDING',
        title: 'Acme raised a Series A',
        summary: 'The round closed this month',
        sourceUrl: 'https://example.com/acme-series-a',
      })
    ).toBe(true);
  });

  it('rejects a closed round with no date', () => {
    expect(
      acceptExtractedRound(
        {
          status: 'CLOSED',
          stage: 'Seed',
          announcedAt: null,
          amountUsd: null,
          sourceUrl: 'https://example.com/acme',
          sourceName: 'Example',
          investorNames: [],
        },
        'Acme',
        'Acme closed a seed round'
      )
    ).toBe(false);
  });
});
