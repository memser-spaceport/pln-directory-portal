import { PLEventCalendarChangeKind, PushNotificationCategory } from '@prisma/client';
import moment from 'moment-timezone';
import type { CreatePushNotificationDto } from '../push-notifications/push-notifications.service';
import { displayCity, eventDates } from '../team-update-email/team-update-email.event';
import { CalendarChangeField, CalendarEventState, shownState, zoneOf } from './pl-event-calendar-changes';

/**
 * The in-app notices about events in a member's calendars (LAB-3751). All copy is here.
 *
 * PRIVACY: a private calendar's name is its owner's only. A notice is built from the event alone: no calendar, and not
 * which one matched, may be named in its text, link or metadata. Keep calendars out of these functions' arguments.
 */

const CALENDARS_LINK = '/events/calendars';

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

/** " in Lisbon", " at Rua X 1, Lisbon", " online", or nothing. */
function where(state: CalendarEventState, withAddress: boolean): string {
  if (state.online) return ' online';
  if (withAddress && state.address) return ` at ${state.address}`;
  const city = displayCity(state.city);
  return city ? ` in ${city}` : '';
}

/** "date", "date and place". */
const list = (fields: CalendarChangeField[]) => fields.join(' and ');

function texts(change: CalendarNoticeChange): { title: string; description: string } {
  const state = shownState(change);
  switch (change.kind) {
    case PLEventCalendarChangeKind.NEW:
      return { title: `New event: ${state.name}`, description: `${days(state)}${where(state, false)}.` };
    case PLEventCalendarChangeKind.CANCELLED:
      return {
        title: `${state.name} is cancelled`,
        description: `It was planned for ${days(state)}${where(state, false)}.`,
      };
    case PLEventCalendarChangeKind.UPDATED: {
      const when = change.fields.includes('time') && !state.isAllDay ? `${days(state)}, ${times(state)}` : days(state);
      return {
        title: `${state.name} has a new ${list(change.fields)}`,
        description: `Now ${when}${where(state, change.fields.includes('place'))}.`,
      };
    }
  }
}

/** A cancelled event has no page any more, so its notice opens the member's calendars. */
export function calendarChangeNotice(recipientUid: string, change: CalendarNoticeChange): CreatePushNotificationDto {
  const cancelled = change.kind === PLEventCalendarChangeKind.CANCELLED;
  return {
    category: PushNotificationCategory.EVENT,
    recipientUid,
    isPublic: false,
    ...texts(change),
    link: cancelled ? CALENDARS_LINK : `/events/all?event=${change.eventUid}`,
    linkText: cancelled ? 'View calendars' : 'View event',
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
