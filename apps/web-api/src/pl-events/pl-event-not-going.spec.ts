// The real collaborators pull in a module graph that overflows ts-jest's type check (TS 4.7), so they are stubbed.
// The write service and the guest service are real, on one in-memory database.
jest.mock('../shared/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../shared/log.service', () => ({ LogService: class {} }));
jest.mock('../utils/cache/cache.service', () => ({ CacheService: class {} }));
jest.mock('./push/irl-gathering-push-candidates.service', () => ({ IrlGatheringPushCandidatesService: class {} }));
jest.mock('../access-control-v2/services/access-control-v2.service', () => ({ AccessControlV2Service: class {} }));
jest.mock('../members/members.service', () => ({ MembersService: class {} }));
jest.mock('../teams/teams.service', () => ({ TeamsService: class {} }));
jest.mock('./pl-events.service', () => ({ PLEventsService: class {} }));
jest.mock('./pl-event-locations.service', () => ({ PLEventLocationsService: class {} }));
jest.mock('../utils/aws/aws.service', () => ({ AwsService: class {} }));

import { PLEventSubmitBodySchema } from 'libs/contracts/src/schema/pl-event-body';
import { InMemoryPrisma } from './fixtures/in-memory-prisma';
import { PLEventGuestsService } from './pl-event-guests.service';
import { EventActor } from './pl-event-write';
import { PLEventWriteService } from './pl-event-write.service';

/**
 * LAB-3638 (R14), task 4.4: a named host who says "not going" stays out across later edits and re-approvals, and is
 * going again (with the host flag) once they say "going".
 */

const SUBMITTER: EventActor = { kind: 'member', memberUid: 'm-sub', trusted: false, isAdmin: false };
const JANE = { uid: 'm-jane', email: 'jane@example.org' } as any;

function setup() {
  const db = new InMemoryPrisma({
    member: [
      { uid: 'm-sub', name: 'Submitter', deletedAt: null, memberApproval: { state: 'APPROVED' } },
      { uid: 'm-jane', name: 'Jane Doe', deletedAt: null, memberApproval: { state: 'APPROVED' } },
    ],
    team: [],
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
  });
  const prisma = db.client();
  const logger = { info: jest.fn(), error: jest.fn() } as any;
  const cache = { reset: jest.fn(async () => undefined) } as any;
  const push = {
    refreshCandidatesForEvents: jest.fn(async () => undefined),
    refreshCandidatesForEventsAndUpdateNotifications: jest.fn(async () => undefined),
    refreshNotificationsForLocation: jest.fn(async () => undefined),
  } as any;
  const write = new PLEventWriteService(prisma as any, logger, cache, push, {
    hasPermission: jest.fn(async () => ({ allowed: false })),
  } as any);
  const memberService = {
    checkIfAdminUser: jest.fn(() => false),
    findMemberByUid: jest.fn(async (uid: string) => ({ uid })),
    updateTelegramIfChanged: jest.fn(async () => undefined),
    updateOfficeHoursIfChanged: jest.fn(async () => undefined),
  } as any;
  const locations = {
    subscribeLocationByUid: jest.fn(async () => undefined),
    getPLEventLocationByUid: jest.fn(async () => ({ uid: 'loc-denver', upcomingEvents: [], pastEvents: [] })),
  } as any;
  const guestsService = new PLEventGuestsService(
    prisma as any,
    logger,
    memberService,
    locations,
    cache,
    {} as any,
    {} as any,
    {} as any,
    push
  );
  const event = (uid: string) => db.all('pLEvent').find((row) => row.uid === uid) as any;
  const janeRow = (uid: string) =>
    db.all('pLEventGuest').find((row) => row.eventUid === uid && row.memberUid === 'm-jane') ?? null;
  // Each `SELECT ... FOR UPDATE` the routes send, with what the database held at that moment.
  const locks: Array<{ sql: string; values: unknown[]; guestRows: number; optOuts: number }> = [];
  (prisma as any).$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    locks.push({
      sql: strings.join('?'),
      values,
      guestRows: db.all('pLEventGuest').length,
      optOuts: db.all('pLEventGuestOptOut').length,
    });
    return [];
  };
  return { db, write, guestsService, event, janeRow, locks };
}

const BODY = PLEventSubmitBodySchema.parse({
  name: 'Denver Builders Night',
  startDate: '2026-07-24T18:00:00-06:00',
  endDate: '2026-07-24T21:00:00-06:00',
  timezone: 'America/Denver',
  format: 'IN_PERSON',
  tags: ['Networking Event'],
  hostName: 'Jane Doe',
  address: { city: 'Denver', state: 'Colorado', country: 'United States' },
});

