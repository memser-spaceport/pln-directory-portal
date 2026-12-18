// Loading the real collaborators makes ts-jest's type check overflow the stack (TS 4.7), so they are stubbed here,
// as in team-hiring.service.spec.ts. PLEventsService is real.
jest.mock('./pl-event-guests.service', () => ({ PLEventGuestsService: class {} }));
jest.mock('../notifications/notifications.service', () => ({ NotificationService: class {} }));
jest.mock('../members/members.service', () => ({ MembersService: class {} }));
jest.mock('./pl-event-locations.service', () => ({ PLEventLocationsService: class {} }));
jest.mock('../events/events-tooling.service', () => ({ EventsToolingService: class {} }));
jest.mock('../utils/cache/cache.service', () => ({ CacheService: class {} }));
jest.mock('./push/irl-gathering-push-candidates.service', () => ({ IrlGatheringPushCandidatesService: class {} }));
jest.mock('../shared/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../shared/log.service', () => ({ LogService: class {} }));

import { NotFoundException } from '@nestjs/common';
import { ResponsePLEventDetailSchema } from 'libs/contracts/src/schema/pl-event-attendance';
import { emptyPLEventDetails, PLEventDetails } from 'libs/contracts/src/schema/pl-event-details';
import { EVENTS_SERVICE_EVENT } from './fixtures/events-service-event.fixture';
import { InMemoryPrisma, InMemoryTables } from './fixtures/in-memory-prisma';
import {
  cityOf,
  eventVenue,
  hidesEventAttendance,
  isInviteOnlyEvent,
  venuePosition,
  visibleResources,
} from './pl-event-detail';
import { mapEventDetails, withEventDetails } from './pl-event-details.mapper';
import { PLEventsService } from './pl-events.service';

/** LAB-3213: `GET /v1/irl/events/:uid`. */

const person = (uid: string) => ({ member: { uid, name: `Name ${uid}`, image: { url: `https://img/${uid}.png` } } });

function eventRow(overrides: Record<string, unknown> = {}) {
  return {
    uid: 'ev-1',
    status: 'APPROVED',
    submitterUid: null,
    name: 'Builders Day',
    slugURL: 'builders-day',
    type: 'IN_PERSON',
    startDate: new Date('2026-12-01T09:00:00.000Z'),
    endDate: new Date('2026-12-01T18:00:00.000Z'),
    description: '<p>Day</p>',
    shortDescription: 'Day',
    websiteURL: 'https://example.com',
    externalId: 'ext-1',
    resources: [{ name: 'Public' }, { name: 'Members only', isPrivate: true }],
    logo: { url: 'https://img/logo.png' },
    banner: null,
    location: {
      uid: 'loc-1',
      location: 'Lisbon, Portugal',
      flag: '🇵🇹',
      timezone: 'Europe/Lisbon',
      resources: [{ name: 'Gathering private', isPrivate: true }],
      events: [
        {
          uid: 'ev-1',
          name: 'Builders Day',
          type: 'IN_PERSON',
          startDate: new Date('2026-12-01'),
          endDate: new Date('2026-12-01'),
        },
        {
          uid: 'ev-2',
          name: 'Secret dinner',
          type: 'INVITE_ONLY',
          startDate: new Date('2026-12-02'),
          endDate: new Date('2026-12-02'),
        },
      ],
    },
    ...overrides,
  };
}

function makeService(
  event: any,
  guests: {
    going?: string[];
    hosts?: string[];
    rejected?: string[];
    viewerRow?: any;
    /** LAB-3637: the member and team tables the host match reads, with their real `where`. */
    directory?: InMemoryTables;
  } = {}
) {
  const going = guests.going ?? ['m-1', 'm-2', 'm-3', 'm-4'];
  // Stands in for the database: a where that excludes REJECTED members drops guests.rejected.
  const listed = (where: any, uids: string[]) =>
    where?.member?.NOT?.memberApproval?.state === 'REJECTED'
      ? uids.filter((uid) => !(guests.rejected ?? []).includes(uid))
      : uids;
  const prisma: any = {
    pLEvent: { findFirst: jest.fn(async () => event) },
    pLEventGuest: {
      findMany: jest.fn(async ({ where, take }: any) =>
        where.isHost ? listed(where, guests.hosts ?? []).map(person) : listed(where, going).slice(0, take).map(person)
      ),
      groupBy: jest.fn(async ({ where }: any) => listed(where, going).map((memberUid) => ({ memberUid }))),
      findFirst: jest.fn(async () => guests.viewerRow ?? null),
    },
  };
  const directory = new InMemoryPrisma(guests.directory ?? {});
  prisma.member = directory.delegate('member');
  prisma.team = directory.delegate('team');
  // The real invite-only rule, without its database lookup: signed out drops INVITE_ONLY, signed in keeps everything.
  const eventGuestsService: any = {
    filterEventsByAttendanceAndAdminStatus: jest.fn(async (_uids: unknown, events: any[], viewer: unknown) =>
      viewer ? events : events.filter((e) => e.type !== 'INVITE_ONLY')
    ),
  };
  const service = new PLEventsService(
    prisma,
    { info: jest.fn(), error: jest.fn() } as any,
    eventGuestsService,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any
  );
  return { service, prisma, eventGuestsService, directory };
}

