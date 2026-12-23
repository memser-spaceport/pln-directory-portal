// The controller's MembersService is stubbed: its own imports reach heavy graphs, and only `findMemberByEmail` is used.
jest.mock('../members/members.service', () => ({ MembersService: class {} }));

import { BadRequestException, HttpException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { OptionalUserTokenCheckGuard } from '../guards/user-token-check.guard';
import { InMemoryPrisma } from './fixtures/in-memory-prisma';
import { PLEventCalendarsController } from './pl-event-calendars.controller';
import { newCalendarUid, PLEventCalendarsService } from './pl-event-calendars.service';

/** LAB-3664: custom event calendars and the follows of focus areas, cities and shared calendars. */

const OWNER = { uid: 'm-owner', email: 'owner@x.io', name: 'Olive Owner', image: { url: 'https://img/olive.png' } };
const OTHER = { uid: 'm-other', email: 'other@x.io', name: 'Otto Other', image: null };
const THIRD = { uid: 'm-third', email: 'third@x.io', name: 'Thea Third', image: null };
/** Neither approved nor holding `member.profile.visible`: the directory does not show her. */
const HIDDEN = { uid: 'm-hidden', email: 'hidden@x.io', name: 'Hilda Hidden', image: null };
/** Approved but deleted. */
const GONE = { uid: 'm-gone', email: 'gone@x.io', name: 'Gus Gone', image: null };

type Viewer = typeof OWNER | typeof OTHER | null;

function setup() {
  const approved = { memberApproval: { state: 'APPROVED' }, policyAssignmentsV2: [], memberPermissionsV2: [] };
  const db = new InMemoryPrisma({
    member: [
      { ...OWNER, ...approved },
      { ...OTHER, ...approved },
      { ...THIRD, ...approved },
      { ...HIDDEN, memberApproval: null, policyAssignmentsV2: [], memberPermissionsV2: [] },
      { ...GONE, ...approved, deletedAt: new Date('2026-12-01T00:00:00Z') },
    ],
  });
  const client = db.client() as any;
  // The lock: record what the calendar table held when it was taken, so a spec can tell "lock, then count".
  // `inTx`: a row lock outside a transaction ends with its statement, so it must be taken inside one.
  const locks: { sql: string; values: unknown[]; inTx: boolean; calendars: number; follows: number }[] = [];
  let openTransactions = 0;
  const transaction = client.$transaction;
  client.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => {
    openTransactions += 1;
    try {
      return await transaction(fn);
    } finally {
      openTransactions -= 1;
    }
  };
  client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    locks.push({
      sql: strings.join('?'),
      values,
      inTx: openTransactions > 0,
      calendars: db.all('pLEventCalendar').length,
      follows: db.all('follow').length,
    });
    return [];
  };
  // `setOwnerNotified` (notified, the time, notified, uid, owner); the real one runs in `pl-event-calendar-scan.spec.ts`
  // and `pl-event-calendar-email.spec.ts` on Postgres.
  client.$executeRaw = async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    const notified = values[0] as boolean;
    const [uid, ownerUid] = values.slice(-2) as [string, string];
    const rows = db.all('pLEventCalendar').filter((row) => row.uid === uid && row.ownerUid === ownerUid);
    rows.forEach((row) => (row.ownerNotified = notified));
    return rows.length;
  };
  const byEmail = new Map([OWNER, OTHER, THIRD, HIDDEN, GONE].map((m) => [m.email, { uid: m.uid }]));
  const members = { findMemberByEmail: jest.fn(async (email: string) => byEmail.get(email) ?? null) };
  const service = new PLEventCalendarsService(client);
  const controller = new PLEventCalendarsController(members as any, service);
  return { db, client, locks, controller, service };
}

const req = (viewer: { email: string } | null) => ({ userEmail: viewer?.email } as any);

const body = (extra: Record<string, unknown> = {}) => ({
  name: 'Neuro in Lisbon',
  filters: { focus: ['FA4'], city: ['Lisbon'] },
  ...extra,
});

/** The error a call fails with. */
async function failure(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    return error as HttpException;
  }
  throw new Error('expected the call to fail');
}

const message = (error: HttpException) => JSON.stringify(error.getResponse());

