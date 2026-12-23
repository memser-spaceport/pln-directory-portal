import { isPLEventCalendarFocusCode, uniqueFilterValues } from './schema/pl-event-calendar';
import type { ResponsePLEventListItem } from './schema/pl-event-list';

/**
 * Which events a calendar holds (LAB-3751), for notifications. The rules are the calendar page's, which filters in the
 * browser: `calendarEvents` in the frontend's `services/events/calendars.ts`. The two repos cannot share code, so both
 * run `pl-event-calendar-match.cases.json`: change a rule in both, with the same file.
 *
 * Not the query of `GET /v1/irl/events`: that one reads the main host only and compares tags with their case.
 */

/** The part of an events list item that the filters read. */
export type CalendarMatchEvent = Pick<ResponsePLEventListItem, 'tags'> & {
  gathering: { city: string | null } | null;
  host: { name: string } | null;
  coHosts: { name: string }[];
};

/** A calendar's four filter lists, as its row stores them. */
export type CalendarFilters = { focus: string[]; city: string[]; host: string[]; topic: string[] };

/** The values an event has for each filter list. */
export type CalendarFacets = CalendarFilters;

/** Gatherings that are not cities. */
const NOT_CITIES = ['others', 'online'];

/** "Lisbon, Portugal" is Lisbon. */
function cityValues(gatheringCity: string | null | undefined): string[] {
  const city = (gatheringCity ?? '').split(',')[0].trim();
  return city && !NOT_CITIES.includes(city.toLowerCase()) ? [city] : [];
}

export function calendarFacets(event: CalendarMatchEvent): CalendarFacets {
  const tags = uniqueFilterValues(event.tags);
  const isFocusTag = (tag: string) => isPLEventCalendarFocusCode(tag.toUpperCase());
  return {
    focus: tags.filter(isFocusTag).map((tag) => tag.toUpperCase()),
    city: cityValues(event.gathering?.city),
    host: uniqueFilterValues([...(event.host ? [event.host] : []), ...event.coHosts].map((host) => host.name)),
    topic: tags.filter((tag) => !isFocusTag(tag)),
  };
}

/** True when the event has any one of the wanted values; a list with none wants nothing. */
function matchesFacet(values: string[], wanted: string[]): boolean {
  if (!wanted.length) return true;
  const keys = wanted.map((value) => value.toLowerCase());
  return values.some((value) => keys.includes(value.toLowerCase()));
}

/** Values within one list are OR; lists together are AND. Empty filters match every event. */
export function matchesCalendar(facets: CalendarFacets, filters: CalendarFilters): boolean {
  return (
    matchesFacet(facets.focus, filters.focus) &&
    matchesFacet(facets.city, filters.city) &&
    matchesFacet(facets.host, filters.host) &&
    matchesFacet(facets.topic, filters.topic)
  );
}

/**
 * The filters a `Follow` row stands for: a followed focus area or city is a calendar of that one value. Null for any
 * other kind, never empty filters, which match every event: an `EVENT_CALENDAR` follow has its calendar's filters.
 */
export function followToFilters(follow: { entityType: string; entityUid: string }): CalendarFilters | null {
  const none: CalendarFilters = { focus: [], city: [], host: [], topic: [] };
  switch (follow.entityType) {
    case 'FOCUS_AREA':
      return { ...none, focus: [follow.entityUid] };
    case 'CITY':
      return { ...none, city: [follow.entityUid] };
    default:
      return null;
  }
}
