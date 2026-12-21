// The controller's MembersService is stubbed: its own imports reach heavy graphs, and this read never uses it.
jest.mock('../members/members.service', () => ({ MembersService: class {} }));

import {
  PL_EVENT_CALENDAR_FILTER_VALUE_MAX,
  ResponsePLEventFacetsSchema,
} from 'libs/contracts/src/schema/pl-event-calendar';
import { InMemoryPrisma } from './fixtures/in-memory-prisma';
import { PLEventCalendarsController } from './pl-event-calendars.controller';
import { PLEventCalendarsService } from './pl-event-calendars.service';
import { eventFacets, EventFacetsRow } from './pl-event-facets';

/** LAB-3712: every city and host name on visible events, with the number of events. */

const PAST = '2024-03-01T10:00:00Z';
const LATER = '2025-06-01T10:00:00Z';
const UPCOMING = '2099-01-01T10:00:00Z';

type Extra = { start?: string; host?: string | null; storedHost?: string; coHosts?: string[] };

/** One event row. `gathering` is the gathering's stored name; null is an event with no gathering. */
function event(gathering: string | null, extra: Extra = {}): EventFacetsRow {
  return {
    startDate: new Date(extra.start ?? PAST),
    hostName: extra.host ?? null,
    additionalInfo: {
      details: {
        host: extra.storedHost ? { name: extra.storedHost, logo: null } : null,
        coHosts: (extra.coHosts ?? []).map((name) => ({ name, logo: null })),
      },
    },
    location: gathering === null ? null : { location: gathering },
  };
}

/** The answer must not depend on the order the database returns rows in. */
function inBothOrders(rows: EventFacetsRow[]) {
  const answer = eventFacets(rows);
  expect(eventFacets([...rows].reverse())).toEqual(answer);
  return answer;
}

describe('eventFacets: cities', () => {
  it('takes the city part of the gathering name and counts its events', () => {
    const { cities } = eventFacets([event('Lisbon, Portugal'), event(' Lisbon '), event('Denver, CO, United States')]);
    expect(cities).toEqual([
      { name: 'Lisbon', count: 2 },
      { name: 'Denver', count: 1 },
    ]);
  });

  it.each([
    'Online',
    'online',
    ' ONLINE ',
    'Online, Worldwide',
    'Others',
    'others',
    'Others, United States',
    '',
    ' , X',
  ])('gathering "%s" is no city', (gathering) => {
    expect(eventFacets([event(gathering)]).cities).toEqual([]);
  });

  it.each(['Test gathering', ' test GATHERING ', 'Test gathering, Portugal'])(
    'the test gathering "%s" is no city, and its hosts still count',
    (gathering) => {
      expect(eventFacets([event(gathering, { host: 'Test Host', coHosts: ['Test Co-host'] })])).toEqual({
        cities: [],
        hosts: [
          { name: 'Test Co-host', count: 1 },
          { name: 'Test Host', count: 1 },
        ],
      });
    }
  );

  it('only the exact name is hidden: "Test gathering 2" and "Test City" are cities', () => {
    expect(eventFacets([event('Test gathering 2'), event('Test City'), event('Test gathering')]).cities).toEqual([
      { name: 'Test City', count: 1 },
      { name: 'Test gathering 2', count: 1 },
    ]);
  });

  it('an event with no gathering has no city, and its host still counts', () => {
    expect(eventFacets([event(null, { host: 'Annex Labs' })])).toEqual({
      cities: [],
      hosts: [{ name: 'Annex Labs', count: 1 }],
    });
  });

  it('keeps the casing of a city spelled one way only', () => {
    expect(eventFacets([event('lisbon')]).cities).toEqual([{ name: 'lisbon', count: 1 }]);
  });
});

