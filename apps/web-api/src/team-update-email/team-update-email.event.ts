import { PLEventFormat, Prisma } from '@prisma/client';
import moment from 'moment-timezone';
import { cityOf } from '../pl-events/pl-event-detail';
import { ONLINE_GATHERING_NAME } from '../pl-events/pl-event-online-gathering';
import { NO_PLACE } from '../pl-events/pl-event-places';
import { VISIBLE_PL_EVENT_WHERE } from '../pl-events/pl-event-visibility';

/**
 * The event in the events card of the "update your team" email (LAB-3661). The rule is a default until Polina and Anuj
 * answer which event goes there, so all of it is in this file: `nextTeamUpdateEvent` picks the event, `teamUpdateEventLine`
 * writes its line.
 */

export type TeamUpdateEvent = {
  uid: string;
  name: string;
  /** The gathering's city: "Lisbon" from "Lisbon, Portugal". */
  city: string;
  startDate: Date;
  endDate: Date;
  isAllDay: boolean;
  /** The event's time zone, else its gathering's. */
  timezone: string | null;
};

type EventStore = {
  pLEvent: {
    findFirst: (args: {
      where: Prisma.PLEventWhereInput;
      orderBy: Prisma.PLEventOrderByWithRelationInput[];
      select: typeof EVENT_SELECT;
    }) => Promise<EventRow | null>;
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

/**
 * The events that can be in the email: what the All Events page shows (approved, not deleted) that has not started, in
 * a city: not virtual, and not in the one "Online" gathering or the events app's catch-all "Others" gathering, which
 * name no city. A null `format` is kept: `<>` alone drops NULL in SQL.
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

/** The soonest such event; null when there is none (the card then has its static line). One read per run. */
export async function nextTeamUpdateEvent(prisma: EventStore, now: Date): Promise<TeamUpdateEvent | null> {
  const event = await prisma.pLEvent.findFirst({
    // pl-event-visibility: `teamUpdateEventWhere` spreads VISIBLE_PL_EVENT_WHERE.
    where: teamUpdateEventWhere(now),
    orderBy: [{ startDate: 'asc' }, { uid: 'asc' }],
    select: EVENT_SELECT,
  });
  const city = displayCity(cityOf(event?.location?.location));
  if (!event || !city) return null;
  return {
    uid: event.uid,
    name: event.name,
    city,
    startDate: event.startDate,
    endDate: event.endDate,
    isAllDay: event.isAllDay,
    timezone: event.timezone ?? event.location?.timezone ?? null,
  };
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
