import { cityOf } from '../pl-events/pl-event-detail';
import { EVENT_FOCUS_AREA_NAMES } from './team-events-email.constants';

/**
 * Pure helpers of F3 (LAB-3599): which events match a team by city or focus area, and how an event's place and dates
 * read in the email. Kept out of the service so they can be tested without Prisma.
 *
 * The rule follows the data seen on dev: a team's location is free text ("San Francisco, United States"); a gathering is
 * mostly a city, but also a country ("USA", "India") or "Others", and then only the venue address has the city; an
 * event's tags mix the portal's codes ("FA3") with free text ("AI", "Privacy").
 */

export type F3Team = {
  uid: string;
  name: string;
  accessLevel: string | null;
  location: string | null;
  locations: string[];
  teamFocusAreas: Array<{ focusArea: { title: string }; ancestorArea: { title: string } }>;
};

export type F3Event = {
  uid: string;
  name: string;
  startDate: Date;
  endDate: Date;
  timezone: string | null;
  format: string | null;
  tags: string[];
  venueAddress: string | null;
  location: { location: string; timezone: string | null } | null;
  pLEventLocationAssociation: { city: string | null } | null;
};

export type F3Match = {
  event: F3Event;
  matchedBy: 'city' | 'focus-area';
  /** The place the email names: a city when one is known, else the gathering; null for an online event or no place. */
  place: string | null;
};

/** "  Zürich " and "zurich" compare equal. */
function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Countries that are also one city: their name stays a city. */
const CITY_STATES = ['Singapore', 'Monaco', 'Luxembourg', 'Gibraltar', 'Djibouti', 'San Marino'].map(normalize);

const COUNTRY_SHORT_NAMES = ['USA', 'US', 'U.S.', 'America', 'United States of America', 'UK', 'U.K.', 'UAE'];

/** English country names, as ICU has them, plus the short forms people type. */
const COUNTRY_NAMES: ReadonlySet<string> = (() => {
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const names = letters
    .flatMap((a) => letters.map((b) => regions.of(`${a}${b}`)))
    .filter((name): name is string => Boolean(name));
  const countries = new Set([...names, ...COUNTRY_SHORT_NAMES].map(normalize));
  CITY_STATES.forEach((name) => countries.delete(name));
  return countries;
})();

/** The events app's catch-all gathering. */
const NO_PLACE = 'others';

/** The comparable city of a place label, up to its first comma; null for none, "Others" or a country. */
export function cityKey(label: string | null | undefined): string | null {
  const key = normalize(cityOf(label) ?? '');
  return !key || key === NO_PLACE || COUNTRY_NAMES.has(key) ? null : key;
}

/** The city keys in a venue address: every comma-separated part without its words that have a digit (number, postcode). */
function addressCityKeys(address: string | null): string[] {
  return (address ?? '')
    .split(',')
    .map((part) =>
      cityKey(
        part
          .split(/\s+/)
          .filter((word) => !/\d/.test(word))
          .join(' ')
      )
    )
    .filter((key): key is string => key !== null);
}

/** The team's own spelling of its city, when the event is in it; null when it is not. An online event is in no city. */
function sharedCity(team: F3Team, event: F3Event): string | null {
  if (event.format === 'VIRTUAL') return null;
  const eventKeys = new Set([
    cityKey(event.location?.location),
    cityKey(event.pLEventLocationAssociation?.city),
    ...addressCityKeys(event.venueAddress),
  ]);
  const label = [team.location, ...team.locations].find((place) => {
    const key = cityKey(place);
    return key !== null && eventKeys.has(key);
  });
  return cityOf(label);
}

function sharesFocusArea(team: F3Team, event: F3Event): boolean {
  const areas = new Set(
    team.teamFocusAreas.flatMap((area) => [normalize(area.focusArea.title), normalize(area.ancestorArea.title)])
  );
  return event.tags.some((tag) => areas.has(normalize(EVENT_FOCUS_AREA_NAMES[tag.trim().toUpperCase()] ?? tag)));
}

/** "lisbon" → "Lisbon"; a name with any capital stays as it is (the All Events page does the same). */
function capitalized(name: string): string {
  return name === name.toLowerCase() ? name.replace(/(^|[\s-])(\p{L})/gu, (start) => start.toUpperCase()) : name;
}

function placeOf(event: F3Event, teamCity: string | null): string | null {
  if (event.format === 'VIRTUAL') return null;
  const gathering = cityOf(event.location?.location);
  // A country or "Others" says little: name the city when the event has one.
  const place = cityKey(gathering)
    ? gathering
    : cityOf(event.pLEventLocationAssociation?.city) ?? teamCity ?? gathering;
  return place && normalize(place) !== NO_PLACE ? capitalized(place) : null;
}

/** The team's matching events: city matches first, each soonest first. */
export function matchEvents(team: F3Team, events: F3Event[]): F3Match[] {
  const matches: F3Match[] = [];
  for (const event of events) {
    const city = sharedCity(team, event);
    if (city === null && !sharesFocusArea(team, event)) continue;
    matches.push({ event, matchedBy: city === null ? 'focus-area' : 'city', place: placeOf(event, city) });
  }
  return matches.sort(compareMatches);
}

/** City before focus area, then the sooner event. Also ranks a lead's teams, by their first match. */
export function compareMatches(a: F3Match, b: F3Match): number {
  return (
    Number(b.matchedBy === 'city') - Number(a.matchedBy === 'city') ||
    a.event.startDate.getTime() - b.event.startDate.getTime() ||
    a.event.name.localeCompare(b.event.name)
  );
}

type CalendarDay = { year: string; month: string; day: string };

function dayFormat(timezone: string | null): Intl.DateTimeFormat {
  const options = { year: 'numeric', month: 'short', day: 'numeric' } as const;
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: timezone || 'UTC' });
  } catch {
    // A stored zone that is not an IANA name.
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' });
  }
}

function calendarDay(date: Date, format: Intl.DateTimeFormat): CalendarDay {
  const parts = format.formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return { year: part('year'), month: part('month'), day: part('day') };
}

/**
 * The event's days in its own time zone, else its gathering's, else UTC: the tile ("Dec", "9") and the range
 * ("Dec 9", "Dec 9–11", "Feb 27–Mar 2").
 */
export function eventDates(event: Pick<F3Event, 'startDate' | 'endDate' | 'timezone' | 'location'>) {
  const format = dayFormat(event.timezone || event.location?.timezone || null);
  const start = calendarDay(event.startDate, format);
  const end = calendarDay(event.endDate, format);
  const first = `${start.month} ${start.day}`;
  const last = `${end.month} ${end.day}`;
  let range = `${first}–${last}`;
  if (start.year === end.year && start.month === end.month) {
    range = start.day === end.day ? first : `${first}–${end.day}`;
  }
  return { month: start.month, day: start.day, range };
}