/** An approved event with Jane going as its linked host. */
async function approvedWithJane(ctx: ReturnType<typeof setup>): Promise<string> {
  const fields = { ...BODY };
  delete fields.draft;
  const { uid } = await ctx.write.createEvent(fields, SUBMITTER);
  await ctx.write.decide(ctx.event(uid), 'APPROVED' as any);
  return uid;
}

describe('"not going" stays across edits and approvals (LAB-3638, R14)', () => {
  it('a named host who says not going stays out until they say going', async () => {
    const { write, guestsService, event, janeRow } = setup();
    const body = PLEventSubmitBodySchema.parse({
      name: 'Denver Builders Night',
      startDate: '2026-07-24T18:00:00-06:00',
      endDate: '2026-07-24T21:00:00-06:00',
      timezone: 'America/Denver',
      format: 'IN_PERSON',
      tags: ['Networking Event'],
      hostName: 'Jane Doe',
      address: { city: 'Denver', state: 'Colorado', country: 'United States' },
    });
    const fields = { ...body };
    delete fields.draft;

    // Approved with member host Jane: Jane is going with the host flag.
    const { uid } = await write.createEvent(fields, SUBMITTER);
    await write.decide(event(uid), 'APPROVED' as any);
    expect(janeRow(uid)).toMatchObject({ isHost: true, locationUid: 'loc-denver' });

    // Jane says not going; the submitter edits; an admin rejects and approves again: Jane is still not going.
    await guestsService.deletePLEventGuests('loc-denver', [{ memberUid: 'm-jane', events: [uid] }]);
    expect(janeRow(uid)).toBeNull();
    await write.updateEvent(event(uid), { name: 'Denver Builders Night (edited)' }, SUBMITTER);
    expect(janeRow(uid)).toBeNull();
    await write.decide(event(uid), 'REJECTED' as any);
    await write.decide(event(uid), 'APPROVED' as any);
    expect(janeRow(uid)).toBeNull();

    // Jane says going; the submitter edits: Jane is going with isHost.
    await guestsService.createPLEventGuestByLocation(
      { memberUid: 'm-jane', teamUid: '', officeHours: '', events: [{ uid }] } as any,
      JANE,
      'loc-denver',
      JANE.email,
      { location: 'Denver, United States' }
    );
    await write.updateEvent(event(uid), { name: 'Denver Builders Night' }, SUBMITTER);
    expect(janeRow(uid)).toMatchObject({ isHost: true });

    // Her row is her own ("going"), so the edit only set the flag, and rejecting the event leaves it.
    expect(janeRow(uid)?.associationUid ?? null).toBeNull();
    await write.decide(event(uid), 'REJECTED' as any);
    expect(janeRow(uid)).not.toBeNull();
    await write.decide(event(uid), 'APPROVED' as any);
    expect(janeRow(uid)).toMatchObject({ isHost: true });
  });
});

describe('the routes that store "not going" lock the event rows first (review of #3941)', () => {
  it('not going to one event locks that event before reading or deleting rows', async () => {
    const ctx = setup();
    const uid = await approvedWithJane(ctx);
    const rowsBefore = ctx.db.all('pLEventGuest').length;

    await ctx.guestsService.deletePLEventGuests('loc-denver', [{ memberUid: 'm-jane', events: [uid] }]);
    expect(ctx.locks).toHaveLength(1);
    expect(ctx.locks[0].sql).toContain('FROM "PLEvent"');
    expect(ctx.locks[0].sql).toContain('FOR UPDATE');
    expect(ctx.locks[0]).toMatchObject({ values: [[uid], null], guestRows: rowsBefore, optOuts: 0 });
    expect(ctx.db.all('pLEventGuestOptOut')).toHaveLength(1);
  });

  it('leaving the whole gathering locks every event at it', async () => {
    const ctx = setup();
    await approvedWithJane(ctx);

    await ctx.guestsService.deletePLEventGuests('loc-denver', [{ memberUid: 'm-jane', events: [] }]);
    expect(ctx.locks).toHaveLength(1);
    expect(ctx.locks[0]).toMatchObject({ values: [[], 'loc-denver'], optOuts: 0 });
  });

  it('the plans form locks the window events and the selected ones before it records or clears', async () => {
    const ctx = setup();
    const uid = await approvedWithJane(ctx);
    const location = {
      uid: 'loc-denver',
      location: 'Denver, United States',
      upcomingEvents: [{ uid }],
      pastEvents: [],
    };

    await ctx.guestsService.modifyPLEventGuestByLocation(
      { memberUid: 'm-jane', teamUid: '', officeHours: '', events: [] } as any,
      location as any,
      JANE,
      JANE.email,
      'upcoming'
    );
    expect(ctx.locks).toHaveLength(1);
    expect(ctx.locks[0]).toMatchObject({ values: [[uid], null], optOuts: 0 });
    expect(ctx.db.all('pLEventGuestOptOut')).toHaveLength(1);
  });
});
