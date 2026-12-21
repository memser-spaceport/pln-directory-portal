// The real collaborators pull in a module graph that overflows ts-jest's type check (TS 4.7), so they are stubbed.
jest.mock('../shared/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../shared/log.service', () => ({ LogService: class {} }));
jest.mock('../utils/cache/cache.service', () => ({ CacheService: class {} }));
jest.mock('./push/irl-gathering-push-candidates.service', () => ({ IrlGatheringPushCandidatesService: class {} }));
jest.mock('../access-control-v2/services/access-control-v2.service', () => ({ AccessControlV2Service: class {} }));

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { PLEventSubmitBodySchema } from 'libs/contracts/src/schema/pl-event-body';
import { InMemoryPrisma, InMemoryTables } from './fixtures/in-memory-prisma';
import { eventEditorFields, eventReadAccess } from './pl-event-detail';
import { assembleEventDetails } from './pl-event-details.mapper';
import {
  deriveEventType,
  EventActor,
  eventSlug,
  resolveEventDate,
  sanitizeEventDescription,
  statusOnSubmit,
} from './pl-event-write';
import { PLEventWriteService } from './pl-event-write.service';

/** LAB-3325 / LAB-3343: the event write path. */

const FORUM_MEMBER: EventActor = { kind: 'member', memberUid: 'm-forum', trusted: true, isAdmin: false };
const PLAIN_MEMBER: EventActor = { kind: 'member', memberUid: 'm-plain', trusted: false, isAdmin: false };
const ADMIN: EventActor = { kind: 'member', memberUid: 'm-admin', trusted: false, isAdmin: true };
const PARTNER: EventActor = { kind: 'integration', teamUid: 't-curator' };

const VALID = {
  name: 'Lisbon Builders Night',
  startDate: '2026-07-24T18:00:00+01:00',
  endDate: '2026-07-24T21:00:00+01:00',
  timezone: 'Europe/Lisbon',
  format: 'IN_PERSON',
  tags: ['Networking Event'],
  hostName: 'Protocol Labs',
  address: {
    address: 'Avenida da Liberdade 10',
    city: 'Lisbon',
    country: 'Portugal',
    latitude: 38.72,
    longitude: -9.14,
  },
};

const body = (extra: Record<string, unknown> = {}) => {
  const { draft, ...fields } = PLEventSubmitBodySchema.parse({ ...VALID, ...extra });
  return fields;
};

const BASE_TABLES: InMemoryTables = {
  member: [{ uid: 'm-forum' }, { uid: 'm-plain' }, { uid: 'm-admin' }, { uid: 'm-host' }, { uid: 'm-speaker' }],
  team: [{ uid: 't-curator' }, { uid: 't-sponsor' }],
  image: [{ uid: 'img-1', url: 'https://img/1.png' }],
  teamMemberRole: [{ memberUid: 'm-host', teamUid: 't-sponsor', mainTeam: true }],
  pLEventLocation: [
    { uid: 'loc-denver', location: 'Denver, United States', timezone: 'America/Denver', isDeleted: false },
  ],
  pLEventLocationAssociation: [
    {
      uid: 'assoc-denver',
      locationUid: 'loc-denver',
      city: 'Denver',
      state: 'Colorado',
      country: 'United States',
      isDeleted: false,
      createdAt: new Date('2026-01-01'),
    },
  ],
};

function setup(tables: InMemoryTables = {}) {
  const db = new InMemoryPrisma({ ...JSON.parse(JSON.stringify(BASE_TABLES)), ...tables });
  const pushCandidates = { refreshCandidatesForEvents: jest.fn(async () => undefined) };
  const cache = { reset: jest.fn() };
  const accessControl = { hasPermission: jest.fn(async (uid: string) => ({ allowed: uid === 'm-forum' })) };
  const service = new PLEventWriteService(
    db.client() as any,
    { info: jest.fn(), error: jest.fn() } as any,
    cache as any,
    pushCandidates as any,
    accessControl as any
  );
  const event = (uid: string) => db.all('pLEvent').find((row) => row.uid === uid)!;
  const guests = (eventUid: string) => db.all('pLEventGuest').filter((row) => row.eventUid === eventUid);
  return { service, db, event, guests, pushCandidates, cache, accessControl };
}

describe('gatherings are resolved from the address (design D6)', () => {
  it('a known city reuses its gathering', async () => {
    const { service, event, db } = setup();
    const { uid } = await service.createEvent(
      body({ address: { city: 'denver', state: 'Colorado', country: 'United States' } }),
      FORUM_MEMBER
    );
    expect(event(uid)).toMatchObject({
      locationUid: 'loc-denver',
      pLEventLocationAssociationUid: 'assoc-denver',
      locationStatus: 'AUTO_MAPPED',
    });
    expect(db.all('pLEventLocation')).toHaveLength(1);
    expect(db.all('pLEventLocationAssociation')).toHaveLength(1);
  });

  it('an unknown city creates a gathering and an AUTO_MAPPED association', async () => {
    const { service, event, db } = setup();
    const { uid } = await service.createEvent(body(), FORUM_MEMBER);

    const created = db.all('pLEventLocation').find((row) => row.location === 'Lisbon, Portugal')!;
    expect(created).toMatchObject({
      country: 'Portugal',
      timezone: 'Europe/Lisbon',
      latitude: '38.72',
      longitude: '-9.14',
    });
    const association = db.all('pLEventLocationAssociation').find((row) => row.locationUid === created.uid)!;
    expect(association).toMatchObject({ city: 'Lisbon', state: null, country: 'Portugal' });
    expect(event(uid)).toMatchObject({
      locationUid: created.uid,
      pLEventLocationAssociationUid: association.uid,
      locationStatus: 'AUTO_MAPPED',
    });

    // The next event in the same city reuses both.
    const second = await service.createEvent(body({ name: 'Second' }), FORUM_MEMBER);
    expect(event(second.uid).locationUid).toBe(created.uid);
    expect(db.all('pLEventLocation').filter((row) => row.location === 'Lisbon, Portugal')).toHaveLength(1);
  });

  it('does not reuse a city-only gathering of another country', async () => {
    const { service, event, db } = setup({
      pLEventLocation: [
        {
          uid: 'loc-lisbon-us',
          location: 'Lisbon',
          country: 'United States',
          timezone: 'America/New_York',
          isDeleted: false,
        },
      ],
      pLEventLocationAssociation: [],
    });
    const { uid } = await service.createEvent(body(), FORUM_MEMBER);

    const created = db.all('pLEventLocation').find((row) => row.location === 'Lisbon, Portugal')!;
    expect(created).toMatchObject({ country: 'Portugal', timezone: 'Europe/Lisbon' });
    expect(event(uid).locationUid).toBe(created.uid);
    expect(event(uid).locationUid).not.toBe('loc-lisbon-us');
  });

  it('reuses a city-only gathering with no country, or with the same country', async () => {
    for (const country of [null, '', 'portugal']) {
      const { service, event, db } = setup({
        pLEventLocation: [
          { uid: 'loc-lisbon', location: 'lisbon', country, timezone: 'Europe/Lisbon', isDeleted: false },
        ],
        pLEventLocationAssociation: [],
      });
      const { uid } = await service.createEvent(body(), FORUM_MEMBER);
      expect(event(uid).locationUid).toBe('loc-lisbon');
      expect(db.all('pLEventLocation')).toHaveLength(1);
    }
  });

  it('a virtual event uses the shared Online gathering', async () => {
    const { service, event, db } = setup();
    const { uid } = await service.createEvent(body({ format: 'VIRTUAL' }), FORUM_MEMBER);
    const online = db.all('pLEventLocation').find((row) => row.location === 'Online');
    expect(event(uid)).toMatchObject({
      locationUid: online?.uid,
      pLEventLocationAssociationUid: null,
      locationStatus: 'AUTO_MAPPED',
      type: 'VIRTUAL',
    });
    const { uid: second } = await service.createEvent(
      body({ format: 'VIRTUAL', name: 'Second call' }),
      FORUM_MEMBER
    );
    expect(event(second).locationUid).toBe(online?.uid);
    expect(db.all('pLEventLocation').filter((row) => row.location === 'Online')).toHaveLength(1);
  });

  it('an in-person event with no address uses the shared Online gathering', async () => {
    const { service, event, db } = setup();
    const { uid, status } = await service.createEvent(body({ address: undefined }), FORUM_MEMBER);
    const online = db.all('pLEventLocation').find((row) => row.location === 'Online');
    expect(status).toBe('APPROVED');
    expect(event(uid)).toMatchObject({
      locationUid: online?.uid,
      format: 'IN_PERSON',
      venueAddress: null,
    });
  });
});

