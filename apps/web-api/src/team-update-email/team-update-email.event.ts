import { PLEventFormat, Prisma } from '@prisma/client';
import moment from 'moment-timezone';
import { cityOf } from '../pl-events/pl-event-detail';
import { ONLINE_GATHERING_NAME } from '../pl-events/pl-event-online-gathering';
import { NO_PLACE } from '../pl-events/pl-event-places';
import { VISIBLE_PL_EVENT_WHERE } from '../pl-events/pl-event-visibility';
import {
  TEAM_UPDATE_EVENT_CITY_MISS,
  TEAM_UPDATE_EVENT_WINDOW_DAYS,
  type TeamUpdateEventCityMiss,
} from './team-update-email.constants';

/**
 * The events card of the "update your team" email (LAB-3661), by the reader's city (LAB-3670). The rule is a default
 * until Vova answers the two open questions (`TEAM_UPDATE_EVENT_CITY_MISS`, `TEAM_UPDATE_EVENT_WINDOW_DAYS`), so all of
 * it is in this file: `teamUpdateEvents` reads the events once per run, `teamUpdateEventCard` picks each reader's card,
 * `teamUpdateEventLine` writes the line of one event.
 */

export type TeamUpdateEvent = {
  uid: string;
  name: string;
  /** The gathering's city as the All Events page shows it: "Lisbon" from "Lisbon, Portugal", "New York" from "new york". */
  city: string;
  startDate: Date;
  endDate: Date;
  isAllDay: boolean;
  /** The event's time zone, else its gathering's. */
  timezone: string | null;
};

/** Two or more events in the reader's city: "3 upcoming events in Lisbon.", linking the City filter. */
export type TeamUpdateCityEvents = { city: string; count: number };

/** What the events card shows: one event, the reader's city with its events, or null for the static line. */
export type TeamUpdateEventCard = TeamUpdateEvent | TeamUpdateCityEvents | null;

/** The qualifying events of one run, soonest first (then by uid), each with a city. */
export type TeamUpdateEvents = {
  all: TeamUpdateEvent[];
  /** The same events by city key (`cityKey`), each list soonest first. */
  byCity: Map<string, TeamUpdateEvent[]>;
  /** The last start the card's case counts (`TEAM_UPDATE_EVENT_WINDOW_DAYS` after the run); null: no window. */
  windowEnd: Date | null;
};

/** A member's profile place (`Member.location`): a resolved Google place, any part of which can be empty. */
export type MemberPlace = {
  city?: string | null;
  metroArea?: string | null;
  region?: string | null;
  country?: string | null;
};

type EventStore = {
  pLEvent: {
    findMany: (args: {
      where: Prisma.PLEventWhereInput;
      orderBy: Prisma.PLEventOrderByWithRelationInput[];
      select: typeof EVENT_SELECT;
    }) => Promise<EventRow[]>;
  };
};

const EVENT_SELECT = {
  uid: true,
  name: true,
  startDate: true,
  endDate: true,
  isAllDay: true,
  timezone: true,
  location: { select: { location: true, timezone: true } },
} as const;

