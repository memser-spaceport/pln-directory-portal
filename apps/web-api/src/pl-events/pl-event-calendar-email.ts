import moment from 'moment-timezone';
import {
  button,
  COLORS,
  emailShell,
  escapeHtml,
  font,
  link,
  MANAGE_PREFERENCES_TEXT,
  row,
  spacer,
  UNSUBSCRIBE_TEXT,
} from '../job-match/emails/email-layout';
import { webUiBase } from '../job-openings/job-openings-url';
import { displayCity } from '../team-update-email/team-update-email.event';
import { CalendarEventState, shownDays, zoneOf } from './pl-event-calendar-changes';
import { CALENDARS_LINK, calendarEventLink } from './pl-event-calendar-notice';
import { CALENDAR_EMAIL_LIST_CAP } from './pl-event-calendar-notifications.constants';

/**
 * The calendar emails (LAB-3751, Figma 13642:1002): S1 "New in X" and S2 "X has a new date", sent right away, and S3
 * "New events this week" (subject "This week in your calendars"), every Monday morning. The shell, logo and "Manage
 * preferences" / "Unsubscribe" are the activation emails'; the reason the member gets the email is in the body, above
 * the sign-off.
 *
 * Dates and times are in the event's own zone, as on the event page and in the in-app notices. "this Wednesday" is
 * counted in that zone too.
 *
 * PRIVACY: a calendar is named only when the reader may open it now (its owner, a public calendar, a focus area or a
 * city). The caller decides that and passes names only for those; an event that reached the reader through a calendar
 * that may not be named shows no chip and the copy says "your calendars".
 */

export const CALENDAR_EMAIL_UTM = 'utm_source=calendar_email&utm_medium=email';

const withUtm = (path: string) => `${webUiBase()}${path}${path.includes('?') ? '&' : '?'}${CALENDAR_EMAIL_UTM}`;

/**
 * One calendar as an email names it. `name` null: the reader may not see it named. `id` tells two unnamed calendars
 * apart (the same one on two events is one); it is never shown.
 */
export type CalendarEmailCalendar = { name: string | null; own: boolean; id?: string };

/** The weekly email's words that changed in review (LAB-3791, Vova 2026-12-23). Change them here only. */
export const CALENDAR_EMAIL_COPY = {
  /** The link to Email preferences (`/settings/email#event-calendars`), in the weekly and combined emails. */
  changeFrequency: 'Change frequency',
  /** The weekly email's subject before the counts: kept. */
  weeklySubject: 'This week in your calendars',
  /** The weekly email's heading (it was the subject's words). */
  weeklyHeading: 'New events this week',
  /** The weekly email's subline, after the counts ("1 new event and 1 update"): kept. */
  weeklySubline: (counts: string) => `${counts} since last Monday.`,
} as const;

/** One event as the emails show it: the event now, and what the reader last knew for a change. */
export type CalendarEmailEvent = {
  uid: string;
  state: CalendarEventState;
  /** "PL Neurotech": the first host as the event page shows it. */
  hostedBy: string | null;
  /** The event's banner when it is an https PNG or JPEG, else null (`calendarEmailCover` then draws the art). */
  banner: string | null;
  /** The calendars that brought it, nameable ones first. */
  calendars: CalendarEmailCalendar[];
};

export type CalendarEmailUpdate = CalendarEmailEvent & {
  change: 'DATE' | 'TIME' | 'PLACE' | 'REMOVED';
  /** The event as the reader last knew it. */
  before: CalendarEventState;
};

export type CalendarEmailLinks = {
  /** Footer "Unsubscribe": every calendar email off. */
  stopAll: string;
  /** "Unsubscribe from X": that calendar's emails off (S1, S2). */
  stopCalendar: string;
};

export type CalendarEmailContent = { subject: string; preheader: string; html: string; text: string };

// ---------------------------------------------------------------------------------------------------------------
// Pictures

/** The static art sets (frontend `public/images/email/`): one per focus area, and the brand set for the rest. */
export const CALENDAR_EMAIL_COVER_SETS = ['fa1', 'fa2', 'fa3', 'fa4', 'brand'] as const;
export const CALENDAR_EMAIL_COVERS_PER_SET = 4;

/** FNV-1a, so an event gets the same picture in every email. */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A banner the email may show: https, and PNG or JPEG (Gmail shows no SVG, older Outlook no WebP). */
export function emailSafeBanner(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && /\.(png|jpe?g)$/i.test(parsed.pathname) ? url : null;
  } catch {
    return null;
  }
}

/**
 * The generated art for an event: the set of its lead focus area (else the brand set), and one of its pictures by the
 * event's uid. `wide` sits on top of the S1/S2 card, `square` is the S3 thumbnail. A logo is never a cover.
 */