describe('event calendar routes: guards, status codes, caching, order', () => {
  const routes = PLEventCalendarsController.prototype;
  const guardsOf = (handler: unknown) => Reflect.getMetadata('__guards__', handler as object) ?? [];

  it('every write and the mine list need a user token; the single read takes an optional one', () => {
    for (const handler of [
      routes.getMine,
      routes.create,
      routes.update,
      routes.remove,
      routes.follow,
      routes.unfollow,
    ]) {
      expect(guardsOf(handler)).toEqual([UserTokenValidation]);
    }
    expect(guardsOf(routes.read)).toEqual([OptionalUserTokenCheckGuard]);
  });

  it('create and follow answer 201; no route is cached', () => {
    expect(Reflect.getMetadata('__httpCode__', routes.create)).toBe(201);
    expect(Reflect.getMetadata('__httpCode__', routes.follow)).toBe(201);
    const all = [
      routes.getMine,
      routes.create,
      routes.read,
      routes.update,
      routes.remove,
      routes.follow,
      routes.unfollow,
    ];
    for (const handler of all) {
      expect(Reflect.getMetadata('ignoreCaching', handler)).toBe(true);
    }
  });

  it('GET /calendars/mine is declared before GET /calendars/:uid, so "mine" is never read as a uid', () => {
    const names = Object.getOwnPropertyNames(routes);
    expect(names.indexOf('getMine')).toBeLessThan(names.indexOf('read'));
    expect(Reflect.getMetadata('path', routes.getMine)).toBe('/v1/irl/calendars/mine');
    expect(Reflect.getMetadata('path', routes.read)).toBe('/v1/irl/calendars/:uid');
  });

  it('a session with no member behind it is refused on every write, signed out included', async () => {
    const { controller, db } = setup();
    const stranger = { email: 'nobody@x.io' };
    for (const viewer of [null, stranger]) {
      // One call at a time: a rejection nobody awaits yet would end the run instead of failing the test.
      const calls = [
        () => controller.getMine(req(viewer)),
        () => controller.create(body(), req(viewer)),
        () => controller.update('cal', { name: 'x' }, req(viewer)),
        () => controller.remove('cal', req(viewer)),
        () => controller.follow({ type: 'FOCUS_AREA', value: 'FA1' }, req(viewer)),
        () => controller.unfollow({ type: 'FOCUS_AREA', value: 'FA1' }, req(viewer)),
      ];
      for (const call of calls) {
        expect(await failure(call())).toBeInstanceOf(UnauthorizedException);
      }
    }
    expect(db.all('pLEventCalendar')).toHaveLength(0);
    expect(db.all('follow')).toHaveLength(0);
  });
});

describe('who can read a calendar', () => {
  const matrix: [string, 'PRIVATE' | 'MEMBERS' | 'LINK', Viewer, number][] = [
    ['owner', 'PRIVATE', OWNER, 200],
    ['owner', 'MEMBERS', OWNER, 200],
    ['owner', 'LINK', OWNER, 200],
    ['another member', 'PRIVATE', OTHER, 404],
    ['another member', 'MEMBERS', OTHER, 200],
    ['another member', 'LINK', OTHER, 200],
    ['signed out', 'PRIVATE', null, 404],
    ['signed out', 'MEMBERS', null, 401],
    ['signed out', 'LINK', null, 200],
  ];

  it.each(matrix)('%s, %s: %i', async (_who, visibility, viewer, status) => {
    const { controller } = setup();
    const created = await controller.create(body({ visibility }), req(OWNER));

    if (status === 200) {
      const read = await controller.read(created.uid, req(viewer));
      expect(read).toMatchObject({ uid: created.uid, name: 'Neuro in Lisbon', visibility });
      expect(read.isOwner).toBe(viewer === OWNER);
      return;
    }
    const error = await failure(controller.read(created.uid, req(viewer)));
    expect(error.getStatus()).toBe(status);
    expect(message(error)).not.toContain('Neuro');
    expect(message(error)).not.toContain(created.uid);
  });

  it('an unknown uid is the same 404 as a private calendar, signed in or out', async () => {
    const { controller } = setup();
    const created = await controller.create(body(), req(OWNER));
    const privateError = await failure(controller.read(created.uid, req(OTHER)));
    for (const viewer of [OTHER, null]) {
      const unknown = await failure(controller.read('ck-unknown', req(viewer)));
      expect(unknown).toBeInstanceOf(NotFoundException);
      expect(message(unknown)).toBe(message(privateError));
    }
  });

  it('isFollowed is true for a member who follows it and for its owner; false signed out', async () => {
    const { controller } = setup();
    const created = await controller.create(body({ visibility: 'LINK' }), req(OWNER));
    expect((await controller.read(created.uid, req(OTHER))).isFollowed).toBe(false);
    await controller.follow({ type: 'EVENT_CALENDAR', value: created.uid }, req(OTHER));
    expect((await controller.read(created.uid, req(OTHER))).isFollowed).toBe(true);
    expect((await controller.read(created.uid, req(THIRD))).isFollowed).toBe(false);
    expect((await controller.read(created.uid, req(OWNER))).isFollowed).toBe(true);
    expect((await controller.read(created.uid, req(null))).isFollowed).toBe(false);
  });
});