type EventRow = {
  uid: string;
  name: string;
  startDate: Date;
  endDate: Date;
  isAllDay: boolean;
  timezone: string | null;
  location: { location: string | null; timezone: string | null } | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The events that can be in the email: what the All Events page shows (approved, not deleted) that has not started, in
 * a city: not virtual, and not in the one "Online" gathering or the events app's catch-all "Others" gathering, which
 * name no city. A null `format` is kept: `<>` alone drops NULL in SQL. No window here: the count line counts every
 * upcoming event in the city, as the page it links lists them.
 */
export function teamUpdateEventWhere(now: Date): Prisma.PLEventWhereInput {
  return {
    ...VISIBLE_PL_EVENT_WHERE,
    startDate: { gt: now },
    OR: [{ format: null }, { format: { not: PLEventFormat.VIRTUAL } }],
    location: {
      NOT: [
        { location: { equals: ONLINE_GATHERING_NAME, mode: 'insensitive' } },
        { location: { equals: NO_PLACE, mode: 'insensitive' } },
      ],
    },
  };
}

/**
 * Every qualifying event with a city, in one read per run (none when nobody gets an email: the runner's call), grouped
 * by city in memory. An event whose gathering names no city is left out. `windowDays` only sets `windowEnd`.
 */
export async function teamUpdateEvents(
  prisma: EventStore,
  now: Date,
  windowDays: number | null = TEAM_UPDATE_EVENT_WINDOW_DAYS
): Promise<TeamUpdateEvents> {
  const rows = await prisma.pLEvent.findMany({
    // pl-event-visibility: `teamUpdateEventWhere` spreads VISIBLE_PL_EVENT_WHERE.
    where: teamUpdateEventWhere(now),
    orderBy: [{ startDate: 'asc' }, { uid: 'asc' }],
    select: EVENT_SELECT,
  });
  const all = rows.flatMap((row): TeamUpdateEvent[] => {
    const city = eventCity(row.location?.location);
    if (!city) return [];
    return [
      {
        uid: row.uid,
        name: row.name,
        city,
        startDate: row.startDate,
        endDate: row.endDate,
        isAllDay: row.isAllDay,
        timezone: row.timezone ?? row.location?.timezone ?? null,
      },
    ];
  });
  const byCity = new Map<string, TeamUpdateEvent[]>();
  for (const event of all) {
    const key = cityKey(event.city);
    byCity.set(key, [...(byCity.get(key) ?? []), event]);
  }
  const windowEnd = windowDays === null ? null : new Date(now.getTime() + windowDays * DAY_MS);
  return { all, byCity, windowEnd };
}

/**
 * The reader's card (the table in LAB-3670): the one event in their profile city; "N upcoming events in City." for two
 * or more, the city as the events name it (the soonest one's spelling, as Near you on All Events); otherwise
 * `cityMiss`: null for the static line, or the soonest event anywhere. With a window, only the events that start in it
 * decide the case and can fill a line, but N counts every upcoming event in the city: the linked page lists them all.
 */
export function teamUpdateEventCard(
  events: TeamUpdateEvents | null,
  place: MemberPlace | null | undefined,
  cityMiss: TeamUpdateEventCityMiss = TEAM_UPDATE_EVENT_CITY_MISS
): TeamUpdateEventCard {
  const key = memberCityKey(place);
  const inWindow = (event: TeamUpdateEvent) => !events?.windowEnd || event.startDate <= events.windowEnd;
  const own = (key !== null && events?.byCity.get(key)) || [];
  // Soonest first, so the events in the window come first.
  const shown = own.filter(inWindow);
  if (shown.length >= 2) return { city: shown[0].city, count: own.length };
  if (shown.length === 1) return shown[0];
  const soonest = events?.all[0];
  return cityMiss === 'soonest-anywhere' && soonest && inWindow(soonest) ? soonest : null;
}

/** Most specific first, as the frontend's `getMemberProfileCity` (`PLACE_FIELDS`): about 1 member in 9 has no city. */
const PLACE_FIELDS = ['city', 'metroArea', 'region', 'country'] as const;

/**
 * The reader's city key: the most specific non-empty part of their place, then as the frontend's `cityKeyOf` (the first
 * comma part, trimmed, lower case). Null with no place.
 */
export function memberCityKey(place: MemberPlace | null | undefined): string | null {
  const value = PLACE_FIELDS.map((field) => place?.[field]?.trim()).find((part) => !!part);
  const head = cityOf(value);
  return head === null ? null : cityKey(head);
}

/** "Lisbon" and "lisbon" are one city (the frontend's `cityKey`, compared in lower case). */
function cityKey(city: string): string {
  return city.toLowerCase();
}

/**
 * An event's city from its gathering's name, as the frontend's `toDisplayCity`: the first comma part, title-cased when
 * stored all in lower case; none for "Online" or "Others" in any case.
 */
function eventCity(location: string | null | undefined): string | null {
  const head = cityOf(location);
  if (!head || [ONLINE_GATHERING_NAME, NO_PLACE].some((name) => name.toLowerCase() === head.toLowerCase())) return null;
  return displayCity(head);
}

/**
 * The city as the All Events page shows it (the frontend's `toDisplayCity`): a name stored all in lower case is
 * title-cased per word, also after a hyphen ("new york" → "New York"); any other name stays as stored ("McLean").
 */
export function displayCity(city: string | null): string | null {
  if (!city || city !== city.toLowerCase()) return city;
  return city.replace(/(^|[\s-])(\p{L})/gu, (start) => start.toUpperCase());
}

/** "FIL Dev Summit is in Lisbon on Dec 21–23." (plain text; the HTML escapes it). */
export function teamUpdateEventLine(event: TeamUpdateEvent): { lead: string; dates: string } {
  return { lead: `${event.name} is in ${event.city} on `, dates: eventDates(event) };
}

/**
 * The event's days in its own time zone (UTC when it has none or an unknown one): "Dec 21" for one day, "Dec 21–23"
 * in one month, "Dec 30 – Jan 2" across months. An all-day event is stored from the start of its first day to the end
 * of its last; a timed event that ends at midnight ends on the day before (pln-events stores "to the end of the day"
 * that way).
 */
export function eventDates(event: Pick<TeamUpdateEvent, 'startDate' | 'endDate' | 'isAllDay' | 'timezone'>): string {
  // An unknown zone would read as UTC anyway, with a "no data" console error on every email.
  const zone = event.timezone && moment.tz.zone(event.timezone) ? event.timezone : 'UTC';
  const first = moment.tz(event.startDate, zone);
  let last = moment.tz(event.endDate, zone);
  if (!event.isAllDay && last.valueOf() === last.clone().startOf('day').valueOf()) {
    last = last.subtract(1, 'millisecond');
  }
  // Also an event of no length that starts at midnight.
  if (last.isBefore(first)) last = first;
  if (first.isSame(last, 'day')) return first.format('MMM D');
  if (first.isSame(last, 'month')) return `${first.format('MMM D')}–${last.format('D')}`;
  return `${first.format('MMM D')} – ${last.format('MMM D')}`;
}
