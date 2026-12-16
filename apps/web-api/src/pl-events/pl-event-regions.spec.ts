import * as countries from 'i18n-iso-countries';
import { CODES_WITHOUT_REGION, countryCodeOf, eventRegion, REGION_BY_CODE, regionOfPlace } from './pl-event-regions';

describe('the region table (LAB-3645)', () => {
  it('gives every ISO country a region, except the uninhabited ones', () => {
    const codes = Object.keys(countries.getAlpha2Codes());
    const missing = codes.filter((code) => !REGION_BY_CODE.has(code) && !CODES_WITHOUT_REGION.includes(code));
    expect(missing).toEqual([]);
    for (const code of CODES_WITHOUT_REGION) expect(REGION_BY_CODE.has(code)).toBe(false);
    // No code that ISO does not have (a typo would leave a real country out).
    expect([...REGION_BY_CODE.keys()].filter((code) => !codes.includes(code))).toEqual([]);
  });

  it.each([
    ['Portugal', 'Europe'],
    ['United Kingdom', 'Europe'],
    ['Russia', 'Europe'],
    ['Georgia', 'Europe'],
    ['United States', 'North America'],
    ['Canada', 'North America'],
    ['Mexico', 'Latin America'],
    ['Costa Rica', 'Latin America'],
    ['Brazil', 'Latin America'],
    ['Cuba', 'Latin America'],
    ['Puerto Rico', 'Latin America'],
    ['Japan', 'Asia-Pacific'],
    ['India', 'Asia-Pacific'],
    ['Kazakhstan', 'Asia-Pacific'],
    ['Australia', 'Asia-Pacific'],
    ['New Zealand', 'Asia-Pacific'],
    ['United Arab Emirates', 'Africa & Middle East'],
    ['Israel', 'Africa & Middle East'],
    ['Saudi Arabia', 'Africa & Middle East'],
    ['Türkiye', 'Africa & Middle East'],
    ['Kenya', 'Africa & Middle East'],
    ['South Africa', 'Africa & Middle East'],
  ])('%s is in %s', (country, region) => {
    expect(regionOfPlace(country)).toBe(region);
  });

  it.each([
    ['USA', 'US'],
    ['US', 'US'],
    ['  united   STATES ', 'US'],
    ['United States of America', 'US'],
    ['UK', 'GB'],
    ['England', 'GB'],
    ['UAE', 'AE'],
    ['Turkey', 'TR'],
    ['Holland', 'NL'],
    ['The Netherlands', 'NL'],
    ['Czechia', 'CZ'],
    ['Šrilanka', null],
    ['Sri Lanka', 'LK'],
    ['Colorado', 'US'],
    ['Ontario', 'CA'],
    ['London', 'GB'],
    ['Singapore 018956', 'SG'],
    ['CO 80216)', null],
    ['CA', null],
    ['Others', null],
    ['Macau', 'MO'],
    ['Macao', 'MO'],
    ['Viet Nam', 'VN'],
    ['Bali', 'ID'],
    ['Atlanta', 'US'],
    ['Georgia', 'GE'],
    ['', null],
    [null, null],
  ])('reads %p as %p', (name, code) => {
    expect(countryCodeOf(name)).toBe(code);
  });
});

describe('eventRegion', () => {
  it('has no region for a virtual event, whatever its places say', () => {
    expect(eventRegion({ format: 'VIRTUAL', venueAddress: 'Chandigarh, India', location: null })).toBeNull();
  });

  it('reads the venue address from its end first', () => {
    expect(eventRegion({ format: 'IN_PERSON', venueAddress: 'Hall 1, Marol, Mumbai, Maharashtra, India' })).toBe(
      'Asia-Pacific'
    );
    // An unknown last part ("CO 80216)") is skipped for the next one.
    expect(eventRegion({ format: 'IN_PERSON', venueAddress: '1 Main St, Denver, CO 80216)' })).toBe('North America');
    // The venue wins over the gathering: the catch-all gathering's country does not match its events.
    expect(
      eventRegion({
        format: 'IN_PERSON',
        venueAddress: 'Kyiv, Ukraine',
        location: { location: 'Others', country: 'United States' },
      })
    ).toBe('Europe');
  });

  it("falls back to the gathering's country, then to the gathering's name", () => {
    expect(
      eventRegion({ format: 'HYBRID', venueAddress: null, location: { location: 'abu dhabi', country: 'UAE' } })
    ).toBe('Africa & Middle East');
    expect(
      eventRegion({ format: null, venueAddress: 'Somewhere', location: { location: 'Lisbon', country: null } })
    ).toBe('Europe');
    expect(
      eventRegion({
        format: 'IN_PERSON',
        venueAddress: null,
        location: { location: 'Buenos Aires, Argentina', country: null },
      })
    ).toBe('Latin America');
  });

  it('takes nothing from the catch-all gathering, only the venue', () => {
    const location = { location: ' Others ', country: 'United States' };
    expect(eventRegion({ format: 'IN_PERSON', venueAddress: null, location })).toBeNull();
    expect(eventRegion({ format: 'IN_PERSON', venueAddress: 'Somewhere', location })).toBeNull();
    expect(eventRegion({ format: 'IN_PERSON', venueAddress: 'Berlin, Germany', location })).toBe('Europe');
  });

  it('reads Georgia as the US state after a US place, else as the country', () => {
    expect(eventRegion({ format: 'IN_PERSON', venueAddress: '200 Peachtree St, Atlanta, Georgia' })).toBe(
      'North America'
    );
    expect(eventRegion({ format: 'IN_PERSON', venueAddress: 'Atlanta, GA 30303' })).toBe('North America');
    expect(eventRegion({ format: 'IN_PERSON', venueAddress: 'Rustaveli Ave, Tbilisi, Georgia' })).toBe('Europe');
  });

  it('reads Bali, Macau and Viet Nam', () => {
    expect(
      eventRegion({
        format: 'IN_PERSON',
        venueAddress: 'Kabupaten Badung, Bali',
        location: { location: 'Others', country: null },
      })
    ).toBe('Asia-Pacific');
    expect(eventRegion({ format: 'IN_PERSON', venueAddress: 'Cotai, Macau' })).toBe('Asia-Pacific');
    expect(eventRegion({ format: 'IN_PERSON', venueAddress: 'District 1, Ho Chi Minh City, Viet Nam' })).toBe(
      'Asia-Pacific'
    );
  });

  it('has no region when no place is known', () => {
    expect(
      eventRegion({
        format: 'IN_PERSON',
        venueAddress: 'Remote via Google Meets',
        location: { location: 'Others', country: null },
      })
    ).toBeNull();
    expect(eventRegion({ format: 'IN_PERSON' })).toBeNull();
  });
});
