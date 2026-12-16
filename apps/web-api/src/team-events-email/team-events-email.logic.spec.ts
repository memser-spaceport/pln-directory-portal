import { eventDates, matchEvents, type F3Event, type F3Team } from './team-events-email.logic';
import { citiesOfAddress, cityKey } from './team-events-email.places';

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
  location: { location: 'Lisbon, Portugal', country: null, timezone: 'Europe/Lisbon' },
  pLEventLocationAssociation: null,
  ...over,
});

const gathering = (location: string, country: string | null = null) => ({
  location: { location, country, timezone: null },
});
const area = (title: string, ancestor = title) => ({ focusArea: { title }, ancestorArea: { title: ancestor } });

describe('cityKey (LAB-3599)', () => {
  it.each([
    ['Lisbon, Portugal', 'lisbon'],
    [' new   york ', 'new york'],
    ['Zürich', 'zurich'],
    ['Singapore', 'singapore'],
    ['Mexico City', 'mexico city'],
    ['New York City, NY', 'new york'],
    ['NYC', 'new york'],
    ['Bengaluru, India', 'bangalore'],
    ['Lisboa', 'lisbon'],
    ['Washington, D.C.', 'washington'],
    ['Washington DC', 'washington'],
    ['DC', 'washington'],
  ])('reads %s as %s', (label, key) => {
    expect(cityKey(label)).toBe(key);
  });

  it.each(['USA', 'India', 'united states', 'UK', 'Others', ' ', null, undefined])('is no city for %s', (label) => {
    expect(cityKey(label)).toBeNull();
  });

  it.each([
    ...['Turkey', 'Türkiye', 'Czech Republic', 'The Netherlands', 'Holland', 'England', 'Scotland', 'Wales'],
    ...['Northern Ireland', 'Great Britain', 'Korea', 'South Korea', 'Ivory Coast', 'Bosnia and Herzegovina'],
  ])('is no city for the country name %s', (label) => {
    expect(cityKey(label)).toBeNull();
  });

  it.each(['California, United States', 'Colorado', 'Georgia', 'CA'])('is no city for the US state %s', (label) => {
    expect(cityKey(label)).toBeNull();
  });
});

describe('citiesOfAddress (LAB-3599)', () => {
  const keys = (address: string) => citiesOfAddress(address).map((city) => city.key);

  it.each([
    ['10 Main St, Rochester, New York 14604, USA', 'rochester', 'new york'],
    ['Pike Place, Seattle, Washington, USA', 'seattle', 'washington'],
    ['1 Infinite Loop, Menlo Park, California 94025, United States', 'menlo park', 'california'],
  ])('reads the state in %s as no city', (address, city, state) => {
    expect(keys(address)).toContain(city);
    expect(keys(address)).not.toContain(state);
  });

  it.each([
    ['350 5th Ave, New York, NY 10118, USA', 'new york'],
    ['Pier 36, New York, USA', 'new york'],
    ['200 Broadway, New York, New York 10038', 'new york'],
    ['801 Mt Vernon Pl NW, Washington, DC 20001, USA', 'washington'],
    ['10 Bayfront Ave, Singapore 018956', 'singapore'],
    ['Rua da Prata 1, 1100-420 Lisboa, Portugal', 'lisbon'],
  ])('finds the city in %s', (address, city) => {
    expect(keys(address)).toContain(city);
  });
});

describe('matchEvents by city (LAB-3599)', () => {
  it('matches the gathering’s city, whatever the case and accents', () => {
    const [match] = matchEvents(team({ location: 'zurich, Switzerland' }), [event(gathering('ZÜRICH'))]);
    expect(match).toEqual(expect.objectContaining({ matchedBy: 'city', place: 'Zurich' }));
  });

  it.each([
    ['New York City, NY, United States', 'new york'],
    ['Bengaluru, India', 'Bangalore'],
    ['Lisboa, Portugal', 'lisbon'],
  ])('matches %s and the gathering %s', (own, name) => {
    expect(matchEvents(team({ location: own }), [event(gathering(name))])).toHaveLength(1);
  });

  it.each([
    ['Cambridge, MA, United States', 'Cambridge, United Kingdom', 0],
    ['Cambridge, MA', 'Cambridge, United Kingdom', 0],
    ['Cambridge, MA', 'Cambridge, USA', 1],
    ['Cambridge, England', 'Cambridge, UK', 1],
    ['London, Canada', 'London, United Kingdom', 0],
    ['London, Canada', 'London', 1],
    ['London', 'London, United Kingdom', 1],
    ['Berlin, DE', 'Berlin, Germany', 1],
    ['Tbilisi, Georgia', 'Tbilisi, Georgia', 1],
  ])('compares the countries of %s and %s when both name one', (own, name, matches) => {
    expect(matchEvents(team({ location: own }), [event(gathering(name))])).toHaveLength(matches);
  });

  it('uses the country stored with the gathering or the place, and the one in the address', () => {
    const us = team({ location: 'Cambridge, MA, United States' });
    const place = { pLEventLocationAssociation: { city: 'Cambridge', country: 'United Kingdom' } };
    expect(matchEvents(us, [event(gathering('Cambridge', 'United Kingdom'))])).toEqual([]);
    expect(matchEvents(us, [event({ ...gathering('England'), ...place })])).toEqual([]);
    const address = { ...gathering('England'), venueAddress: 'Trinity St, Cambridge CB2 1TN, UK' };
    expect(matchEvents(us, [event(address)])).toEqual([]);
    expect(matchEvents(team({ location: 'Cambridge, England' }), [event(address)])).toHaveLength(1);
  });

  it('names the shared city when the gathering is another one', () => {
    const forum = event({ ...gathering('London'), venueAddress: '747 Howard St, San Francisco, CA 94103, USA' });
    const [match] = matchEvents(team({ location: 'San Francisco, United States' }), [forum]);
    expect(match.place).toBe('San Francisco');
  });

  it('a shared state is not a shared city', () => {
    const rochester = event({ ...gathering('USA'), venueAddress: '10 Main St, Rochester, New York 14604, USA' });
    expect(matchEvents(team({ location: 'New York, United States' }), [rochester])).toEqual([]);
    const seattle = event({ ...gathering('USA'), venueAddress: 'Pike Place, Seattle, Washington, USA' });
    expect(matchEvents(team({ location: 'Washington, D.C.' }), [seattle])).toEqual([]);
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
    const sf = event({ ...gathering('USA'), pLEventLocationAssociation: { city: 'San Francisco', country: null } });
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

  it.each([
    ['FA1', 'Digital Human Rights'],
    ['FA2', 'Economies & Governance'],
    ['FA3', 'AI & Robotics'],
    ['FA4', 'Neurotech'],
  ])('reads %s as %s and no other area', (tag, title) => {
    const titles = ['Digital Human Rights', 'Economies & Governance', 'AI & Robotics', 'Neurotech'];
    const matched = titles.filter(
      (own) => matchEvents(team({ teamFocusAreas: [area(own)] }), [event({ tags: [tag] })]).length
    );
    expect(matched).toEqual([title]);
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
    const inTokyo = { location: { location: 'Tokyo', country: null, timezone: 'Asia/Tokyo' } };
    const own = { startDate: new Date(late[0]), endDate: new Date(late[1]) };
    expect(eventDates(event({ ...own, ...inTokyo })).range).toBe('Dec 10');
    expect(dates(...late, 'Not/AZone').range).toBe('Dec 9');
  });
});