export function calendarEmailCover(event: Pick<CalendarEmailEvent, 'uid' | 'state'>): { wide: string; square: string } {
  const lead = event.state.facets.focus.map((code) => code.toLowerCase()).find((code) => /^fa[1-4]$/.test(code));
  const set = lead ?? 'brand';
  const n = (hash(event.uid) % CALENDAR_EMAIL_COVERS_PER_SET) + 1;
  const base = `${webUiBase()}/images/email/email-event-cover-${set}-${n}`;
  return { wide: `${base}-wide@2x.jpg`, square: `${base}-square@3x.jpg` };
}

export const CALENDAR_EMAIL_ICONS = {
  calendar: 'email-icon-calendar-grey@3x.png',
  calendarChanged: 'email-icon-calendar-blank@3x.png',
  pin: 'email-icon-map-pin@2x.png',
  pinChanged: 'email-icon-map-pin-blue@3x.png',
} as const;

const iconUrl = (name: keyof typeof CALENDAR_EMAIL_ICONS) =>
  `${webUiBase()}/images/email/${CALENDAR_EMAIL_ICONS[name]}`;

// ---------------------------------------------------------------------------------------------------------------
// Dates, in the event's zone

const zoned = (state: CalendarEventState) => shownDays(state);

/** "Wednesday, January 13"; "Wednesday, January 13 – Friday, January 15" for more days. */
function longDays(state: CalendarEventState): string {
  const { first, last } = zoned(state);
  return first.isSame(last, 'day')
    ? first.format('dddd, MMMM D')
    : `${first.format('dddd, MMMM D')} – ${last.format('dddd, MMMM D')}`;
}

/** "Wed, Jan 13"; "Wed, Jan 13 – Fri, Jan 15". */
function shortDays(state: CalendarEventState): string {
  const { first, last } = zoned(state);
  return first.isSame(last, 'day')
    ? first.format('ddd, MMM D')
    : `${first.format('ddd, MMM D')} – ${last.format('ddd, MMM D')}`;
}

/** "Jan 13"; "Jan 13–15". */
function plainDays(state: CalendarEventState): string {
  const { first, last } = zoned(state);
  if (first.isSame(last, 'day')) return first.format('MMM D');
  return first.isSame(last, 'month')
    ? `${first.format('MMM D')}–${last.format('D')}`
    : `${first.format('MMM D')} – ${last.format('MMM D')}`;
}

/** "6:30 – 9:00 PM PST", "11:00 AM – 1:00 PM CET", "All day". */
function timeRange(state: CalendarEventState): string {
  if (state.isAllDay) return 'All day';
  const zone = zoneOf(state.timezone);
  const start = moment.tz(state.startDate, zone);
  const end = moment.tz(state.endDate, zone);
  const abbr = zoneAbbr(start);
  const sameHalf = start.format('A') === end.format('A') && start.isSame(end, 'day');
  return `${start.format(sameHalf ? 'h:mm' : 'h:mm A')} – ${end.format('h:mm A')}${abbr ? ` ${abbr}` : ''}`;
}

/** "6:30 PM". */
function startTime(state: CalendarEventState): string {
  return state.isAllDay ? 'All day' : moment.tz(state.startDate, zoneOf(state.timezone)).format('h:mm A');
}

/** The time a TIME change names: the start, or the whole range when the start stayed and the end moved. */
function changedTime(state: CalendarEventState, other: CalendarEventState): string {
  return startTime(state) === startTime(other) ? timeRange(state) : startTime(state);
}

/** "PST" where the zone has a name; "UTC+1" where moment only knows the offset ("+01"). */
function zoneAbbr(at: moment.Moment): string {
  const abbr = at.format('z');
  if (/^[A-Z]{2,5}$/.test(abbr)) return abbr;
  const offset = at
    .format('Z')
    .replace(/^([+-])0?(\d+):(\d\d)$/, (_all, sign, hours, minutes) =>
      minutes === '00' ? `${sign}${hours}` : `${sign}${hours}:${minutes}`
    );
  return `UTC${offset}`;
}

/** "today", "tomorrow", "this Wednesday" for the 6 days after, else null; in the event's zone. */
function soonWord(state: CalendarEventState, now: Date): string | null {
  const { first } = zoned(state);
  const today = moment.tz(now, first.tz() ?? 'UTC').startOf('day');
  const days = first.clone().startOf('day').diff(today, 'days');
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days > 1 && days < 7) return `this ${first.format('dddd')}`;
  return null;
}

const venueOf = (state: CalendarEventState): string | null => (state.online ? 'Online' : state.address);
const cityOf = (state: CalendarEventState): string | null => (state.online ? null : displayCity(state.city));
/** "San Francisco", else the venue, else "Online". */
const placeWord = (state: CalendarEventState): string => cityOf(state) ?? venueOf(state) ?? 'Online';

/** Lower-case words, without accents or punctuation: "Dubai - United Arab Emirates" → dubai, united, arab, emirates. */
const placeWords = (text: string): string[] =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/**
 * The city, unless the venue already names it as whole words, with any separator ("1 Market St, San Francisco",
 * "Dubai - United Arab Emirates"). "Dubaian Tower" does not name Dubai.
 */
