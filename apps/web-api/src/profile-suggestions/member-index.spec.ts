import * as engine from '../recommendations/recommendations.engine';
import { MemberIndex, ScoringMember, ScoringTeam } from './member-index';
import { rankCandidates } from './profile-suggestions.logic';

/**
 * The rule the index must follow: the engine of the recommendation emails, with nothing private and with points only for
 * a focus area, an industry tag and a role. When this spec fails after a change in the engine, decide whether the public
 * suggestions should change too, and then change `MemberIndex`.
 */
function rankWithEngine(subject: ScoringMember, candidates: ScoringMember[]): string[] {
  const scored = new engine.RecommendationsEngine().getRecommendations(toEngine(subject), candidates.map(toEngine), {
    includeFocusAreas: true,
    includeIndustryTags: true,
    includeFundingStages: false,
    includeTechnologies: false,
    includeKeywords: false,
    includeSameEvent: false,
    minScore: 5,
  });
  return rankCandidates(
    subject.uid,
    scored.map(({ member, score }) => ({ uid: member.uid, scores: [score] }))
  );
}

function toEngine({ uid, roles }: ScoringMember): engine.MemberWithRelations {
  return {
    uid,
    teamMemberRoles: roles.map(({ role, roleTags, team }) => ({
      role,
      roleTags,
      teamUid: team.uid,
      team: { ...team, technologies: [], asks: [] },
    })),
    interactions: [],
    targetInteractions: [],
    eventGuests: [],
    experiences: [],
  } as unknown as engine.MemberWithRelations;
}

/** The same numbers on every run. */
function randomFrom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  const pick = <T>(list: T[]): T => list[Math.floor(next() * list.length)];
  const some = <T>(list: T[], max: number): T[] =>
    Array.from({ length: Math.floor(next() * (max + 1)) }, () => pick(list));
  return { pick, some };
}

/** Spellings the engine reads as equal, some it does not, and blank ones, which it matches too. */
const AREAS = [
  'AI & Robotics',
  'ai and robotics',
  'AI, Robotics',
  'Storage',
  ' storage ',
  'Neuro|tech',
  'Neuro-Tech',
  '',
];
const TAGS = ['Dev and and Tools', 'dev and tools', 'Dev Tools', 'DeFi', 'defi', 'Media', 'Games', 'Health', ' '];
const ROLES = ['CTO', 'cto ', 'Co-Founder & CEO', 'co founder ceo', 'Engineer', 'Advisor', '', ' ', null];
const ROLE_TAGS = ['CTO', 'Founder', 'founder', 'CEO', 'Engineer', 'Advisor', ''];

function community(seed: number, size: number): ScoringMember[] {
  const { pick, some } = randomFrom(seed);
  const teams: ScoringTeam[] = Array.from({ length: Math.ceil(size / 2) }, (_, i) => ({
    uid: `team${i}`,
    teamFocusAreas: some(AREAS, 2).map((title) => ({ focusArea: { title } })),
    industryTags: some(TAGS, 2).map((title) => ({ title })),
  }));
  return Array.from({ length: size }, (_, i) => ({
    uid: `member${i}`,
    roles: some(teams, 3).map((team) => ({ role: pick(ROLES), roleTags: some(ROLE_TAGS, 2), team })),
  }));
}

describe('MemberIndex', () => {
  it.each([
    ['few members, so that every match is in the list', 8, 40, 5],
    ['many members, so that ties decide who is in the list', 120, 4, 10],
  ])('ranks as the recommendations engine does: %s', (_name, size, communities, longest) => {
    const lengths = new Set<number>();
    for (let seed = 1; seed <= communities; seed++) {
      const members = community(seed, size);
      const index = new MemberIndex(members);
      for (const subject of members) {
        const ranked = index.rank(subject);
        expect(ranked).toEqual(rankWithEngine(subject, members));
        lengths.add(ranked.length);
      }
    }
    // Not a comparison of empty lists.
    expect(Math.max(...lengths)).toBe(longest);
    expect(lengths.has(0)).toBe(true);
  });

  const team = (uid: string, areas: string[] = [], tags: string[] = []): ScoringTeam => ({
    uid,
    teamFocusAreas: areas.map((title) => ({ focusArea: { title } })),
    industryTags: tags.map((title) => ({ title })),
  });
  const member = (uid: string, over: Partial<ScoringMember['roles'][0]> = {}): ScoringMember => ({
    uid,
    roles: [{ role: null, roleTags: [], team: team(`team of ${uid}`), ...over }],
  });
  const rank = (subject: ScoringMember, ...others: ScoringMember[]) =>
    new MemberIndex([subject, ...others]).rank(subject);

  it('counts a kind once, however much of it is shared', () => {
    const me = member('me', { role: 'CTO', team: team('mine', ['a', 'b', 'c'], ['t']) });
    const areas = member('areas', { team: team('1', ['a', 'b', 'c']) });
    const two = member('two', { team: team('2', ['a'], ['t']) });
    const all = member('all', { role: 'CTO', team: team('3', ['a'], ['t']) });
    expect(rank(me, areas, two, all)).toEqual(['all', 'two', 'areas']);
  });

  it("matches a candidate's role tag with the profile's role, and not the other way round", () => {
    const byRole = member('by-role', { role: 'CTO' });
    const byTag = member('by-tag', { roleTags: ['CTO'] });
    expect(rank(byRole, byTag)).toEqual(['by-tag']);
    expect(rank(byTag, byRole)).toEqual([]);
  });

  it('normalises only the titles of the profile when it ranks, however many candidates there are', () => {
    const me = member('me', { role: 'CTO', team: team('mine', ['a'], ['t']) });
    const others = Array.from({ length: 50 }, (_, i) => member(`m${i}`, { role: 'CTO', team: team(`${i}`, ['a']) }));
    const index = new MemberIndex(others);
    const normalize = jest.spyOn(engine, 'normalizeText');
    expect(index.rank(me)).toHaveLength(10);
    expect(normalize.mock.calls.map(([text]) => text).sort()).toEqual(['CTO', 'a', 't']);
    normalize.mockRestore();
  });

  it('leaves out the profile itself, also when its team is newer than the index', () => {
    const before = member('me', { role: 'CTO', team: team('old') });
    const now = member('me', { role: 'CTO', team: team('new') });
    expect(new MemberIndex([before, member('peer', { role: 'CTO' })]).rank(now)).toEqual(['peer']);
  });

  it('leaves out a teammate who shares everything, also through a second team', () => {
    const mine = team('mine', ['a'], ['t']);
    const mate = member('mate', { role: 'CTO', team: team('other', ['a'], ['t']) });
    mate.roles.push({ role: 'CTO', roleTags: [], team: mine });
    expect(rank(member('me', { role: 'CTO', team: mine }), mate, member('stranger', { role: 'CTO' }))).toEqual([
      'stranger',
    ]);
  });
});