describe('type and slug', () => {
  it('derives type from access and format', () => {
    expect(deriveEventType('IN_PERSON', 'INVITE')).toBe('INVITE_ONLY');
    expect(deriveEventType('VIRTUAL', 'INVITE')).toBe('INVITE_ONLY');
    expect(deriveEventType('VIRTUAL', 'OPEN')).toBe('VIRTUAL');
    expect(deriveEventType('HYBRID', 'PAID')).toBe('IN_PERSON');
    expect(deriveEventType(null, null)).toBe('IN_PERSON');
  });

  it('stores the derived type and keeps it in step on an edit', async () => {
    const { service, event } = setup();
    const { uid } = await service.createEvent(body({ accessOption: 'INVITE' }), FORUM_MEMBER);
    expect(event(uid).type).toBe('INVITE_ONLY');
    await service.updateEvent(event(uid) as any, { accessOption: 'OPEN' }, FORUM_MEMBER);
    expect(event(uid).type).toBe('IN_PERSON');
  });

  it('gives two events with the same name different slugs', async () => {
    const { service, event } = setup();
    const first = await service.createEvent(body(), FORUM_MEMBER);
    const second = await service.createEvent(body(), FORUM_MEMBER);
    expect(event(first.uid).slugURL).toMatch(/^lisbon-builders-night-[a-z0-9]{6}$/);
    expect(event(second.uid).slugURL).toMatch(/^lisbon-builders-night-[a-z0-9]{6}$/);
    expect(event(first.uid).slugURL).not.toBe(event(second.uid).slugURL);
    expect(eventSlug('Ünïcode & Friends!!', 'abc123')).toBe('unicode-friends-abc123');
    expect(eventSlug('日本', 'abc123')).toBe('event-abc123');
  });
});

describe('the status rule (design D4)', () => {
  it('follows the actor', () => {
    expect(statusOnSubmit(FORUM_MEMBER)).toBe('APPROVED');
    expect(statusOnSubmit(ADMIN)).toBe('APPROVED');
    expect(statusOnSubmit(PLAIN_MEMBER)).toBe('PENDING');
    expect(statusOnSubmit(PARTNER)).toBe('APPROVED');
  });

  it('stamps the status, the submitter and the source for each actor', async () => {
    const { service, event } = setup();
    const forum = await service.createEvent(body(), FORUM_MEMBER);
    const plain = await service.createEvent(body(), PLAIN_MEMBER);
    const partner = await service.createEvent(body(), PARTNER, { externalId: 'evt-1' });

    expect(event(forum.uid)).toMatchObject({ status: 'APPROVED', submitterUid: 'm-forum', sourceTeamUid: null });
    expect(event(plain.uid)).toMatchObject({ status: 'PENDING', submitterUid: 'm-plain' });
    expect(event(partner.uid)).toMatchObject({
      status: 'APPROVED',
      submitterUid: null,
      sourceTeamUid: 't-curator',
      externalId: 'evt-1',
    });
  });

  it('builds the member actor from forum.write and the admin flag', async () => {
    const { service, accessControl } = setup();
    expect(await service.memberActor({ uid: 'm-forum', isDirectoryAdmin: false })).toEqual(FORUM_MEMBER);
    expect(await service.memberActor({ uid: 'm-admin', isDirectoryAdmin: true })).toEqual(ADMIN);
    expect(await service.memberActor({ uid: 'm-plain' })).toEqual(PLAIN_MEMBER);
    expect(accessControl.hasPermission).toHaveBeenCalledWith('m-forum', 'forum.write');
  });

  it('a submitter cannot choose a status: the body has no such field', () => {
    expect(body({ status: 'APPROVED' })).not.toHaveProperty('status');
  });

  it('an edit keeps the status; a directory admin can set it', async () => {
    const { service, event } = setup();
    const { uid } = await service.createEvent(body(), FORUM_MEMBER);
    const edited = await service.updateEvent(
      event(uid) as any,
      { startDate: '2026-07-25T18:00:00+01:00', endDate: '2026-07-25T21:00:00+01:00' },
      FORUM_MEMBER
    );
    expect(edited.status).toBe('APPROVED');
    expect(event(uid).startDate).toEqual(new Date('2026-07-25T17:00:00Z'));

    const hidden = await service.updateEvent(event(uid) as any, {}, ADMIN, { status: 'REJECTED' as any });
    expect(hidden.status).toBe('REJECTED');
    expect(event(uid).reviewedAt).toBeInstanceOf(Date);
  });
});

describe('guest rows of named members follow the status (design D5)', () => {
  const associations = [
    { role: 'HOST', memberUid: 'm-host' },
    { role: 'SPEAKER', memberUid: 'm-host' },
    { role: 'SPEAKER', memberUid: 'm-speaker' },
    { role: 'SPONSOR', teamUid: 't-sponsor' },
  ];

  it('an approved event gets a guest row for each named member', async () => {
    const { service, guests, db, event } = setup();
    const { uid } = await service.createEvent(body({ associations }), FORUM_MEMBER);

    expect(db.all('pLEventAssociation').filter((row) => row.eventUid === uid)).toHaveLength(4);
    const rows = guests(uid);
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.memberUid === 'm-host')).toMatchObject({
      isHost: true,
      isSpeaker: true,
      isSponsor: false,
      teamUid: 't-sponsor',
      locationUid: event(uid).locationUid,
    });
    expect(rows.find((row) => row.memberUid === 'm-speaker')).toMatchObject({
      isHost: false,
      isSpeaker: true,
      teamUid: null,
    });
  });

  it('a pending event gets none until it is approved', async () => {
    const { service, guests, event } = setup();
    const { uid, status } = await service.createEvent(body({ associations }), PLAIN_MEMBER);
    expect(status).toBe('PENDING');
    expect(guests(uid)).toHaveLength(0);

    await service.decide(event(uid) as any, 'APPROVED' as any);
    expect(
      guests(uid)
        .map((row) => row.memberUid)
        .sort()
    ).toEqual(['m-host', 'm-speaker']);
  });

  it('an approved event loses them when it is rejected, and keeps a member who said "I\'m going"', async () => {
    const { service, guests, event, db } = setup();
    const { uid } = await service.createEvent(body({ associations }), FORUM_MEMBER);
    db.all('pLEventGuest').push({
      uid: 'g-self',
      memberUid: 'm-plain',
      eventUid: uid,
      locationUid: event(uid).locationUid,
    });

    await service.decide(event(uid) as any, 'REJECTED' as any, 'Not a PL event');
    expect(guests(uid).map((row) => row.uid)).toEqual(['g-self']);
    expect(event(uid)).toMatchObject({ status: 'REJECTED', reviewNote: 'Not a PL event' });
  });

  it('repeating a decision changes nothing', async () => {
    const { service, event } = setup();
    const { uid } = await service.createEvent(body(), PLAIN_MEMBER);
    await service.decide(event(uid) as any, 'APPROVED' as any, 'ok');
    const reviewedAt = event(uid).reviewedAt;
    const again = await service.decide(event(uid) as any, 'APPROVED' as any, 'another note');
    expect(again).toEqual({ uid, status: 'APPROVED' });
    expect(event(uid)).toMatchObject({ reviewedAt, reviewNote: 'ok' });
  });

  it('an edit replaces the links and their guest rows', async () => {
    const { service, guests, event } = setup();
    const { uid } = await service.createEvent(body({ associations }), FORUM_MEMBER);
    await service.updateEvent(
      event(uid) as any,
      { associations: [{ role: 'HOST', memberUid: 'm-speaker' }] as any },
      FORUM_MEMBER
    );
    expect(guests(uid)).toHaveLength(1);
    expect(guests(uid)[0]).toMatchObject({ memberUid: 'm-speaker', isHost: true, isSpeaker: false });
  });

  describe('a guest row is written only when a value changes (LAB-3719)', () => {
    const OLD = new Date('2026-01-01T00:00:00.000Z');
    const saved = async () => {
      const ctx = setup();
      const { uid } = await ctx.service.createEvent(body({ associations }), FORUM_MEMBER);
      const row = (memberUid: string) => ctx.guests(uid).find((item) => item.memberUid === memberUid)!;
      // The speaker's row is one she made herself: not linked.
      row('m-speaker').associationUid = null;
      ctx.guests(uid).forEach((item) => (item.updatedAt = OLD));
      const edit = () => ctx.service.updateEvent(ctx.event(uid) as any, { description: 'Edited' }, FORUM_MEMBER);
      return { ...ctx, uid, row, edit };
    };

    it('an edit that changes nothing for the named members leaves their rows as they are, updatedAt too', async () => {
      const { guests, uid, edit } = await saved();
      const before = JSON.stringify(guests(uid));
      await edit();
      expect(guests(uid)).toHaveLength(2);
      expect(JSON.stringify(guests(uid))).toBe(before);
    });

    it.each([
      ['isHost', false],
      ['isSpeaker', false],
      ['isSponsor', true],
      ['locationUid', 'loc-denver'],
      ['associationUid', 'assoc-old'],
    ])('a row with another %s is corrected, and only that row is written', async (field, value) => {
      const { row, edit } = await saved();
      const right = row('m-host')[field];
      expect(right).not.toBe(value);
      row('m-host')[field] = value;
      await edit();
      expect(row('m-host')[field]).toBe(right);
      expect(row('m-host').updatedAt).not.toEqual(OLD);
      expect(row('m-speaker').updatedAt).toEqual(OLD);
    });
  });

  it('refuses an unknown member, team or image before anything is stored', async () => {
    const { service, db } = setup();
    await expect(
      service.createEvent(body({ associations: [{ role: 'HOST', memberUid: 'nobody' }] }), FORUM_MEMBER)
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.createEvent(body({ associations: [{ role: 'SPONSOR', teamUid: 'no-team' }] }), FORUM_MEMBER)
    ).rejects.toThrow(/Unknown team: no-team/);
    await expect(service.createEvent(body({ logoUid: 'no-image' }), FORUM_MEMBER)).rejects.toThrow(/Unknown image/);
    expect(db.all('pLEvent')).toHaveLength(0);
  });
});

