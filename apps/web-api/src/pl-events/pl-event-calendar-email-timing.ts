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

/**
 * The member's zone, guessed from their profile location: the zones of their country, then the one whose UTC offset
 * now is closest to the longitude's (longitude / 15 hours), the larger one on a tie, so San Francisco is America/Los_Angeles and Boston is
 * America/New_York. No country or no zone for it: `CALENDAR_EMAIL_FALLBACK_ZONE`. No new dependency: moment-timezone
 * lists a country's zones, `countryCodeOf` reads the country name.
 */
export function memberEmailZone(place: MemberPlace, at: Date): string {
  const code = countryCodeOf(place?.country);
  const zones = code ? moment.tz.zonesForCountry(code) ?? [] : [];
  if (!zones.length) return CALENDAR_EMAIL_FALLBACK_ZONE;
  if (zones.length === 1 || place?.longitude === null || place?.longitude === undefined) return zones[0];
  const wanted = (place.longitude / 15) * 60;
  // The closest offset; on a tie (Detroit and New York) the zone more people live in.
  const people = (zone: string) => moment.tz.zone(zone)?.population ?? 0;
  let best = zones[0];
  let bestGap = Infinity;
  for (const zone of zones) {
    const gap = Math.abs(moment.tz(at, zone).utcOffset() - wanted);
    if (gap < bestGap || (gap === bestGap && people(zone) > people(best))) {
      best = zone;
      bestGap = gap;
    }
  }
  return best;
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

/** The start of the member's day, for the cap on right-away emails. */
export function localDayStart(zone: string, now: Date): Date {
  return moment.tz(now, zone).startOf('day').toDate();
}

/** The hourly run's own key part: `2027-01-11T14`, UTC. */
export const hourKey = (now: Date) => now.toISOString().slice(0, 13);
