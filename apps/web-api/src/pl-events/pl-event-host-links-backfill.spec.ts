// The real collaborators pull in a module graph that overflows ts-jest's type check (TS 4.7), so they are stubbed.
jest.mock('../shared/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../shared/log.service', () => ({ LogService: class {} }));
jest.mock('../utils/cache/cache.service', () => ({ CacheService: class {} }));
jest.mock('./push/irl-gathering-push-candidates.service', () => ({ IrlGatheringPushCandidatesService: class {} }));
jest.mock('../access-control-v2/services/access-control-v2.service', () => ({ AccessControlV2Service: class {} }));

import { BadRequestException, INestApplication, Module } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { HostLinksBackfillResponseSchema } from 'libs/contracts/src/schema/pl-event-host-links-backfill';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { InMemoryPrisma, InMemoryTables } from './fixtures/in-memory-prisma';
import { PLEventHostLinksBackfillController } from './pl-event-host-links-backfill.controller';
import { PLEventHostLinksBackfillService } from './pl-event-host-links-backfill.service';
import { PLEventWriteService } from './pl-event-write.service';

/** LAB-3681: the host links and "going" rows of events approved before LAB-3638. */

const NOW = new Date('2026-12-18T12:00:00Z');
const APPROVED = { memberApproval: { state: 'APPROVED' } };
const person = (uid: string, name: string) => ({ uid, name, deletedAt: null, ...APPROVED });

const DIRECTORY: InMemoryTables = {
  member: [
    person('m-jane', 'Jane Doe'),
    person('m-john', 'John Roe'),
    person('m-twin-1', 'Alex Twin'),
    person('m-twin-2', 'Alex Twin'),
    person('m-lead', 'Team Lead'),
  ],
  team: [{ uid: 't-pl', name: 'Protocol Labs', status: 'ACTIVE', accessLevel: 'L1' }],
  teamMemberRole: [
    { memberUid: 'm-jane', teamUid: 't-pl', mainTeam: true },
    { memberUid: 'm-lead', teamUid: 't-pl', teamLead: true, mainTeam: true },
  ],
  pLEventLocation: [{ uid: 'loc-denver', location: 'Denver, United States', isDeleted: false }],
};

/** An event as LAB-3638 found it: approved, with a gathering and a host name, and no host link or guest row. */
const legacy = (uid: string, extra: Record<string, unknown> = {}) => ({
  uid,
  name: `Event ${uid}`,
  status: 'APPROVED',
  isDeleted: false,
  locationUid: 'loc-denver',
  startDate: new Date('2026-12-20T18:00:00Z'),
  endDate: new Date('2026-12-20T21:00:00Z'),
  hostName: 'Jane Doe',
  additionalInfo: null,
  privateDetails: null,
  ...extra,
});

function setup(tables: InMemoryTables = {}) {
  const db = new InMemoryPrisma({ ...JSON.parse(JSON.stringify(DIRECTORY)), ...tables });
  const pushCandidates = { refreshCandidatesForEvents: jest.fn(async () => undefined) };
  const cache = { reset: jest.fn() };
  const logger = { info: jest.fn(), error: jest.fn() };
  const writeService = new PLEventWriteService(
    db.client() as never,
    logger as never,
    cache as never,
    pushCandidates as never,
    { hasPermission: jest.fn() } as never
  );
  const backfill = new PLEventHostLinksBackfillService(db.client() as never, writeService, logger as never);
  const run = (options: { dryRun: boolean; eventUids?: string[] }) => backfill.run(options, NOW);
  const links = (eventUid: string) =>
    db
      .all('pLEventAssociation')
      .filter((row) => row.eventUid === eventUid)
      .map((row) => `${row.role}:${row.memberUid ?? row.teamUid}:${row.fromHostName ? 'derived' : 'sent'}`)
      .sort();
  const guests = (eventUid: string) => db.all('pLEventGuest').filter((row) => row.eventUid === eventUid);
  const going = (eventUid: string) =>
    guests(eventUid)
      .map((row) => `${row.memberUid}:${row.isHost ? 'host' : '-'}`)
      .sort();
  /** Every row the backfill could write, as text, to compare two moments. */
  const written = () => JSON.stringify([db.all('pLEventAssociation'), db.all('pLEventGuest')]);
  return { db, run, links, guests, going, written, writeService, logger, cache, pushCandidates };
}

const ZERO = { linksAdded: 0, linksRemoved: 0, guestRowsAdded: 0, guestRowsRemoved: 0, guestRowsUpdated: 0 };

