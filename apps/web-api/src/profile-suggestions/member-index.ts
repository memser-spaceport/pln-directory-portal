import { normalizeText } from '../recommendations/recommendations.engine';
import { rankCandidates } from './profile-suggestions.logic';

export type ScoringTeam = {
  uid: string;
  teamFocusAreas: { focusArea: { title: string } }[];
  industryTags: { title: string }[];
};

export type ScoringMember = {
  uid: string;
  roles: { role: string | null; roleTags: string[]; team: ScoringTeam }[];
};

/** One bit per kind of match. Each kind counts the same, and once, however much of it two members share. */
const FOCUS_AREA = 1;
const INDUSTRY_TAG = 2;
const ROLE = 4;

/** Which candidates have a value, by their position in the index. */
type Holders = Map<string, number[]>;

/**
 * The members who may be suggested, looked up by what they have in common with a profile.
 *
 * The rule is that of `RecommendationsEngine` with points only for a focus area, an industry tag and a role, and with no
 * teammates; `member-index.spec.ts` compares the two. The engine itself normalises every title of every candidate again
 * for each profile, which blocked the process for about 70 ms per ranking on a small pod. Here that is done once, when
 * the candidates are loaded.
 *
 * It holds public data only: bookings and event attendance are private, so they must not shape a public list. Office
 * hours and the join date are left out too (Oleg, 2026-12-21): those points would sit above the ties and put the same few
 * members on very many profiles.
 */
export class MemberIndex {
  private readonly uids: string[];
  private readonly byFocusArea: Holders = new Map();
  private readonly byIndustryTag: Holders = new Map();
  private readonly byRole: Holders = new Map();
  private readonly byRoleTag: Holders = new Map();
  private readonly byTeam: Holders = new Map();

  constructor(candidates: ScoringMember[]) {
    this.uids = candidates.map(({ uid }) => uid);
    // Teams are shared between members, and titles between teams.
    const known = new Map<string, string>();
    const normalize = (text: string) => {
      const normalized = known.get(text) ?? normalizeText(text);
      known.set(text, normalized);
      return normalized;
    };
    candidates.forEach(({ roles }, position) => {
      const values = comparedValues(roles, normalize);
      addHolder(this.byFocusArea, values.focusAreas, position);
      addHolder(this.byIndustryTag, values.industryTags, position);
      addHolder(this.byRole, values.roles, position);
      addHolder(this.byRoleTag, values.roleTags, position);
      addHolder(this.byTeam, values.teams, position);
    });
  }

  /** The best member uids for this profile, best first. */
  rank(subject: ScoringMember): string[] {
    const matches = new Uint8Array(this.uids.length);
    const mark = (holders: Holders, values: Iterable<string>, kind: number) => {
      for (const value of values) for (const position of holders.get(value) ?? []) matches[position] |= kind;
    };
    const { focusAreas, industryTags, roles, roleTags, teams } = comparedValues(subject.roles, normalizeText);
    mark(this.byFocusArea, focusAreas, FOCUS_AREA);
    mark(this.byIndustryTag, industryTags, INDUSTRY_TAG);
    mark(this.byRole, roles, ROLE);
    // A candidate's role tag matches the profile's role too. The engine does not compare the other way round.
    mark(this.byRoleTag, new Set([...roleTags, ...roles]), ROLE);
    for (const team of teams) for (const position of this.byTeam.get(team) ?? []) matches[position] = 0;

    const candidates: { uid: string; scores: number[] }[] = [];
    matches.forEach((kinds, position) => {
      const uid = this.uids[position];
      if (kinds && uid !== subject.uid) candidates.push({ uid, scores: [countBits(kinds)] });
    });
    return rankCandidates(subject.uid, candidates);
  }
}

function comparedValues(roles: ScoringMember['roles'], normalize: (text: string) => string) {
  const teams = roles.map(({ team }) => team);
  return {
    focusAreas: new Set(teams.flatMap((team) => team.teamFocusAreas.map((area) => normalize(area.focusArea.title)))),
    industryTags: new Set(teams.flatMap((team) => team.industryTags.map((tag) => normalize(tag.title)))),
    roles: new Set(roles.flatMap(({ role }) => (role ? [normalize(role)] : []))),
    roleTags: new Set(roles.flatMap((role) => role.roleTags.map(normalize))),
    teams: new Set(teams.map((team) => team.uid)),
  };
}

function addHolder(holders: Holders, values: Iterable<string>, position: number): void {
  for (const value of values) {
    const positions = holders.get(value);
    if (positions) positions.push(position);
    else holders.set(value, [position]);
  }
}

function countBits(kinds: number): number {
  return (kinds & 1) + ((kinds >> 1) & 1) + ((kinds >> 2) & 1);
}
