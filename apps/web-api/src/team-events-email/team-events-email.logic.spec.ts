import { cityKey, eventDates, matchEvents, type F3Event, type F3Team } from './team-events-email.logic';

const team = (over: Partial<F3Team> = {}): F3Team => ({
  uid: 'acme',
  name: 'Acme',
  accessLevel: 'L1',
  location: null,
  locations: [],
  teamFocusAreas: [],
  ...over,
});

const event = (over: Partial<F3Event> = {}): F3Event => ({
  uid: 'e1',
  name: 'FIL Dev Summit',
  startDate: new Date('2026-12-14T09:00:00Z'),
  endDate: new Date('2026-12-16T18:00:00Z'),
  timezone: null,
  format: 'IN_PERSON',
  tags: [],
  venueAddress: null,
  location: { location: 'Lisbon, Portugal', timezone: 'Europe/Lisbon' },
  pLEventLocationAssociation: null,
  ...over,
});

const gathering = (location: string) => ({ location: { location, timezone: null } });
const area = (title: string, ancestor = title) => ({ focusArea: { title }, ancestorArea: { title: ancestor } });

describe('cityKey (LAB-3599)', () => {
  it.each([
    ['Lisbon, Portugal', 'lisbon'],
    [' new   york ', 'new york'],
    ['Zürich', 'zurich'],
    ['Singapore', 'singapore'],
    ['Mexico City', 'mexico city'],
  ])('reads %s as %s', (label, key) => {
    expect(cityKey(label)).toBe(key);
  });

  it.each(['USA', 'India', 'united states', 'UK', 'Others', ' ', null, undefined])('is no city for %s', (label) => {
    expect(cityKey(label)).toBeNull();
  });
});

describe('matchEvents by city (LAB-3599)', () => {
  it('matches the gathering’s city, whatever the country, case and accents', () => {
    const [match] = matchEvents(team({ location: 'ZURICH, Switzerland' }), [event(gathering('zürich'))]);
    expect(match).toEqual(expect.objectContaining({ matchedBy: 'city', place: 'Zürich' }));
  });

  it('matches any of the team’s locations, not only the first', () => {
    const own = team({ location: 'Odessa', locations: ['Odessa', 'Varna', 'Lisbon'] });
    expect(matchEvents(own, [event()])).toHaveLength(1);
  });

  it('does not match another city', () => {
    expect(matchEvents(team({ location: 'Porto, Portugal' }), [event()])).toEqual([]);
  });

  it('finds the city in the venue address of a gathering named after a country, and names it', () => {
    const sf = event({ ...gathering('USA'), venueAddress: '415 Mission St, San Francisco, CA 94105, USA' });
    const [match] = matchEvents(team({ location: 'San Francisco, United States' }), [sf]);
    expect(match).toEqual(expect.objectContaining({ matchedBy: 'city', place: 'San Francisco' }));
  });

  it('reads a city next to its postcode', () => {
    const berlin = event({ ...gathering('Germany'), venueAddress: 'Unter den Linden 1, 10117 Berlin, Germany' });
    expect(matchEvents(team({ location: 'Berlin' }), [berlin])).toHaveLength(1);
  });

  it('uses the city of the event’s place', () => {
    const sf = event({ ...gathering('USA'), pLEventLocationAssociation: { city: 'San Francisco' } });
    expect(matchEvents(team({ location: 'San Francisco' }), [sf])).toHaveLength(1);
  });

  it('a shared country is not a shared city', () => {
    const sf = event({ ...gathering('USA'), venueAddress: '415 Mission St, San Francisco, CA 94105, USA' });
    expect(matchEvents(team({ location: 'USA' }), [sf])).toEqual([]);
  });

  it('two "Others" are not the same city', () => {
    expect(matchEvents(team({ location: 'Others' }), [event(gathering('Others'))])).toEqual([]);
  });

  it('an online event is in no city', () => {
    expect(matchEvents(team({ location: 'Lisbon' }), [event({ format: 'VIRTUAL' })])).toEqual([]);
  });
});

describe('matchEvents by focus area (LAB-3599)', () => {
  const robotics = team({ teamFocusAreas: [area('Robotics', 'AI & Robotics')] });

  it.each([['FA3'], [' fa3 '], ['AI & Robotics'], ['robotics']])('matches the tag %s', (tag) => {
    const [match] = matchEvents(robotics, [event({ tags: ['Talks & Presentation', tag] })]);
    expect(match.matchedBy).toBe('focus-area');
  });

  it.each([['FA4'], ['Machine Learning'], ['Talks & Presentation']])('does not match the tag %s', (tag) => {
    expect(matchEvents(robotics, [event({ tags: [tag] })])).toEqual([]);
  });

  it('names no place for an online event and for "Others"', () => {
    const online = event({ tags: ['FA3'], format: 'VIRTUAL' });
    const others = event({ uid: 'e2', tags: ['FA3'], ...gathering('Others') });
    expect(matchEvents(robotics, [online, others]).map((match) => match.place)).toEqual([null, null]);
  });
});

it('puts city matches before focus area matches, each soonest first (LAB-3599)', () => {
  const own = team({ location: 'Lisbon', teamFocusAreas: [area('Neurotech')] });
  const on = (uid: string, day: string, over: Partial<F3Event>) =>
    event({ uid, startDate: new Date(`2026-12-${day}T09:00:00Z`), ...over });
  const matches = matchEvents(own, [
    on('focus-late', '20', { tags: ['FA4'], ...gathering('Berlin') }),
    on('focus-soon', '11', { tags: ['FA4'], ...gathering('Berlin') }),
    on('city-late', '30', {}),
    on('city-soon', '15', {}),
  ]);
  expect(matches.map((match) => match.event.uid)).toEqual(['city-soon', 'city-late', 'focus-soon', 'focus-late']);
});

describe('eventDates (LAB-3599)', () => {
  const dates = (startDate: string, endDate: string, timezone: string | null = 'UTC') =>
    eventDates(event({ startDate: new Date(startDate), endDate: new Date(endDate), timezone }));

  it('reads one day, a range in a month, and a range over two months', () => {
    expect(dates('2026-12-09T09:00:00Z', '2026-12-09T18:00:00Z').range).toBe('Dec 9');
    expect(dates('2026-12-09T09:00:00Z', '2026-12-11T18:00:00Z')).toEqual({
      month: 'Dec',
      day: '9',
      range: 'Dec 9–11',
    });
    expect(dates('2027-02-27T09:00:00Z', '2027-03-02T18:00:00Z').range).toBe('Feb 27–Mar 2');
    expect(dates('2026-12-09T09:00:00Z', '2027-12-09T18:00:00Z').range).toBe('Dec 9–Dec 9');
  });

  it('uses the event’s zone, then the gathering’s, then UTC for a bad one', () => {
    const late: [string, string] = ['2026-12-09T23:30:00Z', '2026-12-09T23:45:00Z'];
    expect(dates(...late, 'Asia/Tokyo').range).toBe('Dec 10');
    const inTokyo = { location: { location: 'Tokyo', timezone: 'Asia/Tokyo' } };
    const own = { startDate: new Date(late[0]), endDate: new Date(late[1]) };
    expect(eventDates(event({ ...own, ...inTokyo })).range).toBe('Dec 10');
    expect(dates(...late, 'Not/AZone').range).toBe('Dec 9');
  });
});
