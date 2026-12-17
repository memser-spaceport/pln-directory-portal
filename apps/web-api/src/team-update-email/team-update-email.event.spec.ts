import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import {
  displayCity,
  eventDates,
  nextTeamUpdateEvent,
  teamUpdateEventLine,
  type TeamUpdateEvent,
} from './team-update-email.event';

/** The events card's event (LAB-3661): the rule over the in-memory Prisma, which evaluates the real `where`. */

const NOW = new Date('2026-12-14T14:00:00Z');
const at = (iso: string) => new Date(iso);

type Row = Record<string, unknown>;

const GATHERINGS: Row[] = [
  { uid: 'g-lisbon', location: 'Lisbon, Portugal', timezone: 'Europe/Lisbon' },
  { uid: 'g-tokyo', location: 'Tokyo', timezone: 'Asia/Tokyo' },
  { uid: 'g-online', location: 'Online', timezone: null },
  { uid: 'g-others', location: 'Others', timezone: null },
  { uid: 'g-blank', location: ' , Nowhere', timezone: null },
  { uid: 'g-ny', location: 'new york, usa', timezone: 'America/New_York' },
];

/** An approved in-person event in Lisbon, Dec 21–23. */
const event = (uid: string, over: Row = {}): Row => ({
  uid,
  name: `Event ${uid}`,
  status: 'APPROVED',
  isDeleted: false,
  format: 'IN_PERSON',
  startDate: at('2026-12-21T09:00:00Z'),
  endDate: at('2026-12-23T18:00:00Z'),
  isAllDay: false,
  timezone: 'Europe/Lisbon',
  locationUid: 'g-lisbon',
  ...over,
});

const pick = (events: Row[]) =>
  nextTeamUpdateEvent(new InMemoryPrisma({ pLEvent: events, pLEventLocation: GATHERINGS }).client() as never, NOW);

describe('the events card event (LAB-3661)', () => {
  it('is the soonest approved event in a city that has not started', async () => {
    expect(await pick([event('later', { startDate: at('2026-12-28T09:00:00Z') }), event('soon')])).toEqual({
      uid: 'soon',
      name: 'Event soon',
      city: 'Lisbon',
      startDate: at('2026-12-21T09:00:00Z'),
      endDate: at('2026-12-23T18:00:00Z'),
      isAllDay: false,
      timezone: 'Europe/Lisbon',
    });
  });

  // Each of these starts before the event that qualifies, so a rule that lets it through picks it.
  it.each<[string, Row]>([
    ['started already', { startDate: at('2026-12-13T09:00:00Z') }],
    ['starts right now', { startDate: NOW }],
    ['pending', { status: 'PENDING' }],
    ['rejected', { status: 'REJECTED' }],
    ['deleted', { isDeleted: true }],
    ['virtual', { format: 'VIRTUAL' }],
    ['in the Online gathering', { locationUid: 'g-online', format: 'HYBRID' }],
    ['in the "Others" gathering', { locationUid: 'g-others' }],
    ['with no gathering', { locationUid: null }],
    ['in a gathering with no city', { locationUid: 'g-blank' }],
  ])('skips an event that is %s', async (_, over) => {
    const early = event('early', { startDate: at('2026-12-15T09:00:00Z'), ...over });
    const result = await pick([early, event('soon')]);
    expect(over.locationUid === 'g-blank' ? result : result?.uid).toBe(
      // The soonest one names no city: the card has its static line, rather than a later event.
      over.locationUid === 'g-blank' ? null : 'soon'
    );
  });

  it('keeps an event with no format, and a hybrid one', async () => {
    expect((await pick([event('no-format', { format: null }), event('z')]))?.uid).toBe('no-format');
    expect((await pick([event('hybrid', { format: 'HYBRID' })]))?.uid).toBe('hybrid');
  });

  it('takes the lower uid of two that start together', async () => {
    expect((await pick([event('b', { name: 'A first by name' }), event('a', { name: 'Z last by name' })]))?.uid).toBe(
      'a'
    );
  });

  it('names the city as the All Events page does: an all lower-case name title-cased', async () => {
    expect((await pick([event('ny', { locationUid: 'g-ny' })]))?.city).toBe('New York');
  });

  it.each([
    ['new york', 'New York'],
    ['miami beach', 'Miami Beach'],
    ['saint-étienne', 'Saint-Étienne'],
    ['Lisbon', 'Lisbon'],
    ['McLean', 'McLean'],
    ['NEW YORK', 'NEW YORK'],
    ['san Diego', 'san Diego'],
  ])('displays the city %j as %j (the frontend’s toDisplayCity)', (city, shown) => {
    expect(displayCity(city)).toBe(shown);
  });

  it('is null when no event qualifies', async () => {
    expect(await pick([])).toBeNull();
    expect(await pick([event('past', { startDate: at('2026-12-01T09:00:00Z') })])).toBeNull();
  });

  it('takes the gathering’s time zone when the event has none', async () => {
    expect((await pick([event('e', { timezone: null, locationUid: 'g-tokyo' })]))?.timezone).toBe('Asia/Tokyo');
    expect((await pick([event('e', { timezone: 'Europe/Paris', locationUid: 'g-tokyo' })]))?.timezone).toBe(
      'Europe/Paris'
    );
  });
});

