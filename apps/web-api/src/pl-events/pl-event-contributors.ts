import type { Prisma } from '@prisma/client';
import {
  PL_EVENT_CONTRIBUTOR_REGIONS,
  PLEventContributorLastEvent,
  PLEventContributorPerson,
  PLEventContributorRegion,
  PLEventContributorTeam,
  ResponsePLEventContributors,
} from 'libs/contracts/src/schema/pl-event-contributors';
import { EVENT_FOCUS_AREA_NAMES, EVENT_FOCUS_AREA_TOPICS } from './pl-event-focus-areas';
import { isNoPlace } from './pl-event-places';
import { cityOf } from './pl-event-detail';
import { assembleEventDetails } from './pl-event-details.mapper';
import { eventRegion } from './pl-event-regions';

/**
 * `GET /v1/irl/contributors` (LAB-3645): pure helpers that turn the rows `PLEventContributorsService` loads into the
 * response. Kept out of the service so they can be tested without Prisma.
 *
 * A contribution is a host, speaker or sponsor mark on a guest row. A row on an event (`eventUid`) is an event unit.
 * A row on a whole gathering (`eventUid` null) is a gathering unit, dated by the gathering's events: it counts when
 * the gathering has a visible event. All visible events count, whatever their date. One contribution is never counted
 * twice:
 * - a gathering unit counts for a role only when the contributor has no event row with that role at an event of that
 *   gathering;
 * - it adds to `events` only when the contributor has no event row at that gathering at all;
 * - it brings its gathering's events (focus areas, regions, last event) only when it counts for a role, and never
 *   from the events app's catch-all gathering "Others" (`isNoPlace`), whose events are spread over every continent.
 * "An event of that gathering" means a visible event: the rows on other events are not read.
 */

export const CONTRIBUTOR_EVENT_SELECT = {
  uid: true,
  name: true,
  slugURL: true,
  startDate: true,
  format: true,
  tags: true,
  additionalInfo: true,
  venueAddress: true,
  locationUid: true,
  location: { select: { location: true, country: true } },
};

export type ContributorEventRow = {
  uid: string;
  name: string;
  slugURL: string;
  startDate: Date;
  format: string | null;
  tags: string[];
  additionalInfo?: unknown;
  venueAddress: string | null;
  locationUid: string | null;
  location: { location: string | null; country: string | null } | null;
};

export const CONTRIBUTOR_GUEST_SELECT = {
  memberUid: true,
  teamUid: true,
  eventUid: true,
  locationUid: true,
  isHost: true,
  isSpeaker: true,
  isSponsor: true,
};

export type ContributorGuestRow = {
  memberUid: string;
  teamUid: string | null;
  eventUid: string | null;
  locationUid: string;
  isHost: boolean;
  isSpeaker: boolean;
  isSponsor: boolean;
};

/** Guest rows with a mark, on a visible event or on a gathering that has one. */
export function contributorGuestWhere(eventUids: string[], gatheringUids: string[]): Prisma.PLEventGuestWhereInput {
  return {
    OR: [{ isHost: true }, { isSpeaker: true }, { isSponsor: true }],
    AND: [{ OR: [{ eventUid: { in: eventUids } }, { eventUid: null, locationUid: { in: gatheringUids } }] }],
  };
}

export type ContributorMemberRow = {
  uid: string;
  name: string;
  image: { url: string } | null;
  location: { city: string | null } | null;
  teamMemberRoles: Array<{
    id: number;
    role: string | null;
    mainTeam: boolean;
    team: { uid: string; name: string; accessLevel: string | null; status: string | null } | null;
  }>;
};

export type ContributorTeamRow = {
  uid: string;
  name: string;
  logo: { url: string } | null;
  location: string | null;
};

const FOCUS_AREA_CODES = Object.keys(EVENT_FOCUS_AREA_NAMES);

/** Topic keyword → focus area code. A Map, so a tag like "constructor" finds nothing. */
const TOPIC_FOCUS_AREAS = new Map<string, string>(
  Object.entries(EVENT_FOCUS_AREA_TOPICS).flatMap(([code, topics]) =>
    topics.map((topic): [string, string] => [topic, code])
  )
);

/**
 * The focus area codes of an event (the tags come from the column, else the synced details). Tags FA1-FA4 ("fa2 " →
 * FA2) win: an event with any keeps only those. An event with none gets the codes of its topic tags from
 * `EVENT_FOCUS_AREA_TOPICS` (whole tag, any case). Other tags are ignored. In FA order, without repeats. Only the
 * contributors use this (LAB-3711): the events lists, cards and tools read the real FA tags only.
 */