describe('the owner shown on a calendar', () => {
  it('a directory-visible owner is shown with name and image, to members and signed out', async () => {
    const { controller } = setup();
    const created = await controller.create(body({ visibility: 'LINK' }), req(OWNER));
    for (const viewer of [OWNER, OTHER, null]) {
      expect((await controller.read(created.uid, req(viewer))).owner).toEqual({
        uid: OWNER.uid,
        name: OWNER.name,
        image: OWNER.image.url,
      });
    }
  });

  it('an owner the directory does not show (not approved, or deleted) is null, signed in or not', async () => {
    const { controller } = setup();
    for (const owner of [HIDDEN, GONE]) {
      const created = await controller.create(body({ visibility: 'LINK' }), req(owner));
      for (const viewer of [owner, OTHER, null]) {
        expect((await controller.read(created.uid, req(viewer))).owner).toBeNull();
      }
    }
  });

  it('a member with `member.profile.visible` and no approval is shown', async () => {
    const { controller, db } = setup();
    const hidden = db.all('member').find((m) => m.uid === HIDDEN.uid) as Record<string, unknown>;
    hidden.memberPermissionsV2 = [{ permission: { code: 'member.profile.visible' } }];
    const created = await controller.create(body({ visibility: 'LINK' }), req(HIDDEN));
    expect((await controller.read(created.uid, req(null))).owner?.uid).toBe(HIDDEN.uid);
  });

  it('the mine lists apply the same rule', async () => {
    const { controller } = setup();
    const hidden = await controller.create(body({ visibility: 'MEMBERS' }), req(HIDDEN));
    const shown = await controller.create(body({ visibility: 'MEMBERS' }), req(OWNER));
    await controller.follow({ type: 'EVENT_CALENDAR', value: hidden.uid }, req(OTHER));
    await controller.follow({ type: 'EVENT_CALENDAR', value: shown.uid }, req(OTHER));

    const mine = await controller.getMine(req(OTHER));
    expect(mine.followed.calendars.map((c) => [c.uid, c.owner?.uid ?? null])).toEqual([
      [hidden.uid, null],
      [shown.uid, OWNER.uid],
    ]);
    expect((await controller.getMine(req(HIDDEN))).created[0].owner).toBeNull();
  });
});

describe('create', () => {
  it('stores trimmed, de-duplicated filters (ignoring case, first spelling kept) and defaults to PRIVATE', async () => {
    const { controller } = setup();
    const created = await controller.create(
      {
        name: '  Neuro  ',
        description: '   ',
        filters: {
          focus: ['fa4', 'FA4', ' fa1 '],
          city: [' Lisbon ', 'lisbon', '', 'Denver'],
          host: ['Protocol Labs', 'protocol labs'],
        },
      },
      req(OWNER)
    );
    expect(created).toMatchObject({
      name: 'Neuro',
      description: null,
      filters: { focus: ['FA4', 'FA1'], city: ['Lisbon', 'Denver'], host: ['Protocol Labs'], topic: [] },
      visibility: 'PRIVATE',
      isOwner: true,
      isFollowed: true,
    });
    expect(created.uid).toEqual(expect.any(String));
    expect(created.uid).not.toContain('neuro');
  });

  it('gives each calendar a random, URL-safe uid of 16 bytes (22 base64url characters)', async () => {
    const { controller, db } = setup();
    const a = await controller.create(body(), req(OWNER));
    const b = await controller.create(body(), req(OWNER));
    for (const uid of [a.uid, b.uid]) {
      expect(uid).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(Buffer.from(uid, 'base64url')).toHaveLength(16);
    }
    expect(a.uid).not.toBe(b.uid);
    expect(db.all('pLEventCalendar').map((c) => c.uid)).toEqual([a.uid, b.uid]);
    expect(new Set(Array.from({ length: 200 }, newCalendarUid)).size).toBe(200);
  });

  const invalid: [string, unknown, string][] = [
    ['no name', { filters: { focus: ['FA1'] } }, 'name'],
    ['a blank name', body({ name: '   ' }), 'name'],
    ['a name over 80 characters', body({ name: 'n'.repeat(81) }), 'name'],
    ['a description over 500 characters', body({ description: 'd'.repeat(501) }), 'description'],
    ['no filters', { name: 'x' }, 'filters'],
    ['no filter values', body({ filters: { focus: [], city: ['  '] } }), 'at least one'],
    ['a focus code other than FA1..FA4', body({ filters: { focus: ['FA5'] } }), 'filters.focus'],
    ['a focus area name instead of its code', body({ filters: { focus: ['Neurotech'] } }), 'filters.focus'],
    [
      '21 cities after repeats are removed',
      body({ filters: { city: Array.from({ length: 21 }, (_, i) => `City ${i}`) } }),
      'filters.city',
    ],
    ['a city over 120 characters', body({ filters: { city: ['c'.repeat(121)] } }), 'filters.city'],
    ['an unknown filter', body({ filters: { focus: ['FA1'], tag: ['x'] } }), 'tag'],
    ['an unknown field', body({ owner: 'm-other' }), 'owner'],
    ['an unknown visibility', body({ visibility: 'PUBLIC' }), 'visibility'],
  ];

  it.each(invalid)('%s is 400, naming the problem, and writes nothing', async (_case, input, problem) => {
    const { controller, db } = setup();
    const error = await failure(controller.create(input, req(OWNER)));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(typeof (error.getResponse() as any).message).toBe('string');
    expect((error.getResponse() as any).message).toContain(problem);
    expect(db.all('pLEventCalendar')).toHaveLength(0);
  });

  it('20 values after repeats are removed is fine, even when more were sent', async () => {
    const { controller } = setup();
    const cities = Array.from({ length: 20 }, (_, i) => `City ${i}`);
    const created = await controller.create(
      body({ filters: { city: [...cities, ...cities.map((c) => c.toUpperCase())] } }),
      req(OWNER)
    );
    expect(created.filters.city).toEqual(cities);
  });

  it('caps a member at 50 calendars (400 on the 51st); other members do not count', async () => {
    const { controller, db } = setup();
    for (let i = 0; i < 49; i++) {
      await controller.create(body({ name: `c${i}` }), req(OWNER));
    }
    await controller.create(body(), req(OTHER));
    await controller.create(body({ name: 'c49' }), req(OWNER));
    const error = await failure(controller.create(body({ name: 'c50' }), req(OWNER)));
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error.getResponse() as any).message).toContain('50');
    expect(db.all('pLEventCalendar').filter((c) => c.ownerUid === OWNER.uid)).toHaveLength(50);
    await controller.create(body(), req(OTHER));
  });

  it("locks the owner's member row before counting", async () => {
    const { controller, locks } = setup();
    await controller.create(body(), req(OWNER));
    await controller.create(body(), req(OWNER));
    expect(locks).toEqual([
      {
        sql: expect.stringMatching(/FROM "Member" WHERE "uid" = \? FOR UPDATE/),
        values: [OWNER.uid],
        inTx: true,
        calendars: 0,
        follows: 0,
      },
      { sql: expect.any(String), values: [OWNER.uid], inTx: true, calendars: 1, follows: 0 },
    ]);
  });
});

