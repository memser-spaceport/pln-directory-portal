import { AssociationRole, PLEventCalendarChangeKind, PLEventStatus, Prisma } from '@prisma/client';
import moment from 'moment-timezone';
import { calendarFacets, CalendarFacets } from 'libs/contracts/src/pl-event-calendar-match';
import { EVENT_LIST_SELECT, EventListRow, toEventListItem } from './pl-event-list';
import { normalizeText } from './pl-event-places';

/**
 * What calendar notices call a change of an event (LAB-3751): pure rules, so the scan can be tested without a clock or
 * a database. Date, time and place count; a tag, host, name or text edit does not, and neither does an event's end.
 */

export type CalendarChangeField = 'date' | 'time' | 'place';

/** An event as notices show it and calendars match it. Stored as JSON: plain values only. */
export type CalendarEventState = {
  name: string;
  startDate: string;
  endDate: string;
  isAllDay: boolean;
  /** The event's, else its gathering's. */
  timezone: string | null;
  /** The gathering's city as calendars name it; null for "Online", "Others" and none. */
  city: string | null;
  online: boolean;
  address: string | null;
  facets: CalendarFacets;
};

export type CalendarSnapshot = {
  eventUid: string;
  state: CalendarEventState;
  eventUpdatedAt: Date;
  gatheringUid: string | null;
  gathering: string | null;
  gatheringTimezone: string | null;
  endsAt: Date;
  ownMemberUids: string[];
};

export const CALENDAR_SCAN_EVENT_SELECT = {
  ...EVENT_LIST_SELECT,
  status: true,
  isDeleted: true,
  updatedAt: true,
  submitterUid: true,
  location: { select: { ...EVENT_LIST_SELECT.location.select, updatedAt: true } },
  eventAssociations: {
    where: { role: { in: [AssociationRole.HOST, AssociationRole.CO_HOST] }, memberUid: { not: null } },
    select: { memberUid: true },
  },
  eventGuests: { where: { isHost: true }, select: { memberUid: true } },
};

export type CalendarScanEvent = EventListRow & {
  status: PLEventStatus;
  isDeleted: boolean;
  updatedAt: Date;
  submitterUid: string | null;
  location: (NonNullable<EventListRow['location']> & { updatedAt: Date }) | null;
  eventAssociations: { memberUid: string | null }[];
  eventGuests: { memberUid: string }[];
};

export type CalendarChange = {
  eventUid: string;
  kind: PLEventCalendarChangeKind;
  fields: CalendarChangeField[];
  before: CalendarEventState | null;
  after: CalendarEventState | null;
  /** When it was made (`changedAtOf`): whoever subscribed later is not told. */
  changedAt: Date;
  /** Never told about it: the submitter and the event's hosts, as they are and as they were. */
  ownMemberUids: string[];
};

/** `save` stores the event as it is now, `drop` forgets it, `keep` leaves what is stored. */
export type CalendarScanDecision = {
  change: CalendarChange | null;
  snapshot: { save: CalendarSnapshot } | 'drop' | 'keep';
};

/** The zone when moment knows it, else UTC (an unknown one logs an error on every call). */
export function zoneOf(timezone: string | null): string {
  return timezone && moment.tz.zone(timezone) ? timezone : 'UTC';
}

/** An all-day event is over at the end of its last day in its own zone, as on All Events. */
function endOf(state: Pick<CalendarEventState, 'endDate' | 'isAllDay' | 'timezone'>): Date {
  const end = moment.tz(state.endDate, zoneOf(state.timezone));
  return (state.isAllDay ? end.endOf('day') : end).toDate();
}

export function snapshotOf(event: CalendarScanEvent): CalendarSnapshot {
  const item = toEventListItem(event, undefined, false);
  const facets = calendarFacets(item);
  const state: CalendarEventState = {
    name: item.name,
    startDate: item.startDate,
    endDate: item.endDate,
    isAllDay: item.allDay,
    timezone: item.timezone,
    city: facets.city[0] ?? null,
    online: item.format === 'VIRTUAL',
    address: item.venue?.address?.trim() || null,
    facets,
  };
  const hosts = [...event.eventAssociations, ...event.eventGuests].map((row) => row.memberUid);
  return {
    eventUid: event.uid,
    state,
    eventUpdatedAt: event.updatedAt,
    gatheringUid: event.location?.uid ?? null,
    gathering: event.location?.location ?? null,
    gatheringTimezone: event.location?.timezone ?? null,
    endsAt: endOf(state),
    ownMemberUids: uids([event.submitterUid, ...hosts]),
  };
}

function uids(values: (string | null)[]): string[] {
  return [...new Set(values.filter((value): value is string => !!value))];
}

/** The first and last day as a page shows them, in the event's zone. */
export function shownDays(state: CalendarEventState): { first: moment.Moment; last: moment.Moment } {
  const zone = zoneOf(state.timezone);
  const first = moment.tz(state.startDate, zone);
  const end = moment.tz(state.endDate, zone);
  // A timed event that ends at midnight ends on the day before.
  const last = state.isAllDay ? end : end.subtract(1, 'millisecond');
  return { first, last: last.isBefore(first) ? first : last };
}