export function eventFocusAreas(event: Pick<ContributorEventRow, 'tags' | 'additionalInfo'>): string[] {
  const names = assembleEventDetails(event.additionalInfo, { tags: event.tags }).tags.map((tag) =>
    tag.name.trim().toLowerCase()
  );
  const faTags = new Set(names.map((name) => name.toUpperCase()));
  const fromFaTags = FOCUS_AREA_CODES.filter((code) => faTags.has(code));
  if (fromFaTags.length) return fromFaTags;
  const fromTopics = new Set(names.map((name) => TOPIC_FOCUS_AREAS.get(name)));
  return FOCUS_AREA_CODES.filter((code) => fromTopics.has(code));
}

type Roles = { isHost: boolean; isSpeaker: boolean; isSponsor: boolean };
const ROLE_COUNTS = [
  ['isHost', 'hosted'],
  ['isSpeaker', 'spoke'],
  ['isSponsor', 'sponsored'],
] as const;

type EventFacts = { row: ContributorEventRow; focusAreas: string[]; region: PLEventContributorRegion | null };

export type Contribution = {
  hosted: number;
  spoke: number;
  sponsored: number;
  events: number;
  focusAreas: string[];
  regions: PLEventContributorRegion[];
  lastEvent: PLEventContributorLastEvent | null;
};

function orRoles(into: Roles | undefined, row: Roles): Roles {
  return {
    isHost: !!into?.isHost || row.isHost,
    isSpeaker: !!into?.isSpeaker || row.isSpeaker,
    isSponsor: !!into?.isSponsor || row.isSponsor,
  };
}

const hasAnyRole = (roles: Roles) => roles.isHost || roles.isSpeaker || roles.isSponsor;

/** The latest event that has started, else the earliest coming up. */
export function pickLastEvent(events: ContributorEventRow[], now: Date): ContributorEventRow | null {
  const time = (event: ContributorEventRow) => new Date(event.startDate).getTime();
  const started = events.filter((event) => time(event) <= now.getTime());
  if (started.length) return started.reduce((best, event) => (time(event) > time(best) ? event : best));
  return events.reduce<ContributorEventRow | null>(
    (best, event) => (!best || time(event) < time(best) ? event : best),
    null
  );
}

function toLastEvent(event: ContributorEventRow | null): PLEventContributorLastEvent | null {
  if (!event) return null;
  return {
    uid: event.uid,
    name: event.name,
    slugURL: event.slugURL,
    startDate: new Date(event.startDate).toISOString(),
    city: cityOf(event.location?.location),
    online: event.format === 'VIRTUAL',
  };
}

/** One contributor's counts and facets from their guest rows. Rows on events that are not visible are skipped. */
export function contributionOf(
  rows: ContributorGuestRow[],
  facts: ReadonlyMap<string, EventFacts>,
  eventsByGathering: ReadonlyMap<string, EventFacts[]>,
  now: Date
): Contribution | null {
  const eventRoles = new Map<string, Roles>();
  const gatheringRoles = new Map<string, Roles>();
  for (const row of rows) {
    if (!hasAnyRole(row)) continue;
    if (row.eventUid) {
      if (facts.has(row.eventUid)) eventRoles.set(row.eventUid, orRoles(eventRoles.get(row.eventUid), row));
    } else if (eventsByGathering.has(row.locationUid)) {
      gatheringRoles.set(row.locationUid, orRoles(gatheringRoles.get(row.locationUid), row));
    }
  }

  const counts = { hosted: 0, spoke: 0, sponsored: 0, events: eventRoles.size };
  const shown: EventFacts[] = [];
  for (const [eventUid, roles] of eventRoles) {
    for (const [flag, count] of ROLE_COUNTS) if (roles[flag]) counts[count] += 1;
    shown.push(facts.get(eventUid) as EventFacts);
  }
  for (const [gatheringUid, roles] of gatheringRoles) {
    const atGathering = [...eventRoles]
      .filter(([eventUid]) => facts.get(eventUid)?.row.locationUid === gatheringUid)
      .map(([, eventRole]) => eventRole);
    let counted = false;
    for (const [flag, count] of ROLE_COUNTS) {
      if (roles[flag] && !atGathering.some((eventRole) => eventRole[flag])) {
        counts[count] += 1;
        counted = true;
      }
    }
    if (atGathering.length === 0) counts.events += 1;
    const gatheringEvents = eventsByGathering.get(gatheringUid) ?? [];
    const catchAll = isNoPlace(gatheringEvents[0]?.row.location?.location ?? '');
    if (counted && !catchAll) shown.push(...gatheringEvents);
  }
  if (counts.events === 0) return null;

  const focus = new Set(shown.flatMap((fact) => fact.focusAreas));
  const regions = new Set(shown.map((fact) => fact.region));
  return {
    ...counts,
    focusAreas: FOCUS_AREA_CODES.filter((code) => focus.has(code)),
    regions: PL_EVENT_CONTRIBUTOR_REGIONS.filter((region) => regions.has(region)),
    lastEvent: toLastEvent(
      pickLastEvent(
        shown.map((fact) => fact.row),
        now
      )
    ),
  };
}

