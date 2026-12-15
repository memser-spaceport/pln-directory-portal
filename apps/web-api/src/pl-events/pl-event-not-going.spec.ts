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
  return { db, write, guestsService, event, janeRow };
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

    // Rejecting removes her linked row; approving again brings it back, since "going" cleared "not going".
    await write.decide(event(uid), 'REJECTED' as any);
    expect(janeRow(uid)).toBeNull();
    await write.decide(event(uid), 'APPROVED' as any);
    expect(janeRow(uid)).toMatchObject({ isHost: true });
  });
});
