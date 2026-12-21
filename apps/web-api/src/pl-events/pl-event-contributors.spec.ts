import { ResponsePLEventContributorsSchema } from 'libs/contracts/src/schema/pl-event-contributors';
import { InMemoryPrisma, InMemoryTables } from './fixtures/in-memory-prisma';
import { eventFocusAreas, pickLastEvent } from './pl-event-contributors';
import { EVENT_FOCUS_AREA_NAMES, EVENT_FOCUS_AREA_TOPICS } from './pl-event-focus-areas';
import { PLEventContributorsService } from './pl-event-contributors.service';

/**
 * `GET /v1/irl/contributors` (LAB-3645). The service runs on `InMemoryPrisma`, which evaluates the real `where`, so a
 * filter that goes missing in a query fails here.
 */
const NOW = new Date('2026-12-16T12:00:00.000Z');
const at = (iso: string) => new Date(iso);

const event = (uid: string, startDate: string, extra: Record<string, unknown> = {}) => ({
  uid,
  name: `Event ${uid}`,
  slugURL: `slug-${uid}`,
  startDate: at(startDate),
  endDate: at(startDate),
  format: 'IN_PERSON',
  tags: [],
  additionalInfo: null,
  venueAddress: null,
  locationUid: 'g-lisbon',
  ...extra,
});

const guest = (
  uid: string,
  memberUid: string,
  eventUid: string | null,
  roles: Record<string, boolean>,
  extra = {}
) => ({
  uid,
  memberUid,
  teamUid: null,
  eventUid,
  locationUid: 'g-lisbon',
  isHost: false,
  isSpeaker: false,
  isSponsor: false,
  ...roles,
  ...extra,
});

// Approved unless a spec says otherwise: the list shows members whose profile is reachable.
const member = (uid: string, extra: Record<string, unknown> = {}) => ({
  uid,
  name: `Member ${uid}`,
  isServiceAccount: false,
  memberApproval: { state: 'APPROVED' },
  ...extra,
});

const GATHERINGS = [
  { uid: 'g-lisbon', location: 'Lisbon, Portugal', country: null },
  { uid: 'g-denver', location: 'Denver', country: null },
  { uid: 'g-old', location: 'Tokyo', country: 'Japan' },
  { uid: 'g-hidden', location: 'Berlin', country: 'Germany' },
];

async function run(tables: InMemoryTables) {
  const prisma = new InMemoryPrisma({ pLEventLocation: GATHERINGS, ...tables }).client();
  const service = new PLEventContributorsService(prisma as any);
  const response = await service.list(NOW);
  // The response always matches the contract, with nothing more (no contact data).
  expect(ResponsePLEventContributorsSchema.strict().safeParse({ ...response, people: [], teams: [] }).success).toBe(
    true
  );
  return response;
}

const person = (response: Awaited<ReturnType<typeof run>>, uid: string) => response.people.find((p) => p.uid === uid);
const team = (response: Awaited<ReturnType<typeof run>>, uid: string) => response.teams.find((t) => t.uid === uid);

describe('all time (LAB-3645)', () => {
  it('counts an event from 5 years ago and an upcoming one, not a deleted or unapproved old one', async () => {
    const response = await run({
      pLEvent: [
        event('e-old', '2021-12-01T10:00:00.000Z', { tags: ['FA1'] }),
        event('e-up', '2027-02-01T10:00:00.000Z'),
        event('e-deleted', '2021-12-01T10:00:00.000Z', { isDeleted: true }),
        event('e-pending', '2021-12-01T10:00:00.000Z', { status: 'PENDING' }),
      ],
      member: [member('m-old'), member('m-up'), member('m-deleted'), member('m-pending')],
      pLEventGuest: [
        guest('r1', 'm-old', 'e-old', { isHost: true }),
        guest('r2', 'm-up', 'e-up', { isSpeaker: true }),
        guest('r3', 'm-deleted', 'e-deleted', { isHost: true }),
        guest('r4', 'm-pending', 'e-pending', { isHost: true }),
      ],
    });
    expect(response.windowStart).toBeNull();
    expect(response.people.map((p) => p.uid).sort()).toEqual(['m-old', 'm-up']);
    expect(person(response, 'm-old')).toMatchObject({
      hosted: 1,
      events: 1,
      focusAreas: ['FA1'],
      regions: ['Europe'],
      lastEvent: { uid: 'e-old' },
    });
  });
});

