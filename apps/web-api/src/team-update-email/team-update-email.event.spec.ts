import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import { TEAM_UPDATE_EVENT_CITY_MISS, TEAM_UPDATE_EVENT_WINDOW_DAYS } from './team-update-email.constants';
import {
  displayCity,
  eventDates,
  memberCityKey,
  teamUpdateEventCard,
  teamUpdateEventLine,
  teamUpdateEvents,
  type MemberPlace,
  type TeamUpdateEvent,
  type TeamUpdateEvents,
} from './team-update-email.event';

/** The events card (LAB-3661, by the reader's city in LAB-3670): the rule over the in-memory Prisma, which evaluates the real `where`. */

const NOW = new Date('2026-12-14T14:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (iso: string) => new Date(iso);

type Row = Record<string, unknown>;

const GATHERINGS: Row[] = [
  { uid: 'g-lisbon', location: 'Lisbon, Portugal', timezone: 'Europe/Lisbon' },
  { uid: 'g-tokyo', location: 'Tokyo', timezone: 'Asia/Tokyo' },
  { uid: 'g-online', location: 'Online', timezone: null },
  { uid: 'g-others', location: 'Others', timezone: null },
  { uid: 'g-online-lower', location: 'online', timezone: null },
  { uid: 'g-others-place', location: 'OTHERS, Earth', timezone: null },
  { uid: 'g-online-place', location: 'online, Earth', timezone: null },
  { uid: 'g-blank', location: ' , Nowhere', timezone: null },
  { uid: 'g-ny', location: 'new york, usa', timezone: 'America/New_York' },
  { uid: 'g-ny-upper', location: 'NEW YORK', timezone: 'America/New_York' },
  { uid: 'g-ny-title', location: 'New York, NY', timezone: 'America/New_York' },
  { uid: 'g-sf', location: 'San Francisco, CA', timezone: 'America/Los_Angeles' },
  { uid: 'g-pipe', location: 'A|B City', timezone: null },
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
const startsIn = (days: number, over: Row = {}): Row => ({ startDate: new Date(NOW.getTime() + days * DAY), ...over });

const read = (events: Row[], windowDays?: number | null) =>
  teamUpdateEvents(
    new InMemoryPrisma({ pLEvent: events, pLEventLocation: GATHERINGS }).client() as never,
    NOW,
    ...(windowDays === undefined ? [] : [windowDays])
  );
const uids = (events: TeamUpdateEvents) => events.all.map((e) => e.uid);
const byCity = (events: TeamUpdateEvents) =>
  Object.fromEntries([...events.byCity].map(([key, list]) => [key, list.map((e) => e.uid)]));
/** The card for a reader with this place, as `{ uid }`, `{ city, count }` or null. */
const card = async (
  events: Row[],
  place: MemberPlace | null,
  cityMiss?: 'static' | 'soonest-anywhere',
  windowDays?: number | null
) => {
  const result = teamUpdateEventCard(await read(events, windowDays), place, ...(cityMiss ? [cityMiss] : []));
  return result && 'count' in result ? result : result && { uid: result.uid };
};
const LISBON: MemberPlace = { city: 'Lisbon', metroArea: null, region: 'Lisbon', country: 'Portugal' };

describe('the events card events, read once per run (LAB-3661, LAB-3670)', () => {
  it('are the approved events in a city that have not started, soonest first, with what the line needs', async () => {
    const events = await read([event('later', { startDate: at('2026-12-28T09:00:00Z') }), event('soon')]);
    expect(events.all).toEqual([
      {
        uid: 'soon',
        name: 'Event soon',
        city: 'Lisbon',
        startDate: at('2026-12-21T09:00:00Z'),
        endDate: at('2026-12-23T18:00:00Z'),
        isAllDay: false,
        timezone: 'Europe/Lisbon',
      },
      expect.objectContaining({ uid: 'later', city: 'Lisbon' }),
    ]);
    expect(byCity(events)).toEqual({ lisbon: ['soon', 'later'] });
  });

  it.each<[string, Row]>([
    ['started already', { startDate: at('2026-12-13T09:00:00Z') }],
    ['starts right now', { startDate: NOW }],
    ['pending', { status: 'PENDING' }],
    ['rejected', { status: 'REJECTED' }],
    ['deleted', { isDeleted: true }],
    ['virtual', { format: 'VIRTUAL' }],
    ['in the Online gathering', { locationUid: 'g-online', format: 'HYBRID' }],
    ['in an "online" gathering', { locationUid: 'g-online-lower' }],
    ['in the "Others" gathering', { locationUid: 'g-others' }],
    ['in a gathering named "OTHERS, Earth"', { locationUid: 'g-others-place' }],
    ['in a gathering named "online, Earth"', { locationUid: 'g-online-place' }],
    ['with no gathering', { locationUid: null }],
    ['in a gathering with no city', { locationUid: 'g-blank' }],
  ])('leave out an event that is %s', async (_, over) => {
    const events = await read([event('early', { startDate: at('2026-12-15T09:00:00Z'), ...over }), event('soon')]);
    expect(uids(events)).toEqual(['soon']);
    expect(byCity(events)).toEqual({ lisbon: ['soon'] });
  });

  it('keep an event with no format, and a hybrid one', async () => {
    expect(
      uids(await read([event('z'), event('no-format', { format: null, startDate: at('2026-12-20T09:00:00Z') })]))
    ).toEqual(['no-format', 'z']);
    expect(uids(await read([event('hybrid', { format: 'HYBRID' })]))).toEqual(['hybrid']);
  });

  it('put the lower uid first of two that start together', async () => {
    const events = await read([event('b', { name: 'A first by name' }), event('a', { name: 'Z last by name' })]);
    expect(uids(events)).toEqual(['a', 'b']);
    expect(byCity(events)).toEqual({ lisbon: ['a', 'b'] });
  });

  it('name the city as the All Events page does, and group its spellings by lower case', async () => {
    const events = await read([
      event('ny-lower', { locationUid: 'g-ny', startDate: at('2026-12-16T09:00:00Z') }),
      event('ny-upper', { locationUid: 'g-ny-upper', startDate: at('2026-12-17T09:00:00Z') }),
      event('ny-title', { locationUid: 'g-ny-title', startDate: at('2026-12-18T09:00:00Z') }),
      event('lisbon'),
    ]);
    expect(events.all.map((e) => e.city)).toEqual(['New York', 'NEW YORK', 'New York', 'Lisbon']);
    expect(byCity(events)).toEqual({ 'new york': ['ny-lower', 'ny-upper', 'ny-title'], lisbon: ['lisbon'] });
  });

  it('take the gathering’s time zone when the event has none', async () => {
    const zones = await read([
      event('a', { timezone: null, locationUid: 'g-tokyo' }),
      event('b', { timezone: 'Europe/Paris', locationUid: 'g-tokyo' }),
    ]);
    expect(zones.all.map((e) => e.timezone)).toEqual(['Asia/Tokyo', 'Europe/Paris']);
  });

  it('are none when no event qualifies', async () => {
    expect(await read([])).toEqual({ all: [], byCity: new Map(), windowEnd: null });
    expect((await read([event('past', { startDate: at('2026-12-01T09:00:00Z') })])).all).toEqual([]);
  });

  it('have no window by default (TEAM_UPDATE_EVENT_WINDOW_DAYS is null)', async () => {
    expect(TEAM_UPDATE_EVENT_WINDOW_DAYS).toBeNull();
    const events = await read([event('far', startsIn(400))]);
    expect(uids(events)).toEqual(['far']);
    expect(events.windowEnd).toBeNull();
  });

  it('with a window of N days, still read every upcoming event, and end the window N days after now', async () => {
    const rows = [event('in-60', startsIn(60)), event('in-1', startsIn(1)), event('far', startsIn(400))];
    const events = await read(rows, 60);
    expect(uids(events)).toEqual(['in-1', 'in-60', 'far']);
    expect(byCity(events)).toEqual({ lisbon: ['in-1', 'in-60', 'far'] });
    expect(events.windowEnd).toEqual(new Date(NOW.getTime() + 60 * DAY));
  });
});

describe('the reader’s city key (LAB-3670, the frontend’s getMemberProfileCity and cityKeyOf)', () => {
  it.each<[string, MemberPlace | null | undefined, string | null]>([
    ['the city, in lower case', LISBON, 'lisbon'],
    ['the first comma part, trimmed', { city: '  New York , NY', country: 'USA' }, 'new york'],
    [
      'the metro area when there is no city',
      { city: null, metroArea: 'Kyiv', region: 'Kyiv Oblast', country: 'Ukraine' },
      'kyiv',
    ],
    ['the metro area when the city is blank', { city: '   ', metroArea: 'Kyiv', country: 'Ukraine' }, 'kyiv'],
    ['the city before the metro area', { city: 'Brooklyn', metroArea: 'New York', country: 'USA' }, 'brooklyn'],
    ['the region when there is no city or metro area', { region: 'Bavaria', country: 'Germany' }, 'bavaria'],
    ['the country last', { city: '', metroArea: '', region: null, country: 'Singapore' }, 'singapore'],
    ['nothing when the place is empty', { city: null, metroArea: ' ', region: '', country: '' }, null],
    ['nothing when the first part of the place is blank', { city: ' , Portugal', country: 'Portugal' }, null],
    ['nothing with no location', null, null],
    ['nothing with no member row', undefined, null],
  ])('is %s', (_, place, key) => {
    expect(memberCityKey(place)).toBe(key);
  });
});

describe('the reader’s events card (LAB-3670)', () => {
  /** Lisbon has `lisbon-1` and `lisbon-2`; the soonest event anywhere is `tokyo` (in Tokyo), then `sf`. */
  const ROWS = [
    event('tokyo', { locationUid: 'g-tokyo', startDate: at('2026-12-15T09:00:00Z') }),
    event('sf', { locationUid: 'g-sf', startDate: at('2026-12-16T09:00:00Z') }),
    event('lisbon-2', { startDate: at('2026-12-28T09:00:00Z') }),
    event('lisbon-1', { startDate: at('2026-12-21T09:00:00Z') }),
  ];

  it('is the one event in the reader’s city, not the soonest one anywhere', async () => {
    expect(await card(ROWS, { city: 'San Francisco', country: 'USA' })).toEqual({ uid: 'sf' });
    expect(await card(ROWS, { city: 'Tokyo', country: 'Japan' })).toEqual({ uid: 'tokyo' });
  });

  it('is "N upcoming events in City" for two or more, counting only that city’s events, with no cap', async () => {
    expect(await card(ROWS, LISBON)).toEqual({ city: 'Lisbon', count: 2 });
    const many = Array.from({ length: 7 }, (_, i) => event(`l${i}`, startsIn(i + 1)));
    expect(await card([...ROWS, ...many], { city: 'lisbon' })).toEqual({ city: 'Lisbon', count: 9 });
  });

  it('matches the city in any case, by the first comma part, and by the metro area', async () => {
    expect(await card(ROWS, { city: 'LISBON, Portugal', country: 'Portugal' })).toEqual({ city: 'Lisbon', count: 2 });
    expect(await card(ROWS, { city: null, metroArea: 'san francisco', country: 'USA' })).toEqual({ uid: 'sf' });
  });

  it('names the city as the soonest of its events spells it, the lower uid first on a tie', async () => {
    const ny = [
      event('b', { locationUid: 'g-ny-title', startDate: at('2026-12-20T09:00:00Z') }),
      event('a', { locationUid: 'g-ny-upper', startDate: at('2026-12-20T09:00:00Z') }),
      event('c', { locationUid: 'g-ny', startDate: at('2026-12-19T09:00:00Z') }),
    ];
    expect(await card(ny, { city: 'new york' })).toEqual({ city: 'New York', count: 3 });
    expect(await card(ny.slice(0, 2), { city: 'New York' })).toEqual({ city: 'NEW YORK', count: 2 });
  });

  it('is the static line (null) by default when the reader’s city has no event or the reader has no place', async () => {
    expect(TEAM_UPDATE_EVENT_CITY_MISS).toBe('static');
    expect(await card(ROWS, { city: 'Paris', country: 'France' })).toBeNull();
    expect(await card(ROWS, null)).toBeNull();
    expect(await card(ROWS, { city: ' ', country: '' })).toBeNull();
    expect(await card([], LISBON)).toBeNull();
    expect(teamUpdateEventCard(null, LISBON)).toBeNull();
  });

  it('never matches the reader to an event with no city', async () => {
    const online = [
      event('online', { locationUid: 'g-online-place' }),
      event('others', { locationUid: 'g-others-place' }),
    ];
    expect(await card(online, { city: 'Online' })).toBeNull();
    expect(await card(online, { city: 'others' })).toBeNull();
  });

  it('with "soonest-anywhere", is the soonest event anywhere when the city has none or the reader has no place', async () => {
    expect(await card(ROWS, { city: 'Paris', country: 'France' }, 'soonest-anywhere')).toEqual({ uid: 'tokyo' });
    expect(await card(ROWS, null, 'soonest-anywhere')).toEqual({ uid: 'tokyo' });
    // An event whose gathering names no city never fills the line: the soonest one that does.
    const blank = event('blank', { locationUid: 'g-blank', startDate: at('2026-12-14T15:00:00Z') });
    expect(await card([blank, ...ROWS], null, 'soonest-anywhere')).toEqual({ uid: 'tokyo' });
    expect(await card([], null, 'soonest-anywhere')).toBeNull();
    expect(teamUpdateEventCard(null, null, 'soonest-anywhere')).toBeNull();
  });

  it('with "soonest-anywhere", still shows the reader’s city when it has events', async () => {
    expect(await card(ROWS, LISBON, 'soonest-anywhere')).toEqual({ city: 'Lisbon', count: 2 });
    expect(await card(ROWS, { city: 'San Francisco' }, 'soonest-anywhere')).toEqual({ uid: 'sf' });
  });

  it('keeps the event fields for the one-event line', async () => {
    const result = teamUpdateEventCard(await read(ROWS), { city: 'Tokyo' });
    expect(result).toEqual(expect.objectContaining({ uid: 'tokyo', name: 'Event tokyo', city: 'Tokyo' }));
  });

  describe('with a window of 60 days', () => {
    const tokyoIn = (days: number) => event('tokyo', { locationUid: 'g-tokyo', ...startsIn(days) });

    it('counts every upcoming event in the city when 2 or more start in the window: the page lists them all', async () => {
      const rows = [event('in-1', startsIn(1)), event('in-60', startsIn(60)), event('in-61', startsIn(61))];
      expect(await card(rows, LISBON, undefined, 60)).toEqual({ city: 'Lisbon', count: 3 });
    });

    it('is the one event that starts in the window, however many start later', async () => {
      const rows = [event('in-1', startsIn(1)), event('in-61', startsIn(61)), event('in-90', startsIn(90))];
      expect(await card(rows, LISBON, undefined, 60)).toEqual({ uid: 'in-1' });
      // The window ends exactly 60 days after now: a start then is in it, a millisecond later is not.
      const edge = [
        event('in-60', startsIn(60)),
        event('after', { startDate: new Date(NOW.getTime() + 60 * DAY + 1) }),
      ];
      expect(await card(edge, LISBON, undefined, 60)).toEqual({ uid: 'in-60' });
    });

    it('is the miss rule when no event in the city starts in the window', async () => {
      const rows = [event('in-61', startsIn(61)), event('in-90', startsIn(90)), tokyoIn(5)];
      expect(await card(rows, LISBON, undefined, 60)).toBeNull();
      expect(await card(rows, LISBON, 'soonest-anywhere', 60)).toEqual({ uid: 'tokyo' });
      // The soonest event anywhere fills the line only when it starts in the window too.
      const late = [event('in-61', startsIn(61)), tokyoIn(70)];
      expect(await card(late, LISBON, 'soonest-anywhere', 60)).toBeNull();
      expect(await card(late, null, 'soonest-anywhere', 60)).toBeNull();
      expect(await card(late, null, 'soonest-anywhere', null)).toEqual({ uid: 'in-61' });
    });
  });

  it('keeps a city with a "|" or spaces as it is: the link encodes it', async () => {
    const pipe = [event('p1', { locationUid: 'g-pipe' }), event('p2', { locationUid: 'g-pipe' })];
    expect(await card(pipe, { city: 'a|b city' })).toEqual({ city: 'A|B City', count: 2 });
  });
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