describe('edit', () => {
  it('changes only the fields sent; filters replace all four lists; description null clears it', async () => {
    const { controller } = setup();
    const created = await controller.create(
      body({ description: 'About', filters: { focus: ['FA4'], city: ['Lisbon'], topic: ['BCI'] } }),
      req(OWNER)
    );

    const renamed = await controller.update(created.uid, { name: ' Renamed ' }, req(OWNER));
    expect(renamed).toMatchObject({
      name: 'Renamed',
      description: 'About',
      filters: { focus: ['FA4'], city: ['Lisbon'], host: [], topic: ['BCI'] },
      visibility: 'PRIVATE',
    });

    const edited = await controller.update(
      created.uid,
      { description: null, filters: { host: ['PL'] }, visibility: 'LINK' },
      req(OWNER)
    );
    expect(edited).toMatchObject({
      name: 'Renamed',
      description: null,
      filters: { focus: [], city: [], host: ['PL'], topic: [] },
      visibility: 'LINK',
    });
  });

  it('anyone but the owner gets 404 and changes nothing, on a shared calendar too', async () => {
    const { controller } = setup();
    const created = await controller.create(body({ visibility: 'MEMBERS' }), req(OWNER));
    const error = await failure(controller.update(created.uid, { name: 'Taken' }, req(OTHER)));
    expect(error).toBeInstanceOf(NotFoundException);
    expect(message(error)).not.toContain('Neuro');
    expect((await controller.read(created.uid, req(OWNER))).name).toBe('Neuro in Lisbon');
    expect(await failure(controller.update('ck-unknown', { name: 'x' }, req(OWNER)))).toBeInstanceOf(NotFoundException);
  });

  it.each([
    ['an empty body', {}],
    ['filters with no values', { filters: { city: [] } }],
    ['a blank name', { name: ' ' }],
    ['an unknown field', { ownerUid: 'm-other' }],
  ])('%s is 400', async (_case, patch) => {
    const { controller } = setup();
    const created = await controller.create(body(), req(OWNER));
    expect(await failure(controller.update(created.uid, patch, req(OWNER)))).toBeInstanceOf(BadRequestException);
  });
});