function cityAfterVenue(state: CalendarEventState): string | null {
  const city = cityOf(state);
  const venue = venueOf(state);
  if (!city || !venue) return city;
  const words = placeWords(venue);
  const cityWords = placeWords(city);
  const named = words.some((_, at) => cityWords.every((word, i) => words[at + i] === word));
  return named ? null : city;
}
/** "1 Market St, San Francisco": the venue, then the city when the venue does not name it; else "Online". */
const fullPlace = (state: CalendarEventState): string =>
  [venueOf(state), cityAfterVenue(state)].filter(Boolean).join(', ') || 'Online';

/**
 * Whether two states read as the same place in an email ("1 Market St" and "1 Market St, San Francisco" in San
 * Francisco): then the emails tell no place change, though the scan's rule saw one.
 */
export const samePlaceWords = (a: CalendarEventState, b: CalendarEventState): boolean =>
  placeWords(fullPlace(a)).join(' ') === placeWords(fullPlace(b)).join(' ');

// ---------------------------------------------------------------------------------------------------------------
// Words

/** "Neurotech", "Neurotech and Berlin", "Neurotech, Berlin and AI". */
function calendarList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The combined email's reason, as on develop (LAB-3791 leaves that email out): every named calendar of the email,
 * "Neurotech, Berlin and 2 other" from 4 on, always "You’re subscribed to".
 */
function combinedReason(calendars: CalendarEmailCalendar[]): string {
  const names = named(calendars);
  const list =
    names.length <= 3 ? calendarList(names) : `${names.slice(0, 2).join(', ')} and ${names.length - 2} other`;
  return `You’re subscribed to ${
    names.length ? `the ${list} calendar${names.length === 1 ? '' : 's'}` : 'event calendars'
  }`;
}

/**
 * Each calendar once. A named one by its name (two calendars with one name read as one: "the Berlin calendar", not
 * "the Berlin and Berlin calendars"); an unnamed one by its `id`, and without an id it counts on its own.
 */