describe('which events, people and teams count', () => {
  it('leaves out deleted and unapproved events', async () => {
    const response = await run({
      pLEvent: [
        event('e-ok', '2026-06-01T10:00:00.000Z'),
        event('e-deleted', '2026-06-01T10:00:00.000Z', { isDeleted: true }),
        event('e-pending', '2026-06-01T10:00:00.000Z', { status: 'PENDING' }),
      ],
      member: [member('m-ok'), member('m-deleted-event'), member('m-pending-event')],
      pLEventGuest: [
        guest('r1', 'm-ok', 'e-ok', { isHost: true }),
        guest('r2', 'm-deleted-event', 'e-deleted', { isHost: true }),
        guest('r3', 'm-pending-event', 'e-pending', { isSponsor: true }),
      ],
    });
    expect(response.people.map((p) => p.uid)).toEqual(['m-ok']);
  });

  it('lists only members whose profile is reachable, not deleted, with a mark', async () => {
    const visible = [{ permission: { code: 'member.profile.visible' } }];
    const response = await run({
      pLEvent: [event('e1', '2026-06-01T10:00:00.000Z')],
      member: [
        member('m-approved'),
        member('m-pending', { memberApproval: { state: 'PENDING' } }),
        member('m-no-approval', { memberApproval: null }),
        member('m-pending-visible', { memberApproval: { state: 'PENDING' }, memberPermissionsV2: visible }),
        member('m-policy-visible', {
          memberApproval: null,
          policyAssignmentsV2: [{ policy: { policyPermissions: visible } }],
        }),
        member('m-rejected', { memberApproval: { state: 'REJECTED' } }),
        member('m-rejected-visible', { memberApproval: { state: 'REJECTED' }, memberPermissionsV2: visible }),
        member('m-deleted', { deletedAt: at('2026-07-01T00:00:00.000Z') }),
        member('m-going'),
      ],
      team: [{ uid: 't1', name: 'Team', accessLevel: 'L1', status: 'ACTIVE' }],
      pLEventGuest: [
        guest('r1', 'm-approved', 'e1', { isHost: true }),
        guest('r2', 'm-pending', 'e1', { isHost: true }),
        guest('r3', 'm-no-approval', 'e1', { isHost: true }),
        guest('r4', 'm-pending-visible', 'e1', { isHost: true }),
        guest('r5', 'm-policy-visible', 'e1', { isHost: true }),
        guest('r6', 'm-rejected', 'e1', { isHost: true }),
        guest('r7', 'm-rejected-visible', 'e1', { isHost: true }),
        guest('r8', 'm-deleted', 'e1', { isHost: true }),
        guest('r9', 'm-going', 'e1', {}),
      ],
    });
    // directoryVisibleMemberWhere: approved, or member.profile.visible (direct or through a policy) and not rejected.
    expect(response.people.map((p) => p.uid).sort()).toEqual(['m-approved', 'm-pending-visible', 'm-policy-visible']);
  });

  it("still counts a hidden member's rows for their team", async () => {
    const response = await run({
      pLEvent: [event('e1', '2026-06-01T10:00:00.000Z')],
      member: [member('m-pending', { memberApproval: { state: 'PENDING' } })],
      team: [{ uid: 't1', name: 'Team', accessLevel: 'L1', status: 'ACTIVE' }],
      pLEventGuest: [guest('r1', 'm-pending', 'e1', { isSpeaker: true }, { teamUid: 't1' })],
    });
    expect(response.people).toEqual([]);
    expect(team(response, 't1')).toMatchObject({ spoke: 1, events: 1 });
  });

  it('lists the teams of the rows, without L0 and deleted teams', async () => {
    const response = await run({
      pLEvent: [event('e1', '2026-06-01T10:00:00.000Z')],
      member: [member('m1')],
      team: [
        { uid: 't-open', name: 'Open', accessLevel: 'L1', status: 'ACTIVE', location: 'Lisbon, Portugal' },
        { uid: 't-null', name: 'No level', accessLevel: null, status: 'ACTIVE', location: 'Remote' },
        { uid: 't-l0', name: 'Hidden', accessLevel: 'L0', status: 'ACTIVE' },
        { uid: 't-inactive', name: 'Deleted', accessLevel: 'L1', status: 'INACTIVE' },
      ],
      pLEventGuest: ['t-open', 't-null', 't-l0', 't-inactive'].map((teamUid, i) =>
        guest(`r${i}`, 'm1', 'e1', { isSponsor: true }, { teamUid })
      ),
    });
    expect(response.teams.map((t) => t.uid)).toEqual(['t-null', 't-open']);
    expect(team(response, 't-open')).toMatchObject({ city: 'Lisbon', sponsored: 1, events: 1 });
    expect(team(response, 't-null')?.city).toBe('Remote');
  });
});