describe('delete', () => {
  it("deletes the calendar and every follow of it, and leaves the followers' other follows", async () => {
    const { controller, db } = setup();
    const doomed = await controller.create(body({ visibility: 'LINK' }), req(OWNER));
    const kept = await controller.create(body({ visibility: 'LINK' }), req(OWNER));
    for (const viewer of [OTHER, THIRD]) {
      await controller.follow({ type: 'EVENT_CALENDAR', value: doomed.uid }, req(viewer));
      await controller.follow({ type: 'EVENT_CALENDAR', value: kept.uid }, req(viewer));
      await controller.follow({ type: 'CITY', value: 'Lisbon' }, req(viewer));
    }

    expect(await controller.remove(doomed.uid, req(OWNER))).toEqual({ uid: doomed.uid, deleted: true });

    expect(db.all('pLEventCalendar').map((c) => c.uid)).toEqual([kept.uid]);
    expect(db.all('follow').some((f) => f.entityUid === doomed.uid)).toBe(false);
    expect(db.all('follow')).toHaveLength(4);
    expect(await failure(controller.read(doomed.uid, req(OTHER)))).toBeInstanceOf(NotFoundException);
    expect((await controller.getMine(req(OTHER))).followed.calendars.map((c) => c.uid)).toEqual([kept.uid]);
  });

  it('runs both deletes in one transaction', async () => {
    const { controller, client } = setup();
    const created = await controller.create(body({ visibility: 'LINK' }), req(OWNER));
    await controller.follow({ type: 'EVENT_CALENDAR', value: created.uid }, req(OTHER));
    const deletes: string[] = [];
    const deleteFollows = client.follow.deleteMany;
    const deleteCalendars = client.pLEventCalendar.deleteMany;
    // Inside the transaction the deletes reach the table; outside it they would hit the stubs below.
    client.$transaction = async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        ...client,
        follow: { ...client.follow, deleteMany: async (a: any) => (deletes.push('follow'), deleteFollows(a)) },
        pLEventCalendar: {
          ...client.pLEventCalendar,
          deleteMany: async (a: any) => (deletes.push('calendar'), deleteCalendars(a)),
        },
      });
    client.follow.deleteMany = jest.fn();
    client.pLEventCalendar.deleteMany = jest.fn();

    await controller.remove(created.uid, req(OWNER));

    expect(deletes.sort()).toEqual(['calendar', 'follow']);
    expect(client.follow.deleteMany).not.toHaveBeenCalled();
    expect(client.pLEventCalendar.deleteMany).not.toHaveBeenCalled();
  });

  it('anyone but the owner gets 404 and nothing is deleted', async () => {
    const { controller, db } = setup();
    const created = await controller.create(body({ visibility: 'MEMBERS' }), req(OWNER));
    await controller.follow({ type: 'EVENT_CALENDAR', value: created.uid }, req(OTHER));
    const error = await failure(controller.remove(created.uid, req(OTHER)));
    expect(error).toBeInstanceOf(NotFoundException);
    expect(message(error)).not.toContain('Neuro');
    expect(db.all('pLEventCalendar')).toHaveLength(1);
    expect(db.all('follow')).toHaveLength(1);
  });
});