describe('drafts (design D12)', () => {
  const draftBody = () =>
    body({ draft: true, name: 'Draft', tags: undefined, hostName: undefined, format: undefined, address: undefined });

  it('stores a draft with a name, dates and a time zone only', async () => {
    const { service, event } = setup();
    const result = await service.createEvent(draftBody(), PLAIN_MEMBER, { draft: true });
    expect(result.status).toBe('DRAFT');
    expect(event(result.uid)).toMatchObject({
      status: 'DRAFT',
      submitterUid: 'm-plain',
      tags: [],
      hostName: null,
      format: null,
    });
  });

  it('refuses a draft from a partner key', async () => {
    const { service } = setup();
    await expect(service.createEvent(draftBody(), PARTNER, { draft: true })).rejects.toThrow(BadRequestException);
  });

  it('submitting a draft sets the status by the rule for new submissions', async () => {
    for (const [actor, status] of [
      [FORUM_MEMBER, 'APPROVED'],
      [PLAIN_MEMBER, 'PENDING'],
    ] as const) {
      const { service, event } = setup();
      const { uid } = await service.createEvent(draftBody(), actor, { draft: true });
      const result = await service.updateEvent(
        event(uid) as any,
        { tags: ['AI'], hostName: 'Protocol Labs', format: 'VIRTUAL' } as any,
        actor,
        { submit: true }
      );
      expect(result.status).toBe(status);
      expect(event(uid).reviewedAt ?? null).toBeNull();
    }
  });

  it('a draft with no host cannot be submitted and stays a draft', async () => {
    const { service, event } = setup();
    const { uid } = await service.createEvent(draftBody(), FORUM_MEMBER, { draft: true });
    await expect(
      service.updateEvent(event(uid) as any, { tags: ['AI'], format: 'VIRTUAL' } as any, FORUM_MEMBER, { submit: true })
    ).rejects.toThrow(BadRequestException);
    expect(event(uid)).toMatchObject({ status: 'DRAFT', tags: [] });
  });

  it('a draft can be saved again without the submission fields', async () => {
    const { service, event } = setup();
    const { uid } = await service.createEvent(draftBody(), PLAIN_MEMBER, { draft: true });
    const result = await service.updateEvent(event(uid) as any, { name: 'Draft 2' }, PLAIN_MEMBER);
    expect(result.status).toBe('DRAFT');
    expect(event(uid).name).toBe('Draft 2');
  });

  it('a draft is readable by its submitter only, a directory admin included', () => {
    const draft = { status: 'DRAFT', submitterUid: 'm-plain' };
    expect(eventReadAccess(draft, { uid: 'm-plain' })).toEqual({ canRead: true, isEditor: true });
    expect(eventReadAccess(draft, { uid: 'm-admin', isDirectoryAdmin: true })).toEqual({
      canRead: false,
      isEditor: false,
    });
    expect(eventReadAccess(draft, null).canRead).toBe(false);
  });
});

describe('who reads an event that is not approved', () => {
  const pending = { status: 'PENDING', submitterUid: 'm-plain' };

  it('the submitter and a directory admin do; another member and a signed-out viewer do not', () => {
    expect(eventReadAccess(pending, { uid: 'm-plain' })).toEqual({ canRead: true, isEditor: true });
    expect(eventReadAccess(pending, { uid: 'm-admin', isDirectoryAdmin: true })).toEqual({
      canRead: true,
      isEditor: true,
    });
    expect(eventReadAccess(pending, { uid: 'm-forum' })).toEqual({ canRead: false, isEditor: false });
    expect(eventReadAccess(pending, null)).toEqual({ canRead: false, isEditor: false });
  });

  it('everyone reads an approved event; only its submitter and an admin get the edit fields', () => {
    const approved = { status: 'APPROVED', submitterUid: 'm-plain' };
    expect(eventReadAccess(approved, null)).toEqual({ canRead: true, isEditor: false });
    expect(eventReadAccess(approved, { uid: 'm-forum' })).toEqual({ canRead: true, isEditor: false });
    expect(eventReadAccess(approved, { uid: 'm-plain' }).isEditor).toBe(true);
    // An event from before approval status has no submitter: no member counts as its submitter.
    expect(eventReadAccess({ status: 'APPROVED', submitterUid: null }, { uid: 'm-forum' }).isEditor).toBe(false);
  });
});

describe('the old form fields (design D12)', () => {
  const full = () =>
    body({
      hostEmail: 'host@pl.xyz',
      coHosts: [{ name: 'Ann', email: 'ann@example.org' }, { name: 'Filecoin Foundation' }],
      websiteUrl: 'https://example.org',
      registrationUrl: 'https://lu.ma/abc',
      meetingUrl: 'https://meet.example.org/x',
      locationUrl: 'https://maps.app.goo.gl/abc',
      contactInfos: { twitter: ['https://x.com/pl'] },
      agenda: {
        sessions: [{ name: 'Opening', start_date: '2026-07-24T18:00:00Z', end_date: '2026-07-24T19:00:00Z' }],
        agendaSummary: '6pm Opening',
      },
      address: { ...VALID.address, state: 'Lisboa', locationInstructions: 'Ring the bell at door B' },
      logoUid: 'img-1',
    });

  it('stores the columns, the public details and the private contacts', async () => {
    const { service, event } = setup();
    const { uid } = await service.createEvent(full(), FORUM_MEMBER);
    const row = event(uid);

    expect(row).toMatchObject({
      websiteURL: 'https://example.org',
      registrationUrl: 'https://lu.ma/abc',
      meetingUrl: 'https://meet.example.org/x',
      venueAddress: 'Avenida da Liberdade 10',
      latitude: 38.72,
      longitude: -9.14,
      logoUid: 'img-1',
      hostName: 'Protocol Labs',
      tags: ['Networking Event'],
    });
    expect(row.resources).toEqual([
      { name: 'Registration', description: 'Registration URL', link: 'https://lu.ma/abc' },
      { name: 'Website', description: 'Website URL', link: 'https://example.org' },
    ]);

    // What every viewer reads: no email anywhere.
    const details = assembleEventDetails(row.additionalInfo, row as any);
    expect(details).toMatchObject({
      host: { name: 'Protocol Labs', logo: null },
      coHosts: [
        { name: 'Ann', logo: null },
        { name: 'Filecoin Foundation', logo: null },
      ],
      locationUrl: 'https://maps.app.goo.gl/abc',
      contactInfos: { twitter: ['https://x.com/pl'] },
      locationInstructions: 'Ring the bell at door B',
    });
    expect(details.agenda?.sessions).toHaveLength(1);
    expect(JSON.stringify(details)).not.toContain('@');

    // What the submitter and a directory admin read.
    expect(eventEditorFields(row as any)).toMatchObject({
      status: 'APPROVED',
      hostEmail: 'host@pl.xyz',
      coHosts: [
        { name: 'Ann', email: 'ann@example.org' },
        { name: 'Filecoin Foundation', email: null },
      ],
      address: {
        address: 'Avenida da Liberdade 10',
        city: 'Lisbon',
        state: 'Lisboa',
        country: 'Portugal',
        latitude: 38.72,
        longitude: -9.14,
        locationUrl: 'https://maps.app.goo.gl/abc',
        locationInstructions: 'Ring the bell at door B',
      },
      contactInfos: { twitter: ['https://x.com/pl'] },
    });
  });

  it('an edit changes what it sends, keeps the rest, and null clears a value', async () => {
    const { service, event } = setup();
    const { uid } = await service.createEvent(full(), FORUM_MEMBER);
    await service.updateEvent(
      event(uid) as any,
      { locationUrl: 'https://maps.example.org/new', meetingUrl: null, coHosts: [{ name: 'Ann' }] } as any,
      FORUM_MEMBER
    );
    const row = event(uid);
    const editor = eventEditorFields(row as any);
    expect(row.meetingUrl).toBeNull();
    expect(editor.address.locationUrl).toBe('https://maps.example.org/new');
    expect(editor.coHosts).toEqual([{ name: 'Ann', email: null, link: null }]);
    expect(editor.hostEmail).toBe('host@pl.xyz');
    expect(row.registrationUrl).toBe('https://lu.ma/abc');
  });

  it('an event with no map link reads locationUrl null', async () => {
    const { service, event } = setup();
    const { uid } = await service.createEvent(body(), FORUM_MEMBER);
    expect(assembleEventDetails(event(uid).additionalInfo, event(uid) as any).locationUrl).toBeNull();
  });

  it('a member edit that clears the tags or the host is refused; an admin may', async () => {
    const { service, event } = setup();
    const { uid } = await service.createEvent(body(), FORUM_MEMBER);
    await expect(service.updateEvent(event(uid) as any, { tags: [] }, FORUM_MEMBER)).rejects.toThrow(
      BadRequestException
    );
    await expect(service.updateEvent(event(uid) as any, { hostName: null }, FORUM_MEMBER)).rejects.toThrow(
      BadRequestException
    );
    await expect(
      service.updateEvent(event(uid) as any, { endDate: '2026-07-24T10:00:00+01:00' }, FORUM_MEMBER)
    ).rejects.toThrow(BadRequestException);
    await expect(service.updateEvent(event(uid) as any, { tags: [] }, ADMIN)).resolves.toMatchObject({
      status: 'APPROVED',
    });
  });
});