describe('the events placeholder team', () => {
  it('is never a team card nor the team on a person card; the person still counts', async () => {
    const placeholder = { uid: 'cleeky1re000202tx3kex3knn', name: '--', accessLevel: 'L1', status: 'ACTIVE' };
    const response = await run({
      pLEvent: [event('e1', '2026-06-01T10:00:00.000Z')],
      member: [member('m1'), member('m2')],
      team: [placeholder, { uid: 't-real', name: 'Real', accessLevel: 'L1', status: 'ACTIVE' }],
      teamMemberRole: [
        { id: 1, memberUid: 'm1', teamUid: placeholder.uid, role: 'Organizer', mainTeam: true },
        { id: 2, memberUid: 'm1', teamUid: 't-real', role: 'Founder', mainTeam: false },
        { id: 3, memberUid: 'm2', teamUid: placeholder.uid, role: 'Organizer', mainTeam: true },
      ],
      pLEventGuest: [
        guest('r1', 'm1', 'e1', { isHost: true }, { teamUid: placeholder.uid }),
        guest('r2', 'm2', 'e1', { isSpeaker: true }, { teamUid: 't-real' }),
      ],
    });
    expect(response.teams.map((t) => t.uid)).toEqual(['t-real']);
    expect(person(response, 'm1')).toMatchObject({ hosted: 1, events: 1, role: 'Founder', team: { uid: 't-real' } });
    expect(person(response, 'm2')).toMatchObject({ spoke: 1, role: null, team: null });
  });
});

describe('counts', () => {
  it('counts distinct events per role: two rows on one event count once', async () => {
    const response = await run({
      pLEvent: [event('e1', '2026-06-01T10:00:00.000Z'), event('e2', '2026-07-01T10:00:00.000Z')],
      member: [member('m1')],
      team: [{ uid: 't1', name: 'Team', accessLevel: 'L1', status: 'ACTIVE' }],
      pLEventGuest: [
        guest('r1', 'm1', 'e1', { isHost: true, isSpeaker: true }, { teamUid: 't1' }),
        guest('r2', 'm1', 'e1', { isHost: true }, { teamUid: 't1' }),
        guest('r3', 'm1', 'e2', { isSponsor: true }),
      ],
    });
    expect(person(response, 'm1')).toMatchObject({ hosted: 1, spoke: 1, sponsored: 1, events: 2 });
    expect(team(response, 't1')).toMatchObject({ hosted: 1, spoke: 1, sponsored: 0, events: 1 });
  });
});