describe('follow and unfollow', () => {
  it('a focus area: any case in, the code stored and returned; following twice keeps one row', async () => {
    const { controller, db } = setup();
    expect(await controller.follow({ type: 'FOCUS_AREA', value: ' fa3 ' }, req(OTHER))).toEqual({
      following: true,
      type: 'FOCUS_AREA',
      value: 'FA3',
    });
    await controller.follow({ type: 'FOCUS_AREA', value: 'FA3' }, req(OTHER));
    expect(db.all('follow').map((f) => [f.memberUid, f.entityType, f.entityUid])).toEqual([
      [OTHER.uid, 'FOCUS_AREA', 'FA3'],
    ]);
    expect(await controller.unfollow({ type: 'FOCUS_AREA', value: 'fa3' }, req(OTHER))).toEqual({
      following: false,
      type: 'FOCUS_AREA',
      value: 'FA3',
    });
    expect(db.all('follow')).toHaveLength(0);
  });

  it('a city: one follow whatever the case, the first spelling kept; unfollow in any case removes it', async () => {
    const { controller, db } = setup();
    await controller.follow({ type: 'CITY', value: ' Lisbon ' }, req(OTHER));
    expect(await controller.follow({ type: 'CITY', value: 'LISBON' }, req(OTHER))).toEqual({
      following: true,
      type: 'CITY',
      value: 'Lisbon',
    });
    await controller.follow({ type: 'CITY', value: 'lisbon' }, req(THIRD));
    expect(db.all('follow').map((f) => [f.memberUid, f.entityUid])).toEqual([
      [OTHER.uid, 'Lisbon'],
      [THIRD.uid, 'lisbon'],
    ]);

    expect(await controller.unfollow({ type: 'CITY', value: 'lisBON' }, req(OTHER))).toEqual({
      following: false,
      type: 'CITY',
      value: 'Lisbon',
    });
    expect(db.all('follow').map((f) => f.memberUid)).toEqual([THIRD.uid]);
  });

  it("another member's MEMBERS or LINK calendar can be followed, once", async () => {
    const { controller, db } = setup();
    for (const visibility of ['MEMBERS', 'LINK']) {
      const created = await controller.create(body({ visibility }), req(OWNER));
      expect(await controller.follow({ type: 'EVENT_CALENDAR', value: created.uid }, req(OTHER))).toEqual({
        following: true,
        type: 'EVENT_CALENDAR',
        value: created.uid,
      });
      await controller.follow({ type: 'EVENT_CALENDAR', value: created.uid }, req(OTHER));
    }
    expect(db.all('follow')).toHaveLength(2);
  });

  it('your own calendar: subscribed from the start, off and on again, whatever its visibility (LAB-3751)', async () => {
    const { controller, db } = setup();
    for (const visibility of ['PRIVATE', 'MEMBERS', 'LINK']) {
      const own = await controller.create(body({ visibility }), req(OWNER));
      const target = { type: 'EVENT_CALENDAR', value: own.uid };
      const seen = async () => [
        (await controller.read(own.uid, req(OWNER))).isFollowed,
        (await controller.getMine(req(OWNER))).created.find((c) => c.uid === own.uid)?.isFollowed,
        (await controller.update(own.uid, { description: 'x' }, req(OWNER))).isFollowed,
      ];
      expect(await seen()).toEqual([true, true, true]);
      for (let twice = 0; twice < 2; twice += 1) {
        expect(await controller.unfollow(target, req(OWNER))).toEqual({ following: false, ...target });
        expect(await seen()).toEqual([false, false, false]);
      }
      for (let twice = 0; twice < 2; twice += 1) {
        expect(await controller.follow(target, req(OWNER))).toEqual({ following: true, ...target });
        expect(await seen()).toEqual([true, true, true]);
      }
    }
    expect(db.all('follow')).toHaveLength(0);
    expect((await controller.getMine(req(OWNER))).followed.calendars).toEqual([]);
  });

  it("another member's follow and unfollow do not touch the owner's choice, nor the owner's theirs", async () => {
    const { controller } = setup();
    const created = await controller.create(body({ visibility: 'LINK' }), req(OWNER));
    const target = { type: 'EVENT_CALENDAR', value: created.uid };
    const followed = async () => [
      (await controller.read(created.uid, req(OWNER))).isFollowed,
      (await controller.read(created.uid, req(OTHER))).isFollowed,
    ];
    await controller.unfollow(target, req(OTHER));
    expect(await followed()).toEqual([true, false]);
    await controller.unfollow(target, req(OWNER));
    await controller.follow(target, req(OTHER));
    expect(await followed()).toEqual([false, true]);
  });

  it('a private calendar and an unknown uid are one 404 that names nothing, and write nothing', async () => {
    const { controller, db } = setup();
    const hidden = await controller.create(body({ visibility: 'PRIVATE' }), req(OTHER));
    const answers: string[] = [];
    for (const value of [hidden.uid, 'ck-unknown']) {
      const error = await failure(controller.follow({ type: 'EVENT_CALENDAR', value }, req(OWNER)));
      expect(error).toBeInstanceOf(NotFoundException);
      answers.push(message(error));
    }
    expect(new Set(answers).size).toBe(1);
    expect(answers[0]).not.toContain('Neuro');
    expect(db.all('follow')).toHaveLength(0);
  });

  it('unfollowing what you do not follow, an unknown uid included, is 200 and changes nothing', async () => {
    const { controller, db } = setup();
    await controller.follow({ type: 'CITY', value: 'Lisbon' }, req(OTHER));
    for (const target of [
      { type: 'EVENT_CALENDAR', value: 'ck-unknown' },
      { type: 'CITY', value: 'Denver' },
      { type: 'FOCUS_AREA', value: 'FA1' },
    ]) {
      expect(await controller.unfollow(target, req(OTHER))).toEqual({ following: false, ...target });
    }
    expect(db.all('follow')).toHaveLength(1);
  });

  it("unfollowing a calendar removes only the caller's follow", async () => {
    const { controller, db } = setup();
    const created = await controller.create(body({ visibility: 'LINK' }), req(OWNER));
    await controller.follow({ type: 'EVENT_CALENDAR', value: created.uid }, req(OTHER));
    await controller.follow({ type: 'EVENT_CALENDAR', value: created.uid }, req(THIRD));
    await controller.unfollow({ type: 'EVENT_CALENDAR', value: created.uid }, req(OTHER));
    expect(db.all('follow').map((f) => f.memberUid)).toEqual([THIRD.uid]);
  });

  const invalid: [string, unknown][] = [
    ['a focus code other than FA1..FA4', { type: 'FOCUS_AREA', value: 'FA9' }],
    ['a focus area name', { type: 'FOCUS_AREA', value: 'Neurotech' }],
    ['an empty city', { type: 'CITY', value: '   ' }],
    ['a city over 120 characters', { type: 'CITY', value: 'c'.repeat(121) }],
    ['an empty calendar uid', { type: 'EVENT_CALENDAR', value: '' }],
    ['a team (it has its own routes)', { type: 'TEAM', value: 'team-1' }],
    ['no type', { value: 'FA1' }],
    ['no value', { type: 'CITY' }],
    ['two values in the query', { type: 'CITY', value: ['Lisbon', 'Denver'] }],
  ];

  it.each(invalid)('%s is 400 on follow and on unfollow, and writes nothing', async (_case, target) => {
    const { controller, db } = setup();
    await controller.follow({ type: 'CITY', value: 'Lisbon' }, req(OTHER));
    expect(await failure(controller.follow(target, req(OTHER)))).toBeInstanceOf(BadRequestException);
    expect(await failure(controller.unfollow(target as any, req(OTHER)))).toBeInstanceOf(BadRequestException);
    expect(db.all('follow')).toHaveLength(1);
  });

  describe('two follows of one key at once', () => {
    /** The other request's row lands just before this request's insert, as when two requests race. */
    function raceInsert(db: InMemoryPrisma, client: any, row: Record<string, unknown>) {
      const createMany = client.follow.createMany;
      client.follow.createMany = async (args: any) => {
        db.all('follow').push({ uid: 'other-request', createdAt: new Date('2026-01-01T00:00:00Z'), ...row });
        client.follow.createMany = createMany;
        return createMany(args);
      };
    }

    it('the second insert of a focus area or calendar is skipped, not a 500: both answer following', async () => {
      const { controller, db, client } = setup();
      const shared = await controller.create(body({ visibility: 'LINK' }), req(OWNER));
      for (const [type, value] of [
        ['FOCUS_AREA', 'FA2'],
        ['EVENT_CALENDAR', shared.uid],
      ]) {
        raceInsert(db, client, { memberUid: OTHER.uid, entityType: type, entityUid: value });
        expect(await controller.follow({ type, value }, req(OTHER))).toEqual({ following: true, type, value });
      }
      expect(db.all('follow').map((f) => f.entityUid)).toEqual(['FA2', shared.uid]);
    });

    it('a city stored by the other request in the same spelling is skipped and answered', async () => {
      const { controller, db, client } = setup();
      raceInsert(db, client, { memberUid: OTHER.uid, entityType: 'CITY', entityUid: 'Lisbon' });
      expect(await controller.follow({ type: 'CITY', value: 'Lisbon' }, req(OTHER))).toEqual({
        following: true,
        type: 'CITY',
        value: 'Lisbon',
      });
      expect(db.all('follow')).toHaveLength(1);
    });

    it('a city stored by the other request in another spelling: the earliest spelling is answered', async () => {
      const { controller, db, client } = setup();
      raceInsert(db, client, { memberUid: OTHER.uid, entityType: 'CITY', entityUid: 'LISBON' });
      expect((await controller.follow({ type: 'CITY', value: 'Lisbon' }, req(OTHER))).value).toBe('LISBON');
      expect((await controller.getMine(req(OTHER))).followed.cities).toEqual(['LISBON']);
    });
  });

  describe('at most 100 followed cities', () => {
    async function followCities(controller: PLEventCalendarsController, count: number, viewer = OTHER) {
      for (let i = 0; i < count; i++) {
        await controller.follow({ type: 'CITY', value: `City ${i}` }, req(viewer));
      }
    }

    it('the 101st city is 400 and writes nothing', async () => {
      const { controller, db } = setup();
      await followCities(controller, 100);
      const error = await failure(controller.follow({ type: 'CITY', value: 'Lisbon' }, req(OTHER)));
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error.getResponse() as any).message).toContain('100');
      expect(db.all('follow')).toHaveLength(100);
    });

    it('at the cap a followed city (any case) still answers following, and other kinds are not capped', async () => {
      const { controller, db } = setup();
      await followCities(controller, 100);
      expect(await controller.follow({ type: 'CITY', value: 'CITY 7' }, req(OTHER))).toEqual({
        following: true,
        type: 'CITY',
        value: 'City 7',
      });
      await controller.follow({ type: 'FOCUS_AREA', value: 'FA1' }, req(OTHER));
      expect(db.all('follow')).toHaveLength(101);
    });

    it("other members' cities and the member's other follows do not count", async () => {
      const { controller } = setup();
      await followCities(controller, 100, THIRD);
      for (const code of ['FA1', 'FA2', 'FA3', 'FA4']) {
        await controller.follow({ type: 'FOCUS_AREA', value: code }, req(OTHER));
      }
      await followCities(controller, 99);
      expect((await controller.follow({ type: 'CITY', value: 'Lisbon' }, req(OTHER))).following).toBe(true);
    });

    it("locks the member's row before reading the cities", async () => {
      const { controller, locks } = setup();
      await controller.follow({ type: 'CITY', value: 'Lisbon' }, req(OTHER));
      await controller.follow({ type: 'CITY', value: 'Denver' }, req(OTHER));
      expect(locks).toEqual([
        {
          sql: expect.stringMatching(/FROM "Member" WHERE "uid" = \? FOR UPDATE/),
          values: [OTHER.uid],
          inTx: true,
          calendars: 0,
          follows: 0,
        },
        { sql: expect.any(String), values: [OTHER.uid], inTx: true, calendars: 0, follows: 1 },
      ]);
    });
  });

  it('a city of exactly 120 characters is fine', async () => {
    const { controller } = setup();
    const city = 'c'.repeat(120);
    expect((await controller.follow({ type: 'CITY', value: city }, req(OTHER))).value).toBe(city);
  });
});