describe('the events card dates (LAB-3661)', () => {
  const dates = (startDate: string, endDate: string, over: Partial<TeamUpdateEvent> = {}) =>
    eventDates({ startDate: at(startDate), endDate: at(endDate), isAllDay: false, timezone: 'UTC', ...over });

  it.each([
    ['in one month', '2026-12-21T09:00:00Z', '2026-12-23T18:00:00Z', 'Dec 21–23'],
    ['across months', '2026-12-30T09:00:00Z', '2027-01-02T18:00:00Z', 'Dec 30 – Jan 2'],
    ['across months of one year', '2027-03-30T09:00:00Z', '2027-04-02T18:00:00Z', 'Mar 30 – Apr 2'],
    ['on one day', '2026-12-21T09:00:00Z', '2026-12-21T18:00:00Z', 'Dec 21'],
    ['in the same month of another year', '2026-12-21T09:00:00Z', '2027-12-23T18:00:00Z', 'Dec 21 – Dec 23'],
  ])('reads %s', (_, start, end, expected) => {
    expect(dates(start, end)).toBe(expected);
  });

  it('reads the days in the event’s time zone, not UTC', () => {
    // 23:30 UTC on Dec 20 is already Dec 21 in Tokyo; 20:00 UTC on Dec 23 is still Dec 23 in Los Angeles.
    expect(dates('2026-12-20T23:30:00Z', '2026-12-23T10:00:00Z', { timezone: 'Asia/Tokyo' })).toBe('Dec 21–23');
    expect(dates('2026-12-21T17:00:00Z', '2026-12-24T03:00:00Z', { timezone: 'America/Los_Angeles' })).toBe(
      'Dec 21–23'
    );
    expect(dates('2026-12-21T17:00:00Z', '2026-12-24T03:00:00Z')).toBe('Dec 21–24');
  });

  it('reads an all-day event, stored from the start of its first day to the end of its last, in its zone', () => {
    // Dec 21–22 all day in Tokyo: 15:00 UTC on Dec 20 to 14:59:59.999 UTC on Dec 22.
    const tokyo = { timezone: 'Asia/Tokyo', isAllDay: true };
    expect(dates('2026-12-20T15:00:00.000Z', '2026-12-22T14:59:59.999Z', tokyo)).toBe('Dec 21–22');
    expect(dates('2026-12-20T15:00:00.000Z', '2026-12-21T14:59:59.999Z', tokyo)).toBe('Dec 21');
  });

  it('ends a timed event that ends at midnight on the day before, and only a timed one', () => {
    // pln-events: Jun 2 00:00 to Jun 3 00:00 in Paris is one day.
    const paris = { timezone: 'Europe/Paris' };
    expect(dates('2027-06-01T22:00:00Z', '2027-06-02T22:00:00Z', paris)).toBe('Jun 2');
    expect(dates('2027-06-01T22:00:00Z', '2027-06-03T22:00:00Z', paris)).toBe('Jun 2–3');
    expect(dates('2027-06-01T22:00:00Z', '2027-06-03T22:00:00Z', { ...paris, isAllDay: true })).toBe('Jun 2–4');
    // One minute past midnight is the next day.
    expect(dates('2027-06-01T22:00:00Z', '2027-06-02T22:01:00Z', paris)).toBe('Jun 2–3');
    // An event of no length at midnight is that day.
    expect(dates('2027-06-01T22:00:00Z', '2027-06-01T22:00:00Z', paris)).toBe('Jun 2');
  });

  it('reads an event with no zone or an unknown one in UTC, and an end before the start as one day', () => {
    expect(dates('2026-12-20T23:30:00Z', '2026-12-21T01:00:00Z', { timezone: null })).toBe('Dec 20–21');
    const logged = jest.spyOn(console, 'error').mockImplementation();
    expect(dates('2026-12-20T23:30:00Z', '2026-12-21T01:00:00Z', { timezone: 'Mars/Base' })).toBe('Dec 20–21');
    // Not handed to moment, which would log "no data for Mars/Base" on every email.
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
    expect(dates('2026-12-21T09:00:00Z', '2026-12-20T09:00:00Z')).toBe('Dec 21');
  });

  it('writes the line with the name, the city and the dates', () => {
    const line = teamUpdateEventLine({
      uid: 'e',
      name: 'FIL Dev Summit',
      city: 'Lisbon',
      startDate: at('2026-12-21T09:00:00Z'),
      endDate: at('2026-12-23T18:00:00Z'),
      isAllDay: false,
      timezone: 'Europe/Lisbon',
    });
    expect(line).toEqual({ lead: 'FIL Dev Summit is in Lisbon on ', dates: 'Dec 21–23' });
  });
});