describe('eventFacets: hosts', () => {
  it('counts the host and the co-hosts', () => {
    const { hosts } = eventFacets([
      event(null, { host: 'Protocol Labs', coHosts: ['BlueYard'] }),
      event(null, { host: 'BlueYard' }),
    ]);
    expect(hosts).toEqual([
      { name: 'BlueYard', count: 2 },
      { name: 'Protocol Labs', count: 1 },
    ]);
  });

  it('the hostName column wins over the stored host, and falls back to it when empty', () => {
    const { hosts } = eventFacets([
      event(null, { host: 'Column Host', storedHost: 'Stored Host' }),
      event(null, { host: null, storedHost: 'Fallback Host' }),
      event(null, { host: '  ', storedHost: 'Fallback Host' }),
    ]);
    expect(hosts).toEqual([
      { name: 'Fallback Host', count: 2 },
      { name: 'Column Host', count: 1 },
    ]);
  });

  it('a stored comma list stays one name', () => {
    expect(eventFacets([event(null, { host: 'BlueYard, Protocol Labs' })]).hosts).toEqual([
      { name: 'BlueYard, Protocol Labs', count: 1 },
    ]);
  });

  it('an event that names one host twice counts once, also in two cases', () => {
    const { hosts } = eventFacets([
      event(null, { host: 'EigenLayer', coHosts: ['EigenLayer'] }),
      event(null, { host: 'EigenLayer', coHosts: ['Eigenlayer', 'EIGENLAYER'] }),
    ]);
    expect(hosts).toEqual([{ name: 'EigenLayer', count: 2 }]);
  });
});

describe('eventFacets: spellings', () => {
  it('merges spellings that differ by case, sums the count and keeps the most used one', () => {
    // The less used spelling is on the latest event, so only the use count can pick "Miami".
    const rows = [event('Miami, US'), event('miami', { start: UPCOMING }), event('Miami')];
    expect(inBothOrders(rows).cities).toEqual([{ name: 'Miami', count: 3 }]);
  });

  it('on a tie keeps the spelling on the event with the latest start', () => {
    // "Near" sorts after "NEAR" as text, and wins only by its date; then the other way round.
    const near = (upper: string, mixed: string) =>
      inBothOrders([
        event(null, { host: 'NEAR Foundation', start: upper }),
        event(null, { host: 'Near Foundation', start: mixed }),
      ]).hosts;
    expect(near(PAST, LATER)).toEqual([{ name: 'Near Foundation', count: 2 }]);
    expect(near(LATER, PAST)).toEqual([{ name: 'NEAR Foundation', count: 2 }]);
  });

  it('compares the latest start of each spelling, not its first or its earliest one', () => {
    const rows = [
      event('miami', { start: PAST }),
      event('Miami', { start: LATER }),
      event('Miami', { start: LATER }),
      event('miami', { start: UPCOMING }),
    ];
    expect(inBothOrders(rows).cities).toEqual([{ name: 'miami', count: 4 }]);
  });

  it('an event that repeats a spelling uses it once', () => {
    // One event each, so the later one decides; counting the repeat would pick "Near".
    const rows = [
      event(null, { host: 'Near', coHosts: ['Near'], start: PAST }),
      event(null, { host: 'NEAR', start: LATER }),
    ];
    expect(inBothOrders(rows).hosts).toEqual([{ name: 'NEAR', count: 2 }]);
  });

  it('is the same in any row order when uses and dates tie too', () => {
    expect(inBothOrders([event('Miami'), event('miami')]).cities).toEqual([{ name: 'Miami', count: 2 }]);
  });

  it('keeps names that differ by an accent apart: the filter does not fold them', () => {
    const rows = [event('Zurich', { host: 'Cafe' }), event('Zürich', { host: 'Café' })];
    expect(inBothOrders(rows)).toEqual({
      cities: [
        { name: 'Zurich', count: 1 },
        { name: 'Zürich', count: 1 },
      ],
      hosts: [
        { name: 'Cafe', count: 1 },
        { name: 'Café', count: 1 },
      ],
    });
  });
});