describe('GET /v1/irl/calendars/mine', () => {
  it('is empty for a member with nothing', async () => {
    const { controller } = setup();
    expect(await controller.getMine(req(OTHER))).toEqual({
      created: [],
      followed: { focusAreas: [], cities: [], calendars: [] },
    });
  });

  it('lists own calendars newest first, whatever their visibility, subscribed and never under followed', async () => {
    const { controller, db } = setup();
    const first = await controller.create(body({ name: 'first', visibility: 'PRIVATE' }), req(OWNER));
    const second = await controller.create(body({ name: 'second', visibility: 'LINK' }), req(OWNER));
    const third = await controller.create(body({ name: 'third', visibility: 'MEMBERS' }), req(OWNER));
    // Creation times out of uid order, so the order comes from the time.
    const times: Record<string, string> = {
      [first.uid]: '2026-12-02T00:00:00Z',
      [second.uid]: '2026-12-01T00:00:00Z',
      [third.uid]: '2026-12-03T00:00:00Z',
    };
    db.all('pLEventCalendar').forEach((row) => (row.createdAt = new Date(times[row.uid])));
    await controller.create(body({ name: 'not mine' }), req(OTHER));

    const mine = await controller.getMine(req(OWNER));
    expect(mine.created.map((c) => [c.name, c.isOwner, c.isFollowed])).toEqual([
      ['third', true, true],
      ['first', true, true],
      ['second', true, true],
    ]);
    expect(mine.followed.calendars).toEqual([]);
  });

  it('lists followed focus areas in FA order, cities and calendars in follow order', async () => {
    const { controller, db } = setup();
    const a = await controller.create(body({ name: 'A', visibility: 'LINK' }), req(OWNER));
    const b = await controller.create(body({ name: 'B', visibility: 'MEMBERS' }), req(THIRD));
    for (const [type, value] of [
      ['FOCUS_AREA', 'FA3'],
      ['CITY', 'Lisbon'],
      ['EVENT_CALENDAR', b.uid],
      ['FOCUS_AREA', 'FA1'],
      ['CITY', 'Denver'],
      ['EVENT_CALENDAR', a.uid],
      ['CITY', 'Austin'],
    ]) {
      await controller.follow({ type, value }, req(OTHER));
    }
    // Follow times out of insertion order: Denver first, then Austin, then Lisbon; calendar a before b.
    const times: Record<string, string> = {
      Denver: '2026-12-01T00:00:00Z',
      Austin: '2026-12-02T00:00:00Z',
      Lisbon: '2026-12-03T00:00:00Z',
      [a.uid]: '2026-12-04T00:00:00Z',
      [b.uid]: '2026-12-05T00:00:00Z',
      FA3: '2026-12-01T00:00:00Z',
      FA1: '2026-12-06T00:00:00Z',
    };
    db.all('follow').forEach((row) => (row.createdAt = new Date(times[row.entityUid])));
    await controller.follow({ type: 'CITY', value: 'Paris' }, req(THIRD));

    const mine = await controller.getMine(req(OTHER));
    expect(mine.created).toEqual([]);
    expect(mine.followed.focusAreas).toEqual(['FA1', 'FA3']);
    expect(mine.followed.cities).toEqual(['Denver', 'Austin', 'Lisbon']);
    expect(mine.followed.calendars.map((c) => [c.name, c.isOwner, c.isFollowed])).toEqual([
      ['A', false, true],
      ['B', false, true],
    ]);
  });

  it('shows a city once even if two spellings were stored', async () => {
    const { controller, db } = setup();
    await controller.follow({ type: 'CITY', value: 'Lisbon' }, req(OTHER));
    db.all('follow').push({ ...db.all('follow')[0], uid: 'race', entityUid: 'LISBON', createdAt: new Date() });
    expect((await controller.getMine(req(OTHER))).followed.cities).toEqual(['Lisbon']);
  });

  it("a followed calendar made private drops out of the followers' list and comes back when shared again", async () => {
    const { controller, db } = setup();
    const created = await controller.create(body({ visibility: 'MEMBERS' }), req(OWNER));
    await controller.follow({ type: 'EVENT_CALENDAR', value: created.uid }, req(OTHER));

    await controller.update(created.uid, { visibility: 'PRIVATE' }, req(OWNER));
    expect((await controller.getMine(req(OTHER))).followed.calendars).toEqual([]);
    expect(db.all('follow')).toHaveLength(1);
    expect((await controller.getMine(req(OWNER))).created.map((c) => c.uid)).toEqual([created.uid]);

    await controller.update(created.uid, { visibility: 'LINK' }, req(OWNER));
    expect((await controller.getMine(req(OTHER))).followed.calendars.map((c) => c.uid)).toEqual([created.uid]);
  });

  it('a follow row of your own calendar is never listed as followed', async () => {
    const { controller, db } = setup();
    const created = await controller.create(body({ visibility: 'LINK' }), req(OWNER));
    db.all('follow').push({
      uid: 'f-own',
      memberUid: OWNER.uid,
      entityType: 'EVENT_CALENDAR',
      entityUid: created.uid,
      createdAt: new Date(),
    });
    expect((await controller.getMine(req(OWNER))).followed.calendars).toEqual([]);
  });

  it('ignores team follows', async () => {
    const { controller, db } = setup();
    db.all('follow').push({
      uid: 'f-team',
      memberUid: OTHER.uid,
      entityType: 'TEAM',
      entityUid: 'FA2',
      createdAt: new Date(),
    });
    expect((await controller.getMine(req(OTHER))).followed).toEqual({ focusAreas: [], cities: [], calendars: [] });
  });
});
