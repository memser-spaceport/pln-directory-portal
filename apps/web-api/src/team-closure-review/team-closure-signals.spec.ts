import {
  AffinityClosureSource,
  DEFAULT_TEAM_CLOSURE_KEYWORDS,
  closureKeywords,
  detectClosureSignals,
  matchKeyword,
} from './team-closure-signals';

const company = (overrides: Partial<AffinityClosureSource> = {}): AffinityClosureSource => ({
  uid: 'ac-1',
  affinityOrgId: '123',
  name: 'Acme',
  dealStatus: 'Portfolio',
  tags: ['web3'],
  exitDate: null,
  lastContactAt: new Date('2025-01-01T00:00:00Z'),
  kpiListStatus: null,
  pulledAt: new Date('2026-12-01T00:00:00Z'),
  ...overrides,
});

const keywords = closureKeywords({});

describe('team closure signals', () => {
  it('flags a closure keyword in the deal status', () => {
    const match = detectClosureSignals(company({ dealStatus: 'Dead - Shut down' }), keywords);
    expect(match?.signals).toEqual([
      { type: 'keyword', field: 'dealStatus', value: 'Dead - Shut down', keyword: 'dead' },
    ]);
    expect(match?.evidence).toMatchObject({
      dealStatus: 'Dead - Shut down',
      tags: ['web3'],
      lastContactAt: '2025-01-01T00:00:00.000Z',
      pulledAt: '2026-12-01T00:00:00.000Z',
    });
  });

  it('flags Affinity\'s "Portfolio - Inactive" deal status', () => {
    const match = detectClosureSignals(company({ dealStatus: 'Portfolio - Inactive' }), keywords);
    expect(match?.signals).toEqual([
      { type: 'keyword', field: 'dealStatus', value: 'Portfolio - Inactive', keyword: 'inactive' },
    ]);
  });

  it('does not flag other portfolio deal statuses', () => {
    for (const dealStatus of ['Portfolio', 'Portfolio - Raising', 'Portfolio - Acq.', 'Accelerator Team']) {
      expect(detectClosureSignals(company({ dealStatus }), keywords)).toBeNull();
    }
  });

  it('flags a closure keyword in the tags', () => {
    const match = detectClosureSignals(company({ tags: ['web3', 'Defunct'] }), keywords);
    expect(match?.signals).toEqual([{ type: 'keyword', field: 'tags', value: 'Defunct', keyword: 'defunct' }]);
  });

  it('does not flag an exit date alone, e.g. an acquired company', () => {
    const exitDate = new Date('2024-05-01T00:00:00Z');
    expect(detectClosureSignals(company({ dealStatus: 'Portfolio - Acq.', exitDate }), keywords)).toBeNull();
  });

  it('keeps the exit date as evidence when a keyword flags the team', () => {
    const match = detectClosureSignals(
      company({ dealStatus: 'Portfolio - Inactive', exitDate: new Date('2024-05-01T00:00:00Z') }),
      keywords
    );
    expect(match?.signals).toHaveLength(1);
    expect(match?.evidence.exitDate).toBe('2024-05-01T00:00:00.000Z');
  });

  it('returns null when nothing matches', () => {
    expect(detectClosureSignals(company(), keywords)).toBeNull();
  });

  it('does not match a keyword inside another word', () => {
    expect(matchKeyword('Undead Labs', keywords)).toBeNull();
    expect(matchKeyword('Enclosed', keywords)).toBeNull();
    expect(matchKeyword('Company shut-down', keywords)).toBe('shut down');
  });

  it('uses TEAM_CLOSURE_KEYWORDS when set', () => {
    expect(closureKeywords({ TEAM_CLOSURE_KEYWORDS: ' Inactive ,Bankrupt,' })).toEqual(['inactive', 'bankrupt']);
    expect(closureKeywords({ TEAM_CLOSURE_KEYWORDS: '  ' })).toEqual(DEFAULT_TEAM_CLOSURE_KEYWORDS);
  });

  it('keeps the hash stable across tag order, case and pulledAt', () => {
    const a = detectClosureSignals(company({ tags: ['Closed', 'Defunct'] }), keywords);
    const b = detectClosureSignals(
      company({ tags: ['defunct', 'closed'], pulledAt: new Date('2027-01-01T00:00:00Z') }),
      keywords
    );
    expect(a?.evidenceHash).toBe(b?.evidenceHash);
  });

  it('changes the hash when the matched evidence changes', () => {
    const a = detectClosureSignals(company({ dealStatus: 'Dead' }), keywords);
    const b = detectClosureSignals(company({ dealStatus: 'Dissolved' }), keywords);
    expect(a?.evidenceHash).not.toBe(b?.evidenceHash);
  });
});