describe('eventFacets: order and length', () => {
  it('sorts by count, then by name A to Z ignoring case', () => {
    const rows = [
      event('Zug'),
      event('berlin'),
      event('Austin'),
      event('Zug'),
      event('Cannes'),
      event('Évora'),
      event('Faro'),
    ];
    expect(inBothOrders(rows).cities.map((city) => city.name)).toEqual([
      'Zug',
      'Austin',
      'berlin',
      'Cannes',
      'Évora',
      'Faro',
    ]);
  });

  it('two names that only their Unicode form tells apart come in one order whatever the rows', () => {
    // "é" as one character and as "e" with a combining accent: the filter tells them apart, `localeCompare` does not.
    const [composed, combining] = ['Caf\u00e9', 'Cafe\u0301'];
    expect(composed.localeCompare(combining, 'en')).toBe(0);
    expect(inBothOrders([event(composed), event(combining)]).cities).toHaveLength(2);
  });

  it('leaves out a city or host over 120 characters: a calendar would refuse it', () => {
    expect(PL_EVENT_CALENDAR_FILTER_VALUE_MAX).toBe(120);
    const [fits, tooLong] = ['x'.repeat(120), 'y'.repeat(121)];
    const answer = eventFacets([event(fits, { host: fits }), event(tooLong, { host: tooLong, coHosts: [fits] })]);
    expect(answer).toEqual({ cities: [{ name: fits, count: 1 }], hosts: [{ name: fits, count: 2 }] });
  });

  it('no events is two empty lists', () => {
    expect(eventFacets([])).toEqual({ cities: [], hosts: [] });
  });
});

describe('GET /v1/irl/events/facets: the read', () => {
  function setup() {
    const row = (uid: string, locationUid: string | null, extra: Record<string, unknown> = {}) => ({
      uid,
      name: uid,
      slugURL: uid,
      locationUid,
      startDate: new Date(PAST),
      endDate: new Date(PAST),
      hostName: null,
      additionalInfo: null,
      privateDetails: { hostLink: { kind: 'member', uid: 'm-secret' } },
      ...extra,
    });
    const db = new InMemoryPrisma({
      pLEventLocation: [
        { uid: 'l-lisbon', location: 'Lisbon, Portugal' },
        { uid: 'l-denver', location: 'Denver' },
        { uid: 'l-hidden', location: 'Hidden City' },
      ],
      pLEvent: [
        row('past', 'l-lisbon', {
          hostName: 'Protocol Labs',
          additionalInfo: { details: { coHosts: [{ name: 'Past Co-host', logo: null }] } },
        }),
        row('live', 'l-denver', { endDate: new Date(UPCOMING) }),
        row('upcoming', 'l-denver', { startDate: new Date(UPCOMING), endDate: new Date(UPCOMING) }),
        row('deleted', 'l-hidden', { isDeleted: true, hostName: 'Deleted Host' }),
        ...['PENDING', 'REJECTED', 'DRAFT'].map((status) =>
          row(status, 'l-hidden', { status, hostName: `${status} Host` })
        ),
      ],
    });
    const client = db.client() as any;
    const findMany = jest.spyOn(client.pLEvent, 'findMany');
    const controller = new PLEventCalendarsController({} as any, new PLEventCalendarsService(client));
    return { db, findMany, controller };
  }

  it('offers past, live and upcoming events, and leaves out deleted and unapproved ones', async () => {
    const answer = await setup().controller.getFacets();
    expect(answer).toEqual({
      cities: [
        { name: 'Denver', count: 2 },
        { name: 'Lisbon', count: 1 },
      ],
      hosts: [
        { name: 'Past Co-host', count: 1 },
        { name: 'Protocol Labs', count: 1 },
      ],
    });
    expect(ResponsePLEventFacetsSchema.strict().parse(answer)).toEqual(answer);
  });

  it('is one query that reads four fields, never the private details', async () => {
    const { controller, findMany } = setup();
    await controller.getFacets();
    expect(findMany).toHaveBeenCalledTimes(1);
    expect((findMany.mock.calls[0][0] as any).select).toEqual({
      startDate: true,
      hostName: true,
      additionalInfo: true,
      location: { select: { location: true } },
    });
  });
});