function distinctCalendars(calendars: CalendarEmailCalendar[]): CalendarEmailCalendar[] {
  const seen = new Set<string>();
  return calendars.filter((calendar) => {
    const id = calendar.name !== null ? `name:${calendar.name}` : calendar.id ? `id:${calendar.id}` : null;
    if (id === null) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

const named = (calendars: CalendarEmailCalendar[]) =>
  Array.from(new Set(calendars.map((calendar) => calendar.name).filter((name): name is string => !!name)));

/**
 * The weekly email's reason sentence start: the calendars that brought something into this email (LAB-3791). Up to 3 are named in
 * full; from 4 on the first 2, then "and N other calendars". A calendar the reader may not see named is never named but
 * counts in N, so the sentence does not say fewer calendars than there are. "You created" for own calendars only,
 * "You’re subscribed to" for followed ones only, "You subscribed to or created" for both.
 */
function calendarsReason(calendars: CalendarEmailCalendar[]): string {
  const all = distinctCalendars(calendars);
  const names = named(all);
  // Owners too, as on develop and in Figma.
  const verb = 'You’re subscribed to';
  const shown = all.length <= 3 ? names : names.slice(0, 2);
  const others = all.length - shown.length;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (!shown.length) return `${verb} ${all.length === 1 ? 'an event calendar' : plural(all.length, 'event calendar')}`;
  if (!others) return `${verb} the ${calendarList(shown)} calendar${shown.length === 1 ? '' : 's'}`;
  if (shown.length === 1) return `${verb} the ${shown[0]} calendar and ${plural(others, 'other')}`;
  return `${verb} the ${shown.join(', ')} and ${plural(others, 'other calendar')}`;
}

/** The calendar S1 and S2 name in the heading and the reason line: the first one the reader may see named. */
function leadCalendar(event: CalendarEmailEvent): CalendarEmailCalendar | null {
  return event.calendars.find((calendar) => calendar.name) ?? null;
}

const EMAIL_PROMISE = 'so we email you about new events and updates to existing ones.';

/**
 * S1/S2, as on develop: "You’re subscribed to the Neurotech calendar, so we …" / "You created the Neurotech calendar,
 * so we …", the one calendar the heading names and "Unsubscribe from Neurotech" stops.
 */
function instantReason(calendar: CalendarEmailCalendar | null): { sentence: string; unsubscribe: string } {
  if (!calendar?.name) {
    return {
      sentence: `You’re subscribed to an event calendar, ${EMAIL_PROMISE}`,
      unsubscribe: 'Unsubscribe from this calendar',
    };
  }
  return {
    sentence: `${calendar.own ? 'You created' : 'You’re subscribed to'} the ${
      calendar.name
    } calendar, ${EMAIL_PROMISE}`,
    unsubscribe: `Unsubscribe from ${calendar.name}`,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// S1: new event

export type NewEventEmailArgs = {
  event: CalendarEmailEvent;
  now: Date;
  links: CalendarEmailLinks;
};

/** S1. Heading only: no line on why it did not wait for Monday (LAB-3752). */
export function newEventEmail(args: NewEventEmailArgs): CalendarEmailContent {
  const { event, now } = args;
  const { state } = event;
  const calendar = leadCalendar(event);
  const soon = soonWord(state, now);
  const when = soon ?? plainDays(state);
  // The subject says "New in X", the heading "New event in X" (Figma 13642:1002).
  const heading = calendar?.name ? `New event in ${calendar.name}` : 'New event in your calendars';
  const subject = `${calendar?.name ? `New in ${calendar.name}` : 'New event'}: ${state.name}, ${when}`;
  const preheader = [
    `${plainDays(state)}${state.isAllDay ? '' : `, ${startTime(state)}`}`,
    cityOf(state) ? ` in ${cityOf(state)}` : state.online ? ' online' : '',
    event.hostedBy ? `, hosted by ${event.hostedBy}` : '',
    '.',
  ].join('');
  return instantEmail({
    subject,
    preheader,
    heading,
    pill: { text: 'New', color: COLORS.link },
    event,
    rows: eventRows(state, null),
    calendar,
    links: args.links,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// S2: a changed or removed event

export type UpdatedEventEmailArgs = {
  event: CalendarEmailUpdate;
  now: Date;
  links: CalendarEmailLinks;
};

/** What changed, as S2's heading, subject and preview text say it. */
function updateWords(event: CalendarEmailUpdate, now: Date) {
  const { state, before, change } = event;
  const name = state.name;
  const wasSoon = soonWord(before, now);
  // Nothing stayed the same (date, time and place in one edit): no sentence.
  const sameAs = (parts: string[]) =>
    parts.length === 2
      ? `${parts[0]} and ${parts[1].toLowerCase()} are the same.`
      : parts.length === 1
      ? `${parts[0]} is the same.`
      : '';
  switch (change) {
    case 'DATE':
      return {
        heading: `${name} has a new date`,
        subject: `New date: ${name} is now ${plainDays(state)}`,
        preheader: `It was ${wasSoon ? `${wasSoon}, ` : ''}${plainDays(before)}. ${sameAs(
          unchanged(event, ['Time', 'Place'])
        )}`,
      };
    case 'TIME':
      return {
        heading: `${name} has a new time`,
        subject: `New time: ${name} is now ${changedTime(state, before)}`,
        preheader: `It was ${changedTime(before, state)}. ${sameAs(unchanged(event, ['Date', 'Place']))}`,
      };
    case 'PLACE': {
      const city = cityOf(state);
      const moved = city && city !== cityOf(before);
      return {
        heading: moved ? `${name} has moved to ${city}` : `${name} has a new place`,
        subject: moved ? `New place: ${name} has moved to ${city}` : `New place: ${name}`,
        preheader: `It was ${before.online ? 'online' : `at ${fullPlace(before)}`}. ${sameAs(
          unchanged(event, ['Date', 'Time'])
        )}`,
      };
    }
    case 'REMOVED':
      return {
        heading: `${name} was removed from Events`,
        subject: `${name} was removed from Events`,
        preheader: `It was listed for ${plainDays(before)}${cityOf(before) ? ` in ${cityOf(before)}` : ''}.`,
      };
  }
}

/** The parts that did not change, from `candidates`; a part that changed as well is dropped. */
function unchanged(event: CalendarEmailUpdate, candidates: ('Date' | 'Time' | 'Place')[]): string[] {
  const changed = changedParts(event);
  const kept = candidates.filter((part) => !changed.has(part));
  return kept.length ? kept : [];
}

function changedParts(event: Pick<CalendarEmailUpdate, 'state' | 'before'>): Set<'Date' | 'Time' | 'Place'> {
  const { state, before } = event;
  const parts = new Set<'Date' | 'Time' | 'Place'>();
  if (longDays(state) !== longDays(before)) parts.add('Date');
  if (timeRange(state) !== timeRange(before)) parts.add('Time');
  if (venueOf(state) !== venueOf(before) || cityOf(state) !== cityOf(before) || state.online !== before.online) {
    parts.add('Place');
  }
  return parts;
}

export function updatedEventEmail(args: UpdatedEventEmailArgs): CalendarEmailContent {
  const { event, now } = args;
  const words = updateWords(event, now);
  const removed = event.change === 'REMOVED';
  // Heading only: no line on why it did not wait for Monday (LAB-3752).
  return instantEmail({
    subject: words.subject,
    preheader: words.preheader.replace(/\s+$/, ''),
    heading: words.heading,
    pill: removed ? { text: 'Removed', color: COLORS.meta } : { text: 'Updated', color: '#d9480f' },
    event,
    rows: eventRows(event.state, removed ? null : event.before, removed),
    calendar: leadCalendar(event),
    links: args.links,
    removed,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// S1 and S2 layout

type InfoRow = {
  icon: keyof typeof CALENDAR_EMAIL_ICONS;
  lines: { text: string; struck?: boolean; strong?: boolean }[];
};

/** The card's two rows: when, and where. With `before`, a changed line is followed by the old one, struck through. */
function eventRows(state: CalendarEventState, before: CalendarEventState | null, struckAll = false): InfoRow[] {
  const changed = before ? changedParts({ state, before }) : new Set();
  const when: InfoRow = {
    icon: changed.has('Date') || changed.has('Time') ? 'calendarChanged' : 'calendar',
    lines: [
      { text: longDays(state), strong: true, struck: struckAll },
      ...(before && changed.has('Date') ? [{ text: longDays(before), struck: true }] : []),
      { text: timeRange(state), struck: struckAll },
      ...(before && changed.has('Time') ? [{ text: timeRange(before), struck: true }] : []),
    ],
  };
  const venue = venueOf(state);
  const city = cityAfterVenue(state);
  const where: InfoRow = {
    icon: changed.has('Place') ? 'pinChanged' : 'pin',
    lines: [
      ...(venue ? [{ text: venue, strong: true, struck: struckAll }] : []),
      ...(city ? [{ text: city, strong: !venue, struck: struckAll }] : []),
      ...(before && changed.has('Place') ? [{ text: fullPlace(before), struck: true }] : []),
    ],
  };
  return where.lines.length ? [when, where] : [when];
}

function instantEmail(args: {
  subject: string;
  preheader: string;
  heading: string;
  pill: { text: string; color: string };
  event: CalendarEmailEvent;
  rows: InfoRow[];
  calendar: CalendarEmailCalendar | null;
  links: CalendarEmailLinks;
  removed?: boolean;
}): CalendarEmailContent {
  const { event } = args;
  const eventUrl = withUtm(args.removed ? CALENDARS_LINK : calendarEventLink(event.uid));
  const buttonText = args.removed ? 'See your calendars' : 'View event';
  const reason = instantReason(args.calendar);
  const cover = event.banner ?? calendarEmailCover(event).wide;

  const blocks = [
    headingBlock(args.heading, null),
    spacer(24),
    eventCard({ ...args, cover, eventUrl }),
    spacer(24),
    button(eventUrl, buttonText, { fullOnPhone: true }),
    spacer(24),
    reasonLine(reason.sentence, args.links.stopCalendar, reason.unsubscribe),
  ];
  const html = emailShell({
    title: args.subject,
    preheader: args.preheader,
    rawRows: [row(blocks.join('\n'), { padding: '8px 60px 8px 60px', align: 'center', phonePadding: 'wide' })],
    stopUrl: args.links.stopAll,
    activationPreferencesUrl: preferencesUrl(),
    footerReason: null,
  });
  const text = [
    args.heading,
    '',
    `${args.pill.text}: ${event.state.name}`,
    ...(event.hostedBy ? [`Hosted by ${event.hostedBy}`] : []),
    ...args.rows.flatMap((info) => info.lines.map((line) => (line.struck ? `Was: ${line.text}` : line.text))),
    '',
    `${buttonText}: ${eventUrl}`,
    '',
    `${reason.sentence} ${reason.unsubscribe}: ${args.links.stopCalendar}`,
    ...textFooter(args.links),
  ].join('\n');
  return { subject: args.subject, preheader: args.preheader, html, text };
}

function headingBlock(title: string, sub: string | null): string {
  return `<p style="margin: 16px 0 0 0; text-align: center; ${font({
    size: 20,
    line: 28,
    weight: 600,
    color: COLORS.title,
    tracking: -0.4,
  })}">${escapeHtml(title)}</p>${
    sub
      ? `<p style="margin: 6px 0 0 0; text-align: center; ${font({
          size: 15,
          line: 22,
          color: COLORS.meta,
        })}">${escapeHtml(sub)}</p>`
      : ''
  }`;
}

/** The S1/S2 card: the picture with its pill, the name, "Hosted by", then when and where. */
function eventCard(args: {
  event: CalendarEmailEvent;
  pill: { text: string; color: string };
  rows: InfoRow[];
  cover: string;
  eventUrl: string;
}): string {
  const { event } = args;
  const lineStyle = (line: InfoRow['lines'][number]) =>
    line.struck
      ? `${font({ size: 14, line: 20, color: COLORS.caption })} text-decoration: line-through;`
      : font({ size: 14, line: 20, weight: line.strong ? 500 : 400, color: line.strong ? COLORS.title : COLORS.meta });
  const infoRows = args.rows
    .map(
      (info, index) => `<tr>
          <td width="28" valign="top" style="width: 28px; padding: ${index ? 14 : 0}px 0 0 0;"><img src="${escapeHtml(
        iconUrl(info.icon)
      )}" width="18" height="18" alt="" style="display: block; width: 18px; height: 18px; border: 0; margin-top: 1px;" /></td>
          <td valign="top" style="padding: ${index ? 14 : 0}px 0 0 0;">${info.lines
        .map((line) => `<p style="margin: 0; ${lineStyle(line)}">${escapeHtml(line.text)}</p>`)
        .join('')}</td>
        </tr>`
    )
    .join('\n');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%; border: 1px solid ${
    COLORS.divider
  }; border-radius: 12px; border-collapse: separate; overflow: hidden;">
  <tr>
    <td style="padding: 0; border-radius: 12px 12px 0 0; overflow: hidden;">
      <a href="${escapeHtml(args.eventUrl)}" style="text-decoration: none; display: block;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
          <tr>
            <td background="${escapeHtml(
              args.cover
            )}" bgcolor="#f3c4d6" valign="top" height="200" style="height: 200px; background-image: url('${escapeHtml(
    args.cover
  )}'); background-size: cover; background-position: right bottom; border-radius: 12px 12px 0 0; padding: 12px;">
              <span style="display: inline-block; background-color: #ffffff; border-radius: 999px; padding: 3px 10px; ${font(
                {
                  size: 12,
                  line: 16,
                  weight: 500,
                  color: args.pill.color,
                }
              )}">${escapeHtml(args.pill.text)}</span>
            </td>
          </tr>
        </table>
      </a>
    </td>
  </tr>
  <tr>
    <td align="left" class="email-card" style="padding: 18px 20px 20px 20px; text-align: left;">
      <p style="margin: 0; ${font({
        size: 17,
        line: 24,
        weight: 600,
        color: COLORS.title,
        tracking: -0.3,
      })}">${escapeHtml(event.state.name)}</p>
      ${
        event.hostedBy
          ? `<p style="margin: 2px 0 0 0; ${font({ size: 13, line: 18, color: COLORS.muted })}">Hosted by ${escapeHtml(
              event.hostedBy
            )}</p>`
          : ''
      }
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%; margin-top: 16px;">
        ${infoRows}
      </table>
    </td>
  </tr>
</table>`;
}

function reasonLine(sentence: string, href: string, linkText: string): string {
  return `<p style="margin: 0; text-align: center; ${font({ size: 13, line: 20, color: COLORS.meta })}">${escapeHtml(
    sentence
  )} ${link(href, escapeHtml(linkText), { size: 13, line: 20 })}</p>`;
}

const preferencesUrl = () => withUtm('/settings/email');

function textFooter(links: CalendarEmailLinks): string[] {
  return [
    '',
    'Cheers,',
    'The LabOS Team',
    '',
    `${MANAGE_PREFERENCES_TEXT}: ${preferencesUrl()}`,
    `${UNSUBSCRIBE_TEXT}: ${links.stopAll}`,
    '',
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// S3: the weekly email (also the combined email of urgent items, in the same layout)

export type WeeklyEmailArgs = {
  added: CalendarEmailEvent[];
  updated: CalendarEmailUpdate[];
  /** The calendars set to Weekly that this email covers, for the reason line; nameable ones get named. */
  calendars: CalendarEmailCalendar[];
  /** "See your calendars": `CALENDARS_LINK`, as the in-app notices (one constant for both). */
  calendarsUrl: string;
  changeFrequencyUrl: string;
  links: Pick<CalendarEmailLinks, 'stopAll'>;
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Sorted by date: soonest first. */
const byDate = <T extends { state: CalendarEventState }>(events: T[]) =>
  [...events].sort((a, b) => a.state.startDate.localeCompare(b.state.startDate));

/** S3, every Monday morning. */
export function weeklyEmail(args: WeeklyEmailArgs): CalendarEmailContent {
  return listEmail(args, {
    subject: (counts) => `${CALENDAR_EMAIL_COPY.weeklySubject}: ${counts.join(', ')}`,
    heading: CALENDAR_EMAIL_COPY.weeklyHeading,
    sub: (counts) => CALENDAR_EMAIL_COPY.weeklySubline(counts.join(' and ')),
    promise: 'so every Monday we email you about new events and updates to existing ones.',
    reason: calendarsReason,
  });
}

/**
 * The combined email (no design yet, flagged for Polina): the right-away items past the day's cap, sent at the next
 * hourly run in the weekly layout.
 */
export function combinedEmail(args: WeeklyEmailArgs): CalendarEmailContent {
  return listEmail(args, {
    subject: (counts) => `More from your calendars: ${counts.join(', ')}`,
    heading: 'More from your calendars',
    sub: (counts) => `${counts.join(' and ')} that couldn’t wait for Monday.`,
    promise: EMAIL_PROMISE,
    reason: combinedReason,
  });
}

function listEmail(
  args: WeeklyEmailArgs,
  copy: {
    subject: (counts: string[]) => string;
    heading: string;
    sub: (counts: string[]) => string;
    promise: string;
    reason: (calendars: CalendarEmailCalendar[]) => string;
  }
): CalendarEmailContent {
  const allAdded = byDate(args.added);
  const allUpdated = byDate(args.updated);
  if (!allAdded.length && !allUpdated.length) throw new Error('A calendar list email needs at least one event');
  // At most CALENDAR_EMAIL_LIST_CAP rows in all: removals first (a removed event is not on the page "And N more"
  // links, LAB-3751 review r2, C), then new events, then the other updates. Removals over the cap go into "And N more"
  // too: 60 removed rows made 111 KB, and Gmail clips at about 102 KB, hiding the unsubscribe link. The counts still say
  // all (an import week can bring 200).
  const removed = allUpdated.filter((event) => event.change === 'REMOVED').slice(0, CALENDAR_EMAIL_LIST_CAP);
  const changed = allUpdated.filter((event) => event.change !== 'REMOVED');
  const room = CALENDAR_EMAIL_LIST_CAP - removed.length;
  const added = allAdded.slice(0, room);
  const updated = byDate([...removed, ...changed.slice(0, room - added.length)]);
  const more = allAdded.length + allUpdated.length - added.length - updated.length;
  const counts = [
    ...(allAdded.length ? [plural(allAdded.length, 'new event', 'new events')] : []),
    ...(allUpdated.length ? [plural(allUpdated.length, 'update', 'updates')] : []),
  ];
  const subject = copy.subject(counts);
  const heading = copy.heading;
  const sub = copy.sub(counts);
  const previewParts = [
    ...added.map((event) => event.state.name),
    ...updated.map((event) => updatePhrase(event)),
    ...(more ? [`${more} more`] : []),
  ];
  const preheader =
    previewParts.length === 1
      ? `${previewParts[0]}.`
      : `${previewParts.slice(0, -1).join(', ')} and ${previewParts[previewParts.length - 1]}.`;

  const reason = `${copy.reason(args.calendars)}, ${copy.promise}`;

  const blocks = [
    headingBlock(heading, sub),
    ...(added.length
      ? [
          spacer(24),
          section(
            'New events',
            added.map((event) => weeklyRow(event, null))
          ),
        ]
      : []),
    ...(updated.length
      ? [
          spacer(24),
          section(
            'Updated',
            updated.map((event) => weeklyRow(event, event))
          ),
        ]
      : []),
    ...(more
      ? [
          spacer(16),
          `<p style="margin: 0; ${font({ size: 14, line: 20, color: COLORS.meta })}">${link(
            args.calendarsUrl,
            escapeHtml(moreText(more)),
            { size: 14, line: 20 }
          )}</p>`,
        ]
      : []),
    spacer(24),
    `<div style="text-align: center;">${button(args.calendarsUrl, 'See your calendars', { fullOnPhone: true })}</div>`,
    spacer(24),
    reasonLine(reason, args.changeFrequencyUrl, CALENDAR_EMAIL_COPY.changeFrequency),
  ];
  const html = emailShell({
    title: subject,
    preheader,
    rawRows: [row(blocks.join('\n'), { padding: '8px 60px 8px 60px', align: 'left', phonePadding: 'wide' })],
    stopUrl: args.links.stopAll,
    activationPreferencesUrl: preferencesUrl(),
    footerReason: null,
  });
  const textRow = (event: CalendarEmailEvent, update: CalendarEmailUpdate | null) => {
    const lines = weeklyLines(event, update);
    return [
      event.state.name,
      lines.map((line) => line.map((part) => (part.struck ? `(was ${part.text})` : part.text)).join(' ')).join(' · '),
      ...(named(event.calendars).length ? [named(event.calendars).join(', ')] : []),
      `${update?.change === 'REMOVED' ? 'See your calendars' : 'View event'}: ${rowUrl(event, update)}`,
      '',
    ];
  };
  const text = [
    heading,
    sub,
    '',
    ...(added.length ? ['New events', '', ...added.flatMap((event) => textRow(event, null))] : []),
    ...(updated.length ? ['Updated', '', ...updated.flatMap((event) => textRow(event, event))] : []),
    ...(more ? [`${moreText(more)}: ${args.calendarsUrl}`, ''] : []),
    `See your calendars: ${args.calendarsUrl}`,
    '',
    `${reason} ${CALENDAR_EMAIL_COPY.changeFrequency}: ${args.changeFrequencyUrl}`,
    ...textFooter({ stopAll: args.links.stopAll, stopCalendar: '' }),
  ].join('\n');
  return { subject, preheader, html, text };
}

const moreText = (more: number) => `And ${more} more`;

/** "a new date for BCI Builders Night", for the preview text. */
function updatePhrase(event: CalendarEmailUpdate): string {
  switch (event.change) {
    case 'DATE':
      return `a new date for ${event.state.name}`;
    case 'TIME':
      return `a new time for ${event.state.name}`;
    case 'PLACE':
      return `a new place for ${event.state.name}`;
    case 'REMOVED':
      return `${event.state.name} removed from Events`;
  }
}

const rowUrl = (event: CalendarEmailEvent, update: CalendarEmailUpdate | null) =>
  withUtm(update?.change === 'REMOVED' ? CALENDARS_LINK : calendarEventLink(event.uid));

type Part = { text: string; strong?: boolean; struck?: boolean };

/**
 * A row's lines under the name. New: "Wed, Jan 27 · Berlin". Updated: the changed part in bold with the old one struck
 * through ("Wed, Jan 20 ~~Wed, Jan 13~~"), then what did not change ("San Francisco").
 */
function weeklyLines(event: CalendarEmailEvent, update: CalendarEmailUpdate | null): Part[][] {
  const { state } = event;
  if (!update) return [[{ text: `${shortDays(state)} · ${placeWord(state)}` }]];
  const { before } = update;
  switch (update.change) {
    case 'DATE':
      return [
        [
          { text: shortDays(state), strong: true },
          { text: shortDays(before), struck: true },
        ],
        [{ text: placeWord(state) }],
      ];
    case 'TIME':
      return [
        [
          { text: `${shortDays(state)} · ${changedTime(state, before)}`, strong: true },
          { text: changedTime(before, state), struck: true },
        ],
        [{ text: placeWord(state) }],
      ];
    case 'PLACE': {
      // The same city: show the whole place, so the new and old values differ (never "San Francisco (was San
      // Francisco)").
      const sameCity = placeWord(state) === placeWord(before);
      const word = sameCity ? fullPlace : placeWord;
      return [
        [{ text: shortDays(state) }],
        [
          { text: word(state), strong: true },
          { text: word(before), struck: true },
        ],
      ];
    }
    case 'REMOVED':
      return [
        [{ text: 'Removed from Events', strong: true }],
        [{ text: `${shortDays(before)} · ${placeWord(before)}`, struck: true }],
      ];
  }
}

function weeklyRow(event: CalendarEmailEvent, update: CalendarEmailUpdate | null): string {
  const href = rowUrl(event, update);
  const thumb = calendarEmailCover(event).square;
  const lines = weeklyLines(event, update)
    .map(
      (parts) =>
        `<p style="margin: 2px 0 0 0;">${parts
          .map((part) =>
            part.struck
              ? `<span style="${font({
                  size: 13,
                  line: 18,
                  color: COLORS.caption,
                })} text-decoration: line-through;">${escapeHtml(part.text)}</span>`
              : `<span style="${font({
                  size: 13,
                  line: 18,
                  weight: part.strong ? 600 : 400,
                  color: part.strong ? COLORS.title : COLORS.meta,
                })}">${escapeHtml(part.text)}</span>`
          )
          .join('&nbsp;&nbsp;')}</p>`
    )
    .join('');
  const chips = named(event.calendars)
    .map(
      (name) =>
        `<span style="display: inline-block; margin: 6px 4px 0 0; padding: 2px 8px; border-radius: 6px; background-color: #f1f5f9; ${font(
          { size: 12, line: 16, weight: 500, color: COLORS.meta }
        )}">${escapeHtml(name)}</span>`
    )
    .join('');
  return `<td style="padding: 14px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
        <tr>
          <td width="56" valign="top" style="width: 56px;"><a href="${escapeHtml(
            href
          )}" style="text-decoration: none;"><img src="${escapeHtml(
    thumb
  )}" width="40" height="40" alt="" style="display: block; width: 40px; height: 40px; border: 0; border-radius: 8px;" /></a></td>
          <td valign="top" style="text-align: left;">
            <a href="${escapeHtml(href)}" style="text-decoration: none; ${font({
    size: 15,
    line: 22,
    weight: 500,
    color: COLORS.title,
    tracking: -0.2,
  })}">${escapeHtml(event.state.name)}</a>
            ${lines}
            ${chips ? `<div>${chips}</div>` : ''}
          </td>
        </tr>
      </table>
    </td>`;
}

/** "New events" / "Updated", then the rows in one bordered box, a rule between rows. */
function section(title: string, rawRows: string[]): string {
  return `<p style="margin: 0 0 10px 0; text-align: left; ${font({
    size: 14,
    line: 20,
    weight: 600,
    color: COLORS.title,
  })}">${escapeHtml(title)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%; border: 1px solid ${
    COLORS.divider
  }; border-radius: 12px; border-collapse: separate;">
  ${rawRows
    .map((raw, index) =>
      index
        ? `<tr>${raw.replace(
            '<td style="padding: 14px 16px;">',
            `<td style="padding: 14px 16px; border-top: 1px solid ${COLORS.divider};">`
          )}</tr>`
        : `<tr>${raw}</tr>`
    )
    .join('\n  ')}
</table>`;
}
