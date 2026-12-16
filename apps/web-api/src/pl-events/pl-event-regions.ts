import * as countries from 'i18n-iso-countries';
import type { PLEventContributorRegion } from 'libs/contracts/src/schema/pl-event-contributors';
import { isNoPlace } from '../team-events-email/team-events-email.places';

/**
 * The region of an IRL event for the Event contributors page (LAB-3645): the continent of the event's country, as
 * one of the page's five regions. The backend had no country → continent table (`Location.continent` is filled only
 * for member locations), so the regions are listed here by ISO 3166-1 alpha-2 code. `i18n-iso-countries` (already a
 * production dependency) turns a country name, or a usual alias such as "USA", "UK" or "UAE", into the code.
 *
 * Rules: the Middle East goes to Africa & Middle East; Mexico, Central and South America and the Caribbean go to
 * Latin America; Asia and Oceania go to Asia-Pacific. Turkey and Iran count as Middle East; Cyprus, Georgia, Armenia,
 * Azerbaijan and Russia as Europe; Central Asia as Asia-Pacific. Antarctica and the uninhabited southern islands have
 * no region.
 *
 * The package's Node entry (`entry-node.js`) registers every locale it ships, English included.
 */

const REGION_CODES: Record<PLEventContributorRegion, string> = {
  Europe:
    'AD AL AM AT AX AZ BA BE BG BY CH CY CZ DE DK EE ES FI FO FR GB GE GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC ' +
    'MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA VA XK',
  'North America': 'BM CA GL PM US',
  'Asia-Pacific':
    'AF AS AU BD BN BT CC CK CN CX FJ FM GU HK HM ID IN IO JP KG KH KI KP KR KZ LA LK MH MM MN MO MP MV MY NC NF NP ' +
    'NR NU NZ PF PG PH PK PN PW SB SG TH TJ TK TL TM TO TV TW UM UZ VN VU WF WS',
  'Latin America':
    'AG AI AR AW BB BL BO BQ BR BS BZ CL CO CR CU CW DM DO EC FK GD GF GP GS GT GY HN HT JM KN KY LC MF MQ MS MX NI ' +
    'PA PE PR PY SR SV SX TC TT UY VC VE VG VI',
  'Africa & Middle East':
    'AE AO BF BH BI BJ BW CD CF CG CI CM CV DJ DZ EG EH ER ET GA GH GM GN GQ GW IL IQ IR JO KE KM KW LB LR LS LY MA ' +
    'MG ML MR MU MW MZ NA NE NG OM PS QA RE RW SA SC SD SH SL SN SO SS ST SY SZ TD TG TN TR TZ UG YE YT ZA ZM ZW',
};

/** ISO codes with no region on purpose: Antarctica, Bouvet Island, the French Southern Territories. */
export const CODES_WITHOUT_REGION = ['AQ', 'BV', 'TF'];

export const REGION_BY_CODE: ReadonlyMap<string, PLEventContributorRegion> = new Map(
  (Object.entries(REGION_CODES) as Array<[PLEventContributorRegion, string]>).flatMap(([region, codes]) =>
    codes.split(/\s+/).map((code) => [code, region] as [string, PLEventContributorRegion])
  )
);

/** Lower case, no accents, single spaces, no leading "the". */
export function normalizePlace(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim().replace(/^the /, '');
}

const US_STATES = [
  'alabama',
  'alaska',
  'arizona',
  'arkansas',
  'california',
  'colorado',
  'connecticut',
  'delaware',
  'florida',
  'hawaii',
  'idaho',
  'illinois',
  'indiana',
  'iowa',
  'kansas',
  'kentucky',
  'louisiana',
  'maine',
  'maryland',
  'massachusetts',
  'michigan',
  'minnesota',
  'mississippi',
  'missouri',
  'montana',
  'nebraska',
  'nevada',
  'new hampshire',
  'new jersey',
  'new mexico',
  'new york',
  'north carolina',
  'north dakota',
  'ohio',
  'oklahoma',
  'oregon',
  'pennsylvania',
  'rhode island',
  'south carolina',
  'south dakota',
  'tennessee',
  'texas',
  'utah',
  'vermont',
  'virginia',
  'washington',
  'west virginia',
  'wisconsin',
  'wyoming',
  'district of columbia',
  'washington dc',
  'washington d.c.',
  // Georgia is left out: the name is also a country. `eventRegion` reads it as the state after a US place.
];

const CANADIAN_PROVINCES = [
  'alberta',
  'british columbia',
  'manitoba',
  'new brunswick',
  'newfoundland and labrador',
  'nova scotia',
  'ontario',
  'prince edward island',
  'quebec',
  'saskatchewan',
  'northwest territories',
  'nunavut',
  'yukon',
];

/**
 * Other names that mean one country: the parts of the UK, old or short names that `i18n-iso-countries` does not know,
 * US states and Canadian provinces (a venue address often ends with one), and the cities that IRL gatherings are
 * named after (a gathering is usually named by its city and has no country). Two-letter state codes ("CA", "CO") are
 * left out: several are also country codes.
 */
