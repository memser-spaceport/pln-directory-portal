import { memberSubtitle, rankCandidates, teamSubtitle, tieBreaker } from './profile-suggestions.logic';

describe('rankCandidates', () => {
  const tied = ['a', 'b', 'c', 'd', 'e', 'f'].map((uid) => ({ uid, scores: [5] }));

  it('puts the higher score first, comparing the scores in order', () => {
    const candidates = [
      { uid: 'low', scores: [1, 9] },
      { uid: 'high', scores: [2, 0] },
      { uid: 'mid', scores: [1, 10] },
    ];
    expect(rankCandidates('me', candidates)).toEqual(['high', 'mid', 'low']);
  });

  it('orders ties by the hash of both uids, whatever order they come in', () => {
    const mine = rankCandidates('me', tied);
    expect(rankCandidates('me', [...tied].reverse())).toEqual(mine);
    // Fixed values: the order must not change between processes or releases.
    expect(mine).toEqual(['c', 'd', 'e', 'a', 'f', 'b']);
    expect(rankCandidates('you', tied)).toEqual(['d', 'b', 'c', 'a', 'e', 'f']);
  });

  it('uses both uids in the hash, with a separator', () => {
    expect(tieBreaker('ab', 'c')).not.toBe(tieBreaker('a', 'bc'));
  });

  it('keeps 10', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ uid: `u${i}`, scores: [5] }));
    expect(rankCandidates('me', many)).toHaveLength(10);
  });
});

describe('memberSubtitle', () => {
  const role = (over = {}) => ({ id: 1, mainTeam: false, role: 'CTO', team: { name: 'Acme' }, ...over });

  it('takes the main team, else the oldest role', () => {
    const older = role({ id: 2, role: 'Advisor', team: { name: 'Old' } });
    const newer = role({ id: 3 });
    expect(memberSubtitle([newer, older])).toBe('Advisor · Old');
    expect(memberSubtitle([older, { ...newer, mainTeam: true }])).toBe('CTO · Acme');
  });

  it('shows only the part that exists', () => {
    expect(memberSubtitle([role({ role: null })])).toBe('Acme');
    expect(memberSubtitle([role({ role: '  ' })])).toBe('Acme');
    expect(memberSubtitle([role({ team: { name: '' } })])).toBe('CTO');
    expect(memberSubtitle([])).toBe('');
  });
});

describe('teamSubtitle', () => {
  it('is plain trimmed text', () => {
    expect(teamSubtitle(' <p>Open&nbsp;data</p> ')).toBe('Open data');
    expect(teamSubtitle(null)).toBe('');
  });
});