describe('the host links backfill (LAB-3681)', () => {
  it('a write run links a host and a co-host whose names match one member each and makes them going', async () => {
    const ctx = setup({
      pLEvent: [legacy('e-1', { additionalInfo: { details: { coHosts: [{ name: ' john ROE ' }] } } })],
    });

    const response = await ctx.run({ dryRun: false });

    expect(ctx.links('e-1')).toEqual(['CO_HOST:m-john:derived', 'HOST:m-jane:derived']);
    expect(ctx.going('e-1')).toEqual(['m-jane:host', 'm-john:host']);
    expect(ctx.guests('e-1').find((row) => row.memberUid === 'm-jane')).toMatchObject({
      locationUid: 'loc-denver',
      teamUid: 't-pl',
    });
    const counts = { ...ZERO, linksAdded: 2, guestRowsAdded: 2 };
    expect(response).toEqual({
      mode: 'write',
      scanned: 1,
      changedEvents: 1,
      totals: counts,
      events: [{ uid: 'e-1', name: 'Event e-1', ...counts }],
      errors: [],
    });
    expect(HostLinksBackfillResponseSchema.parse(response)).toEqual(response);
    // The caches and push candidates are refreshed as after a save.
    expect(ctx.cache.reset).toHaveBeenCalledWith({ service: 'PLEventGuest' });
    expect(ctx.pushCandidates.refreshCandidatesForEvents).toHaveBeenCalledWith(['e-1']);
  });

  it('a second write run reports zeros and changes nothing', async () => {
    const ctx = setup({ pLEvent: [legacy('e-1')] });
    await ctx.run({ dryRun: false });
    const after = ctx.written();
    ctx.pushCandidates.refreshCandidatesForEvents.mockClear();

    const again = await ctx.run({ dryRun: false });

    expect(again).toEqual({ mode: 'write', scanned: 1, changedEvents: 0, totals: ZERO, events: [], errors: [] });
    expect(ctx.written()).toBe(after);
    expect(ctx.pushCandidates.refreshCandidatesForEvents).not.toHaveBeenCalled();
  });

  it('a dry run writes nothing and reports the counts that the write run then makes', async () => {
    const ctx = setup({
      pLEvent: [
        legacy('e-1', { additionalInfo: { details: { coHosts: [{ name: 'John Roe' }] } } }),
        legacy('e-2', { hostName: 'John Roe', startDate: new Date('2026-12-19T18:00:00Z') }),
        legacy('e-3', { hostName: 'Nobody Here' }),
      ],
      // A stale derived link of e-2 (its host was Jane) and its guest row; the sync removes both.
      pLEventAssociation: [
        {
          uid: 'a-stale',
          eventUid: 'e-2',
          role: 'HOST',
          entityType: 'MEMBER',
          memberUid: 'm-jane',
          fromHostName: true,
        },
      ],
      pLEventGuest: [
        { uid: 'g-stale', eventUid: 'e-2', memberUid: 'm-jane', locationUid: 'loc-denver', associationUid: 'a-stale' },
      ],
    });
    const before = ctx.written();

    const dry = await ctx.run({ dryRun: true });

    expect(ctx.written()).toBe(before);
    expect(ctx.cache.reset).not.toHaveBeenCalled();
    expect(ctx.pushCandidates.refreshCandidatesForEvents).not.toHaveBeenCalled();
    expect(dry.mode).toBe('dry-run');
    expect(dry.scanned).toBe(3);
    expect(dry.totals).toEqual({ ...ZERO, linksAdded: 3, linksRemoved: 1, guestRowsAdded: 3, guestRowsRemoved: 1 });
    // Sorted by start date: e-2 starts first.
    expect(dry.events.map((event) => event.uid)).toEqual(['e-2', 'e-1']);

    const write = await ctx.run({ dryRun: false });
    expect(write).toEqual({ ...dry, mode: 'write' });
    expect(ctx.written()).not.toBe(before);
    expect(ctx.links('e-2')).toEqual(['HOST:m-john:derived']);
    expect(ctx.going('e-2')).toEqual(['m-john:host']);
  });

  it('touches no team host, unmatched name, deleted, unapproved, location-less or ended event', async () => {
    const ctx = setup({
      pLEvent: [
        legacy('e-team', { hostName: 'Protocol Labs' }),
        legacy('e-nobody', { hostName: 'Nobody Here' }),
        legacy('e-deleted', { isDeleted: true }),
        legacy('e-pending', { status: 'PENDING' }),
        legacy('e-rejected', { status: 'REJECTED' }),
        legacy('e-no-location', { locationUid: null }),
        legacy('e-ended', { endDate: new Date(NOW.getTime() - 60_000) }),
      ],
    });
    const uids = ctx.db.all('pLEvent').map((row) => row.uid);

    for (const eventUids of [undefined, uids]) {
      const response = await ctx.run({ dryRun: false, eventUids });
      // Only the team host and the unmatched name are in scope, and they change nothing.
      expect(response).toEqual({ mode: 'write', scanned: 2, changedEvents: 0, totals: ZERO, events: [], errors: [] });
    }
    expect(ctx.db.all('pLEventAssociation')).toEqual([]);
    expect(ctx.db.all('pLEventGuest')).toEqual([]);
  });

  it('an event that ends right now is still in scope', async () => {
    const ctx = setup({ pLEvent: [legacy('e-now', { endDate: NOW })] });
    const response = await ctx.run({ dryRun: false });
    expect(response.changedEvents).toBe(1);
    expect(ctx.going('e-now')).toEqual(['m-jane:host']);
  });

  it('eventUids limits the run to those events', async () => {
    const ctx = setup({ pLEvent: [legacy('e-1'), legacy('e-2')] });
    const response = await ctx.run({ dryRun: false, eventUids: ['e-2', 'e-2', 'e-unknown'] });
    expect(response).toMatchObject({ scanned: 1, changedEvents: 1, events: [{ uid: 'e-2' }] });
    expect(ctx.links('e-1')).toEqual([]);
    expect(ctx.links('e-2')).toEqual(['HOST:m-jane:derived']);
  });

  it('a saved link (LAB-3655) wins over the name', async () => {
    const ctx = setup({
      pLEvent: [
        // The name alone matches nobody: two members have it.
        legacy('e-1', {
          hostName: 'Alex Twin',
          privateDetails: { hostLink: { kind: 'member', uid: 'm-twin-2', name: 'Alex Twin' } },
        }),
      ],
    });
    await ctx.run({ dryRun: false });
    expect(ctx.links('e-1')).toEqual(['HOST:m-twin-2:derived']);
    expect(ctx.going('e-1')).toEqual(['m-twin-2:host']);
  });

  it('a member who said "not going" gets the link and no guest row', async () => {
    const ctx = setup({
      pLEvent: [legacy('e-1')],
      pLEventGuestOptOut: [{ uid: 'o-1', eventUid: 'e-1', memberUid: 'm-jane' }],
    });
    const response = await ctx.run({ dryRun: false });
    expect(ctx.links('e-1')).toEqual(['HOST:m-jane:derived']);
    expect(ctx.guests('e-1')).toEqual([]);
    expect(response.totals).toEqual({ ...ZERO, linksAdded: 1 });
  });

  it("a member's own going row is kept and not linked; only its host flag is set", async () => {
    const own = {
      eventUid: 'e-1',
      locationUid: 'loc-denver',
      associationUid: null,
      isHost: false,
      isSpeaker: false,
      isSponsor: false,
      createdAt: new Date('2026-01-02'),
    };
    const ctx = setup({
      pLEvent: [legacy('e-1')],
      pLEventGuest: [
        { ...own, uid: 'g-jane', memberUid: 'm-jane' },
        { ...own, uid: 'g-john', memberUid: 'm-john', isSpeaker: true },
      ],
    });

    const response = await ctx.run({ dryRun: false });

    expect(ctx.guests('e-1')).toEqual([
      expect.objectContaining({ uid: 'g-jane', associationUid: null, isHost: true, createdAt: own.createdAt }),
      expect.objectContaining({ uid: 'g-john', associationUid: null, isHost: false, isSpeaker: true }),
    ]);
    expect(response.totals).toEqual({ ...ZERO, linksAdded: 1, guestRowsUpdated: 1 });
    expect((await ctx.run({ dryRun: false })).totals).toEqual(ZERO);
  });

  it('one failing event is listed and the run goes on', async () => {
    const ctx = setup({ pLEvent: [legacy('e-1', { startDate: new Date('2026-12-19T00:00:00Z') }), legacy('e-2')] });
    const real = ctx.writeService.backfillHostLinks.bind(ctx.writeService);
    jest
      .spyOn(ctx.writeService, 'backfillHostLinks')
      .mockImplementationOnce(async () => {
        throw new Error('lock timeout');
      })
      .mockImplementation(real);

    const response = await ctx.run({ dryRun: false });

    expect(response).toMatchObject({
      scanned: 2,
      changedEvents: 1,
      events: [{ uid: 'e-2' }],
      errors: [{ uid: 'e-1', error: 'lock timeout' }],
    });
    expect(ctx.logger.error).toHaveBeenCalledWith(
      expect.stringContaining('e-1: lock timeout'),
      expect.anything(),
      'PLEventHostLinksBackfill'
    );
  });

  it('logs one summary line with the mode and the totals', async () => {
    const ctx = setup({ pLEvent: [legacy('e-1')] });
    await ctx.run({ dryRun: true });
    const lines = ctx.logger.info.mock.calls.filter(([, context]) => context === 'PLEventHostLinksBackfill');
    expect(lines).toEqual([
      [
        'Host links backfill mode=dry-run scanned=1 changedEvents=1 linksAdded=1 linksRemoved=0 guestRowsAdded=1 ' +
          'guestRowsRemoved=0 guestRowsUpdated=0 errors=0',
        'PLEventHostLinksBackfill',
      ],
    ]);
  });

  it('lists at most 200 changed events and counts all of them', async () => {
    const events = Array.from({ length: 201 }, (_, i) => ({ uid: `e-${i}`, name: `E ${i}` }));
    const prisma = { pLEvent: { findMany: jest.fn(async () => events) } };
    const writeService = { backfillHostLinks: jest.fn(async () => ({ ...ZERO, linksAdded: 1 })) };
    const backfill = new PLEventHostLinksBackfillService(
      prisma as never,
      writeService as never,
      { info: jest.fn(), error: jest.fn() } as never
    );
    const response = await backfill.run({ dryRun: true }, NOW);
    expect(response.events).toHaveLength(200);
    expect(response).toMatchObject({ scanned: 201, changedEvents: 201, totals: { linksAdded: 201 } });
  });
});

