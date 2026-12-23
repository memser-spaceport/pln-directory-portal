import moment from 'moment-timezone';
import { countryCodeOf } from './pl-event-regions';

/**
 * When the calendar emails go (LAB-3751). The member's zone only decides WHEN: the weekly email on Monday 08:00 their
 * time, the border between "right away" and "wait for Monday", and their day for the cap. Dates and times in an email
 * are in the event's own zone.
 */

/** The weekly email (S3): Monday (ISO weekday 1) from 08:00 in the member's zone, until that Monday ends. */
export const CALENDAR_WEEKLY_SEND = { isoWeekday: 1, hour: 8 } as const;

/** No location, or one we cannot place: the zone of the team-update email's cron. */
export const CALENDAR_EMAIL_FALLBACK_ZONE = 'America/New_York';

export type MemberPlace = { country: string | null; latitude: number | null; longitude: number | null } | null;

/** Each zone's main point (lat/long) and countries, from moment-timezone's own data: no new dependency. */
type ZoneMeta = {
  zones: Record<string, { name: string; lat: number; long: number }>;
  countries: Record<string, { zones: string[] }>;
};
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ZONE_META: ZoneMeta = require('moment-timezone/data/meta/latest.json');
const ZONE_POINTS = Object.values(ZONE_META.zones);

/** Great-circle distance in km. */
function distanceKm(lat1: number, long1: number, lat2: number, long2: number): number {
  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(long2 - long1) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
}

/** A zone's UTC offsets in January and July: two zones with the same pair keep the same clock all year. */
const clockOf = (zone: string) =>
  `${moment.tz('2027-01-15T12:00:00Z', zone).utcOffset()}/${moment.tz('2027-07-15T12:00:00Z', zone).utcOffset()}`;
const peopleIn = (zone: string) => moment.tz.zone(zone)?.population ?? 0;

/**
 * The member's zone, guessed from their profile location (LAB-3751 review: by place, not by an offset that moves with
 * summer time). The zone point nearest to the member, in any country, gives the clock (its offsets in January and
 * July); the zone of the member's country with that clock is the answer, the one more people live in when there are
 * several. When the country has no zone with that clock, its nearest zone point. No point: the country's first zone.
 * No country, or none we know: `CALENDAR_EMAIL_FALLBACK_ZONE`.
 *
 * Measured on 66 cities with known zones: 63 right. Wrong: Kansas City (Eastern), San Antonio (Mountain), Calgary
 * (Arizona), as the nearest zone point is across a zone line; they get the email an hour early or late.
 */
export function memberEmailZone(place: MemberPlace): string {
  const code = countryCodeOf(place?.country);
  const zones = code ? ZONE_META.countries[code]?.zones ?? moment.tz.zonesForCountry(code) ?? [] : [];
  if (!zones.length) return CALENDAR_EMAIL_FALLBACK_ZONE;
  const { latitude, longitude } = place ?? {};
  if (
    zones.length === 1 ||
    latitude === null ||
    latitude === undefined ||
    longitude === null ||
    longitude === undefined
  ) {
    return zones[0];
  }
  const nearest = (points: { name: string; lat: number; long: number }[]) =>
    points.reduce(
      (best, point) => {
        const km = distanceKm(latitude, longitude, point.lat, point.long);
        return km < best.km ? { name: point.name, km } : best;
      },
      { name: '', km: Infinity }
    ).name;
  const clock = clockOf(nearest(ZONE_POINTS));
  const sameClock = zones.filter((zone) => clockOf(zone) === clock).sort((a, b) => peopleIn(b) - peopleIn(a));
  if (sameClock.length) return sameClock[0];
  return nearest(zones.flatMap((zone) => (ZONE_META.zones[zone] ? [ZONE_META.zones[zone]] : []))) || zones[0];
}

/**
 * The member's next weekly send: the first Monday 08:00 in their zone after `now`. THE border for both jobs: a new
 * event, or a change whose old or new start is before it, goes right away; later ones wait for that weekly email.
 */
export function nextWeeklySend(zone: string, now: Date): Date {
  const local = moment.tz(now, zone);
  const candidate = local
    .clone()
    .isoWeekday(CALENDAR_WEEKLY_SEND.isoWeekday)
    .startOf('day')
    .hour(CALENDAR_WEEKLY_SEND.hour);
  if (!candidate.isAfter(local)) candidate.add(1, 'week');
  return candidate.toDate();
}

/**
 * The weekly email's window for this member now: open from Monday 08:00 to the end of that Monday in their zone, so a
 * deploy or an outage at 08:00 loses nothing. `key` is the send key of that week (ISO week of the local date).
 */
export function weeklyWindow(zone: string, now: Date): { open: boolean; key: string } {
  const local = moment.tz(now, zone);
  return {
    open: local.isoWeekday() === CALENDAR_WEEKLY_SEND.isoWeekday && local.hour() >= CALENDAR_WEEKLY_SEND.hour,
    key: `weekly:${local.format('GGGG-[W]WW')}`,
  };
}

/**
 * This week's weekly send in the member's zone: Monday 08:00 of the ISO week `now` is in. The weekly email of that week
 * carries only items written before it; later ones wait for next Monday (LAB-3751 review).
 */
export function thisWeeklySend(zone: string, now: Date): Date {
  return moment
    .tz(now, zone)
    .isoWeekday(CALENDAR_WEEKLY_SEND.isoWeekday)
    .startOf('day')
    .hour(CALENDAR_WEEKLY_SEND.hour)
    .toDate();
}

/** The start of the member's day, for the cap on right-away emails. */
export function localDayStart(zone: string, now: Date): Date {
  return moment.tz(now, zone).startOf('day').toDate();
}

/** The hourly run's own key part: `2027-01-11T14`, UTC. */
export const hourKey = (now: Date) => now.toISOString().slice(0, 13);
