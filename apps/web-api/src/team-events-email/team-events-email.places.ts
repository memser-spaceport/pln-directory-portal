import { cityOf } from '../pl-events/pl-event-detail';

/**
 * Reads the free-text places of teams and events for F3 (LAB-3599): which city a label or an address names, and which
 * country. "Lisbon, Portugal", "lisboa" and "Rua X 1, 1200-195 Lisboa, Portugal" are the same city; "Cambridge, MA" and
 * "Cambridge, United Kingdom" are not.
 */

/** A city, comparable, with the countries its label can mean; no country when the label names none. */
export type City = { key: string; countries: ReadonlySet<string> };

/** "  Zürich " and "zurich" compare equal. */
export function normalizeText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Other names people use for a city, normalized, to the name F3 compares. Add a line when the data shows a new one. */
const CITY_ALIASES: Readonly<Record<string, string>> = {
  'new york city': 'new york',
  nyc: 'new york',
  bengaluru: 'bangalore',
  lisboa: 'lisbon',
  dc: 'washington',
  'd.c.': 'washington',
  'washington dc': 'washington',
  'washington d.c.': 'washington',
};

/** Country names that ICU does not have: short, old and common ones, to the ICU name. */
const COUNTRY_ALIASES: Readonly<Record<string, string>> = {
  USA: 'United States',
  'U.S.': 'United States',
  'U.S.A.': 'United States',
  America: 'United States',
  'United States of America': 'United States',
  'U.K.': 'United Kingdom',
  'Great Britain': 'United Kingdom',
  Britain: 'United Kingdom',
  England: 'United Kingdom',
  Scotland: 'United Kingdom',
  Wales: 'United Kingdom',
  'Northern Ireland': 'United Kingdom',
  UAE: 'United Arab Emirates',
  Turkey: 'Türkiye',
  'Czech Republic': 'Czechia',
  'The Netherlands': 'Netherlands',
  Holland: 'Netherlands',
  Korea: 'South Korea',
  'Republic of Korea': 'South Korea',
  'Republic of Ireland': 'Ireland',
  'Russian Federation': 'Russia',
  'Slovak Republic': 'Slovakia',
  'Viet Nam': 'Vietnam',
  'Ivory Coast': 'Côte d’Ivoire',
  Burma: 'Myanmar (Burma)',
  Myanmar: 'Myanmar (Burma)',
  Macedonia: 'North Macedonia',
  Swaziland: 'Eswatini',
  Palestine: 'Palestinian Territories',
  'Bosnia and Herzegovina': 'Bosnia & Herzegovina',
  'Trinidad and Tobago': 'Trinidad & Tobago',
};

/** Countries that are also one city: their name stays a city. */
const CITY_STATES: ReadonlySet<string> = new Set(
  ['Singapore', 'Monaco', 'Luxembourg', 'Gibraltar', 'Djibouti', 'San Marino'].map(normalizeText)
);

/** ICU region codes that are not a country. */
const NOT_COUNTRY_CODES: ReadonlySet<string> = new Set(['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ']);

const US_STATE_NAMES: ReadonlySet<string> = new Set(
  [
    ...['Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware', 'Florida'],
    ...['Georgia', 'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa', 'Kansas', 'Kentucky', 'Louisiana', 'Maine'],
    ...['Maryland', 'Massachusetts', 'Michigan', 'Minnesota', 'Mississippi', 'Missouri', 'Montana', 'Nebraska'],
    ...['Nevada', 'New Hampshire', 'New Jersey', 'New Mexico', 'New York', 'North Carolina', 'North Dakota', 'Ohio'],
    ...['Oklahoma', 'Oregon', 'Pennsylvania', 'Rhode Island', 'South Carolina', 'South Dakota', 'Tennessee', 'Texas'],
    ...['Utah', 'Vermont', 'Virginia', 'Washington', 'West Virginia', 'Wisconsin', 'Wyoming'],
  ].map(normalizeText)
);

const US_STATE_CODES: ReadonlySet<string> = new Set(
  (
    'al ak az ar ca co ct de fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ' +
    'ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy'
  ).split(' ')
);

/** States that share their name with a big city: the name alone is the city. */
const STATE_AND_CITY: ReadonlySet<string> = new Set(['new york', 'washington']);