const VIEWER = { uid: 'm-viewer' } as any;

/** Stored details as the detail read returns them when no host name matches the directory (LAB-3637). */
function withNoMatches(details: PLEventDetails) {
  return {
    ...details,
    host: details.host ? { ...details.host, match: null, link: null } : null,
    coHosts: details.coHosts.map((coHost) => ({ ...coHost, match: null, link: null })),
  };
}

describe('PLEventsService.getPLEventDetail (LAB-3213)', () => {
  it('a deleted or unknown event is a 404', async () => {
    const { service, prisma } = makeService(null);
    await expect(service.getPLEventDetail('gone', null)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.pLEvent.findFirst.mock.calls[0][0].where).toEqual({ uid: 'gone', isDeleted: false });
  });

  it('reads only the sent links as the editor associations, not the ones derived from host names (LAB-3638)', async () => {
    const { service, prisma } = makeService(null);
    await expect(service.getPLEventDetail('gone', null)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.pLEvent.findFirst.mock.calls[0][0].select.eventAssociations).toEqual({
      where: { fromHostName: false },
      select: { role: true, memberUid: true, teamUid: true },
    });
  });

  it('a signed-in viewer who is going: viewerGoing, their roles and visibility, all resources', async () => {
    const { service } = makeService(eventRow(), {
      hosts: ['m-1'],
      viewerRow: { showOnProfile: false, isHost: false, isSpeaker: true, isSponsor: true },
    });
    const detail = await service.getPLEventDetail('ev-1', VIEWER);

    expect(ResponsePLEventDetailSchema.safeParse(detail).success).toBe(true);
    expect(detail.viewerGoing).toBe(true);
    expect(detail.viewer).toEqual({ showOnProfile: false, roles: ['Speaker', 'Sponsor'] });
    expect(detail.goingCount).toBe(4);
    expect(detail.faces.map((f) => f.uid)).toEqual(['m-1', 'm-2', 'm-3']);
    expect(detail.faces[0]).toEqual({ uid: 'm-1', name: 'Name m-1', image: 'https://img/m-1.png' });
    expect(detail.hosts.map((h) => h.uid)).toEqual(['m-1']);
    expect(detail.resources).toHaveLength(2);
    expect(detail.location?.resources).toHaveLength(1);
    expect(detail.location?.city).toBe('Lisbon');
    expect(detail.location?.events.map((e) => e.uid)).toEqual(['ev-1', 'ev-2']);
    expect(detail.details).toEqual(emptyPLEventDetails());
  });

  it('a signed-in viewer who is not going: viewerGoing false and no viewer block', async () => {
    const { service } = makeService(eventRow());
    const detail = await service.getPLEventDetail('ev-1', VIEWER);
    expect(detail.viewerGoing).toBe(false);
    expect(detail.viewer).toBeNull();
  });

  it('signed out: private resources and invite-only gathering events are left out', async () => {
    const { service, prisma } = makeService(eventRow());
    const detail = await service.getPLEventDetail('ev-1', null);
    expect(detail.resources).toEqual([{ name: 'Public' }]);
    expect(detail.location?.resources).toEqual([]);
    expect(detail.location?.events.map((e) => e.uid)).toEqual(['ev-1']);
    expect(detail.goingCount).toBe(4);
    expect(detail.viewerGoing).toBe(false);
    expect(prisma.pLEventGuest.findFirst).not.toHaveBeenCalled();
  });

  it('signed out on an INVITE_ONLY event: count 0 and no faces', async () => {
    const { service, prisma } = makeService(eventRow({ type: 'INVITE_ONLY' }));
    const detail = await service.getPLEventDetail('ev-1', null);
    expect(detail.goingCount).toBe(0);
    expect(detail.faces).toEqual([]);
    expect(prisma.pLEventGuest.groupBy).not.toHaveBeenCalled();
  });

  it('signed out on an accessOption INVITE event with no type: count 0 and no faces (QA 3281-5)', async () => {
    const { service, prisma } = makeService(eventRow({ type: null, accessOption: 'INVITE' }));
    const detail = await service.getPLEventDetail('ev-1', null);
    expect(detail.goingCount).toBe(0);
    expect(detail.faces).toEqual([]);
    expect(prisma.pLEventGuest.groupBy).not.toHaveBeenCalled();
  });

  it('signed in on an accessOption INVITE event with no type: the count and faces are shown', async () => {
    const { service } = makeService(eventRow({ type: null, accessOption: 'INVITE' }));
    const detail = await service.getPLEventDetail('ev-1', VIEWER);
    expect(detail.goingCount).toBe(4);
    expect(detail.faces).toHaveLength(3);
  });

  it('signed in on an INVITE_ONLY event: the count and faces are shown', async () => {
    const { service } = makeService(eventRow({ type: 'INVITE_ONLY' }));
    const detail = await service.getPLEventDetail('ev-1', VIEWER);
    expect(detail.goingCount).toBe(4);
    expect(detail.faces).toHaveLength(3);
  });

  it('a resynced event returns the details the sync stored (LAB-3214)', async () => {
    const stored = mapEventDetails(EVENTS_SERVICE_EVENT);
    const { service } = makeService(
      eventRow({ additionalInfo: withEventDetails({ irlLink: 'https://x.io' }, stored) })
    );
    const detail = await service.getPLEventDetail('ev-1', null);

    expect(detail.details).toEqual(withNoMatches(stored));
    expect(detail.details.tags.length).toBeGreaterThan(0);
    expect(detail.details.agenda).not.toBeNull();
    expect(ResponsePLEventDetailSchema.safeParse(detail).success).toBe(true);
  });

  it('R3: an event with a link returns details.locationUrl (LAB-3332)', async () => {
    const stored = mapEventDetails(EVENTS_SERVICE_EVENT);
    const { service } = makeService(
      eventRow({ additionalInfo: withEventDetails({ irlLink: 'https://x.io' }, stored) })
    );
    const detail = await service.getPLEventDetail('ev-1', null);

    expect(detail.details.locationUrl).toBe('https://maps.example.org/?q=Fixture+Venue');
    expect(ResponsePLEventDetailSchema.safeParse(detail).success).toBe(true);
  });

  it('R4: an event with no link returns details.locationUrl null, not a missing key (LAB-3332)', async () => {
    const noLink = mapEventDetails({ ...EVENTS_SERVICE_EVENT, location_url: undefined });
    const olderShape = { tags: [{ name: 'AI', color: null }] };
    for (const additionalInfo of [null, { details: noLink }, { details: olderShape }]) {
      const { service } = makeService(eventRow({ additionalInfo }));
      const detail = await service.getPLEventDetail('ev-1', VIEWER);

      expect(detail.details).toHaveProperty('locationUrl', null);
      expect(ResponsePLEventDetailSchema.safeParse(detail).success).toBe(true);
    }
  });

  it('an event never resynced returns empty details, never missing fields (LAB-3214)', async () => {
    for (const additionalInfo of [null, { irlLink: 'https://x.io' }]) {
      const { service } = makeService(eventRow({ additionalInfo }));
      const detail = await service.getPLEventDetail('ev-1', VIEWER);
      expect(detail.details).toEqual(emptyPLEventDetails());
    }
  });

  it('an in-person event returns its venue, time zone, links and all-day flag from the columns (LAB-3281)', async () => {
    const { service } = makeService(
      eventRow({
        timezone: 'Europe/Lisbon',
        isAllDay: true,
        venueAddress: 'Avenida da Liberdade 10',
        latitude: 38.7205,
        longitude: -9.1453,
        registrationUrl: 'https://example.org/register',
        meetingUrl: 'https://meet.example.org/room',
      })
    );
    const detail = await service.getPLEventDetail('ev-1', null);

    expect(ResponsePLEventDetailSchema.safeParse(detail).success).toBe(true);
    expect(detail).toMatchObject({
      timezone: 'Europe/Lisbon',
      allDay: true,
      venue: { address: 'Avenida da Liberdade 10', latitude: 38.7205, longitude: -9.1453 },
      registrationUrl: 'https://example.org/register',
      meetingUrl: 'https://meet.example.org/room',
    });
  });

  it('an event with none of the new columns reads null venue and links, and its gathering time zone', async () => {
    const { service } = makeService(eventRow());
    const detail = await service.getPLEventDetail('ev-1', null);

    expect(detail).toMatchObject({
      timezone: 'Europe/Lisbon',
      allDay: false,
      venue: null,
      registrationUrl: null,
      meetingUrl: null,
    });
  });

  it('details come from the columns, with tag colours, host logo and the rest from the stored JSON', async () => {
    const stored = mapEventDetails(EVENTS_SERVICE_EVENT);
    const { service } = makeService(
      eventRow({
        additionalInfo: withEventDetails(null, {
          ...stored,
          tags: [{ name: 'DeSci', color: '#0af' }],
          format: 'IN-PERSON',
          accessOption: null,
        }),
        format: 'HYBRID',
        accessOption: 'PAID',
        tags: ['DeSci', 'Robotics'],
        hostName: 'Protocol Labs R&D',
      })
    );
    const { details } = await service.getPLEventDetail('ev-1', null);

    expect(details.format).toBe('HYBRID');
    expect(details.accessOption).toBe('PAID');
    expect(details.tags).toEqual([
      { name: 'DeSci', color: '#0af' },
      { name: 'Robotics', color: null },
    ]);
    expect(details.host).toEqual({ name: 'Protocol Labs R&D', logo: stored.host?.logo, match: null, link: null });
    expect(details.agenda).toEqual(stored.agenda);
    expect(details.coHosts).toEqual(withNoMatches(stored).coHosts);
    expect(details.locationUrl).toBe(stored.locationUrl);
  });

  it('a pending event is a 404 for another member and for a signed-out viewer (LAB-3325)', async () => {
    const pending = eventRow({ status: 'PENDING', submitterUid: 'm-submitter' });
    await expect(makeService(pending).service.getPLEventDetail('ev-1', VIEWER)).rejects.toBeInstanceOf(
      NotFoundException
    );
    await expect(makeService(pending).service.getPLEventDetail('ev-1', null)).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      makeService(eventRow({ status: 'REJECTED', submitterUid: 'm-submitter' })).service.getPLEventDetail(
        'ev-1',
        VIEWER
      )
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('the submitter reads their pending event with its status and the edit form fields', async () => {
    const pending = eventRow({
      status: 'PENDING',
      submitterUid: 'm-submitter',
      reviewNote: null,
      updatedAt: new Date('2026-11-19T10:00:00.000Z'),
      logoUid: 'img-1',
      timezone: 'Europe/Lisbon',
      isAllDay: true,
      format: 'IN_PERSON',
      accessOption: 'OPEN',
      tags: ['AI'],
      hostName: 'Protocol Labs',
      venueAddress: 'Avenida da Liberdade 10',
      latitude: 38.72,
      longitude: -9.14,
      registrationUrl: 'https://lu.ma/abc',
      meetingUrl: null,
      eventAssociations: [{ role: 'HOST', memberUid: 'm-1', teamUid: null }],
      additionalInfo: { details: { locationUrl: 'https://maps.app.goo.gl/abc', locationInstructions: 'Door B' } },
      privateDetails: {
        hostEmail: 'host@pl.xyz',
        coHosts: [{ name: 'Ann', email: 'ann@example.org' }],
        address: { city: 'Lisbon', state: null, country: 'Portugal' },
      },
    });
    const detail = await makeService(pending).service.getPLEventDetail('ev-1', { uid: 'm-submitter' } as any);

    expect(ResponsePLEventDetailSchema.safeParse(detail).success).toBe(true);
    expect(detail).toMatchObject({
      status: 'PENDING',
      timezone: 'Europe/Lisbon',
      allDay: true,
      logoUid: 'img-1',
      format: 'IN_PERSON',
      accessOption: 'OPEN',
      tags: ['AI'],
      hostName: 'Protocol Labs',
      hostEmail: 'host@pl.xyz',
      coHosts: [{ name: 'Ann', email: 'ann@example.org' }],
      registrationUrl: 'https://lu.ma/abc',
      meetingUrl: null,
      updatedAt: '2026-11-19T10:00:00.000Z',
      address: {
        address: 'Avenida da Liberdade 10',
        city: 'Lisbon',
        state: null,
        country: 'Portugal',
        latitude: 38.72,
        longitude: -9.14,
        locationUrl: 'https://maps.app.goo.gl/abc',
        locationInstructions: 'Door B',
      },
      associations: [{ role: 'HOST', memberUid: 'm-1', teamUid: null }],
    });
  });

  it('a directory admin reads a pending event with its status, but not a draft', async () => {
    const admin = { uid: 'm-admin', isDirectoryAdmin: true } as any;
    const pending = eventRow({ status: 'PENDING', submitterUid: 'm-submitter' });
    expect((await makeService(pending).service.getPLEventDetail('ev-1', admin)).status).toBe('PENDING');

    const draft = eventRow({ status: 'DRAFT', submitterUid: 'm-submitter' });
    await expect(makeService(draft).service.getPLEventDetail('ev-1', admin)).rejects.toBeInstanceOf(NotFoundException);
    expect((await makeService(draft).service.getPLEventDetail('ev-1', { uid: 'm-submitter' } as any)).status).toBe(
      'DRAFT'
    );
  });

  it('another member reads an approved event with the host name and no host email or status', async () => {
    const approved = eventRow({
      submitterUid: 'm-submitter',
      hostName: 'Protocol Labs',
      privateDetails: { hostEmail: 'host@pl.xyz', coHosts: [{ name: 'Ann', email: 'ann@example.org' }] },
    });
    const detail = await makeService(approved).service.getPLEventDetail('ev-1', VIEWER);

    expect(detail.details.host).toEqual({ name: 'Protocol Labs', logo: null, match: null, link: null });
    expect(detail).not.toHaveProperty('status');
    expect(detail).not.toHaveProperty('hostEmail');
    expect(JSON.stringify(detail)).not.toContain('@');
  });

  it('a guest whose member is REJECTED is not counted, not a face and not a host', async () => {
    const { service } = makeService(eventRow(), {
      going: ['m-bad', 'm-1', 'm-2', 'm-3'],
      hosts: ['m-bad', 'm-1'],
      rejected: ['m-bad'],
    });
    const detail = await service.getPLEventDetail('ev-1', VIEWER);
    expect(detail.goingCount).toBe(3);
    expect(detail.faces.map((f) => f.uid)).toEqual(['m-1', 'm-2', 'm-3']);
    expect(detail.hosts.map((h) => h.uid)).toEqual(['m-1']);
  });

  it('an event without a gathering has location null', async () => {
    const { service } = makeService(eventRow({ location: null }));
    const detail = await service.getPLEventDetail('ev-1', VIEWER);
    expect(detail.location).toBeNull();
  });

  it("timezone is the event's own (column, then stored details), then the gathering's, then null (LAB-3403)", async () => {
    const own = { details: mapEventDetails({ ...EVENTS_SERVICE_EVENT, timezone: 'America/Chicago' }) };
    const none = { details: mapEventDetails({ ...EVENTS_SERVICE_EVENT, timezone: undefined }) };
    const cases: Array<[Record<string, unknown>, string | null]> = [
      [{ timezone: 'Asia/Tokyo', additionalInfo: own }, 'Asia/Tokyo'],
      [{ additionalInfo: own }, 'America/Chicago'],
      [{ additionalInfo: own, location: null }, 'America/Chicago'],
      [{ additionalInfo: none }, 'Europe/Lisbon'],
      [{ additionalInfo: null }, 'Europe/Lisbon'],
      [{ additionalInfo: none, location: null }, null],
    ];
    for (const [overrides, expected] of cases) {
      const { service } = makeService(eventRow(overrides));
      const detail = await service.getPLEventDetail('ev-1', null);
      expect(detail.timezone).toBe(expected);
      expect(ResponsePLEventDetailSchema.safeParse(detail).success).toBe(true);
    }
  });
});

describe('getPLEventDetail: host matches (LAB-3637)', () => {
  const APPROVED = { memberApproval: { state: 'APPROVED' } };
  const DIRECTORY: InMemoryTables = {
    image: [
      { uid: 'img-pl', url: 'https://img/pl-logo.png' },
      { uid: 'img-jane', url: 'https://img/jane.jpg' },
    ],
    team: [
      { uid: 't-pl', name: 'Protocol Labs', logoUid: 'img-pl', status: 'ACTIVE', accessLevel: 'L1' },
      { uid: 't-ff', name: 'Filecoin Foundation', logoUid: null, status: 'ACTIVE', accessLevel: null },
      { uid: 't-sponsor', name: 'Example Sponsor', status: 'ACTIVE', accessLevel: null },
    ],
    member: [
      { uid: 'm-jane', name: 'Jane Doe', imageUid: 'img-jane', deletedAt: null, ...APPROVED },
      { uid: 'm-ann', name: 'Ann', imageUid: null, deletedAt: null, ...APPROVED },
    ],
  };
  const PL_MATCH = { kind: 'team', uid: 't-pl', image: 'https://img/pl-logo.png' };

  it('sets details.host.match and details.coHosts[].match; sponsors get no match', async () => {
    const stored = mapEventDetails(EVENTS_SERVICE_EVENT);
    const { service } = makeService(
      eventRow({
        hostName: 'Protocol Labs',
        additionalInfo: withEventDetails(null, {
          ...stored,
          coHosts: [
            { name: ' jane DOE ', logo: null },
            { name: 'Ann', logo: 'https://img/ann-logo.png' },
            { name: 'Nobody Here', logo: null },
          ],
        }),
      }),
      { directory: DIRECTORY }
    );
    const detail = await service.getPLEventDetail('ev-1', null);

    expect(detail.details.host).toEqual({
      name: 'Protocol Labs',
      logo: stored.host?.logo,
      match: PL_MATCH,
      link: null,
    });
    expect(detail.details.coHosts).toEqual([
      {
        name: 'jane DOE',
        logo: null,
        match: { kind: 'member', uid: 'm-jane', image: 'https://img/jane.jpg' },
        link: null,
      },
      {
        name: 'Ann',
        logo: 'https://img/ann-logo.png',
        match: { kind: 'member', uid: 'm-ann', image: null },
        link: null,
      },
      { name: 'Nobody Here', logo: null, match: null, link: null },
    ]);
    expect(detail.details.sponsors).toEqual([{ name: 'Example Sponsor', logo: null }]);
    expect(ResponsePLEventDetailSchema.safeParse(detail).success).toBe(true);
  });

  it('a signed-out viewer and a signed-in member get the same match', async () => {
    const event = eventRow({ hostName: 'Protocol Labs' });
    const signedOut = await makeService(event, { directory: DIRECTORY }).service.getPLEventDetail('ev-1', null);
    const signedIn = await makeService(event, { directory: DIRECTORY }).service.getPLEventDetail('ev-1', VIEWER);

    expect(signedOut.details.host?.match).toEqual(PL_MATCH);
    expect(signedIn.details.host?.match).toEqual(PL_MATCH);
  });

  it('an event synced from the events app (details only in additionalInfo, no hostName column) matches like a new one', async () => {
    const synced = eventRow({
      hostName: null,
      additionalInfo: withEventDetails(null, mapEventDetails(EVENTS_SERVICE_EVENT)),
    });
    const created = eventRow({ hostName: 'Protocol Labs', additionalInfo: null });

    const fromSync = await makeService(synced, { directory: DIRECTORY }).service.getPLEventDetail('ev-1', null);
    const fromForm = await makeService(created, { directory: DIRECTORY }).service.getPLEventDetail('ev-1', null);

    expect(fromSync.details.host?.match).toEqual(PL_MATCH);
    expect(fromForm.details.host?.match).toEqual(PL_MATCH);
    expect(fromSync.details.coHosts).toEqual([
      {
        name: 'Filecoin Foundation',
        logo: 'https://example.org/logos/ff.png',
        match: { kind: 'team', uid: 't-ff', image: null },
        link: null,
      },
    ]);
  });

  it('makes one members query and one teams query, and none for an event with no host or co-host', async () => {
    const hosted = makeService(
      eventRow({
        hostName: 'Protocol Labs',
        additionalInfo: withEventDetails(null, mapEventDetails(EVENTS_SERVICE_EVENT)),
      }),
      {
        directory: DIRECTORY,
      }
    );
    await hosted.service.getPLEventDetail('ev-1', null);
    expect(hosted.directory.findManyCalls('member')).toBe(1);
    expect(hosted.directory.findManyCalls('team')).toBe(1);

    const bare = makeService(eventRow({ hostName: null, additionalInfo: null }), { directory: DIRECTORY });
    const detail = await bare.service.getPLEventDetail('ev-1', null);
    expect(detail.details.host).toBeNull();
    expect(bare.directory.findManyCalls('member')).toBe(0);
    expect(bare.directory.findManyCalls('team')).toBe(0);
  });
});

describe('getPLEventDetail: saved host links (LAB-3655)', () => {
  const APPROVED = { memberApproval: { state: 'APPROVED' } };
  const DIRECTORY: InMemoryTables = {
    image: [{ uid: 'img-twin', url: 'https://img/twin.jpg' }],
    member: [
      { uid: 'm-twin-1', name: 'Alex Twin', imageUid: 'img-twin', deletedAt: null, ...APPROVED },
      { uid: 'm-twin-2', name: 'Alex Twin', imageUid: null, deletedAt: null, ...APPROVED },
      { uid: 'm-gone', name: 'Gone Person', imageUid: null, deletedAt: new Date('2026-01-01'), ...APPROVED },
      { uid: 'm-gone-twin', name: 'Gone Person', imageUid: null, deletedAt: null, ...APPROVED },
    ],
    team: [{ uid: 't-l0', name: 'Stealth Co', logoUid: null, status: 'ACTIVE', accessLevel: 'L0' }],
  };
  const TWIN_1 = { kind: 'member', uid: 'm-twin-1' };
  const TWIN_2 = { kind: 'member', uid: 'm-twin-2' };
  const linkedEvent = (extra: Record<string, unknown> = {}) =>
    eventRow({
      submitterUid: 'm-submitter',
      hostName: 'Alex Twin',
      additionalInfo: withEventDetails(null, {
        ...emptyPLEventDetails(),
        coHosts: [
          { name: 'Alex Twin', logo: null },
          { name: 'Gone Person', logo: null },
          { name: 'Stealth Co', logo: null },
          { name: 'Gone Person', logo: null },
        ],
      }),
      privateDetails: {
        hostEmail: 'host@pl.xyz',
        hostLink: { ...TWIN_1, name: 'Alex Twin' },
        coHosts: [
          { name: 'Alex Twin', email: null, link: TWIN_2 },
          { name: 'Gone Person', email: null, link: { kind: 'member', uid: 'm-gone' } },
          { name: 'Stealth Co', email: null, link: { kind: 'team', uid: 't-l0' } },
          { name: 'Gone Person', email: null, link: null },
        ],
      },
      ...extra,
    });

  it('a saved link gives the match and the link; a hidden one gives neither and no name match', async () => {
    const detail = await makeService(linkedEvent(), { directory: DIRECTORY }).service.getPLEventDetail('ev-1', null);

    expect(detail.details.host).toEqual({
      name: 'Alex Twin',
      logo: null,
      match: { kind: 'member', uid: 'm-twin-1', image: 'https://img/twin.jpg' },
      link: TWIN_1,
    });
    expect(detail.details.coHosts.map((coHost) => [coHost.name, coHost.match?.uid ?? null, coHost.link])).toEqual([
      ['Alex Twin', 'm-twin-2', TWIN_2],
      // Linked to a deleted member: nobody, although a visible "Gone Person" exists.
      ['Gone Person', null, null],
      ['Stealth Co', null, null],
      // No link: the name rule finds the visible "Gone Person".
      ['Gone Person', 'm-gone-twin', null],
    ]);
    // A signed-out viewer gets no private data and no hidden uid.
    const text = JSON.stringify(detail);
    expect(text).not.toContain('m-gone"');
    expect(text).not.toContain('t-l0');
    expect(detail).not.toHaveProperty('hostLink');
    expect(ResponsePLEventDetailSchema.safeParse(detail).success).toBe(true);
  });

  it('the editor gets hostLink and each co-host link, visible ones only, for the edit form to send back', async () => {
    const detail = await makeService(linkedEvent(), { directory: DIRECTORY }).service.getPLEventDetail('ev-1', {
      uid: 'm-submitter',
    } as any);

    expect(detail.hostLink).toEqual(TWIN_1);
    expect(detail.coHosts).toEqual([
      { name: 'Alex Twin', email: null, link: TWIN_2 },
      { name: 'Gone Person', email: null, link: null },
      { name: 'Stealth Co', email: null, link: null },
      { name: 'Gone Person', email: null, link: null },
    ]);
    expect(ResponsePLEventDetailSchema.safeParse(detail).success).toBe(true);
  });

  it('a host link saved for another name does not apply: the name rule does', async () => {
    const detail = await makeService(linkedEvent({ hostName: 'Gone Person' }), {
      directory: DIRECTORY,
    }).service.getPLEventDetail('ev-1', { uid: 'm-submitter' } as any);
    expect(detail.details.host?.match?.uid).toBe('m-gone-twin');
    expect(detail.details.host?.link).toBeNull();
    expect(detail.hostLink).toBeNull();
  });

  it('the editor gets hostLink null while the linked host is hidden, and no match by name', async () => {
    const detail = await makeService(
      linkedEvent({
        hostName: 'Gone Person',
        privateDetails: { hostLink: { kind: 'member', uid: 'm-gone', name: 'Gone Person' }, coHosts: [] },
      }),
      { directory: DIRECTORY }
    ).service.getPLEventDetail('ev-1', { uid: 'm-submitter' } as any);
    expect(detail.hostLink).toBeNull();
    expect(detail.details.host).toEqual({ name: 'Gone Person', logo: null, match: null, link: null });
  });

  it('still one members query and one teams query', async () => {
    const { service, directory } = makeService(linkedEvent(), { directory: DIRECTORY });
    await service.getPLEventDetail('ev-1', null);
    expect(directory.findManyCalls('member')).toBe(1);
    expect(directory.findManyCalls('team')).toBe(1);
  });
});

describe('pl-event-detail helpers (LAB-3213)', () => {
  it('cityOf takes the part before the first comma', () => {
    expect(cityOf('Lisbon, Portugal')).toBe('Lisbon');
    expect(cityOf('Denver')).toBe('Denver');
    expect(cityOf(', nowhere')).toBeNull();
    expect(cityOf(null)).toBeNull();
  });

  it('visibleResources drops private ones for signed-out viewers only', () => {
    const list = [{ a: 1 }, { a: 2, isPrivate: true }];
    expect(visibleResources(list, true)).toEqual(list);
    expect(visibleResources(list, false)).toEqual([{ a: 1 }]);
    expect(visibleResources(null, false)).toEqual([]);
  });

  it('eventVenue and venuePosition read 0,0 as no position (LAB-3446)', () => {
    expect(eventVenue({ venueAddress: null, latitude: 0, longitude: 0 })).toBeNull();
    expect(eventVenue({ venueAddress: 'Abu Dhabi', latitude: 0, longitude: 0 })).toEqual({
      address: 'Abu Dhabi',
      latitude: null,
      longitude: null,
    });
    expect(venuePosition({ latitude: 0, longitude: 32.58 })).toEqual({ latitude: 0, longitude: 32.58 });
    expect(venuePosition({ latitude: 51.5, longitude: 0 })).toEqual({ latitude: 51.5, longitude: 0 });
  });
});

describe('isInviteOnlyEvent and hidesEventAttendance (LAB-3281, QA 3281-5)', () => {
  it('treats type INVITE_ONLY or accessOption INVITE as invite-only', () => {
    expect(isInviteOnlyEvent({ type: 'INVITE_ONLY', accessOption: null })).toBe(true);
    expect(isInviteOnlyEvent({ type: null, accessOption: 'INVITE' })).toBe(true);
    expect(isInviteOnlyEvent({ type: 'IN_PERSON', accessOption: 'INVITE' })).toBe(true);
    expect(isInviteOnlyEvent({ type: 'IN_PERSON', accessOption: 'OPEN' })).toBe(false);
    expect(isInviteOnlyEvent({ type: null, accessOption: null })).toBe(false);
  });

  it('hides attendance only from signed-out viewers', () => {
    expect(hidesEventAttendance({ type: null, accessOption: 'INVITE' }, false)).toBe(true);
    expect(hidesEventAttendance({ type: null, accessOption: 'INVITE' }, true)).toBe(false);
    expect(hidesEventAttendance({ type: 'IN_PERSON', accessOption: 'PAID' }, false)).toBe(false);
  });
});
