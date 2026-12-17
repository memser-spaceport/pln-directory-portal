import { readFileSync } from 'fs';
import { join } from 'path';
import { ResponsePLEventDetailSchema } from 'libs/contracts/src/schema/pl-event-attendance';
import {
  PLEventDetailsSchema,
  PLEventHostMatchSchema,
  PLEventReadDetailsSchema,
} from 'libs/contracts/src/schema/pl-event-details';
import { ResponsePLEventListItemSchema, ResponsePLEventListSchema } from 'libs/contracts/src/schema/pl-event-list';

/** LAB-3637: the host match fields of the event list and detail responses (design D1). */

const TEAM_MATCH = { kind: 'team', uid: 'cmteam1', image: 'https://img/pl-logo.png' };

/** Design D1, list item. Only the host fields differ from the other list items. */
const LIST_ITEM = {
  uid: 'cmevt123',
  name: 'Lisbon Builders Night',
  slugURL: 'lisbon-builders-night',
  type: 'IN_PERSON',
  startDate: '2026-12-01T18:00:00.000Z',
  endDate: '2026-12-01T21:00:00.000Z',
  allDay: false,
  timezone: 'Europe/Lisbon',
  format: 'IN_PERSON',
  accessOption: 'OPEN',
  tags: [],
  isFeatured: false,
  logo: null,
  banner: null,
  host: { name: 'Protocol Labs', logo: null, match: TEAM_MATCH },
  coHosts: [
    { name: 'Jane Doe', match: { kind: 'member', uid: 'cmmem7', image: 'https://img/jane.jpg' } },
    { name: 'PL', match: null },
  ],
  gathering: null,
  venue: null,
  goingCount: 0,
  faces: [],
  isGoing: false,
  externalId: null,
  websiteUrl: null,
  location: null,
  locationUid: null,
  flag: null,
};

/** The stored details, as the sync and the form write them: no `match`. */
const STORED_DETAILS = {
  tags: [],
  accessType: null,
  accessOption: null,
  format: null,
  host: { name: 'Protocol Labs', logo: null },
  coHosts: [{ name: 'Jane Doe', logo: null }],
  sponsors: [{ name: 'Filecoin Foundation', logo: null }],
  agenda: null,
};

/** Design D1, detail `details`. */
const READ_DETAILS = {
  ...STORED_DETAILS,
  host: { name: 'Protocol Labs', logo: null, match: TEAM_MATCH, link: null },
  coHosts: [
    {
      name: 'Jane Doe',
      logo: null,
      match: { kind: 'member', uid: 'cmmem7', image: null },
      link: { kind: 'member', uid: 'cmmem7' },
    },
  ],
};

const DETAIL = {
  uid: 'cmevt123',
  name: 'Lisbon Builders Night',
  slugURL: 'lisbon-builders-night',
  type: 'IN_PERSON',
  startDate: '2026-12-01T18:00:00.000Z',
  endDate: '2026-12-01T21:00:00.000Z',
  description: null,
  shortDescription: null,
  logo: null,
  banner: null,
  websiteUrl: null,
  externalId: null,
  resources: [],
  location: null,
  timezone: null,
  allDay: false,
  venue: null,
  registrationUrl: null,
  meetingUrl: null,
  details: READ_DETAILS,
  hosts: [],
  goingCount: 0,
  faces: [],
  viewerGoing: false,
  viewer: null,
};

describe('PLEventHostMatchSchema', () => {
  it('accepts a member or team match and null, and refuses another kind or a missing image', () => {
    expect(PLEventHostMatchSchema.safeParse(TEAM_MATCH).success).toBe(true);
    expect(PLEventHostMatchSchema.safeParse({ kind: 'member', uid: 'm1', image: null }).success).toBe(true);
    expect(PLEventHostMatchSchema.safeParse(null).success).toBe(true);
    expect(PLEventHostMatchSchema.safeParse({ kind: 'project', uid: 'p1', image: null }).success).toBe(false);
    expect(PLEventHostMatchSchema.safeParse({ kind: 'team', uid: 't1' }).success).toBe(false);
  });
});

describe('list item host and co-hosts', () => {
  it('parses the design D1 list example', () => {
    expect(ResponsePLEventListItemSchema.safeParse(LIST_ITEM).success).toBe(true);
  });

  it('requires match on host and on every co-host', () => {
    const hostWithout = { name: LIST_ITEM.host.name, logo: LIST_ITEM.host.logo };
    expect(ResponsePLEventListItemSchema.safeParse({ ...LIST_ITEM, host: hostWithout }).success).toBe(false);
    expect(ResponsePLEventListItemSchema.safeParse({ ...LIST_ITEM, coHosts: [{ name: 'PL' }] }).success).toBe(false);
    expect(ResponsePLEventListItemSchema.safeParse({ ...LIST_ITEM, host: null, coHosts: [] }).success).toBe(true);
  });

  it('the list example in docs/EVENTS.md parses', () => {
    const doc = readFileSync(join(__dirname, '../../../../docs/EVENTS.md'), 'utf8');
    const section = doc.slice(doc.indexOf('## List events'));
    const json = section.slice(
      section.indexOf('```json') + '```json'.length,
      section.indexOf('```', section.indexOf('```json') + 7)
    );
    const example = JSON.parse(json);

    expect(ResponsePLEventListSchema.safeParse(example).success).toBe(true);
    expect(example.items[0].host.match).toEqual(expect.objectContaining({ kind: 'team' }));
    expect(example.items[0].coHosts.map((coHost: { match: unknown }) => coHost.match)).toContainEqual(null);
  });
});

describe('detail details', () => {
  it('parses the design D1 detail example', () => {
    expect(PLEventReadDetailsSchema.safeParse(READ_DETAILS).success).toBe(true);
    expect(ResponsePLEventDetailSchema.safeParse(DETAIL).success).toBe(true);
  });

  it('requires match on host and co-hosts in the response, and sponsors carry none', () => {
    expect(ResponsePLEventDetailSchema.safeParse({ ...DETAIL, details: STORED_DETAILS }).success).toBe(false);
    const parsed = PLEventReadDetailsSchema.parse({
      ...READ_DETAILS,
      sponsors: [{ name: 'Filecoin Foundation', logo: null, match: TEAM_MATCH }],
    });
    expect(parsed.sponsors).toEqual([{ name: 'Filecoin Foundation', logo: null }]);
  });

  it('the stored details schema is unchanged: stored details with no match parse, and a match is not kept', () => {
    expect(PLEventDetailsSchema.safeParse(STORED_DETAILS).success).toBe(true);
    const stored = PLEventDetailsSchema.parse(READ_DETAILS);
    expect(stored.host).toEqual({ name: 'Protocol Labs', logo: null });
    expect(stored.coHosts).toEqual([{ name: 'Jane Doe', logo: null }]);
  });
});