/** Normalized ISO code, English (ICU) name or alias to the normalized ICU name: "uk" and "england" to "united kingdom". */
const COUNTRY_BY_TEXT: ReadonlyMap<string, string> = (() => {
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const countries = new Map<string, string>();
  for (const code of letters.flatMap((a) => letters.map((b) => `${a}${b}`))) {
    const name = NOT_COUNTRY_CODES.has(code) ? undefined : regions.of(code);
    if (!name) continue;
    countries.set(normalizeText(code), normalizeText(name));
    countries.set(normalizeText(name), normalizeText(name));
  }
  for (const [alias, name] of Object.entries(COUNTRY_ALIASES)) countries.set(normalizeText(alias), normalizeText(name));
  return countries;
})();

const UNITED_STATES = 'united states';

/** The events app's catch-all gathering. */
const NO_PLACE = 'others';

export function isNoPlace(label: string): boolean {
  return normalizeText(label) === NO_PLACE;
}

/**
 * The countries a part of a label can mean; empty for a city or an unknown text. "MA" is Massachusetts or Morocco and
 * "Georgia" is a state or a country, so both stay possible.
 */
function countriesOf(part: string): Set<string> {
  const text = normalizeText(part);
  const countries = new Set<string>();
  const country = COUNTRY_BY_TEXT.get(text);
  if (country) countries.add(country);
  if (US_STATE_NAMES.has(text) || US_STATE_CODES.has(text) || text === 'dc' || text === 'd.c.') {
    countries.add(UNITED_STATES);
  }
  return countries;
}

/** The comparable city of a place label, up to its first comma; null for none, "Others", a country or a US state. */
export function cityKey(label: string | null | undefined): string | null {
  const text = normalizeText(cityOf(label) ?? '');
  if (!text || text === NO_PLACE) return null;
  const alias = CITY_ALIASES[text];
  if (alias) return alias;
  if (CITY_STATES.has(text) || STATE_AND_CITY.has(text)) return text;
  return countriesOf(text).size ? null : text;
}

/** A country that is not also a city (Singapore). */
function isOnlyCountry(part: string): boolean {
  const text = normalizeText(part);
  return COUNTRY_BY_TEXT.has(text) && !CITY_STATES.has(text);
}

/** The last of `parts` that names a country (or a US state) decides. */
function lastCountries(parts: string[]): Set<string> {
  for (const part of [...parts].reverse()) {
    const countries = countriesOf(part);
    if (countries.size) return countries;
  }
  return new Set();
}

/** The words of a part without those that have a digit: house numbers and postcodes. */
function withoutNumbers(part: string): string {
  return part
    .split(/\s+/)
    .filter((word) => !/\d/.test(word))
    .join(' ');
}

/**
 * The city of a label such as "Cambridge, MA, United States". `country` is the country stored next to the label, used
 * when the label itself names none.
 */
export function cityOfLabel(label: string | null | undefined, country?: string | null): City[] {
  const key = cityKey(label);
  if (key === null) return [];
  const named = lastCountries((label ?? '').split(',').slice(1).map(withoutNumbers));
  return [{ key, countries: named.size ? named : countriesOf(country ?? '') }];
}

/** Every part of a venue address that can be its city. */
export function citiesOfAddress(address: string | null): City[] {
  const parts = (address ?? '')
    .split(',')
    .map((part) => ({ text: withoutNumbers(part), hasNumber: /\d/.test(part) }))
    .filter(({ text }) => text);
  const countries = lastCountries(parts.map(({ text }) => text));
  while (parts.length && isOnlyCountry(parts[parts.length - 1].text)) parts.pop();
  // "Rochester, New York 14604": the last part is the state when a part before it, not a street with its number, can be
  // the city. "350 5th Ave, New York" has none, so there it is the city.
  const last = parts[parts.length - 1];
  const before = parts.slice(0, -1);
  if (last && STATE_AND_CITY.has(normalizeText(last.text)) && before.some((p) => !p.hasNumber && cityKey(p.text))) {
    parts.pop();
  }
  return parts.flatMap(({ text }) => {
    const key = cityKey(text);
    return key === null ? [] : [{ key, countries }];
  });
}

/** The same city: the same name, and not in two different countries. A label with no country can be in any. */
export function isSameCity(a: City, b: City): boolean {
  if (a.key !== b.key) return false;
  return !a.countries.size || !b.countries.size || [...a.countries].some((country) => b.countries.has(country));
}