describe('the description is stored as safe HTML', () => {
  it('drops a script, an event handler and a javascript: link', () => {
    const dirty =
      '<p onclick="steal()">Hello <script>alert(1)</script><a href="javascript:alert(1)">bad</a> <a href="https://example.org" onclick="x()">good</a><img src=x onerror=alert(1)></p>';
    const clean = sanitizeEventDescription(dirty)!;
    expect(clean).not.toMatch(/script|onclick|onerror|javascript:|<img/i);
    expect(clean).toContain('<a href="https://example.org" target="_blank" rel="noopener noreferrer">good</a>');
    expect(clean).toContain('<a target="_blank" rel="noopener noreferrer">bad</a>');
  });

  it('keeps a heading, a list, text formatting and alignment', () => {
    const html =
      '<h2>Program</h2><ul><li><strong>Talks</strong></li><li><em>Demos</em> <u>and</u> <s>more</s></li></ul><p style="text-align:center;color:red">Centered<br>line</p>';
    expect(sanitizeEventDescription(html)).toBe(
      '<h2>Program</h2><ul><li><strong>Talks</strong></li><li><em>Demos</em> <u>and</u> <s>more</s></li></ul><p style="text-align:center">Centered<br />line</p>'
    );
  });

  it('sanitizes on create and on every edit; empty reads as null', async () => {
    const { service, event } = setup();
    const { uid } = await service.createEvent(body({ description: '<h2>Hi</h2><script>x</script>' }), FORUM_MEMBER);
    expect(event(uid).description).toBe('<h2>Hi</h2>');
    await service.updateEvent(event(uid) as any, { description: '<p onclick="x()">Edit</p>' }, FORUM_MEMBER);
    expect(event(uid).description).toBe('<p>Edit</p>');
    expect(sanitizeEventDescription('<script>only</script>')).toBeNull();
    expect(sanitizeEventDescription(undefined)).toBeNull();
  });
});

describe('dates and all-day events', () => {
  it('stores an all-day event as whole days in its time zone', async () => {
    const { service, event } = setup();
    const { uid } = await service.createEvent(
      body({ allDay: true, startDate: '2026-07-24', endDate: '2026-07-26' }),
      FORUM_MEMBER
    );
    // Lisbon is UTC+1 in July.
    expect(event(uid)).toMatchObject({
      isAllDay: true,
      timezone: 'Europe/Lisbon',
      startDate: new Date('2026-07-23T23:00:00.000Z'),
      endDate: new Date('2026-07-26T22:59:59.999Z'),
    });
    expect(resolveEventDate('2026-07-24', 'start', 'Asia/Tokyo')).toEqual(new Date('2026-07-23T15:00:00.000Z'));
  });

  it('a partner event with no end date and no time zone ends on its start day, in the gathering time zone or UTC', async () => {
    const { service, event } = setup();
    const inDenver = await service.createEvent(
      {
        name: 'ETHDenver',
        startDate: '2026-07-24',
        allDay: true,
        format: 'IN_PERSON',
        address: { city: 'Denver', state: 'Colorado', country: 'United States' },
      } as any,
      PARTNER,
      { externalId: 'evt-9' }
    );
    expect(event(inDenver.uid)).toMatchObject({
      timezone: 'America/Denver',
      isAllDay: true,
      description: null,
      startDate: new Date('2026-07-24T06:00:00.000Z'),
      endDate: new Date('2026-07-25T05:59:59.999Z'),
      status: 'APPROVED',
    });

    const virtual = await service.createEvent(
      { name: 'Call', startDate: '2026-07-24T10:00:00Z', format: 'VIRTUAL' } as any,
      PARTNER,
      { externalId: 'evt-10' }
    );
    expect(event(virtual.uid)).toMatchObject({
      timezone: 'UTC',
      startDate: new Date('2026-07-24T10:00:00Z'),
      endDate: new Date('2026-07-24T10:00:00Z'),
    });
  });

  it('an edit that switches to all-day needs both dates', async () => {
    const { service, event } = setup();
    const { uid } = await service.createEvent(body(), FORUM_MEMBER);
    await expect(service.updateEvent(event(uid) as any, { allDay: true }, FORUM_MEMBER)).rejects.toThrow(
      BadRequestException
    );
    await expect(service.updateEvent(event(uid) as any, { startDate: '2026-07-24' }, FORUM_MEMBER)).rejects.toThrow(
      BadRequestException
    );
    await service.updateEvent(
      event(uid) as any,
      { allDay: true, startDate: '2026-07-24', endDate: '2026-07-25' },
      FORUM_MEMBER
    );
    expect(event(uid).isAllDay).toBe(true);
  });
});

describe('who may edit and delete', () => {
  const owned = (status: string) => ({ uid: 'e', status, submitterUid: 'm-plain', sourceTeamUid: null } as any);

  it('the submitter and a directory admin edit; another member does not', () => {
    const { service } = setup();
    expect(() => service.assertCanEdit(owned('PENDING'), PLAIN_MEMBER)).not.toThrow();
    expect(() => service.assertCanEdit(owned('PENDING'), ADMIN)).not.toThrow();
    expect(() => service.assertCanEdit(owned('PENDING'), PARTNER)).not.toThrow();
    expect(() => service.assertCanEdit(owned('PENDING'), FORUM_MEMBER)).toThrow(ForbiddenException);
  });

  it('a submitter deletes their event until it is approved; an admin always', () => {
    const { service } = setup();
    expect(() => service.assertCanDelete(owned('PENDING'), PLAIN_MEMBER)).not.toThrow();
    expect(() => service.assertCanDelete(owned('DRAFT'), PLAIN_MEMBER)).not.toThrow();
    expect(() => service.assertCanDelete(owned('REJECTED'), PLAIN_MEMBER)).not.toThrow();
    expect(() => service.assertCanDelete(owned('APPROVED'), PLAIN_MEMBER)).toThrow(ForbiddenException);
    expect(() => service.assertCanDelete(owned('APPROVED'), ADMIN)).not.toThrow();
    expect(() => service.assertCanDelete(owned('PENDING'), FORUM_MEMBER)).toThrow(ForbiddenException);
  });

  it('a partner key deletes only the events its team published', () => {
    const { service } = setup();
    expect(() => service.assertCanDelete({ ...owned('APPROVED'), sourceTeamUid: 't-curator' }, PARTNER)).not.toThrow();
    expect(() => service.assertCanDelete({ ...owned('APPROVED'), sourceTeamUid: 't-other' }, PARTNER)).toThrow(
      ForbiddenException
    );
    expect(() => service.assertCanDelete(owned('PENDING'), PARTNER)).toThrow(ForbiddenException);
  });

  it('a delete marks the event deleted, removes named guests and refreshes the caches', async () => {
    const { service, event, guests, cache, pushCandidates } = setup();
    const { uid } = await service.createEvent(
      body({ associations: [{ role: 'HOST', memberUid: 'm-host' }] }),
      FORUM_MEMBER
    );
    expect(guests(uid)).toHaveLength(1);
    await service.deleteEvent(event(uid) as any);
    expect(event(uid).isDeleted).toBe(true);
    expect(guests(uid)).toHaveLength(0);
    await expect(service.findEvent(uid)).rejects.toThrow(/Event not found/);
    expect(cache.reset).toHaveBeenCalledWith({ service: 'PLEventGuest' });
    expect(pushCandidates.refreshCandidatesForEvents).toHaveBeenLastCalledWith([uid]);
  });
});