const ALIASES: ReadonlyMap<string, string> = new Map([
  ['england', 'GB'],
  ['scotland', 'GB'],
  ['wales', 'GB'],
  ['northern ireland', 'GB'],
  ['great britain', 'GB'],
  ['britain', 'GB'],
  ['holland', 'NL'],
  ['netherland', 'NL'],
  ['u.s.a', 'US'],
  ['united states of america', 'US'],
  ['u.a.e.', 'AE'],
  ['korea', 'KR'],
  ['russia', 'RU'],
  ['turkey', 'TR'],
  ['czech republic', 'CZ'],
  ['macau', 'MO'],
  ['viet nam', 'VN'],
  ['bali', 'ID'],
  ...US_STATES.map((name): [string, string] => [name, 'US']),
  ...CANADIAN_PROVINCES.map((name): [string, string] => [name, 'CA']),
  // Gathering cities (PLEventLocation names on dev and prod, 2026-12-16).
  ...[
    'san francisco',
    'new york',
    'new york city',
    'nyc',
    'denver',
    'boulder',
    'austin',
    'miami',
    'miami beach',
    'san diego',
    'healdsburg',
    'palo alto',
    'stanford',
    'los angeles',
    'boston',
    'chicago',
    'las vegas',
    'philadelphia',
    'seattle',
    'atlanta',
  ].map((name): [string, string] => [name, 'US']),
  ...['toronto', 'vancouver', 'montreal'].map((name): [string, string] => [name, 'CA']),
  ...[
    ['london', 'GB'],
    ['paris', 'FR'],
    ['cannes', 'FR'],
    ['berlin', 'DE'],
    ['lisbon', 'PT'],
    ['brussels', 'BE'],
    ['davos', 'CH'],
    ['zurich', 'CH'],
    ['amsterdam', 'NL'],
    ['prague', 'CZ'],
    ['istanbul', 'TR'],
    ['tokyo', 'JP'],
    ['bangkok', 'TH'],
    ['chiang mai', 'TH'],
    ['mumbai', 'IN'],
    ['bangalore', 'IN'],
    ['bengaluru', 'IN'],
    ['chennai', 'IN'],
    ['delhi', 'IN'],
    ['new delhi', 'IN'],
    ['seoul', 'KR'],
    ['taipei', 'TW'],
    ['shenzhen', 'CN'],
    ['sydney', 'AU'],
    ['dubai', 'AE'],
    ['abu dhabi', 'AE'],
    ['buenos aires', 'AR'],
    ['cape town', 'ZA'],
  ].map(([name, code]): [string, string] => [name, code]),
]);

/** The ISO code of one place name, or null. */
export function countryCodeOf(name: string | null | undefined): string | null {
  const text = normalizePlace(
    (name ?? '')
      // "Singapore 018956", "CO 80216)": drop postal codes and stray brackets.
      .replace(/[()]/g, ' ')
      .replace(/\b\d[\d-]*\b/g, ' ')
  );
  if (!text) return null;
  const alias = ALIASES.get(text);
  if (alias) return alias;
  return countries.getSimpleAlpha2Code(text, 'en') ?? null;
}

/** The region of one place name ("Portugal", "USA", "Colorado", "London"), or null when it is not known. */
export function regionOfPlace(name: string | null | undefined): PLEventContributorRegion | null {
  const code = countryCodeOf(name);
  return code ? REGION_BY_CODE.get(code) ?? null : null;
}

/** The parts of a free-text place, last first: "Mumbai, Maharashtra, India" → India, Maharashtra, Mumbai. */
function partsFromEnd(text: string | null | undefined): string[] {
  return (text ?? '')
    .split(/,| - /)
    .map((part) => part.trim())
    .filter(Boolean)
    .reverse();
}

export type EventPlace = {
  format?: string | null;
  venueAddress?: string | null;
  location?: { location?: string | null; country?: string | null } | null;
};

/**
 * The region of one event. A virtual event has none. Otherwise the first part that names a known place wins, in this
 * order: the venue address read from its end (the event's own place), the gathering's country, then the gathering's
 * name read from its end. The catch-all "Others" gathering (`isNoPlace`) says nothing about where its events are, so
 * for it only the venue counts.
 */
export function eventRegion(event: EventPlace): PLEventContributorRegion | null {
  if (event.format === 'VIRTUAL') return null;
  const gathering = isNoPlace(event.location?.location ?? '') ? null : event.location;
  const candidates = [
    ...partsFromEnd(event.venueAddress),
    gathering?.country ?? '',
    ...partsFromEnd(gathering?.location),
  ];
  for (const [index, candidate] of candidates.entries()) {
    // "Atlanta, Georgia": Georgia is a country and a US state; after a US place it is the state.
    if (countryCodeOf(candidate) === 'GE' && countryCodeOf(candidates[index + 1]) === 'US') {
      return regionOfPlace('United States');
    }
    const region = regionOfPlace(candidate);
    if (region) return region;
  }
  return null;
}
