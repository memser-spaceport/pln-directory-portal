import {
  PL_EVENT_CALENDAR_FILTER_VALUE_MAX,
  PLEventFacet,
  ResponsePLEventFacets,
} from 'libs/contracts/src/schema/pl-event-calendar';
import { cityOf } from './pl-event-detail';
import { assembleEventDetails } from './pl-event-details.mapper';
import { isOnlineGatheringName } from './pl-event-online-gathering';
import { isNoPlace } from './pl-event-places';

/**
 * `GET /v1/irl/events/facets` (LAB-3712): pure helpers that count the city and host names of events. The names are
 * the ones `toEventListItem` returns (`gathering.city`, `host.name`, `coHosts[].name`), because a calendar's filter
 * is compared with those.
 */

export const EVENT_FACETS_SELECT = {
  startDate: true,
  hostName: true,
  // Holds the co-hosts, and the host of an event with no `hostName`.
  additionalInfo: true,
  location: { select: { location: true } },
};

export type EventFacetsRow = {
  startDate: Date;
  hostName: string | null;
  additionalInfo?: unknown;
  location: { location: string | null } | null;
};

// A gathering that exists on prod for testing: hidden from this city list only, its events and hosts stay.
const TEST_GATHERING_CITY = 'test gathering';

/** The event's city, or none for the "Online", "Others" and test gatherings and for an event with no gathering. */
function cityNames(event: EventFacetsRow): string[] {
  const city = cityOf(event.location?.location);
  if (!city || isOnlineGatheringName(city) || isNoPlace(city)) return [];
  return city.toLowerCase() === TEST_GATHERING_CITY ? [] : [city];
}

function hostNames(event: EventFacetsRow): string[] {
  const { host, coHosts } = assembleEventDetails(event.additionalInfo, { hostName: event.hostName });
  return [...(host ? [host.name] : []), ...coHosts.map((coHost) => coHost.name)];
}

type Spelling = { name: string; events: number; latestStart: number };

/** The most used spelling, then the one on the event that starts last, then text order: never the row order. */
function bySpellingRank(a: Spelling, b: Spelling): number {
  return b.events - a.events || b.latestStart - a.latestStart || (a.name < b.name ? -1 : 1);
}

function byCountThenName(a: PLEventFacet, b: PLEventFacet): number {
  const [nameA, nameB] = [a.name.toLowerCase(), b.name.toLowerCase()];
  return b.count - a.count || nameA.localeCompare(nameB, 'en') || (nameA < nameB ? -1 : 1);
}

/**
 * One entry per name ignoring case, the only difference the All Events filter ignores: names that differ by an
 * accent stay apart. `count` is the number of events that match, so an event that repeats a name counts once.
 */
function countNames(events: EventFacetsRow[], namesOf: (event: EventFacetsRow) => string[]): PLEventFacet[] {
  const facets = new Map<string, { count: number; spellings: Map<string, Spelling> }>();

  for (const event of events) {
    // A calendar refuses a longer filter value, so it is not offered.
    const names = new Set(namesOf(event).filter((name) => name.length <= PL_EVENT_CALENDAR_FILTER_VALUE_MAX));
    const start = event.startDate.getTime();
    const counted = new Set<string>();
    for (const name of names) {
      const key = name.toLowerCase();
      const facet = facets.get(key) ?? { count: 0, spellings: new Map<string, Spelling>() };
      if (!counted.has(key)) facet.count += 1;
      counted.add(key);

      const spelling = facet.spellings.get(name) ?? { name, events: 0, latestStart: start };
      spelling.events += 1;
      spelling.latestStart = Math.max(spelling.latestStart, start);
      facet.spellings.set(name, spelling);
      facets.set(key, facet);
    }
  }

  return [...facets.values()]
    .map(({ count, spellings }) => ({ name: [...spellings.values()].sort(bySpellingRank)[0].name, count }))
    .sort(byCountThenName);
}

export function eventFacets(events: EventFacetsRow[]): ResponsePLEventFacets {
  return { cities: countNames(events, cityNames), hosts: countNames(events, hostNames) };
}