describe('gathering rows (eventUid null)', () => {
  const EVENTS = [
    event('lis-1', '2026-05-01T10:00:00.000Z', { tags: ['FA1'], venueAddress: 'Rua X, Lisbon, Portugal' }),
    event('lis-2', '2026-05-03T10:00:00.000Z', { tags: ['fa3'] }),
    event('den-1', '2026-03-01T10:00:00.000Z', { locationUid: 'g-denver', tags: ['FA2'] }),
    // The Tokyo gathering only has an old event, the Berlin one only a deleted event.
    event('tok-old', '2021-06-01T10:00:00.000Z', { locationUid: 'g-old' }),
    event('ber-deleted', '2026-06-01T10:00:00.000Z', { locationUid: 'g-hidden', isDeleted: true }),
  ];

  it('a gathering row alone counts once, with its visible events', async () => {
    const response = await run({
      pLEvent: EVENTS,
      member: [member('m1')],
      pLEventGuest: [guest('r1', 'm1', null, { isHost: true })],
    });
    expect(person(response, 'm1')).toMatchObject({
      hosted: 1,
      spoke: 0,
      sponsored: 0,
      events: 1,
      focusAreas: ['FA1', 'FA3'],
      regions: ['Europe'],
      lastEvent: { uid: 'lis-2' },
    });
  });

  it('a gathering row adds nothing when an event row there has the same role', async () => {
    const response = await run({
      pLEvent: EVENTS,
      member: [member('m1')],
      pLEventGuest: [guest('r1', 'm1', null, { isHost: true }), guest('r2', 'm1', 'lis-1', { isHost: true })],
    });
    expect(person(response, 'm1')).toMatchObject({
      hosted: 1,
      spoke: 0,
      events: 1,
      // Only lis-1: the gathering unit counted for no role, so it brings no events.
      focusAreas: ['FA1'],
      lastEvent: { uid: 'lis-1' },
    });
  });

  it('a gathering row counts its other role, but not as another event', async () => {
    const response = await run({
      pLEvent: EVENTS,
      member: [member('m1')],
      pLEventGuest: [guest('r1', 'm1', null, { isHost: true }), guest('r2', 'm1', 'lis-1', { isSpeaker: true })],
    });
    expect(person(response, 'm1')).toMatchObject({
      hosted: 1,
      spoke: 1,
      events: 1,
      focusAreas: ['FA1', 'FA3'],
      lastEvent: { uid: 'lis-2' },
    });
  });

  it('an event row at another gathering does not hide the gathering row', async () => {
    const response = await run({
      pLEvent: EVENTS,
      member: [member('m1')],
      pLEventGuest: [guest('r1', 'm1', null, { isHost: true }), guest('r2', 'm1', 'den-1', { isHost: true })],
    });
    expect(person(response, 'm1')).toMatchObject({ hosted: 2, events: 2, focusAreas: ['FA1', 'FA2', 'FA3'] });
  });

  it('a gathering counts with an old event only, not with a deleted one only', async () => {
    const response = await run({
      pLEvent: EVENTS,
      member: [member('m-old'), member('m-hidden')],
      pLEventGuest: [
        guest('r1', 'm-old', null, { isSpeaker: true }, { locationUid: 'g-old' }),
        guest('r2', 'm-hidden', null, { isSpeaker: true }, { locationUid: 'g-hidden' }),
      ],
    });
    expect(response.people.map((p) => p.uid)).toEqual(['m-old']);
    expect(person(response, 'm-old')).toMatchObject({ spoke: 1, events: 1, lastEvent: { uid: 'tok-old' } });
  });

  it('a row on the catch-all "Others" gathering counts, but brings none of its events', async () => {
    const response = await run({
      pLEventLocation: [...GATHERINGS, { uid: 'g-others', location: ' OTHERS ', country: 'United States' }],
      pLEvent: [
        ...EVENTS,
        event('oth-1', '2026-04-01T10:00:00.000Z', {
          locationUid: 'g-others',
          tags: ['FA4'],
          venueAddress: 'Kyiv, Ukraine',
        }),
        event('oth-2', '2026-08-01T10:00:00.000Z', { locationUid: 'g-others', tags: ['FA2'] }),
      ],
      member: [member('m-only'), member('m-mixed')],
      team: [{ uid: 't1', name: 'Team', accessLevel: 'L1', status: 'ACTIVE' }],
      pLEventGuest: [
        guest('r1', 'm-only', null, { isSponsor: true }, { locationUid: 'g-others', teamUid: 't1' }),
        guest('r2', 'm-mixed', null, { isHost: true }, { locationUid: 'g-others' }),
        // An event row on an event of the catch-all still brings that event.
        guest('r3', 'm-mixed', 'oth-1', { isSpeaker: true }, { locationUid: 'g-others' }),
      ],
    });
    expect(person(response, 'm-only')).toMatchObject({
      sponsored: 1,
      events: 1,
      focusAreas: [],
      regions: [],
      lastEvent: null,
    });
    expect(team(response, 't1')).toMatchObject({ sponsored: 1, events: 1, focusAreas: [], lastEvent: null });
    expect(person(response, 'm-mixed')).toMatchObject({
      hosted: 1,
      spoke: 1,
      events: 1,
      focusAreas: ['FA4'],
      regions: ['Europe'],
      lastEvent: { uid: 'oth-1', city: 'OTHERS' },
    });
  });

  it('counts for the team of the row too', async () => {
    const response = await run({
      pLEvent: EVENTS,
      member: [member('m1')],
      team: [{ uid: 't1', name: 'Team', accessLevel: 'L1', status: 'ACTIVE' }],
      pLEventGuest: [guest('r1', 'm1', null, { isSponsor: true }, { teamUid: 't1' })],
    });
    expect(team(response, 't1')).toMatchObject({ sponsored: 1, events: 1, lastEvent: { uid: 'lis-2' } });
  });
});