const daysKey = (state: CalendarEventState) => {
  const { first, last } = shownDays(state);
  return `${first.format('YYYY-MM-DD')} ${last.format('YYYY-MM-DD')}`;
};

/**
 * An all-day event has only days. A timed one starts at an instant: another time zone alone (its gathering's, or a more
 * exact one) moves the clock a page shows, not the event.
 */
function changedWhen(before: CalendarEventState, after: CalendarEventState): 'date' | 'time' | null {
  const sameInstants = before.startDate === after.startDate && before.endDate === after.endDate;
  if (!before.isAllDay && !after.isAllDay && sameInstants) return null;
  if (daysKey(before) !== daysKey(after)) return 'date';
  return before.isAllDay && after.isAllDay ? null : 'time';
}

/** Where a page says it is. Case, accents and spacing are not a move, and an online event has no address to change. */
function shownWhere(state: CalendarEventState): string {
  if (state.online) return 'online';
  return JSON.stringify([normalizeText(state.city ?? ''), normalizeText(state.address ?? '')]);
}

export function changedFields(before: CalendarEventState, after: CalendarEventState): CalendarChangeField[] {
  const fields: CalendarChangeField[] = [];
  const when = changedWhen(before, after);
  if (when) fields.push(when);
  if (shownWhere(before) !== shownWhere(after)) fields.push('place');
  return fields;
}

/**
 * When an update was made: the event's last edit, or the gathering's when the gathering was renamed (or got another
 * zone) and that is what a page shows differently. When both did, the later one. The rows keep only their last edit, so
 * an unrelated edit made since moves the time forward.
 */
function changedAtOf(known: CalendarSnapshot, current: CalendarSnapshot, event: CalendarScanEvent): Date {
  const renamed =
    known.gatheringUid === current.gatheringUid &&
    (known.gathering !== current.gathering || known.gatheringTimezone !== current.gatheringTimezone);
  if (!renamed || !event.location) return event.updatedAt;
  const withOldGathering = { ...current.state, city: known.state.city, timezone: known.state.timezone };
  const byEvent = changedFields(known.state, withOldGathering).length > 0;
  return byEvent && event.updatedAt > event.location.updatedAt ? event.updatedAt : event.location.updatedAt;
}

/**
 * What one event's row says next to what was last known of it. An edit counts once it is older than `quietBefore`, so
 * a submission and its quick fixes are one change; until then nothing is stored either.
 *
 * Removed is deleted or rejected before the event was over; no state says that an event is cancelled. An approved event
 * sent back to pending or draft says nothing and keeps its snapshot: approved again it is not new, rejected it is removed.
 */
export function decideCalendarChange(
  known: CalendarSnapshot | null,
  event: CalendarScanEvent | null,
  { now, quietBefore }: { now: Date; quietBefore: Date }
): CalendarScanDecision {
  const keep: CalendarScanDecision = { change: null, snapshot: 'keep' };

  if (!event || event.isDeleted || event.status === PLEventStatus.REJECTED) {
    if (!known || (event && event.updatedAt > quietBefore)) return keep;
    const current = event && snapshotOf(event);
    const over = known.endsAt < now || (!!current && current.endsAt < now);
    if (over) return { change: null, snapshot: 'drop' };
    return {
      change: {
        eventUid: known.eventUid,
        kind: PLEventCalendarChangeKind.REMOVED,
        fields: [],
        before: known.state,
        after: null,
        // A row gone from the database left no time.
        changedAt: event?.updatedAt ?? now,
        ownMemberUids: uids([...known.ownMemberUids, ...(current?.ownMemberUids ?? [])]),
      },
      snapshot: 'drop',
    };
  }

  if (event.status !== PLEventStatus.APPROVED) return keep;
  if (event.updatedAt > quietBefore || (event.location && event.location.updatedAt > quietBefore)) return keep;

  const current = snapshotOf(event);
  if (current.endsAt < now) return keep;
  const fields = known ? changedFields(known.state, current.state) : [];
  if (known && !fields.length) return { change: null, snapshot: { save: current } };
  return {
    change: {
      eventUid: event.uid,
      kind: known ? PLEventCalendarChangeKind.UPDATED : PLEventCalendarChangeKind.NEW,
      fields,
      before: known?.state ?? null,
      after: current.state,
      changedAt: known ? changedAtOf(known, current, event) : event.updatedAt,
      ownMemberUids: uids([...(known?.ownMemberUids ?? []), ...current.ownMemberUids]),
    },
    snapshot: { save: current },
  };
}

/** The same name, case and outer spaces aside, and the same first day, each read in its own event's zone. */
export function isCopyOf(a: CalendarEventState, b: CalendarEventState): boolean {
  const key = (state: CalendarEventState) =>
    `${shownDays(state).first.format('YYYY-MM-DD')} ${state.name.trim().toLowerCase()}`;
  return key(a) === key(b);
}

/** The state a notice shows: what the event is now, or what it was. */
export function shownState(change: Pick<CalendarChange, 'before' | 'after'>): CalendarEventState {
  const state = change.after ?? change.before;
  if (!state) throw new Error('A calendar change has neither a before nor an after');
  return state;
}

/** Prisma's `Json?` refuses a plain null. */
export const jsonOrNone = (value: CalendarEventState | null) =>
  (value ?? undefined) as Prisma.InputJsonValue | undefined;
