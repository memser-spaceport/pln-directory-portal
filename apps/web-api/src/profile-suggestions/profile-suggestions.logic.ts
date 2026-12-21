import { createHash } from 'crypto';
import {
  MemberWithRelations,
  RecommendationConfig,
  RecommendationsEngine,
} from '../recommendations/recommendations.engine';
import { isTeamHiddenFromPublic } from '../teams/team-public-visibility';
import { stripHtmlToPlainText } from '../team-news/team-news-body-html.util';

/** How many profiles a page shows. */
export const SUGGESTIONS_SHOWN = 3;

/** How many ranked uids we keep per profile, so that a few hidden since the ranking still leave 3 to show. */
export const SUGGESTIONS_RANKED = 10;

/**
 * What counts for a suggested member: a shared focus area, a shared industry tag and a matching role, 5 points each.
 * `minScore` 5 asks for at least one of them.
 *
 * Teammates never appear: the engine multiplies their score by `SCORES.SAME_TEAM` (0).
 */
export const MEMBER_SUGGESTION_CONFIG: RecommendationConfig = {
  includeFocusAreas: true,
  includeIndustryTags: true,
  includeFundingStages: false,
  includeTechnologies: false,
  includeKeywords: false,
  includeSameEvent: false,
  minScore: 5,
};

export type ScoringTeam = {
  uid: string;
  teamFocusAreas: { focusArea: { title: string } }[];
  industryTags: { title: string }[];
};

export type ScoringMember = {
  uid: string;
  roles: { role: string | null; roleTags: string[]; team: ScoringTeam }[];
};

/**
 * The member as the engine reads it. Bookings (`interactions`) and event attendance (`eventGuests`) are private, so a
 * public list must not depend on them: they are always empty here, and the engine then neither excludes nor scores on
 * them. Office hours and the join date are left out too (Oleg, 2026-12-21): those points would sit above the ties and put
 * the same few members on very many profiles. The cast is safe while the engine reads only the fields below; the spec
 * runs the real engine on them.
 */
export function toEngineMember(member: ScoringMember): MemberWithRelations {
  return {
    uid: member.uid,
    name: '',
    bio: null,
    officeHours: null,
    plnStartDate: null,
    teamMemberRoles: member.roles.map(({ role, roleTags, team }) => ({
      role,
      roleTags,
      teamUid: team.uid,
      team: { ...team, technologies: [], asks: [] },
    })),
    interactions: [],
    targetInteractions: [],
    eventGuests: [],
    experiences: [],
  } as unknown as MemberWithRelations;
}

/**
 * Orders equal scores. Scores are coarse, so many candidates tie; ordering those by uid would link the same few people
 * from hundreds of profiles. The hash depends on both uids: fixed for one profile, different between profiles.
 */
export function tieBreaker(subjectUid: string, candidateUid: string): string {
  return createHash('sha1').update(`${subjectUid}:${candidateUid}`).digest('hex');
}

/** Best first by `scores` (compared left to right, higher wins), then `tieBreaker`, then uid. */
export function rankCandidates(subjectUid: string, candidates: { uid: string; scores: number[] }[]): string[] {
  return candidates
    .map((candidate) => ({ ...candidate, tie: tieBreaker(subjectUid, candidate.uid) }))
    .sort((a, b) => {
      const index = a.scores.findIndex((score, i) => score !== b.scores[i]);
      if (index >= 0) return b.scores[index] - a.scores[index];
      return compareText(a.tie, b.tie) || compareText(a.uid, b.uid);
    })
    .slice(0, SUGGESTIONS_RANKED)
    .map(({ uid }) => uid);
}

/** The best member uids for this profile, by the recommendations engine without any private signal. */
export function rankMembers(subject: ScoringMember, candidates: MemberWithRelations[]): string[] {
  const scored = new RecommendationsEngine().getRecommendations(
    toEngineMember(subject),
    candidates,
    MEMBER_SUGGESTION_CONFIG
  );
  return rankCandidates(
    subject.uid,
    scored.map(({ member, score }) => ({ uid: member.uid, scores: [score] }))
  );
}

export type TeamInterests = { teamFocusAreas: { focusAreaUid: string }[]; industryTags: { uid: string }[] };

/**
 * The best team uids for this profile: by overlap of focus areas, then by overlap of industry tags. Overlap is what the
 * two teams share out of everything either has. A plain count of shared ones would put the few teams that tick most
 * areas and tags on very many profiles.
 *
 * Shared investors are left out on purpose: their only sources (`InvestorPortfolioOverlap`,
 * `AffinityCompany.investors`) are confidential CRM data.
 */
export function rankTeams(
  subjectUid: string,
  subject: TeamInterests,
  candidates: (TeamInterests & { uid: string })[]
): string[] {
  const areas = (team: TeamInterests) => team.teamFocusAreas.map((area) => area.focusAreaUid);
  const tags = (team: TeamInterests) => team.industryTags.map((tag) => tag.uid);
  return rankCandidates(
    subjectUid,
    candidates.map((team) => ({
      uid: team.uid,
      scores: [overlap(areas(subject), areas(team)), overlap(tags(subject), tags(team))],
    }))
  );
}

/**
 * Shared uids out of all distinct uids of both lists, 0 to 1; two empty lists give 0. A focus area has one row per
 * ancestor, so uids repeat. Equal fractions (1/2 and 2/4) tie exactly: one division of two whole numbers is rounded
 * the same way for the same value.
 */
export function overlap(a: string[], b: string[]): number {
  const other = new Set(b);
  const all = new Set([...a, ...b]);
  return all.size ? [...new Set(a)].filter((uid) => other.has(uid)).length / all.size : 0;
}

/**
 * `<role> · <team name>` of the main team, else of the oldest role; only the part that exists, or `''`. An L0 team is
 * not named, as in `GET /v1/members`: the next team is taken, and when all are L0, only the role.
 */
export function memberSubtitle(
  roles: { id: number; mainTeam: boolean; role: string | null; team: { name: string; accessLevel: string | null } }[]
): string {
  const sorted = [...roles].sort((a, b) => Number(b.mainTeam) - Number(a.mainTeam) || a.id - b.id);
  const named = sorted.find(({ team }) => !isTeamHiddenFromPublic(team.accessLevel));
  return [(named ?? sorted[0])?.role?.trim(), named?.team.name.trim()].filter(Boolean).join(' · ');
}

export function teamSubtitle(shortDescription: string | null): string {
  return stripHtmlToPlainText(shortDescription);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