describe('focus areas, regions and the last event', () => {
  it('reads focus codes from the tags in any case, ignores other tags, and reads the synced tags', () => {
    expect(eventFocusAreas({ tags: [' fa4 ', 'Fa1', 'AI', 'FA5', 'FA1'], additionalInfo: null })).toEqual([
      'FA1',
      'FA4',
    ]);
    expect(
      eventFocusAreas({
        tags: [],
        additionalInfo: { details: { tags: [{ name: 'FA2', color: '#000' }, { name: 'Crypto' }] } },
      })
    ).toEqual(['FA2']);
  });

  describe('topic tags on an event with no FA tag (LAB-3711)', () => {
    const topics = (tags: string[]) => eventFocusAreas({ tags, additionalInfo: null });

    it('gives a past hosted event the focus area of its topic tag, for the person and the team', async () => {
      const response = await run({
        pLEvent: [event('e-past', '2025-03-01T10:00:00.000Z', { tags: ['ai', 'Crypto'] })],
        member: [member('m1')],
        team: [{ uid: 't1', name: 'Team', accessLevel: 'L1', status: 'ACTIVE' }],
        pLEventGuest: [
          guest('r1', 'm1', 'e-past', { isHost: true }),
          guest('r2', 'm1', 'e-past', { isHost: true }, { uid: 'r2', memberUid: null, teamUid: 't1' }),
        ],
      });
      expect(person(response, 'm1')?.focusAreas).toEqual(['FA3']);
      expect(team(response, 't1')?.focusAreas).toEqual(['FA3']);
    });

    it('keeps only the FA tags when the event has one', () => {
      expect(topics(['FA2', 'ai'])).toEqual(['FA2']);
      expect(topics(['ai', ' fa4 ', 'privacy'])).toEqual(['FA4']);
    });

    it('gives none for tags that are not in the table', () => {
      expect(topics(['crypto'])).toEqual([]);
      expect(topics(['web3', 'tech', 'Talks & Presentation'])).toEqual([]);
    });

    it('ignores case and spaces around a topic tag', () => {
      expect(topics([' DeFi '])).toEqual(['FA2']);
      expect(topics(['  Digital Identity'])).toEqual(['FA1']);
    });

    it('gives each code once, in FA order, for topics from several areas', () => {
      expect(topics(['neurotech', 'ai', 'defai', 'governance', 'capital', 'privacy'])).toEqual([
        'FA1',
        'FA2',
        'FA3',
        'FA4',
      ]);
    });

    it('matches the whole tag only: a near miss gives none', () => {
      expect(topics(['ai agents', 'public goods', 'privacy tech', 'a i', 'fa'])).toEqual([]);
    });

    it('does not read a tag like "constructor" as a table entry', () => {
      expect(topics(['constructor', '__proto__', 'toString', 'hasOwnProperty'])).toEqual([]);
    });

    it('reads the topic tags from the stored details when the column is empty', () => {
      expect(
        eventFocusAreas({
          tags: [],
          additionalInfo: { details: { tags: [{ name: 'Neurotech' }, { name: 'Crypto' }] } },
        })
      ).toEqual(['FA4']);
    });

    const TABLE: Array<[string, string]> = [
      ['privacy', 'FA1'],
      ['digital identity', 'FA1'],
      ['governance', 'FA2'],
      ['defi', 'FA2'],
      ['public goods funding', 'FA2'],
      ['capital', 'FA2'],
      ['ai', 'FA3'],
      ['defai', 'FA3'],
      ['neurotech', 'FA4'],
    ];

    it.each(TABLE)('maps the topic "%s" to %s', (topic, code) => {
      expect(topics([topic])).toEqual([code]);
    });

    it('has exactly the agreed entries, no more', () => {
      const pairs = Object.entries(EVENT_FOCUS_AREA_TOPICS).flatMap(([code, list]) =>
        list.map((topic) => [topic, code])
      );
      expect(pairs).toEqual(TABLE);
    });

    it('keeps the table keys lower case, on codes that exist, without a keyword twice', () => {
      const all = Object.values(EVENT_FOCUS_AREA_TOPICS).flat();
      expect(Object.keys(EVENT_FOCUS_AREA_TOPICS).every((code) => code in EVENT_FOCUS_AREA_NAMES)).toBe(true);
      expect(all.every((topic) => topic === topic.trim().toLowerCase())).toBe(true);
      expect(new Set(all).size).toBe(all.length);
    });
  });

  it('gives the regions of the events, none for online or unknown places, without repeats', async () => {
    const response = await run({
      pLEvent: [
        event('e-lis', '2026-02-01T10:00:00.000Z', { tags: ['FA2'] }),
        event('e-pt', '2026-03-01T10:00:00.000Z', { venueAddress: 'Porto, Portugal', tags: ['fa2', 'FA1'] }),
        event('e-den', '2026-04-01T10:00:00.000Z', { locationUid: 'g-denver' }),
        event('e-online', '2026-05-01T10:00:00.000Z', { format: 'VIRTUAL', locationUid: null }),
        event('e-unknown', '2026-06-01T10:00:00.000Z', { locationUid: null, venueAddress: 'Remote via Google Meets' }),
      ],
      member: [member('m-all'), member('m-online')],
      pLEventGuest: [
        ...['e-lis', 'e-pt', 'e-den', 'e-online', 'e-unknown'].map((eventUid, i) =>
          guest(`r${i}`, 'm-all', eventUid, { isSpeaker: true })
        ),
        guest('r9', 'm-online', 'e-online', { isHost: true }, { locationUid: 'g-denver' }),
      ],
    });
    expect(person(response, 'm-all')).toMatchObject({
      spoke: 5,
      events: 5,
      focusAreas: ['FA1', 'FA2'],
      regions: ['Europe', 'North America'],
    });
    expect(person(response, 'm-online')).toMatchObject({
      regions: [],
      focusAreas: [],
      lastEvent: { uid: 'e-online', city: null, online: true },
    });
  });

  it('the last event is the latest that started, else the earliest coming up', async () => {
    const response = await run({
      pLEvent: [
        event('past-1', '2026-01-10T10:00:00.000Z'),
        event('past-2', '2026-11-10T10:00:00.000Z'),
        event('up-1', '2027-01-10T10:00:00.000Z'),
        event('up-2', '2027-03-10T10:00:00.000Z', { locationUid: 'g-denver' }),
      ],
      member: [member('m-mixed'), member('m-upcoming')],
      pLEventGuest: [
        guest('r1', 'm-mixed', 'past-1', { isHost: true }),
        guest('r2', 'm-mixed', 'past-2', { isHost: true }),
        guest('r3', 'm-mixed', 'up-1', { isHost: true }),
        guest('r4', 'm-upcoming', 'up-2', { isHost: true }),
        guest('r5', 'm-upcoming', 'up-1', { isHost: true }),
      ],
    });
    expect(person(response, 'm-mixed')?.lastEvent).toEqual({
      uid: 'past-2',
      name: 'Event past-2',
      slugURL: 'slug-past-2',
      startDate: '2026-11-10T10:00:00.000Z',
      city: 'Lisbon',
      online: false,
    });
    expect(person(response, 'm-upcoming')?.lastEvent?.uid).toBe('up-1');
  });

  it('pickLastEvent takes an event that starts exactly now as started', () => {
    const rows = [
      event('before', '2026-12-01T00:00:00.000Z'),
      event('now', NOW.toISOString()),
      event('later', '2027-01-01T00:00:00.000Z'),
    ] as any[];
    expect(pickLastEvent(rows, NOW)?.uid).toBe('now');
    expect(pickLastEvent([], NOW)).toBeNull();
  });
});