/** The role shown on a person card: the main team first, else the first role (oldest), among teams that open. */
export function cardRole(member: ContributorMemberRow): {
  role: string | null;
  team: { uid: string; name: string } | null;
} {
  const roles = member.teamMemberRoles
    .filter((role) => role.team && isOpenTeam(role.team))
    .sort((a, b) => Number(b.mainTeam) - Number(a.mainTeam) || a.id - b.id);
  const first = roles[0];
  if (!first?.team) return { role: null, team: null };
  return { role: first.role?.trim() || null, team: { uid: first.team.uid, name: first.team.name } };
}

/**
 * The events app's placeholder team (name "--"). Its profile opens, but it is no real team, so it is never a team card
 * and never the team on a person card. The frontend hid it on the old contributors page with the same uid
 * (`EVENTS_TEAM_UID` in pln-directory-portal-v2 `utils/constants.ts`); change both together.
 */
export const EVENTS_PLACEHOLDER_TEAM_UID = 'cleeky1re000202tx3kex3knn';

/** A team the page may show: one a signed-out visitor can open (not `INACTIVE`, not `L0`), and not the placeholder. */
export function isOpenTeam(team: { uid: string; accessLevel: string | null; status: string | null }): boolean {
  return team.uid !== EVENTS_PLACEHOLDER_TEAM_UID && team.status !== 'INACTIVE' && team.accessLevel !== 'L0';
}

function byEventsThenName<T extends { events: number; name: string; uid: string }>(a: T, b: T): number {
  return b.events - a.events || a.name.localeCompare(b.name, 'en') || a.uid.localeCompare(b.uid);
}

export type ContributorRows = {
  /** All visible events. The service's query applies the visibility rule; this module does not again. */
  events: ContributorEventRow[];
  guests: ContributorGuestRow[];
  /** Only the members the list may show. */
  members: ContributorMemberRow[];
  /** Only the teams the list may show. */
  teams: ContributorTeamRow[];
};

function groupBy<T>(rows: T[], key: (row: T) => string | null): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const value = key(row);
    if (!value) continue;
    groups.set(value, [...(groups.get(value) ?? []), row]);
  }
  return groups;
}

export function buildContributors(rows: ContributorRows, now: Date): ResponsePLEventContributors {
  const facts = new Map<string, EventFacts>(
    rows.events.map((row) => [row.uid, { row, focusAreas: eventFocusAreas(row), region: eventRegion(row) }])
  );
  const eventsByGathering = groupBy([...facts.values()], (fact) => fact.row.locationUid);

  const people: PLEventContributorPerson[] = [];
  const rowsByMember = groupBy(rows.guests, (row) => row.memberUid);
  for (const member of rows.members) {
    const contribution = contributionOf(rowsByMember.get(member.uid) ?? [], facts, eventsByGathering, now);
    if (!contribution) continue;
    people.push({
      uid: member.uid,
      name: member.name,
      image: member.image?.url ?? null,
      ...cardRole(member),
      city: member.location?.city?.trim() || null,
      ...contribution,
    });
  }

  const teams: PLEventContributorTeam[] = [];
  const rowsByTeam = groupBy(rows.guests, (row) => row.teamUid);
  for (const team of rows.teams) {
    const contribution = contributionOf(rowsByTeam.get(team.uid) ?? [], facts, eventsByGathering, now);
    if (!contribution) continue;
    teams.push({
      uid: team.uid,
      name: team.name,
      logo: team.logo?.url ?? null,
      city: cityOf(team.location),
      ...contribution,
    });
  }

  return {
    windowStart: null,
    people: people.sort(byEventsThenName),
    teams: teams.sort(byEventsThenName),
  };
}
