import { PLEventCalendarChangeKind, PushNotificationCategory } from '@prisma/client';
import moment from 'moment-timezone';
import type { CreatePushNotificationDto } from '../push-notifications/push-notifications.service';
import { displayCity, eventDates } from '../team-update-email/team-update-email.event';
import { CalendarChangeField, CalendarEventState, shownDays, shownState, zoneOf } from './pl-event-calendar-changes';
import { normalizeText } from './pl-event-places';

/**
 * The in-app notices about events in a member's calendars (LAB-3751). All copy is here.
 *
 * PRIVACY: a private calendar's name is its owner's only. A notice is built from the event alone: no calendar, and not
 * which one matched, may be named in its text, link or metadata. Keep calendars out of these functions' arguments.
 */

export const CALENDARS_LINK = '/events/calendars';

/** The event's drawer on All Events. */
export const calendarEventLink = (eventUid: string) => `/events/all?event=${encodeURIComponent(eventUid)}`;

export type CalendarNoticeChange = {
  uid: string;
  eventUid: string;
  kind: PLEventCalendarChangeKind;
  fields: CalendarChangeField[];
  before: CalendarEventState | null;
  after: CalendarEventState | null;
};

function days(state: CalendarEventState): string {
  return eventDates({ ...state, startDate: new Date(state.startDate), endDate: new Date(state.endDate) });
}

/** The days with their year, for an event that moved to another one: "Apr 10–12, 2028", "Dec 30, 2027 – Jan 2, 2028". */
function daysWithYear(state: CalendarEventState): string {
  const { first, last } = shownDays(state);
  return first.year() === last.year()
    ? `${days(state)}, ${first.year()}`
    : `${first.format('MMM D, YYYY')} – ${last.format('MMM D, YYYY')}`;
}

function otherYear(change: Pick<CalendarNoticeChange, 'before' | 'after'>): boolean {
  if (!change.before || !change.after) return false;
  const [was, is] = [shownDays(change.before), shownDays(change.after)];
  return was.first.year() !== is.first.year() || was.last.year() !== is.last.year();
}

/** The gathering names the city, and an address in Queens or Denver does not: only a new city is worth adding. */
function otherCity({ before, after }: Pick<CalendarNoticeChange, 'before' | 'after'>): boolean {
  return normalizeText(before?.city ?? '') !== normalizeText(after?.city ?? '');
}

/** "9:00 AM – 6:00 PM (UTC+1)", in the event's zone. */
function times(state: CalendarEventState): string {
  const zone = zoneOf(state.timezone);
  const start = moment.tz(state.startDate, zone);
  const end = moment.tz(state.endDate, zone);
  const offset = start
    .format('Z')
    .replace(/^([+-])0?(\d+):(\d\d)$/, (_all, sign, hours, minutes) =>
      minutes === '00' ? `${sign}${hours}` : `${sign}${hours}:${minutes}`
    );
  return `${start.format('h:mm A')} – ${end.format('h:mm A')} (UTC${offset})`;
}

/** Whether `text` has the words of `part` in a row; case and accents aside. "Berliner Allee" does not name Berlin. */
function hasWords(text: string, part: string): boolean {
  const words = (value: string) =>
    ` ${normalizeText(value)
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()} `;
  return words(text).includes(words(part));
}

/** " in Lisbon", " at Rua X 1", " online", or nothing. `withCity`: also the city, when the address does not name it. */
function where(state: CalendarEventState, { withAddress = false, withCity = false } = {}): string {
  if (state.online) return ' online';
  const city = displayCity(state.city);
  if (withAddress && state.address) {
    return ` at ${state.address}${withCity && city && !hasWords(state.address, city) ? `, ${city}` : ''}`;
  }
  return city ? ` in ${city}` : '';
}

/** "date", "date and place". */
const list = (fields: CalendarChangeField[]) => fields.join(' and ');

/** The title and text of one change: the in-app notice and the daily email (LAB-3751) say the same words. */
export function calendarChangeTexts(change: Pick<CalendarNoticeChange, 'kind' | 'fields' | 'before' | 'after'>): {
  title: string;
  description: string;
} {
  const state = shownState(change);
  switch (change.kind) {
    case PLEventCalendarChangeKind.NEW:
      return { title: `New event: ${state.name}`, description: `${days(state)}${where(state)}.` };
    // Not "cancelled": an event has no such state, and a deleted or rejected one may still take place.
    case PLEventCalendarChangeKind.REMOVED:
      return {
        title: `${state.name} was removed from Events`,
        description: `It was listed for ${days(state)}${where(state)}.`,
      };
    case PLEventCalendarChangeKind.UPDATED: {
      const day = otherYear(change) ? daysWithYear(state) : days(state);
      const when = change.fields.includes('time') && !state.isAllDay ? `${day}, ${times(state)}` : day;
      return {
        title: `${state.name} has a new ${list(change.fields)}`,
        description: `Now ${when}${where(state, {
          withAddress: change.fields.includes('place'),
          withCity: otherCity(change),
        })}.`,
      };
    }
  }
}

/** A removed event has no page any more, so its notice opens the member's calendars. */
export function calendarChangeNotice(recipientUid: string, change: CalendarNoticeChange): CreatePushNotificationDto {
  const removed = change.kind === PLEventCalendarChangeKind.REMOVED;
  return {
    category: PushNotificationCategory.EVENT,
    recipientUid,
    isPublic: false,
    ...calendarChangeTexts(change),
    link: removed ? CALENDARS_LINK : calendarEventLink(change.eventUid),
    linkText: removed ? 'View calendars' : 'View event',
    metadata: { trigger: 'event-calendar', change: change.kind, eventUid: change.eventUid },
  };
}

/** The last notice of a day that had more than the cap. No number: it would be wrong an hour later. */
export function calendarSummaryNotice(recipientUid: string): CreatePushNotificationDto {
  return {
    category: PushNotificationCategory.EVENT,
    recipientUid,
    isPublic: false,
    title: 'More changes in your calendars today',
    description: 'Open your calendars to see them.',
    link: CALENDARS_LINK,
    linkText: 'View calendars',
    metadata: { trigger: 'event-calendar', change: 'SUMMARY' },
  };
}

/** Later changes since the last Monday send (LAB-3794). Copy chosen on the ticket. */
export function calendarWeeklyNotice(recipientUid: string): CreatePushNotificationDto {
  return {
    category: PushNotificationCategory.EVENT,
    recipientUid,
    isPublic: false,
    title: 'New events this week',
    description: 'Open your calendars to see them.',
    link: CALENDARS_LINK,
    linkText: 'View calendars',
    metadata: { trigger: 'event-calendar', change: 'WEEKLY' },
  };
}