describe('the cards and the order', () => {
  it('sorts by events, most first, then by name', async () => {
    const response = await run({
      pLEvent: [event('e1', '2026-06-01T10:00:00.000Z'), event('e2', '2026-07-01T10:00:00.000Z')],
      member: [
        // The uids sort the other way round from the names.
        member('m-a', { name: 'Bea' }),
        member('m-b', { name: 'Ann' }),
        member('m-z', { name: 'Zed' }),
      ],
      pLEventGuest: [
        guest('r1', 'm-z', 'e1', { isHost: true }),
        guest('r2', 'm-z', 'e2', { isHost: true }),
        guest('r3', 'm-a', 'e1', { isHost: true }),
        guest('r4', 'm-b', 'e2', { isSpeaker: true }),
      ],
    });
    expect(response.people.map((p) => p.name)).toEqual(['Zed', 'Ann', 'Bea']);
  });

  it('shows the main team and its role, skipping teams that do not open, and no contact data', async () => {
    const response = await run({
      pLEvent: [event('e1', '2026-06-01T10:00:00.000Z')],
      member: [
        member('m1', {
          name: 'Mia',
          email: 'mia@example.com',
          telegramHandler: 'mia',
          officeHours: 'https://cal',
          imageUid: 'img-1',
          locationUid: 'loc-1',
        }),
        member('m2', { name: 'Noa' }),
      ],
      image: [{ uid: 'img-1', url: 'https://img/m1.png' }],
      location: [{ uid: 'loc-1', city: 'Lisbon', country: 'Portugal' }],
      team: [
        { uid: 't-main-l0', name: 'Hidden main', accessLevel: 'L0', status: 'ACTIVE' },
        { uid: 't-old', name: 'First', accessLevel: 'L1', status: 'ACTIVE' },
        { uid: 't-new', name: 'Second', accessLevel: 'L1', status: 'ACTIVE' },
      ],
      teamMemberRole: [
        { id: 3, memberUid: 'm1', teamUid: 't-new', role: 'CTO', mainTeam: false },
        { id: 1, memberUid: 'm1', teamUid: 't-main-l0', role: 'CEO', mainTeam: true },
        { id: 2, memberUid: 'm1', teamUid: 't-old', role: ' Engineer ', mainTeam: false },
        { id: 4, memberUid: 'm2', teamUid: 't-old', role: 'Mentor', mainTeam: false },
        { id: 5, memberUid: 'm2', teamUid: 't-new', role: 'Advisor', mainTeam: true },
      ],
      pLEventGuest: [guest('r1', 'm1', 'e1', { isHost: true }), guest('r2', 'm2', 'e1', { isHost: true })],
    });
    expect(person(response, 'm1')).toEqual({
      uid: 'm1',
      name: 'Mia',
      image: 'https://img/m1.png',
      role: 'Engineer',
      team: { uid: 't-old', name: 'First' },
      city: 'Lisbon',
      hosted: 1,
      spoke: 0,
      sponsored: 0,
      events: 1,
      focusAreas: [],
      regions: ['Europe'],
      lastEvent: {
        uid: 'e1',
        name: 'Event e1',
        slugURL: 'slug-e1',
        startDate: '2026-06-01T10:00:00.000Z',
        city: 'Lisbon',
        online: false,
      },
    });
    expect(person(response, 'm2')).toMatchObject({ role: 'Advisor', team: { uid: 't-new' }, image: null, city: null });
    expect(ResponsePLEventContributorsSchema.strict().safeParse(response).success).toBe(true);
    expect(
      response.people.every((p) => ResponsePLEventContributorsSchema.shape.people.element.strict().safeParse(p).success)
    ).toBe(true);
  });
});
