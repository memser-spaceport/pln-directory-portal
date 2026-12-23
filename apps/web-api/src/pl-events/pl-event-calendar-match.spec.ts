import { readFileSync } from 'fs';
import { join } from 'path';
import {
  calendarFacets,
  CalendarFilters,
  CalendarMatchEvent,
  followToFilters,
  matchesCalendar,
} from 'libs/contracts/src/pl-event-calendar-match';
import { ResponsePLEventListItem, ResponsePLEventListItemSchema } from 'libs/contracts/src/schema/pl-event-list';

/**
 * LAB-3751: which events a calendar holds, as the calendar page decides it. The frontend runs its own matcher on a copy
 * of the same case table, so a rule that changes on one side only fails there.
 */

type Case = {
  name: string;
  event: Partial<ResponsePLEventListItem>;
  filters: CalendarFilters;
  expected: boolean;
};

const table: { baseEvent: ResponsePLEventListItem; cases: Case[] } = JSON.parse(
  readFileSync(join(__dirname, '../../../../libs/contracts/src/pl-event-calendar-match.cases.json'), 'utf8')
);
const eventOf = (testCase: Case): ResponsePLEventListItem => ({ ...table.baseEvent, ...testCase.event });

const NO_FACETS: CalendarMatchEvent = { tags: [], gathering: null, host: null, coHosts: [] };
const NO_FILTERS: CalendarFilters = { focus: [], city: [], host: [], topic: [] };

describe('matchesCalendar (LAB-3751)', () => {
  it('the case table holds rows of GET /v1/irl/events, each case named once', () => {
    expect(table.cases.length).toBeGreaterThan(0);
    for (const testCase of table.cases) {
      ResponsePLEventListItemSchema.strict().parse(eventOf(testCase));
    }
    expect(new Set(table.cases.map((testCase) => testCase.name)).size).toBe(table.cases.length);
  });

  it.each(table.cases.map((testCase): [string, Case] => [testCase.name, testCase]))('%s', (_name, testCase) => {
    expect(matchesCalendar(calendarFacets(eventOf(testCase)), testCase.filters)).toBe(testCase.expected);
  });
});

describe('calendarFacets (LAB-3751)', () => {
  it('gives the four lists, trimmed, focus areas as codes', () => {
    expect(
      calendarFacets({
        tags: [' fa4 ', 'DeSci', ' '],
        gathering: { city: 'Lisbon, Portugal' },
        host: { name: ' Protocol Labs ' },
        coHosts: [{ name: 'BlueYard' }],
      })
    ).toEqual({ focus: ['FA4'], city: ['Lisbon'], host: ['Protocol Labs', 'BlueYard'], topic: ['DeSci'] });
  });

  it('gives empty lists for an event with none', () => {
    expect(calendarFacets(NO_FACETS)).toEqual(NO_FILTERS);
  });
});

describe('followToFilters (LAB-3751)', () => {
  it('a focus area follow is a calendar of that focus area', () => {
    const filters = followToFilters({ entityType: 'FOCUS_AREA', entityUid: 'FA4' });
    expect(filters).toEqual({ ...NO_FILTERS, focus: ['FA4'] });
  });

  it('a city follow is a calendar of that city', () => {
    const filters = followToFilters({ entityType: 'CITY', entityUid: 'New York' });
    expect(filters).toEqual({ ...NO_FILTERS, city: ['New York'] });
  });

  // Empty filters match every event, so a follow with no filters of its own must never turn into them.
  it.each(['EVENT_CALENDAR', 'TEAM', 'MEMBER'])('a %s follow has no filters of its own', (entityType) => {
    expect(followToFilters({ entityType, entityUid: 'FA4' })).toBeNull();
  });
});