describe('POST v1/service/irl/events/host-links/backfill (LAB-3681)', () => {
  const RESPONSE = { mode: 'dry-run', scanned: 0, changedEvents: 0, totals: ZERO, events: [], errors: [] };
  const service = { run: jest.fn(async () => RESPONSE) };
  const controller = new PLEventHostLinksBackfillController(service as never);
  beforeEach(() => service.run.mockClear());

  it('needs service auth', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, PLEventHostLinksBackfillController)).toEqual([ServiceAuthGuard]);
  });

  it.each([
    ['an unknown key', { dryrun: false }],
    ['an unknown key next to valid ones', { dryRun: false, eventUid: ['e-1'] }],
    ['an empty eventUids', { eventUids: [] }],
    ['a non-string uid', { eventUids: [1] }],
    ['a blank uid', { eventUids: [' '] }],
    ['201 uids', { eventUids: Array.from({ length: 201 }, (_, i) => `e-${i}`) }],
    ['eventUids not a list', { eventUids: 'e-1' }],
    ['a string dryRun', { dryRun: 'false' }],
    ['a non-object body', 'e-1'],
  ])('is 400 for %s', async (_label, body) => {
    await expect(controller.run(body)).rejects.toBeInstanceOf(BadRequestException);
    expect(service.run).not.toHaveBeenCalled();
  });

  it('is a dry run of every event in scope by default', async () => {
    await controller.run(undefined);
    await controller.run({});
    await controller.run({ dryRun: true });
    expect(service.run.mock.calls).toEqual([
      [{ dryRun: true, eventUids: undefined }],
      [{ dryRun: true, eventUids: undefined }],
      [{ dryRun: true, eventUids: undefined }],
    ]);
  });

  it('writes only with dryRun false, for the given events, trimmed', async () => {
    await controller.run({ dryRun: false, eventUids: [' e-1 '] });
    expect(service.run).toHaveBeenCalledWith({ dryRun: false, eventUids: ['e-1'] });
  });

  describe('over HTTP', () => {
    let app: INestApplication;
    const secret = process.env.INTERNAL_SERVICE_SECRET;

    beforeAll(async () => {
      process.env.INTERNAL_SERVICE_SECRET = 'test-secret';
      @Module({
        controllers: [PLEventHostLinksBackfillController],
        providers: [{ provide: PLEventHostLinksBackfillService, useValue: service }],
      })
      class BackfillTestModule {}
      app = await NestFactory.create(BackfillTestModule, { logger: false });
      await app.init();
    });

    afterAll(async () => {
      await app?.close();
      if (secret === undefined) delete process.env.INTERNAL_SERVICE_SECRET;
      else process.env.INTERNAL_SERVICE_SECRET = secret;
    });

    const url = '/v1/service/irl/events/host-links/backfill';

    it('refuses a request without the service secret, or with a wrong one', async () => {
      await request(app.getHttpServer()).post(url).send({}).expect(401);
      await request(app.getHttpServer()).post(url).set('Authorization', 'Basic wrong').send({}).expect(401);
      expect(service.run).not.toHaveBeenCalled();
    });

    it('answers 400 with a text message for a bad body', async () => {
      const response = await request(app.getHttpServer())
        .post(url)
        .set('Authorization', 'Basic test-secret')
        .send({ eventUids: [] })
        .expect(400);
      expect(response.body.message).toContain('eventUids');
      expect(service.run).not.toHaveBeenCalled();
    });

    it('runs with the service secret', async () => {
      const response = await request(app.getHttpServer())
        .post(url)
        .set('Authorization', 'Basic test-secret')
        .send({ dryRun: false })
        .expect(200);
      expect(response.body).toEqual(RESPONSE);
      expect(service.run).toHaveBeenCalledWith({ dryRun: false, eventUids: undefined });
    });
  });
});
