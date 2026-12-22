import {
  memberSubtitle,
  overlap,
  rankCandidates,
  rankTeams,
  teamSubtitle,
  tieBreaker,
} from './profile-suggestions.logic';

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

describe('overlap', () => {
  it('is what both have out of everything either has', () => {
    expect(overlap(['a', 'b'], ['b', 'c'])).toBeCloseTo(1 / 3);
    expect(overlap(['a'], ['a'])).toBe(1);
    expect(overlap(['a'], ['b'])).toBe(0);
    expect(overlap([], [])).toBe(0);
  });

  it('counts a repeated uid once, on both sides', () => {
    expect(overlap(['a', 'a', 'b'], ['a', 'a', 'a'])).toBe(1 / 2);
  });
});

describe('rankTeams', () => {
  const team = (uid: string, areas: string[], tags: string[] = []) => ({
    uid,
    teamFocusAreas: areas.map((focusAreaUid) => ({ focusAreaUid })),
    industryTags: tags.map((tag) => ({ uid: tag })),
  });
  /** The order the hash alone gives. */
  const byHash = (subject: string, uids: string[]) =>
    [...uids].sort((a, b) => (tieBreaker(subject, a) < tieBreaker(subject, b) ? -1 : 1));
  const subjects = Array.from({ length: 20 }, (_, i) => `subject${i}`);

  it('puts a small team with a larger share above a big team that shares more areas', () => {
    const big = team('big', ['a', 'b', 'c', '1', '2', '3', '4', '5', '6']);
    const small = team('small', ['a', 'b']);
    for (const uid of subjects) {
      expect(rankTeams(uid, team(uid, ['a', 'b', 'c']), [big, small])).toEqual(['small', 'big']);
    }
  });

  it('puts any larger share of areas first, however large the share of tags is', () => {
    const areas = team('areas', ['a', 'b']);
    const tags = team('tags', ['a'], ['s', 't']);
    for (const uid of subjects) {
      expect(rankTeams(uid, team(uid, ['a', 'b'], ['s', 't']), [areas, tags])).toEqual(['areas', 'tags']);
    }
  });

  it('lets the share of tags decide when the share of areas is equal', () => {
    const wide = team('wide', ['a'], ['s', 't', '1', '2', '3', '4']);
    const close = team('close', ['a'], ['s']);
    for (const uid of subjects) {
      expect(rankTeams(uid, team(uid, ['a'], ['s', 't']), [wide, close])).toEqual(['close', 'wide']);
    }
  });

  it('counts no areas on both sides as 0, the same as no shared area', () => {
    const none = team('none', [], ['s']);
    const other = team('other', ['x'], ['s']);
    const closer = team('closer', ['x'], ['s', 't']);
    for (const uid of subjects) {
      const subject = team(uid, [], ['s', 't']);
      expect(rankTeams(uid, subject, [none, closer])).toEqual(['closer', 'none']);
      expect(rankTeams(uid, subject, [none, other])).toEqual(byHash(uid, ['none', 'other']));
    }
  });

  it('leaves equal shares such as 1/2 and 2/4 to the hash', () => {
    const half = team('half', ['a']);
    const twoOfFour = team('two-of-four', ['a', 'b', 'c', 'd']);
    const orders = subjects.map((uid) => {
      const order = rankTeams(uid, team(uid, ['a', 'b']), [half, twoOfFour]);
      expect(order).toEqual(byHash(uid, ['half', 'two-of-four']));
      return order[0];
    });
    expect(new Set(orders).size).toBe(2);
  });

  it('gives exactly the same share for every equal fraction', () => {
    const uids = (from: number, count: number) => Array.from({ length: count }, (_, i) => `${from + i}`);
    for (let all = 1; all <= 12; all++) {
      for (let shared = 1; shared <= all; shared++) {
        const base = overlap(uids(0, shared), uids(0, all));
        for (let times = 2; times <= 7; times++) {
          expect(overlap(uids(0, shared * times), uids(0, all * times))).toBe(base);
        }
      }
    }
  });
});

describe('memberSubtitle', () => {
  const role = (over = {}) => ({
    id: 1,
    mainTeam: false,
    role: 'CTO',
    team: { name: 'Acme', accessLevel: 'L1' },
    ...over,
  });

  it('takes the main team, else the oldest role', () => {
    const older = role({ id: 2, role: 'Advisor', team: { name: 'Old', accessLevel: 'L2' } });
    const newer = role({ id: 3 });
    expect(memberSubtitle([newer, older])).toBe('Advisor · Old');
    expect(memberSubtitle([older, { ...newer, mainTeam: true }])).toBe('CTO · Acme');
  });

  it('does not name an L0 team: takes the next one, else only the role', () => {
    const hidden = role({ mainTeam: true, role: 'CEO', team: { name: 'Quiet', accessLevel: 'L0' } });
    const older = role({ id: 2, role: 'Advisor', team: { name: 'Old', accessLevel: null } });
    const newer = role({ id: 3, team: { name: 'Acme', accessLevel: 'L1' } });
    expect(memberSubtitle([hidden, newer, older])).toBe('Advisor · Old');
    expect(memberSubtitle([hidden])).toBe('CEO');
    expect(memberSubtitle([role({ team: { name: 'Quiet 2', accessLevel: 'L0' } }), hidden])).toBe('CEO');
    expect(memberSubtitle([{ ...hidden, role: null }])).toBe('');
  });

  it('shows only the part that exists', () => {
    expect(memberSubtitle([role({ role: null })])).toBe('Acme');
    expect(memberSubtitle([role({ role: '  ' })])).toBe('Acme');
    expect(memberSubtitle([role({ team: { name: '', accessLevel: 'L1' } })])).toBe('CTO');
    expect(memberSubtitle([])).toBe('');
  });
});

describe('teamSubtitle', () => {
  it('is plain trimmed text', () => {
    expect(teamSubtitle(' <p>Open&nbsp;data</p> ')).toBe('Open data');
    expect(teamSubtitle(null)).toBe('');
  });
});