/** LAB-3638: host and co-host names that match one member link that member (design D5, D7). */
describe('host links from names (LAB-3638)', () => {
  const APPROVED = { memberApproval: { state: 'APPROVED' } };
  const named = (uid: string, name: string) => ({ uid, name, deletedAt: null, ...APPROVED });
  const DIRECTORY: InMemoryTables = {
    member: [
      ...(BASE_TABLES.member ?? []),
      named('m-jane', 'Jane Doe'),
      named('m-john', 'John Roe'),
      named('m-twin-1', 'Alex Twin'),
      named('m-twin-2', 'Alex Twin'),
      named('m-tie', 'Same Name'),
      named('m-lead', 'Team Lead'),
    ],
    team: [
      ...(BASE_TABLES.team ?? []),
      { uid: 't-pl', name: 'Protocol Labs', status: 'ACTIVE', accessLevel: 'L1' },
      { uid: 't-tie', name: 'Same Name', status: 'ACTIVE', accessLevel: 'L1' },
    ],
    teamMemberRole: [
      ...(BASE_TABLES.teamMemberRole ?? []),
      { memberUid: 'm-lead', teamUid: 't-pl', teamLead: true, mainTeam: true },
    ],
  };
  /** Jane's guest row; fails the test when she has none. */
  const janeOf = (rows: Array<Record<string, any>>) => {
    const row = rows.find((item) => item.memberUid === 'm-jane');
    if (!row) throw new Error('Jane has no guest row');
    return row;
  };
  const hostSetup = (tables: InMemoryTables = {}) => {
    const ctx = setup({ ...DIRECTORY, ...tables });
    const links = (eventUid: string) =>
      ctx.db
        .all('pLEventAssociation')
        .filter((row) => row.eventUid === eventUid)
        .map((row) => `${row.role}:${row.memberUid ?? row.teamUid}:${row.fromHostName ? 'derived' : 'sent'}`)
        .sort();
    const goingUids = (eventUid: string) =>
      ctx
        .guests(eventUid)
        .map((row) => row.memberUid)
        .sort();
    return { ...ctx, links, goingUids };
  };

  describe('links (task 3.2)', () => {
    it('host " jane DOE " links Jane as HOST, and a co-host links as CO_HOST', async () => {
      const { service, links } = hostSetup();
      const { uid } = await service.createEvent(
        { ...body({ coHosts: [{ name: 'john roe' }] }), hostName: ' jane DOE ' },
        FORUM_MEMBER
      );
      expect(links(uid)).toEqual(['CO_HOST:m-john:derived', 'HOST:m-jane:derived']);
    });

    it('a team host, a member and team tie, two members and an unknown name link nobody', async () => {
      const { service, links } = hostSetup();
      for (const hostName of ['Protocol Labs', 'Same Name', 'Alex Twin', 'Nobody Here']) {
        const { uid } = await service.createEvent(
          body({ hostName, coHosts: [{ name: 'Same Name' }, { name: 'Alex Twin' }, { name: 'Protocol Labs' }] }),
          FORUM_MEMBER
        );
        expect(links(uid)).toEqual([]);
      }
    });

    it('changing the host from Jane to John moves the link and the guest row', async () => {
      const { service, links, goingUids, event } = hostSetup();
      const { uid } = await service.createEvent(body({ hostName: 'Jane Doe' }), FORUM_MEMBER);
      expect(goingUids(uid)).toEqual(['m-jane']);

      await service.updateEvent(event(uid) as any, { hostName: 'John Roe' }, FORUM_MEMBER);
      expect(links(uid)).toEqual(['HOST:m-john:derived']);
      expect(goingUids(uid)).toEqual(['m-john']);
    });

    it('a sent SPEAKER plus a derived HOST gives both links; a sent HOST to Jane plus host "Jane Doe" gives one', async () => {
      const { service, links, guests } = hostSetup();
      const speaker = await service.createEvent(
        body({ hostName: 'Jane Doe', associations: [{ role: 'SPEAKER', memberUid: 'm-jane' }] }),
        FORUM_MEMBER
      );
      expect(links(speaker.uid)).toEqual(['HOST:m-jane:derived', 'SPEAKER:m-jane:sent']);
      expect(guests(speaker.uid)).toHaveLength(1);
      expect(guests(speaker.uid)[0]).toMatchObject({ memberUid: 'm-jane', isHost: true, isSpeaker: true });

      const host = await service.createEvent(
        body({ hostName: 'Jane Doe', associations: [{ role: 'HOST', memberUid: 'm-jane' }] }),
        FORUM_MEMBER
      );
      expect(links(host.uid)).toEqual(['HOST:m-jane:sent']);
    });

    it('an edit that sends the same HOST link as the derived one keeps the derived link and its guest row', async () => {
      const { service, links, event, guests, goingUids } = hostSetup();
      const { uid } = await service.createEvent(body({ hostName: 'Jane Doe' }), FORUM_MEMBER);
      const before = janeOf(guests(uid));

      // A client sends back an older read that listed the derived link.
      await service.updateEvent(
        event(uid) as any,
        { associations: [{ role: 'HOST', memberUid: 'm-jane' }] as any },
        FORUM_MEMBER
      );
      expect(links(uid)).toEqual(['HOST:m-jane:derived']);
      const after = janeOf(guests(uid));
      expect(after.uid).toBe(before.uid);
      expect(after.createdAt).toEqual(before.createdAt);

      // The link is still derived, so a later host rename unlinks Jane.
      await service.updateEvent(event(uid) as any, { hostName: 'John Roe' }, FORUM_MEMBER);
      expect(links(uid)).toEqual(['HOST:m-john:derived']);
      expect(goingUids(uid)).toEqual(['m-john']);
    });

    it('an edit without associations keeps both kinds, and the guest row keeps its createdAt', async () => {
      const { service, links, guests, event, db } = hostSetup();
      const linkRowUids = (eventUid: string) =>
        db
          .all('pLEventAssociation')
          .filter((row) => row.eventUid === eventUid)
          .map((row) => row.uid)
          .sort();
      const { uid } = await service.createEvent(
        body({ hostName: 'Jane Doe', associations: [{ role: 'SPEAKER', memberUid: 'm-speaker' }] }),
        FORUM_MEMBER
      );
      const before = janeOf(guests(uid));
      const linksBefore = linkRowUids(uid);

      await service.updateEvent(event(uid) as any, { name: 'Renamed night' }, FORUM_MEMBER);
      expect(links(uid)).toEqual(['HOST:m-jane:derived', 'SPEAKER:m-speaker:sent']);
      expect(linkRowUids(uid)).toEqual(linksBefore);
      const after = janeOf(guests(uid));
      expect(after.uid).toBe(before.uid);
      expect(after.createdAt).toEqual(before.createdAt);
      expect(
        guests(uid)
          .map((row) => row.memberUid)
          .sort()
      ).toEqual(['m-jane', 'm-speaker']);
    });

    it('the member form, MCP (memberActor) and partner-key actors all derive', async () => {
      const { service, links } = hostSetup();
      const mcpActor = await service.memberActor({ uid: 'm-plain' });
      for (const actor of [FORUM_MEMBER, PLAIN_MEMBER, mcpActor, PARTNER]) {
        const { uid } = await service.createEvent(body({ hostName: 'Jane Doe' }), actor);
        expect(links(uid)).toEqual(['HOST:m-jane:derived']);
      }
    });
  });

  describe('sent links (task 3.1)', () => {
    it('an edit that sends associations replaces the sent links and keeps a derived HOST link and its guest row', async () => {
      const { service, links, guests, event } = hostSetup();
      const { uid } = await service.createEvent(
        body({ hostName: 'Jane Doe', associations: [{ role: 'SPEAKER', memberUid: 'm-speaker' }] }),
        FORUM_MEMBER
      );
      const janeRow = janeOf(guests(uid));
      const derivedLink = (uidOf: string) => guests(uidOf).find((row) => row.memberUid === 'm-jane')?.associationUid;
      const linkBefore = derivedLink(uid);

      await service.updateEvent(
        event(uid) as any,
        { associations: [{ role: 'SPEAKER', memberUid: 'm-john' }] as any },
        FORUM_MEMBER
      );
      expect(links(uid)).toEqual(['HOST:m-jane:derived', 'SPEAKER:m-john:sent']);
      const after = janeOf(guests(uid));
      expect(after.uid).toBe(janeRow.uid);
      expect(after.createdAt).toEqual(janeRow.createdAt);
      expect(derivedLink(uid)).toBe(linkBefore);
      expect(
        guests(uid)
          .map((row) => row.memberUid)
          .sort()
      ).toEqual(['m-jane', 'm-john']);
    });
  });

  describe('going on approval (task 3.3)', () => {
    it('a pending event with member host Jane, approved, gives Jane one row with isHost and the submitter none', async () => {
      const { service, guests, event } = hostSetup();
      const { uid, status } = await service.createEvent(body({ hostName: 'Jane Doe' }), PLAIN_MEMBER);
      expect(status).toBe('PENDING');
      expect(guests(uid)).toHaveLength(0);

      await service.decide(event(uid) as any, 'APPROVED' as any);
      expect(guests(uid)).toHaveLength(1);
      expect(guests(uid)[0]).toMatchObject({ memberUid: 'm-jane', isHost: true, isSpeaker: false });
    });

    it("a team host gives no row to the team's members or lead", async () => {
      const { service, guests } = hostSetup();
      const { uid } = await service.createEvent(body({ hostName: 'Protocol Labs' }), FORUM_MEMBER);
      expect(guests(uid)).toEqual([]);
    });

    it('a virtual or city-less event, approved, gives its member host one going row at the shared Online gathering', async () => {
      const { service, guests, links, event, db } = hostSetup();
      const virtual = await service.createEvent(
        body({ hostName: 'Jane Doe', format: 'VIRTUAL', address: undefined }),
        PLAIN_MEMBER
      );
      const cityless = await service.createEvent(
        body({ hostName: 'John Roe', name: 'No city night', address: undefined }),
        PLAIN_MEMBER
      );
      for (const { uid, status } of [virtual, cityless]) {
        expect(status).toBe('PENDING');
        expect(guests(uid)).toEqual([]);
        await service.decide(event(uid) as any, 'APPROVED' as any);
      }

      // 36a404bc5: one gathering named "Online", not deleted, holds both events.
      const online = db.all('pLEventLocation').filter((row) => row.location === 'Online' && !row.isDeleted);
      expect(online).toHaveLength(1);
      for (const [{ uid }, memberUid] of [
        [virtual, 'm-jane'],
        [cityless, 'm-john'],
      ] as const) {
        expect(event(uid).locationUid).toBe(online[0].uid);
        expect(links(uid)).toEqual([`HOST:${memberUid}:derived`]);
        const hostLink = db.all('pLEventAssociation').find((row) => row.eventUid === uid);
        expect(guests(uid)).toEqual([
          expect.objectContaining({
            memberUid,
            locationUid: online[0].uid,
            associationUid: hostLink?.uid,
            isHost: true,
            isSpeaker: false,
            isSponsor: false,
          }),
        ]);
      }
    });

    it("reject and delete remove Jane's row", async () => {
      const { service, guests, event } = hostSetup();
      const { uid } = await service.createEvent(body({ hostName: 'Jane Doe' }), FORUM_MEMBER);
      await service.decide(event(uid) as any, 'REJECTED' as any);
      expect(guests(uid)).toEqual([]);
      await service.decide(event(uid) as any, 'APPROVED' as any);
      expect(guests(uid)).toHaveLength(1);
      await service.deleteEvent(event(uid) as any);
      expect(guests(uid)).toEqual([]);
    });
  });

  describe("a member's own going row (review of #3941)", () => {
    /** An approved event with Jane's own "I'm going" row, made before anyone named her. */
    const withOwnRow = async (ctx: ReturnType<typeof hostSetup>) => {
      const { uid } = await ctx.service.createEvent(
        body({ hostName: 'Nobody Here', associations: [{ role: 'SPEAKER', memberUid: 'm-speaker' }] }),
        FORUM_MEMBER
      );
      ctx.db.all('pLEventGuest').push({
        uid: 'g-self',
        memberUid: 'm-jane',
        eventUid: uid,
        locationUid: ctx.event(uid).locationUid,
        associationUid: null,
        isHost: false,
        isSpeaker: false,
        isSponsor: false,
        createdAt: new Date('2026-01-02'),
      });
      return uid;
    };

    it('naming her as host sets only the flag; renaming the host keeps her going with isHost false', async () => {
      const ctx = hostSetup();
      const { service, event, guests, links, goingUids } = ctx;
      const uid = await withOwnRow(ctx);

      await service.updateEvent(event(uid) as any, { hostName: 'Jane Doe' }, FORUM_MEMBER);
      expect(links(uid)).toEqual(['HOST:m-jane:derived', 'SPEAKER:m-speaker:sent']);
      expect(janeOf(guests(uid))).toMatchObject({ uid: 'g-self', associationUid: null, isHost: true });

      await service.updateEvent(event(uid) as any, { hostName: 'John Roe' }, FORUM_MEMBER);
      expect(janeOf(guests(uid))).toMatchObject({
        uid: 'g-self',
        associationUid: null,
        isHost: false,
        createdAt: new Date('2026-01-02'),
      });
      expect(goingUids(uid)).toEqual(['m-jane', 'm-john', 'm-speaker']);
    });

    it('a sent link to her that an edit drops resets her flags and keeps the row', async () => {
      const ctx = hostSetup();
      const { service, event, guests } = ctx;
      const uid = await withOwnRow(ctx);
      await service.updateEvent(
        event(uid) as any,
        { associations: [{ role: 'SPEAKER', memberUid: 'm-jane' }] as any },
        FORUM_MEMBER
      );
      expect(janeOf(guests(uid))).toMatchObject({ uid: 'g-self', associationUid: null, isSpeaker: true });

      await service.updateEvent(event(uid) as any, { associations: [] as any }, FORUM_MEMBER);
      expect(janeOf(guests(uid))).toMatchObject({ uid: 'g-self', associationUid: null, isSpeaker: false });
    });

    it('reject and delete leave her own row while she is named', async () => {
      const ctx = hostSetup();
      const { service, event, guests } = ctx;
      const uid = await withOwnRow(ctx);
      await service.updateEvent(event(uid) as any, { hostName: 'Jane Doe' }, FORUM_MEMBER);
      expect(janeOf(guests(uid))).toMatchObject({ uid: 'g-self', isHost: true });

      await service.decide(event(uid) as any, 'REJECTED' as any);
      expect(janeOf(guests(uid)).uid).toBe('g-self');
      await service.decide(event(uid) as any, 'APPROVED' as any);
      await service.deleteEvent(event(uid) as any);
      expect(janeOf(guests(uid)).uid).toBe('g-self');
    });

    it('an edit leaves the flags of a member it never named', async () => {
      const ctx = hostSetup();
      const { service, event, guests } = ctx;
      const uid = await withOwnRow(ctx);
      await service.updateEvent(event(uid) as any, { hostName: 'Jane Doe' }, FORUM_MEMBER);
      ctx.db.all('pLEventGuest').push({
        uid: 'g-john',
        memberUid: 'm-john',
        eventUid: uid,
        locationUid: event(uid).locationUid,
        associationUid: null,
        isHost: false,
        isSpeaker: true,
        isSponsor: false,
      });

      await service.updateEvent(event(uid) as any, { hostName: 'Nobody Here' }, FORUM_MEMBER);
      expect(guests(uid).find((row) => row.uid === 'g-john')).toMatchObject({ isSpeaker: true });
      expect(janeOf(guests(uid))).toMatchObject({ uid: 'g-self', isHost: false });
    });
  });

  describe('"not going" stays (task 4.1)', () => {
    it('a named host with a record gets no row on approval, edit or re-approval', async () => {
      const { service, guests, event, db } = hostSetup();
      const { uid } = await service.createEvent(body({ hostName: 'Jane Doe' }), PLAIN_MEMBER);
      db.all('pLEventGuestOptOut').push({ uid: 'o1', eventUid: uid, memberUid: 'm-jane' });

      await service.decide(event(uid) as any, 'APPROVED' as any);
      expect(guests(uid)).toEqual([]);
      await service.updateEvent(event(uid) as any, { name: 'Edited' }, PLAIN_MEMBER);
      expect(guests(uid)).toEqual([]);
      await service.decide(event(uid) as any, 'REJECTED' as any);
      await service.decide(event(uid) as any, 'APPROVED' as any);
      expect(guests(uid)).toEqual([]);
    });

    it('a named member with a record who still has a row keeps it and gets their flags', async () => {
      const { service, guests, event, db } = hostSetup();
      const { uid } = await service.createEvent(body({ hostName: 'Jane Doe' }), PLAIN_MEMBER);
      db.all('pLEventGuestOptOut').push({ uid: 'o1', eventUid: uid, memberUid: 'm-jane' });
      db.all('pLEventGuest').push({
        uid: 'g-self',
        memberUid: 'm-jane',
        eventUid: uid,
        locationUid: event(uid).locationUid,
        isHost: false,
      });

      await service.decide(event(uid) as any, 'APPROVED' as any);
      expect(guests(uid)).toHaveLength(1);
      expect(guests(uid)[0]).toMatchObject({ uid: 'g-self', isHost: true });
    });

    it('a named speaker with a record (sent link) is not added back on an edit', async () => {
      const { service, guests, event, db } = hostSetup();
      const { uid } = await service.createEvent(
        body({ associations: [{ role: 'SPEAKER', memberUid: 'm-speaker' }] }),
        FORUM_MEMBER
      );
      expect(guests(uid).map((row) => row.memberUid)).toEqual(['m-speaker']);
      db.all('pLEventGuestOptOut').push({ uid: 'o1', eventUid: uid, memberUid: 'm-speaker' });
      db.all('pLEventGuest').splice(
        db.all('pLEventGuest').findIndex((row) => row.eventUid === uid),
        1
      );

      await service.updateEvent(
        event(uid) as any,
        { associations: [{ role: 'SPEAKER', memberUid: 'm-speaker' }] as any },
        FORUM_MEMBER
      );
      expect(guests(uid)).toEqual([]);
    });

    it('a record of one event does not keep the member out of another', async () => {
      const { service, guests, db } = hostSetup();
      db.all('pLEventGuestOptOut').push({ uid: 'o1', eventUid: 'other-event', memberUid: 'm-jane' });
      const { uid } = await service.createEvent(body({ hostName: 'Jane Doe' }), FORUM_MEMBER);
      expect(guests(uid).map((row) => row.memberUid)).toEqual(['m-jane']);
    });
  });
});

describe('saved host links (LAB-3655)', () => {
  const APPROVED = { memberApproval: { state: 'APPROVED' } };
  const person = (uid: string, name: string, extra: Record<string, unknown> = {}) => ({
    uid,
    name,
    deletedAt: null,
    isServiceAccount: false,
    ...APPROVED,
    ...extra,
  });
  const org = (uid: string, name: string, extra: Record<string, unknown> = {}) => ({
    uid,
    name,
    status: 'ACTIVE',
    accessLevel: 'L1',
    ...extra,
  });
  const DIRECTORY: InMemoryTables = {
    member: [
      ...(BASE_TABLES.member ?? []),
      person('m-jane', 'Jane Doe'),
      person('m-twin-1', 'Alex Twin'),
      person('m-twin-2', 'Alex Twin'),
      person('m-fc', 'Filecoin'),
      person('m-hidden', 'Hidden Person', { memberApproval: { state: 'REJECTED' } }),
      person('m-gone', 'Gone Person', { deletedAt: new Date('2026-01-01') }),
      person('m-maiden', 'Jane Maiden'),
    ],
    team: [
      ...(BASE_TABLES.team ?? []),
      org('t-pl', 'Protocol Labs'),
      org('t-fc', 'Filecoin'),
      org('t-l0', 'Stealth Co', { accessLevel: 'L0' }),
      org('t-dead', 'Dead Co', { status: 'INACTIVE' }),
    ],
  };
  const TWIN_1 = { kind: 'member' as const, uid: 'm-twin-1' };
  const TWIN_2 = { kind: 'member' as const, uid: 'm-twin-2' };

  const linkSetup = () => {
    const ctx = setup(JSON.parse(JSON.stringify(DIRECTORY)));
    const links = (eventUid: string) =>
      ctx.db
        .all('pLEventAssociation')
        .filter((row) => row.eventUid === eventUid)
        .map((row) => `${row.role}:${row.memberUid ?? row.teamUid}`)
        .sort();
    const going = (eventUid: string) =>
      ctx
        .guests(eventUid)
        .map((row) => `${row.memberUid}:${row.isHost ? 'host' : '-'}`)
        .sort();
    const saved = (eventUid: string) => {
      const stored = ctx.event(eventUid).privateDetails as Record<string, any>;
      return {
        host: stored.hostLink ?? null,
        coHosts: (stored.coHosts ?? []).map((row: Record<string, any>) => [row.name, row.link ?? null]),
      };
    };
    const member = (uid: string) => ctx.db.all('member').find((row) => row.uid === uid) as Record<string, any>;
    return { ...ctx, links, going, saved, member };
  };

  describe('a pick is saved', () => {
    it('a picked namesake host is saved with its uid, linked as HOST and going; the other namesake is not', async () => {
      const { service, saved, links, going } = linkSetup();
      const { uid, status } = await service.createEvent(
        body({ hostName: 'Alex Twin', hostLink: TWIN_1 }),
        FORUM_MEMBER
      );
      expect(status).toBe('APPROVED');
      expect(saved(uid).host).toEqual({ kind: 'member', uid: 'm-twin-1', name: 'Alex Twin' });
      // The name alone matches nobody (two members have it); the link does.
      expect(links(uid)).toEqual(['HOST:m-twin-1']);
      expect(going(uid)).toEqual(['m-twin-1:host']);
    });

    it('a picked co-host is saved on its row and linked as CO_HOST', async () => {
      const { service, saved, links } = linkSetup();
      const { uid } = await service.createEvent(
        body({ coHosts: [{ name: 'Alex Twin', link: TWIN_2 }, { name: 'Jane Doe' }] }),
        FORUM_MEMBER
      );
      expect(saved(uid).coHosts).toEqual([
        ['Alex Twin', TWIN_2],
        ['Jane Doe', null],
      ]);
      expect(links(uid)).toEqual(['CO_HOST:m-jane', 'CO_HOST:m-twin-2']);
    });

    it('the name is compared trimmed and ignoring case', async () => {
      const { service, saved } = linkSetup();
      const { uid } = await service.createEvent(body({ hostName: '  alex TWIN ', hostLink: TWIN_1 }), FORUM_MEMBER);
      expect(saved(uid).host).toEqual({ kind: 'member', uid: 'm-twin-1', name: 'alex TWIN' });
    });

    it('a picked team is saved and links no member, also when a member has the same name', async () => {
      const { service, saved, links, going } = linkSetup();
      const { uid } = await service.createEvent(
        body({ hostName: 'Filecoin', hostLink: { kind: 'team', uid: 't-fc' } }),
        FORUM_MEMBER
      );
      expect(saved(uid).host).toEqual({ kind: 'team', uid: 't-fc', name: 'Filecoin' });
      expect(links(uid)).toEqual([]);
      expect(going(uid)).toEqual([]);
    });
  });

  describe('a sent link is dropped, and the name is saved alone', () => {
    it('a link whose directory name is not the sent name (someone else on any name)', async () => {
      const { service, saved, links } = linkSetup();
      const { uid } = await service.createEvent(
        body({
          hostName: 'Protocol Labs',
          hostLink: { kind: 'member', uid: 'm-jane' },
          coHosts: [{ name: 'Big Donor', link: { kind: 'team', uid: 't-pl' } }],
        }),
        FORUM_MEMBER
      );
      expect(saved(uid)).toEqual({ host: null, coHosts: [['Big Donor', null]] });
      // The name rule still applies: "Protocol Labs" is a team, so no member link.
      expect(links(uid)).toEqual([]);
    });

    it('a link to a hidden, deleted, L0, inactive or unknown member or team; no 400', async () => {
      const { service, saved } = linkSetup();
      const cases: Array<[string, { kind: 'member' | 'team'; uid: string }]> = [
        ['Hidden Person', { kind: 'member', uid: 'm-hidden' }],
        ['Gone Person', { kind: 'member', uid: 'm-gone' }],
        ['Stealth Co', { kind: 'team', uid: 't-l0' }],
        ['Dead Co', { kind: 'team', uid: 't-dead' }],
        ['Nobody', { kind: 'member', uid: 'm-nobody' }],
        // The right uid with the wrong kind.
        ['Jane Doe', { kind: 'team', uid: 'm-jane' }],
      ];
      for (const [hostName, hostLink] of cases) {
        const { uid } = await service.createEvent(body({ hostName, hostLink }), FORUM_MEMBER);
        expect({ hostName, link: saved(uid).host }).toEqual({ hostName, link: null });
      }
    });
  });

  describe('edits keep or clear the link', () => {
    it('a PATCH with no hostLink keeps it while the host name stays (case and spaces aside), and clears it when the name changes', async () => {
      const { service, saved, links, going, event } = linkSetup();
      const { uid } = await service.createEvent(body({ hostName: 'Alex Twin', hostLink: TWIN_1 }), FORUM_MEMBER);

      await service.updateEvent(event(uid) as any, { description: 'New text' }, FORUM_MEMBER);
      expect(saved(uid).host).toEqual({ kind: 'member', uid: 'm-twin-1', name: 'Alex Twin' });
      await service.updateEvent(event(uid) as any, { hostName: ' ALEX twin ' }, FORUM_MEMBER);
      expect(saved(uid).host).toEqual({ kind: 'member', uid: 'm-twin-1', name: 'ALEX twin' });
      expect(links(uid)).toEqual(['HOST:m-twin-1']);

      await service.updateEvent(event(uid) as any, { hostName: 'Jane Doe' }, FORUM_MEMBER);
      expect(saved(uid).host).toBeNull();
      // Jane comes from the name rule; Alex's link and going row are gone.
      expect(links(uid)).toEqual(['HOST:m-jane']);
      expect(going(uid)).toEqual(['m-jane:host']);
    });

    it('hostLink null clears it', async () => {
      const { service, saved, links, event } = linkSetup();
      const { uid } = await service.createEvent(body({ hostName: 'Alex Twin', hostLink: TWIN_1 }), FORUM_MEMBER);
      await service.updateEvent(event(uid) as any, { hostLink: null }, FORUM_MEMBER);
      expect(saved(uid).host).toBeNull();
      expect(links(uid)).toEqual([]);
    });

    it('a co-host row sent with no link keeps the link of the stored row with the same name, wherever it moved', async () => {
      const { service, saved, event } = linkSetup();
      const { uid } = await service.createEvent(
        body({ coHosts: [{ name: 'Alex Twin', link: TWIN_2 }, { name: 'Jane Doe' }] }),
        FORUM_MEMBER
      );
      await service.updateEvent(
        event(uid) as any,
        { coHosts: [{ name: 'Jane Doe' }, { name: 'alex twin' }, { name: 'Alex Twinning' }] },
        FORUM_MEMBER
      );
      expect(saved(uid).coHosts).toEqual([
        ['Jane Doe', null],
        ['alex twin', TWIN_2],
        ['Alex Twinning', null],
      ]);
    });

    it('a co-host row with link null loses it, and a renamed row loses it', async () => {
      const { service, saved, event } = linkSetup();
      const { uid } = await service.createEvent(
        body({
          coHosts: [
            { name: 'Alex Twin', link: TWIN_2 },
            { name: 'Alex Twin', link: TWIN_1 },
          ],
        }),
        FORUM_MEMBER
      );
      await service.updateEvent(
        event(uid) as any,
        { coHosts: [{ name: 'Alex Twin', link: null }, { name: 'Alex T.' }] },
        FORUM_MEMBER
      );
      expect(saved(uid).coHosts).toEqual([
        ['Alex Twin', null],
        ['Alex T.', null],
      ]);
    });

    it('a removed namesake row never hands its link to the row that stays (no pairing by place)', async () => {
      const { service, saved, event, member, links } = linkSetup();
      const { uid } = await service.createEvent(
        body({
          coHosts: [
            { name: 'Alex Twin', link: TWIN_2 },
            { name: 'Alex Twin', link: TWIN_1 },
          ],
        }),
        FORUM_MEMBER
      );
      member('m-twin-1').deletedAt = new Date('2026-06-01');
      // The form removes the first row; the row left is the hidden member's, which has no link to send back.
      await service.updateEvent(event(uid) as any, { coHosts: [{ name: 'Alex Twin' }] }, FORUM_MEMBER);
      expect(saved(uid).coHosts).toEqual([['Alex Twin', null]]);
      // With no link the name rule applies, and only one "Alex Twin" is visible now.
      expect(links(uid)).toEqual(['CO_HOST:m-twin-2']);
    });

    it('rows sent with no link whose name is on two stored rows get none; a unique name keeps its link', async () => {
      const { service, saved, event } = linkSetup();
      const { uid } = await service.createEvent(
        body({
          coHosts: [
            { name: 'Alex Twin', link: TWIN_2 },
            { name: 'alex twin ', link: TWIN_1 },
            { name: 'Jane Doe', link: { kind: 'member', uid: 'm-jane' } },
          ],
        }),
        FORUM_MEMBER
      );
      await service.updateEvent(
        event(uid) as any,
        { coHosts: [{ name: 'Alex Twin' }, { name: 'Alex Twin' }, { name: 'Jane Doe' }] },
        ADMIN
      );
      expect(saved(uid).coHosts).toEqual([
        ['Alex Twin', null],
        ['Alex Twin', null],
        ['Jane Doe', { kind: 'member', uid: 'm-jane' }],
      ]);
    });

    it('a sent link stored on another row of that name is still accepted after the member is renamed', async () => {
      const { service, saved, event, member } = linkSetup();
      const MAIDEN = { kind: 'member' as const, uid: 'm-maiden' };
      const { uid } = await service.createEvent(
        body({
          coHosts: [
            { name: 'Jane Maiden', link: null },
            { name: 'Jane Maiden', link: MAIDEN },
          ],
        }),
        FORUM_MEMBER
      );
      member('m-maiden').name = 'Jane Married';
      await service.updateEvent(event(uid) as any, { coHosts: [{ name: 'Jane Maiden', link: MAIDEN }] }, FORUM_MEMBER);
      expect(saved(uid).coHosts).toEqual([['Jane Maiden', MAIDEN]]);
    });

    it('a member renamed since the pick keeps the link when the form sends it back with the old name', async () => {
      const { service, saved, event, member, links } = linkSetup();
      const MAIDEN = { kind: 'member' as const, uid: 'm-maiden' };
      const { uid } = await service.createEvent(body({ hostName: 'Jane Maiden', hostLink: MAIDEN }), FORUM_MEMBER);
      member('m-maiden').name = 'Jane Married';

      await service.updateEvent(event(uid) as any, { hostName: 'Jane Maiden', hostLink: MAIDEN }, FORUM_MEMBER);
      expect(saved(uid).host).toEqual({ ...MAIDEN, name: 'Jane Maiden' });
      expect(links(uid)).toEqual(['HOST:m-maiden']);

      // Another event cannot take the old name with that link: the pair is not stored there.
      const other = await service.createEvent(body({ hostName: 'Jane Maiden', hostLink: MAIDEN }), FORUM_MEMBER);
      expect(saved(other.uid).host).toBeNull();
    });

    it('an admin edit and a partner edit that do not send links keep them', async () => {
      const { service, saved, event } = linkSetup();
      const { uid } = await service.createEvent(
        body({ hostName: 'Alex Twin', hostLink: TWIN_1, coHosts: [{ name: 'Alex Twin', link: TWIN_2 }] }),
        FORUM_MEMBER
      );
      // As the back office and a partner sync send it: the whole form with no links.
      const resent = body({ hostName: 'Alex Twin', coHosts: [{ name: 'Alex Twin', email: 'a@pl.xyz' }] });
      await service.updateEvent(event(uid) as any, resent, ADMIN);
      await service.updateEvent(event(uid) as any, resent, PARTNER);
      expect(saved(uid)).toEqual({
        host: { ...TWIN_1, name: 'Alex Twin' },
        coHosts: [['Alex Twin', TWIN_2]],
      });
    });

    it('a partner may send a link; the same checks apply', async () => {
      const { service, saved } = linkSetup();
      const ok = await service.createEvent(body({ hostName: 'Alex Twin', hostLink: TWIN_2 }), PARTNER);
      const spoof = await service.createEvent(body({ hostName: 'Someone', hostLink: TWIN_2 }), PARTNER);
      expect(saved(ok.uid).host).toEqual({ ...TWIN_2, name: 'Alex Twin' });
      expect(saved(spoof.uid).host).toBeNull();
    });
  });

  describe('a linked member who is hidden later', () => {
    it('links nobody on the next save, not even a visible namesake (no fallback to the name)', async () => {
      const { service, links, going, event, member, db } = linkSetup();
      const { uid } = await service.createEvent(
        body({ hostName: 'Jane Doe', hostLink: { kind: 'member', uid: 'm-jane' } }),
        FORUM_MEMBER
      );
      expect(links(uid)).toEqual(['HOST:m-jane']);

      member('m-jane').deletedAt = new Date('2026-06-01');
      db.all('member').push(person('m-jane-2', 'Jane Doe'));
      await service.updateEvent(event(uid) as any, { description: 'Edited' }, FORUM_MEMBER);
      expect(links(uid)).toEqual([]);
      expect(going(uid)).toEqual([]);
    });

    it('the form sending the same link back does not keep it while the member is hidden', async () => {
      const { service, saved, event, member } = linkSetup();
      const JANE = { kind: 'member' as const, uid: 'm-jane' };
      const { uid } = await service.createEvent(body({ hostName: 'Jane Doe', hostLink: JANE }), FORUM_MEMBER);
      member('m-jane').deletedAt = new Date('2026-06-01');
      await service.updateEvent(event(uid) as any, { hostName: 'Jane Doe', hostLink: JANE }, FORUM_MEMBER);
      expect(saved(uid).host).toBeNull();
    });
  });

  it('the sent links are looked up with one query per kind, only the visible ones', async () => {
    const { service, db } = linkSetup();
    const before = { member: db.findManyCalls('member'), team: db.findManyCalls('team') };
    await service.createEvent(
      body({
        hostName: 'Filecoin',
        hostLink: { kind: 'team', uid: 't-fc' },
        coHosts: [
          { name: 'Alex Twin', link: TWIN_1 },
          { name: 'Alex Twin', link: TWIN_2 },
        ],
      }),
      FORUM_MEMBER
    );
    // The link lookup (1 + 1) and the host match of syncHostLinks (1 + 1).
    expect(db.findManyCalls('member') - before.member).toBe(2);
    expect(db.findManyCalls('team') - before.team).toBe(2);
  });
});
