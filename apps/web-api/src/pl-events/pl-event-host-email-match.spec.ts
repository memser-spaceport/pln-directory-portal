// The same stubs as pl-event-submissions.controller.spec.ts: the controllers, Nest's router, the body parsing, the
// event reads, PLEventWriteService and PLEventCurationService are real; the guards read the member from a test header.
jest.mock('../guards/user-token-check.guard', () => {
  class FromTestHeader {
    canActivate(context: any) {
      const request = context.switchToHttp().getRequest();
      const email = request.headers['x-test-email'];
      if (email) request.userEmail = email;
      return true;
    }
  }
  return { UserTokenCheckGuard: FromTestHeader, OptionalUserTokenCheckGuard: FromTestHeader };
});
jest.mock('../guards/user-token-validation.guard', () => {
  class FromTestHeader {
    canActivate(context: any) {
      const request = context.switchToHttp().getRequest();
      request.userEmail = request.headers['x-test-email'];
      return !!request.userEmail;
    }
  }
  return { UserTokenValidation: FromTestHeader };
});
const allow = () =>
  class {
    canActivate() {
      return true;
    }
  };
jest.mock('../guards/user-auth-validate.guard', () => ({ UserAuthValidateGuard: allow() }));
jest.mock('../guards/admin-auth.guard', () => ({ AdminAuthGuard: allow() }));
jest.mock('../guards/auth.guard', () => ({ InternalAuthGuard: allow() }));
jest.mock('../rbac/rbac.guard', () => ({ RbacGuard: allow() }));
jest.mock('../members/members.service', () => ({ MembersService: class {} }));
jest.mock('../teams/teams.service', () => ({ TeamsService: class {} }));
jest.mock('./pl-event-sync.service', () => ({ PLEventSyncService: class {} }));
jest.mock('./pl-event-locations.service', () => ({ PLEventLocationsService: class {} }));
jest.mock('./pl-event-guests.service', () => ({ PLEventGuestsService: class {} }));
jest.mock('../notifications/notifications.service', () => ({ NotificationService: class {} }));
jest.mock('../events/events-tooling.service', () => ({ EventsToolingService: class {} }));
jest.mock('../utils/cache/cache.service', () => ({ CacheService: class {} }));
jest.mock('./push/irl-gathering-push-candidates.service', () => ({ IrlGatheringPushCandidatesService: class {} }));
jest.mock('../shared/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../shared/log.service', () => ({ LogService: class {} }));
jest.mock('../access-control-v2/services/access-control-v2.service', () => ({ AccessControlV2Service: class {} }));
jest.mock('../integration-keys/integration-candidates.service', () => ({
  encodeCursor: () => 'cursor',
  decodeCursor: () => ({ t: '', u: '' }),
}));

import { INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { ProfileActivityService } from '../activation-emails/profile-activity.service';
import { MembersService } from '../members/members.service';
import { TeamsService } from '../teams/teams.service';
import { InMemoryPrisma } from './fixtures/in-memory-prisma';
import { PLEventCurationService } from './pl-event-curation.service';
import { PLEventGuestsService } from './pl-event-guests.service';
import { PLEventLocationsService } from './pl-event-locations.service';
import { PLEventSubmissionsController } from './pl-event-submissions.controller';
import { PLEventSyncService } from './pl-event-sync.service';
import { PLEventWriteService } from './pl-event-write.service';
import { PLEventsController } from './pl-events.controller';
import { PLEventsService } from './pl-events.service';

/** LAB-3755: hosts and co-hosts are matched by the typed email, decided on save. */

const person = (uid: string, name: string, email: string, extra: Record<string, unknown> = {}) => ({
  uid,
  name,
  email,
  preferences: { showEmail: true },
  deletedAt: null,
  image: null,
  memberApproval: { state: 'APPROVED' },
  ...extra,
});
const org = (uid: string, name: string, contactMethod: string | null, extra: Record<string, unknown> = {}) => ({
  uid,
  name,
  contactMethod,
  logo: null,
  status: 'ACTIVE',
  accessLevel: 'L1',
  ...extra,
});

const ADMIN = 'admin@pl.xyz';
/** `member.contacts.read`, no `forum.write`. */
const READER = 'reader@pl.xyz';
/** `forum.write` (published at once), no `member.contacts.read`. */
const PUBLISHER = 'publisher@pl.xyz';
/** Neither permission. */
const PLAIN = 'plain@pl.xyz';

const PERMISSIONS: Record<string, string[]> = {
  'm-reader': ['member.contacts.read'],
  'm-publisher': ['forum.write'],
  'm-policy-admin': ['directory.admin.full'],
};

const tables = () => ({
  member: [
    person('m-admin', 'Ada Admin', ADMIN, { isDirectoryAdmin: true }),
    person('m-reader', 'Rita Reader', READER),
    person('m-publisher', 'Paul Publisher', PUBLISHER, { preferences: { showEmail: false } }),
    person('m-plain', 'Pat Plain', PLAIN),
    person('m-jane', 'Jane Doe', 'Jane@Example.org'),
    person('m-quiet', 'Quinn Quiet', 'quinn@example.org', { preferences: { showEmail: false } }),
    person('m-unset', 'Uma Unset', 'uma@example.org', { preferences: null }),
    person('m-zachary', 'Zachary Stone', 'zac@example.org'),
    person('m-volodymyr', 'Volodymyr Koval', 'vova@example.org'),
    person('m-alex-1', 'Alex Kim', 'alex1@example.org'),
    person('m-alex-2', 'Alex Kim', 'alex2@example.org'),
    person('m-rejected', 'Hidden Person', 'rejected@example.org', { memberApproval: { state: 'REJECTED' } }),
    person('m-deleted', 'Hidden Person', 'deleted@example.org', { deletedAt: new Date('2026-01-01') }),
    person('m-namesake', 'Hidden Person', 'namesake@example.org'),
    person('m-both', 'Beth Both', 'both@example.org'),
    person('m-wild', 'Wilma Card', 'wilma_card@example.org'),
    // Two rows that differ by case only (the column's unique index is case-sensitive).
    person('m-case-1', 'Casey One', 'casey@example.org'),
    person('m-case-2', 'Casey Two', 'CASEY@example.org'),
    person('m-morgan-l', 'Morgan L.', 'morgan-l@example.org'),
    person('m-john', 'John Doe', 'john@example.org'),
    person('m-robert', 'Robert Smith', 'bob@example.org'),
    person('m-maria', 'Maria Garcia-Lopez', 'maria@example.org'),
    person('m-zhang', 'Zhang Wei', 'wei@example.org'),
    person('m-jose', 'José Núñez', 'jose@example.org'),
    person('m-morgan', 'Morgan Lee', 'morgan@example.org'),
    person('m-archie', 'Archie Bell', 'archie@example.org'),
    person('m-theo', 'Theo Smith', 'theo@example.org'),
    person('m-arthur', 'Arthur Dent', 'arthur@example.org'),
    person('m-team-email', 'Tess Mail', 'tess@example.org', { teamEmail: 'work@example.org' }),
  ],
  team: [
    org('t-pl', 'Protocol Labs', ' mailto:Events@PL.xyz '),
    org('t-shared-1', 'Shared One', 'shared@example.org'),
    org('t-shared-2', 'Shared Two', 'shared@example.org'),
    org('t-live', 'Twice Live', 'twice@example.org'),
    org('t-dead', 'Twice Dead', 'twice@example.org', { status: 'INACTIVE' }),
    org('t-l0', 'Stealth Co', 'stealth@example.org', { accessLevel: 'L0' }),
    org('t-both', 'Both Labs', 'both@example.org'),
    org('t-text', 'Text Guild', 'write to text@example.org'),
    org('t-jobs', 'Jobs Guild', null, { jobReferEmail: 'jobs@example.org', jobReferCcEmails: ['cc@example.org'] }),
    org('t-curator', 'Curator', null),
    org('t-morgan', 'Morgan Labs', null),
    org('t-arc', 'Arc', null),
    org('t-lee', 'Lee', null),
    org('t-doe', 'Doe Labs', 'hello@doe.org'),
    org('t-filecoin', 'Filecoin Foundation', 'hello@filecoin.org'),
  ],
});

const VALID = {
  name: 'Lisbon Builders Night',
  startDate: '2027-07-24T18:00:00+01:00',
  endDate: '2027-07-24T21:00:00+01:00',
  timezone: 'Europe/Lisbon',
  format: 'IN_PERSON',
  tags: ['Networking Event'],
  hostName: 'Someone Else',
  address: { address: 'Avenida da Liberdade 10', city: 'Lisbon', country: 'Portugal' },
};

type Match = { kind: string; uid: string } | null;
const short = (match: Match) => (match ? `${match.kind}:${match.uid}` : null);

describe('host email matches (LAB-3755)', () => {
  let app: INestApplication;
  let db: InMemoryPrisma;
  let curation: PLEventCurationService;
  let hasPermission: jest.Mock;
  const flag = process.env.EVENTS_LOCAL_SUBMIT_ENABLED;

  // One listening server for the whole test: supertest opens a port per request on a server that does not listen.
  let url: string;
  const http = () => request(url);
  const stored = (uid: string) => db.all('pLEvent').find((row) => row.uid === uid)!;
  const member = (uid: string) => db.all('member').find((row) => row.uid === uid)!;

  const submit = async (as: string, body: Record<string, unknown> = {}): Promise<string> => {
    const res = await http()
      .post('/v1/irl/events')
      .set({ 'x-test-email': as })
      .send({ ...VALID, ...body });
    expect([res.status, res.body.message]).toEqual([201, undefined]);
    return res.body.uid;
  };
  const patch = async (as: string, uid: string, body: Record<string, unknown>) => {
    const res = await http().patch(`/v1/irl/events/${uid}`).set({ 'x-test-email': as }).send(body);
    expect([res.status, res.body.message]).toEqual([200, undefined]);
    return res.body;
  };
  const read = async (uid: string, as: string = ADMIN) => {
    const res = await http().get(`/v1/irl/events/${uid}`).set({ 'x-test-email': as });
    expect(res.status).toBe(200);
    return res.body;
  };
  const hostOf = async (uid: string, as?: string) => short((await read(uid, as)).details.host.match);
  const coHostsOf = async (uid: string, as?: string) =>
    (await read(uid, as)).details.coHosts.map((row: { match: Match }) => short(row.match));
  const links = (uid: string) =>
    db
      .all('pLEventAssociation')
      .filter((row) => row.eventUid === uid)
      .map((row) => `${row.role}:${row.memberUid ?? row.teamUid}`)
      .sort();
  const going = (uid: string) =>
    db
      .all('pLEventGuest')
      .filter((row) => row.eventUid === uid)
      .map((row) => `${row.memberUid}:${row.isHost ? 'host' : '-'}`)
      .sort();
  /** The host match of a new event, submitted by `as`. */
  const hostFor = async (as: string, hostName: string, hostEmail: string) =>
    hostOf(await submit(as, { hostName, hostEmail }));

  beforeEach(async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
    db = new InMemoryPrisma(tables());
    const prisma = db.client();
    const logger = { info: jest.fn(), error: jest.fn() };
    const guestService = {
      filterEventsByAttendanceAndAdminStatus: jest.fn(async (_uids: unknown, events: unknown[]) => events),
    };
    const unused = {} as any;
    const eventsService = new PLEventsService(
      prisma as any,
      logger as any,
      guestService as any,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused
    );
    hasPermission = jest.fn(async (uid: string, code: string) => ({
      allowed: (PERMISSIONS[uid] ?? []).includes(code),
    }));
    const writeService = new PLEventWriteService(
      prisma as any,
      logger as any,
      { reset: jest.fn() } as any,
      { refreshCandidatesForEvents: jest.fn(async () => undefined) } as any,
      { hasPermission } as any
    );
    curation = new PLEventCurationService(prisma as any, writeService);

    @Module({
      controllers: [PLEventSubmissionsController, PLEventsController],
      providers: [
        {
          provide: MembersService,
          useValue: {
            findMemberByEmail: jest.fn(
              async (email: string) => db.all('member').find((row) => row.email === email) ?? null
            ),
          },
        },
        { provide: PLEventsService, useValue: eventsService },
        { provide: PLEventWriteService, useValue: writeService },
        { provide: PLEventLocationsService, useValue: {} },
        { provide: PLEventGuestsService, useValue: guestService },
        { provide: PLEventSyncService, useValue: {} },
        { provide: TeamsService, useValue: {} },
        {
          provide: ProfileActivityService,
          useValue: { memberEdited: jest.fn(), teamEdited: jest.fn(), seen: jest.fn() },
        },
      ],
    })
    class HostEmailTestModule {}
    app = await NestFactory.create(HostEmailTestModule, { logger: false });
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  });

  afterEach(async () => {
    await app?.close();
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = flag;
  });

  describe('the ticket scenarios', () => {
    it('a host whose name differs from the profile name links by email, as HOST and going', async () => {
      const uid = await submit(ADMIN, { hostName: 'Janie Doe', hostEmail: ' jane@example.ORG ' });
      expect(await hostOf(uid)).toBe('member:m-jane');
      expect(links(uid)).toEqual(['HOST:m-jane']);
      expect(going(uid)).toEqual(['m-jane:host']);
    });

    it('a co-host links by email as CO_HOST; each row uses its own email', async () => {
      const uid = await submit(ADMIN, {
        coHosts: [
          { name: 'Janie Doe', email: 'jane@example.org' },
          { name: 'Protocol Labs Events', email: 'events@pl.xyz' },
          { name: 'Alex Kim', email: 'alex2@example.org' },
          { name: 'Janie Doe', email: 'nobody@example.org' },
        ],
      });
      expect(await coHostsOf(uid)).toEqual(['member:m-jane', 'team:t-pl', 'member:m-alex-2', null]);
      expect(links(uid)).toEqual(['CO_HOST:m-alex-2', 'CO_HOST:m-jane']);
      expect(going(uid)).toEqual(['m-alex-2:host', 'm-jane:host']);
    });

    it('a team links by its exact contact email, and marks nobody going', async () => {
      const uid = await submit(PLAIN, { hostName: 'Protocol Labs Events', hostEmail: 'EVENTS@pl.xyz' });
      expect(await hostOf(uid)).toBe('team:t-pl');
      await patch(ADMIN, uid, { status: 'APPROVED' });
      expect(links(uid)).toEqual([]);
      expect(going(uid)).toEqual([]);
    });

    it('an email nobody has, with a name nobody has, stays unlinked', async () => {
      expect(await hostFor(ADMIN, 'Janie Nobody', 'nobody@example.org')).toBeNull();
    });

    it('the list gives the same match as the event read', async () => {
      const uid = await submit(ADMIN, { hostName: 'Janie Doe', hostEmail: 'jane@example.org' });
      const res = await http().get('/v1/irl/events');
      expect(res.body.items.find((item: { uid: string }) => item.uid === uid).host.match).toMatchObject({
        kind: 'member',
        uid: 'm-jane',
      });
    });
  });

  describe('an email never breaks a correct name match', () => {
    it("an organisation with a contact person's email stays the organisation, and the person is not going", async () => {
      const uid = await submit(ADMIN, { hostName: 'Protocol Labs', hostEmail: 'jane@example.org' });
      expect(await hostOf(uid)).toBe('team:t-pl');
      expect(links(uid)).toEqual([]);
      expect(going(uid)).toEqual([]);
    });

    it('a person with a team mailbox stays the person, going', async () => {
      const uid = await submit(ADMIN, { hostName: 'Jane Doe', hostEmail: 'events@pl.xyz' });
      expect(await hostOf(uid)).toBe('member:m-jane');
      expect(going(uid)).toEqual(['m-jane:host']);
    });

    it("a person with the submitter's own email stays the person", async () => {
      const uid = await submit(ADMIN, { hostName: 'Jane Doe', hostEmail: ADMIN });
      expect(await hostOf(uid)).toBe('member:m-jane');
      expect(going(uid)).toEqual(['m-jane:host']);
    });

    it('two members of one name: the email picks the right one', async () => {
      const uid = await submit(ADMIN, { hostName: 'Alex Kim', hostEmail: 'alex2@example.org' });
      expect(await hostOf(uid)).toBe('member:m-alex-2');
      expect(going(uid)).toEqual(['m-alex-2:host']);
    });

    it.each(['rejected@example.org', 'deleted@example.org'])(
      'the email of a hidden member (%s) is not stored, and the name rule applies',
      async (hostEmail) => {
        const uid = await submit(ADMIN, { hostName: 'Hidden Person', hostEmail });
        expect(await hostOf(uid)).toBe('member:m-namesake');
        expect(JSON.stringify(stored(uid).privateDetails)).not.toMatch(/m-rejected|m-deleted/);
      }
    );

    it('a nickname links with the same last name, and not without it', async () => {
      expect(await hostFor(ADMIN, 'Zac Stone', 'zac@example.org')).toBe('member:m-zachary');
      expect(await hostFor(ADMIN, 'Zac', 'zac@example.org')).toBeNull();
      expect(await hostFor(ADMIN, 'Za', 'zac@example.org')).toBeNull();
      expect(await hostFor(ADMIN, 'Vova', 'vova@example.org')).toBeNull();
    });
  });

  it.each([
    ['The Graph', 'theo@example.org'],
    ['Art Basel', 'arthur@example.org'],
    ['Ethereum Foundation', 'hello@filecoin.org'],
  ])('"%s" with the email %s links nobody: a filler word or the start of a word is not enough', async (name, email) => {
    const uid = await submit(ADMIN, { hostName: name, hostEmail: email });
    expect([await hostOf(uid), links(uid), going(uid)]).toEqual([null, [], []]);
  });

  describe('a name that is exactly one member or team comes before the email', () => {
    const save = (hostName: string, email: string, as = ADMIN) =>
      submit(as, { hostName, hostEmail: email, coHosts: [{ name: hostName, email }] });

    it.each([
      ['Morgan Labs', 'morgan@example.org', 'team:t-morgan', [], []],
      ['Lee', 'morgan@example.org', 'team:t-lee', [], []],
      ['Arc', 'archie@example.org', 'team:t-arc', [], []],
      ['Jane Doe', 'john@example.org', 'member:m-jane', ['CO_HOST:m-jane', 'HOST:m-jane'], ['m-jane:host']],
      ['Jane Doe', 'hello@doe.org', 'member:m-jane', ['CO_HOST:m-jane', 'HOST:m-jane'], ['m-jane:host']],
    ])('"%s" with the email %s is %s', async (name, email, expected, expectedLinks, expectedGoing) => {
      const uid = await save(name, email);
      expect([await hostOf(uid), await coHostsOf(uid)]).toEqual([expected, [expected]]);
      expect(links(uid)).toEqual(expectedLinks);
      expect(going(uid)).toEqual(expectedGoing);
      const list = (await http().get('/v1/irl/events')).body.items.find((row: { uid: string }) => row.uid === uid);
      expect([short(list.host.match), short(list.coHosts[0].match)]).toEqual([expected, expected]);
    });

    /** Reads, links and going rows of a host and co-host row all say `memberUid`, now and after an unrelated edit. */
    const expectStays = async (uid: string, memberUid: string) => {
      for (const edit of [false, true]) {
        if (edit) await patch(ADMIN, uid, { name: 'New name' });
        expect([await hostOf(uid), await coHostsOf(uid)]).toEqual([`member:${memberUid}`, [`member:${memberUid}`]]);
        expect([links(uid), going(uid)]).toEqual([
          [`CO_HOST:${memberUid}`, `HOST:${memberUid}`],
          [`${memberUid}:host`],
        ]);
      }
    };

    it('two members of one name: the email picks, and the pick stays when that member is renamed', async () => {
      const uid = await save('Alex Kim', 'alex2@example.org');
      await expectStays(uid, 'm-alex-2');
      member('m-alex-2').name = 'Alexandra Kim';
      await expectStays(uid, 'm-alex-2');
    });

    it('a member who gets the typed name after the save does not replace the one the email found', async () => {
      member('m-jane').deletedAt = new Date('2026-01-01');
      const uid = await save('Jane Doe', 'john@example.org');
      await expectStays(uid, 'm-john');
      member('m-jane').deletedAt = null;
      await expectStays(uid, 'm-john');
    });

    it('the name wins at the save: the email of another member is not stored', async () => {
      const uid = await save('Jane Doe', 'john@example.org');
      expect(JSON.stringify(stored(uid).privateDetails)).not.toContain('m-john');
      await expectStays(uid, 'm-jane');
    });

    it('each row is settled on its own: a name that wins leaves the email match of another row', async () => {
      const uid = await submit(ADMIN, {
        hostName: 'Jane Doe',
        hostEmail: 'john@example.org',
        coHosts: [{ name: 'Bob Smith', email: 'bob@example.org' }],
      });
      expect([await hostOf(uid), await coHostsOf(uid)]).toEqual(['member:m-jane', ['member:m-robert']]);
      expect(links(uid)).toEqual(['CO_HOST:m-robert', 'HOST:m-jane']);
    });

    it('a name and an email of the same member are stored, so a later namesake does not unlink them', async () => {
      const uid = await save('Jane Doe', 'jane@example.org');
      db.all('member').push(person('m-jane-2', 'Jane Doe', 'jane2@example.org') as any);
      await expectStays(uid, 'm-jane');
    });

    it('a member and a team of one name: the email picks', async () => {
      db.all('team').push(org('t-theo', 'Theo Smith', null) as any);
      const uid = await save('Theo Smith', 'theo@example.org');
      expect([await hostOf(uid), await coHostsOf(uid)]).toEqual(['member:m-theo', ['member:m-theo']]);
    });

    it('an edit that turns the email match into another member by name moves the link and the going row', async () => {
      const uid = await save('J. Doe', 'john@example.org');
      expect([links(uid), going(uid)]).toEqual([['CO_HOST:m-john', 'HOST:m-john'], ['m-john:host']]);
      const rows = { name: 'Jane Doe', email: 'john@example.org' };
      await patch(ADMIN, uid, { hostName: rows.name, hostEmail: rows.email, coHosts: [rows] });
      expect([links(uid), going(uid)]).toEqual([['CO_HOST:m-jane', 'HOST:m-jane'], ['m-jane:host']]);
    });

    it('a team that is visible only after the save does not replace the member the email found', async () => {
      const team = db.all('team').find((row) => row.uid === 't-lee')!;
      team.accessLevel = 'L0';
      const uid = await save('Lee', 'morgan@example.org');
      team.accessLevel = 'L1';
      await expectStays(uid, 'm-morgan');
      // Typed again with another email, the row is looked up again and the team wins.
      await patch(ADMIN, uid, { hostEmail: 'nobody@example.org' });
      expect([await hostOf(uid), links(uid)]).toEqual(['team:t-lee', ['CO_HOST:m-morgan']]);
    });

    it('an edit that turns the member match into the team removes the link and the going row', async () => {
      const uid = await save('M. Lee', 'morgan@example.org');
      expect(links(uid)).toEqual(['CO_HOST:m-morgan', 'HOST:m-morgan']);
      expect(going(uid)).toEqual(['m-morgan:host']);
      const rows = { name: 'Lee', email: 'morgan@example.org' };
      await patch(ADMIN, uid, { hostName: rows.name, hostEmail: rows.email, coHosts: [rows] });
      expect([await hostOf(uid), await coHostsOf(uid)]).toEqual(['team:t-lee', ['team:t-lee']]);
      expect([links(uid), going(uid)]).toEqual([[], []]);
    });
  });

  describe("a member's email links only a name that fits the profile name", () => {
    it.each([
      ['Morgan Labs', 'morgan@example.org', null],
      ['Morgan Labs', 'morgan-l@example.org', null],
      ['Morgan', 'morgan-l@example.org', 'm-morgan-l'],
      ['Lee Foundation', 'morgan@example.org', null],
      ['Morgan Lee Foundation', 'morgan@example.org', null],
      ['Jane Doe Studio', 'jane@example.org', null],
      ['Jane Smith', 'jane@example.org', null],
      ['J.', 'jane@example.org', null],
      ['J. D.', 'jane@example.org', null],
      ['Bob Smith', 'bob@example.org', 'm-robert'],
      ['Jane', 'jane@example.org', 'm-jane'],
      ['Jane D.', 'jane@example.org', 'm-jane'],
      ['Doe', 'jane@example.org', 'm-jane'],
      ['Dr Jane Doe', 'jane@example.org', 'm-jane'],
      ['Jane Doe Jr', 'jane@example.org', 'm-jane'],
      ['Maria Garcia', 'maria@example.org', 'm-maria'],
      ['Wei Zhang', 'wei@example.org', 'm-zhang'],
      ['Jose Nunez', 'jose@example.org', 'm-jose'],
    ])('"%s" with the email %s: %s', async (name, email, memberUid) => {
      // No team of this name: only the email can match.
      db.all('team').find((row) => row.uid === 't-morgan')!.accessLevel = 'L0';
      const asHost = await submit(ADMIN, { hostName: name, hostEmail: email });
      const asCoHost = await submit(ADMIN, { coHosts: [{ name, email }] });
      const match = memberUid && `member:${memberUid}`;
      expect([await hostOf(asHost), await coHostsOf(asCoHost)]).toEqual([match, [match]]);
      expect([links(asHost), links(asCoHost)]).toEqual(
        memberUid ? [[`HOST:${memberUid}`], [`CO_HOST:${memberUid}`]] : [[], []]
      );
      const guests = memberUid ? [`${memberUid}:host`] : [];
      expect([going(asHost), going(asCoHost)]).toEqual([guests, guests]);
    });
  });

  describe('which emails count', () => {
    it('an address of two visible teams links nobody; a deleted team does not count', async () => {
      expect(await hostFor(ADMIN, 'Shared One Events', 'shared@example.org')).toBeNull();
      expect(await hostFor(ADMIN, 'Shared One', 'shared@example.org')).toBe('team:t-shared-1');
      expect(await hostFor(ADMIN, 'Twice Events', 'twice@example.org')).toBe('team:t-live');
    });

    it('an address of a member and a team, or of two members, links nobody by email', async () => {
      expect(await hostFor(ADMIN, 'Beth', 'both@example.org')).toBeNull();
      expect(await hostFor(ADMIN, 'Both Labs Events', 'both@example.org')).toBeNull();
      expect(await hostFor(ADMIN, 'Casey', 'casey@example.org')).toBeNull();
    });

    it('never the domain, an address inside other text, a job email, Member.teamEmail or an L0 team', async () => {
      expect(await hostFor(ADMIN, 'Protocol Labs Events', 'someone@pl.xyz')).toBeNull();
      expect(await hostFor(ADMIN, 'Text Events', 'text@example.org')).toBeNull();
      expect(await hostFor(ADMIN, 'Jobs Events', 'jobs@example.org')).toBeNull();
      expect(await hostFor(ADMIN, 'Jobs Events', 'cc@example.org')).toBeNull();
      expect(await hostFor(ADMIN, 'Tess', 'work@example.org')).toBeNull();
      expect(await hostFor(ADMIN, 'Stealth Events', 'stealth@example.org')).toBeNull();
    });

    it('"_" in an address is a plain character', async () => {
      expect(await hostFor(ADMIN, 'Wilma', 'wilma_card@example.org')).toBe('member:m-wild');
      expect(await hostFor(ADMIN, 'Wilma', 'wilma.card@example.org')).toBeNull();
      expect(await hostFor(ADMIN, 'Alex', 'alex_@example.org')).toBeNull();
    });

    it('a saved link comes before the email', async () => {
      const uid = await submit(ADMIN, {
        hostName: 'Alex Kim',
        hostEmail: 'alex2@example.org',
        hostLink: { kind: 'member', uid: 'm-alex-1' },
      });
      expect(await hostOf(uid)).toBe('member:m-alex-1');
      expect(going(uid)).toEqual(['m-alex-1:host']);
    });
  });

  describe('who may link a member by email', () => {
    it('member.contacts.read links only members who show their email', async () => {
      expect(await hostFor(READER, 'Janie Doe', 'jane@example.org')).toBe('member:m-jane');
      expect(await hostFor(READER, 'Quinn', 'quinn@example.org')).toBeNull();
      expect(await hostFor(READER, 'Uma', 'uma@example.org')).toBeNull();
    });

    it('a directory admin links any visible member', async () => {
      expect(await hostFor(ADMIN, 'Quinn', 'quinn@example.org')).toBe('member:m-quiet');
      expect(await hostFor(ADMIN, 'Uma', 'uma@example.org')).toBe('member:m-unset');
    });

    it('anyone links their own account email, also when they do not show it', async () => {
      const uid = await submit(PUBLISHER, { hostName: 'Paul P.', hostEmail: PUBLISHER });
      expect(await hostOf(uid)).toBe('member:m-publisher');
      expect(going(uid)).toEqual(['m-publisher:host']);
      member('m-reader').preferences = { showEmail: false };
      expect(await hostFor(READER, 'Rita R.', READER)).toBe('member:m-reader');
    });

    it('forum.write alone does not: the event is published, and nobody is linked or going', async () => {
      const uid = await submit(PUBLISHER, {
        hostName: 'Janie Doe',
        hostEmail: 'jane@example.org',
        coHosts: [{ name: 'Zac Stone', email: 'zac@example.org' }],
      });
      expect(stored(uid).status).toBe('APPROVED');
      expect(await hostOf(uid)).toBeNull();
      expect(await coHostsOf(uid)).toEqual([null]);
      expect(links(uid)).toEqual([]);
      expect(going(uid)).toEqual([]);
    });

    it('a failed permission check links nobody and does not fail the save', async () => {
      hasPermission.mockImplementation(async (_uid: string, code: string) => {
        if (code === 'member.contacts.read') throw new Error('no access record');
        return { allowed: false };
      });
      expect(await hostFor(READER, 'Janie Doe', 'jane@example.org')).toBeNull();
    });
  });

  describe('a caller without the right cannot tell a known address from an unknown one', () => {
    /** Every answer the caller can get for one address, with the address and the generated values taken out. */
    const probe = async (as: string, hostName: string, email: string, draft: boolean) => {
      const headers = { 'x-test-email': as };
      const body = { ...VALID, hostName, hostEmail: email, coHosts: [{ name: hostName, email }], draft };
      const created = await http().post('/v1/irl/events').set(headers).send(body);
      const uid = created.body.uid;
      const answers = [
        [created.status, created.body],
        (await http().get(`/v1/irl/events/${uid}`).set(headers)).body,
        (await http().get('/v1/irl/events/mine').set(headers)).body,
        (await http().patch(`/v1/irl/events/${uid}`).set(headers).send({ hostName: 'Other' })).body,
        (await http().patch(`/v1/irl/events/${uid}`).set(headers).send({ hostName, hostEmail: email })).body,
        (await http().get(`/v1/irl/events/${uid}`).set(headers)).body,
      ];
      const slug = stored(uid).slugURL;
      const locationUid = stored(uid).locationUid;
      await http().patch(`/v1/irl/events/${uid}`).set(headers).send({ name: 'Done' });
      db.all('pLEvent').splice(0);
      return JSON.stringify(answers)
        .split(uid)
        .join('<uid>')
        .split(slug)
        .join('<slug>')
        .split(locationUid)
        .join('<location>')
        .split(email)
        .join('<email>')
        .replace(/"(updatedAt|createdAt)":"[^"]*"/g, '"$1":"<time>"');
    };

    it.each([
      // [who, host name, known address, draft]
      [PLAIN, 'Janie Doe', 'jane@example.org', true],
      [PLAIN, 'Janie Doe', 'jane@example.org', false],
      [PUBLISHER, 'Janie Doe', 'jane@example.org', true],
      [PUBLISHER, 'Janie Doe', 'jane@example.org', false],
      // Has the right, but this member does not show their email.
      [READER, 'Quinn', 'quinn@example.org', true],
      // Hidden members.
      [READER, 'Hidden', 'rejected@example.org', true],
      [READER, 'Hidden', 'deleted@example.org', true],
    ])('%s, host "%s", %s, draft %s', async (as, hostName, known, draft) => {
      const forKnown = await probe(as, hostName, known, draft);
      const forUnknown = await probe(as, hostName, 'nobody@example.org', draft);
      expect(forKnown).toContain('"match":null');
      expect(forKnown).toBe(forUnknown);
    });

    it('a draft does give the answer to a caller with the right (the probe above can tell)', async () => {
      const known = await probe(READER, 'Janie Doe', 'jane@example.org', true);
      expect(known).toContain('m-jane');
      expect(known).not.toBe(await probe(READER, 'Janie Doe', 'nobody@example.org', true));
    });

    it("a team's address links the team as if no member had it", async () => {
      // An admin gets nobody here, because a member has this address too. That would tell a plain member so.
      expect(await hostFor(PLAIN, 'Both Labs Events', 'both@example.org')).toBe('team:t-both');
      member('m-both').preferences = { showEmail: false };
      expect(await hostFor(READER, 'Both Labs Events', 'both@example.org')).toBe('team:t-both');
    });

    it('no public read holds the typed email or the stored match', async () => {
      const uid = await submit(ADMIN, {
        hostName: 'Janie Doe',
        hostEmail: 'jane@example.org',
        coHosts: [{ name: 'Zac Stone', email: 'zac@example.org' }],
      });
      expect(JSON.stringify(stored(uid).privateDetails)).toContain('m-jane');
      for (const path of [`/v1/irl/events/${uid}`, '/v1/irl/events']) {
        const signedOut = JSON.stringify((await http().get(path)).body);
        expect(signedOut).toContain('m-jane');
        expect(signedOut).not.toContain('@');
        expect(signedOut).not.toContain('emailMatch');
      }
      expect(JSON.stringify(await read(uid))).not.toContain('emailMatch');
    });
  });

  describe("an edit of someone else's event needs the rights of both", () => {
    /** An event of `as` with a host and a co-host nobody has, then renamed by an admin to a near name with `email`. */
    const renamed = async (as: string, email: string, name = 'Jane D.') => {
      const uid = await submit(as, { hostName: 'Jane Do', hostEmail: email, coHosts: [{ name: 'Jane Do', email }] });
      await patch(ADMIN, uid, { hostName: name, hostEmail: email, coHosts: [{ name, email }] });
      return uid;
    };

    /**
     * Every way someone other than the submitter can change a member's event. All of them reach `updateEvent`, or
     * `decide`, which looks no email up. MCP and the back office have no event edit.
     */
    type Rows = { hostName: string; hostEmail: string; coHosts: Array<{ name: string; email: string }> };
    const PATHS: Array<[string, (uid: string, rows: Rows) => Promise<unknown>]> = [
      ['an admin PATCH', (uid, rows) => patch(ADMIN, uid, rows)],
      ['an admin PATCH that approves', (uid, rows) => patch(ADMIN, uid, { ...rows, status: 'APPROVED' })],
      ['a partner patch', (uid, rows) => curation.patch('t-curator', uid, rows)],
      [
        'a partner patch, then a decision',
        async (uid, rows) => {
          await curation.patch('t-curator', uid, rows);
          await curation.decide(uid, 'APPROVED', null);
        },
      ],
      [
        'a decision, then an admin PATCH',
        async (uid, rows) => {
          await curation.decide(uid, 'APPROVED', null);
          await patch(ADMIN, uid, rows);
        },
      ],
    ];

    it.each(PATHS)('%s tells a submitter without the right nothing, and links nobody', async (_path, edit) => {
      const seen = async (email: string) => {
        const uid = await submit(PLAIN, {
          hostName: 'Jane Do',
          hostEmail: email,
          coHosts: [{ name: 'Jane Do', email }],
        });
        await edit(uid, { hostName: 'Jane D.', hostEmail: email, coHosts: [{ name: 'Jane D.', email }] });
        const mine = (await http().get('/v1/irl/events/mine').set({ 'x-test-email': PLAIN })).body;
        const answers = [await read(uid, PLAIN), mine];
        if (stored(uid).status !== 'APPROVED') await curation.decide(uid, 'APPROVED', null);
        answers.push(await read(uid, PLAIN));
        expect(JSON.stringify(mine)).toContain(uid);
        expect([links(uid), going(uid)]).toEqual([[], []]);
        const { slugURL, locationUid } = stored(uid);
        db.all('pLEvent').splice(0);
        let text = JSON.stringify(answers);
        for (const own of [uid, slugURL, locationUid, email]) text = text.split(own).join('<own>');
        return text.replace(/"(createdAt|updatedAt|reviewedAt|submittedAt)":"[^"]*"/g, '"$1":"<time>"');
      };
      const known = await seen('jane@example.org');
      expect(known).toContain('Jane D.');
      expect(known).not.toContain('m-jane');
      expect(known).toBe(await seen('nobody@example.org'));
    });

    it('a partner patch links no member by email even when the submitter could', async () => {
      const uid = await submit(READER, { hostName: 'Jane Do' });
      await curation.patch('t-curator', uid, { hostName: 'Janie Doe', hostEmail: 'jane@example.org' });
      expect([await hostOf(uid), links(uid)]).toEqual([null, []]);
    });

    it('a submitter who may look the address up gets the match of an admin edit', async () => {
      const uid = await renamed(READER, 'jane@example.org');
      expect(await hostOf(uid, READER)).toBe('member:m-jane');
      expect(await coHostsOf(uid, READER)).toEqual(['member:m-jane']);
      expect(links(uid)).toEqual(['CO_HOST:m-jane', 'HOST:m-jane']);
      // Not a member who hides their email.
      expect(await hostOf(await renamed(READER, 'quinn@example.org', 'Quinn Q.'))).toBeNull();
    });

    it("an admin edit links the submitter's own email, a team, and a link the admin picks", async () => {
      expect(await hostOf(await renamed(PLAIN, PLAIN, 'Pat P.'))).toBe('member:m-plain');
      expect(await hostOf(await renamed(PLAIN, 'events@pl.xyz', 'Protocol Labs Events'))).toBe('team:t-pl');
      // A member has this address too; the submitter may not know, so the team links.
      expect(await hostOf(await renamed(PLAIN, 'both@example.org', 'Both Events'))).toBe('team:t-both');
      const uid = await submit(PLAIN, { hostName: 'Jane Do' });
      // Two members have this name, so only the link can tell them apart.
      await patch(ADMIN, uid, { hostName: 'Alex Kim', hostLink: { kind: 'member', uid: 'm-alex-2' } });
      expect(await hostOf(uid, PLAIN)).toBe('member:m-alex-2');
    });

    it.each([
      ['the admin role', { memberRoles: [{ name: 'DIRECTORYADMIN' }] }, 'member:m-jane'],
      ['the admin permission', { uid: 'm-policy-admin' }, 'member:m-jane'],
      ['another role', { memberRoles: [{ name: 'DEMO_DAY_ADMIN' }] }, null],
    ])('an admin edit of an event submitted by a member with %s', async (_what, extra, expected) => {
      const row = person('m-submitter', 'Sam Submitter', 'sam@pl.xyz', { memberRoles: [], ...extra });
      db.all('member').push(row as any);
      const uid = await submit(ADMIN, { hostName: 'Jane Do' });
      stored(uid).submitterUid = row.uid;
      await patch(ADMIN, uid, { hostName: 'Janie Doe', hostEmail: 'jane@example.org' });
      expect(await hostOf(uid)).toBe(expected);
    });

    it.each([
      ['a partner key', null],
      ['a deleted member', 'm-deleted'],
      ['an unknown member', 'm-gone'],
    ])('an admin edit of an event submitted by %s links no member by email', async (_who, submitterUid) => {
      member('m-deleted').memberRoles = [{ name: 'DIRECTORYADMIN' }];
      const uid = await submit(ADMIN, { hostName: 'Jane Do' });
      stored(uid).submitterUid = submitterUid;
      await patch(ADMIN, uid, { hostName: 'Janie Doe', hostEmail: 'jane@example.org' });
      expect([await hostOf(uid), links(uid), going(uid)]).toEqual([null, [], []]);
      await patch(ADMIN, uid, { hostName: 'Protocol Labs Events', hostEmail: 'events@pl.xyz' });
      expect(await hostOf(uid)).toBe('team:t-pl');
    });
  });

  describe('edits', () => {
    const janie = (as = ADMIN) =>
      submit(as, {
        hostName: 'Janie Doe',
        hostEmail: 'jane@example.org',
        coHosts: [
          { name: 'Zac Stone', email: 'zac@example.org' },
          { name: 'Alex Kim', email: 'alex1@example.org' },
        ],
      });
    const ALL = ['CO_HOST:m-alex-1', 'CO_HOST:m-zachary', 'HOST:m-jane'];

    it('an unrelated edit, by someone with fewer rights too, keeps the match', async () => {
      const uid = await janie();
      stored(uid).submitterUid = 'm-plain';
      await patch(PLAIN, uid, { name: 'New name' });
      // The whole form sent back, names in other case, rows moved.
      await patch(PLAIN, uid, {
        hostName: ' janie DOE',
        hostEmail: 'JANE@example.org',
        hostLink: null,
        coHosts: [
          { name: 'alex kim', email: 'alex1@example.org', link: null },
          { name: 'Zac Stone', email: 'zac@example.org', link: null },
        ],
      });
      await curation.patch('t-curator', uid, { description: 'Corrected' });
      expect(await hostOf(uid)).toBe('member:m-jane');
      expect(await coHostsOf(uid)).toEqual(['member:m-alex-1', 'member:m-zachary']);
      expect(links(uid)).toEqual(ALL);
      expect(going(uid)).toEqual(['m-alex-1:host', 'm-jane:host', 'm-zachary:host']);
    });

    it('a new host name with no email drops the match, its HOST link and its going row', async () => {
      const uid = await janie();
      // The new name would pass the word check with Jane's old email.
      await patch(ADMIN, uid, { hostName: 'Janet Doe' });
      expect(await hostOf(uid)).toBeNull();
      expect(links(uid)).toEqual(['CO_HOST:m-alex-1', 'CO_HOST:m-zachary']);
      expect(going(uid)).toEqual(['m-alex-1:host', 'm-zachary:host']);
      // The old address is still on the event; a later save that sends it back does not bring the match back.
      await patch(ADMIN, uid, { hostName: 'Janet Doe', hostEmail: 'jane@example.org' });
      expect(await hostOf(uid)).toBeNull();
    });

    it('the old email is not used for the new host name even when a co-host has that name and email', async () => {
      const uid = await janie();
      await patch(ADMIN, uid, {
        hostName: 'Janet Doe',
        coHosts: [{ name: 'Janet Doe', email: 'jane@example.org' }],
      });
      expect(await hostOf(uid)).toBeNull();
      expect(await coHostsOf(uid)).toEqual(['member:m-jane']);
    });

    it('a new name that is a member matches by name, and the old host is no longer going', async () => {
      const uid = await submit(ADMIN, { hostName: 'Janie Doe', hostEmail: 'jane@example.org' });
      await patch(ADMIN, uid, { hostName: 'Zachary Stone' });
      expect(await hostOf(uid)).toBe('member:m-zachary');
      expect(links(uid)).toEqual(['HOST:m-zachary']);
      expect(going(uid)).toEqual(['m-zachary:host']);
    });

    it('a new email alone, and a new name with an email, are matched again', async () => {
      const uid = await submit(ADMIN, { hostName: 'Alex Kim', hostEmail: 'alex1@example.org' });
      await patch(ADMIN, uid, { hostEmail: 'alex2@example.org' });
      expect(await hostOf(uid)).toBe('member:m-alex-2');
      await patch(ADMIN, uid, { hostName: 'Janie Doe', hostEmail: 'jane@example.org' });
      expect(await hostOf(uid)).toBe('member:m-jane');
      await patch(ADMIN, uid, { hostEmail: null });
      expect(await hostOf(uid)).toBeNull();
      expect(going(uid)).toEqual([]);
    });

    it('a new name sent with the same email is matched again, for a host and a co-host', async () => {
      const uid = await janie();
      await patch(ADMIN, uid, {
        hostName: 'Jane D.',
        hostEmail: 'jane@example.org',
        coHosts: [{ name: 'Zachary S.', email: 'zac@example.org' }],
      });
      expect(await hostOf(uid)).toBe('member:m-jane');
      expect(await coHostsOf(uid)).toEqual(['member:m-zachary']);
      expect(links(uid)).toEqual(['CO_HOST:m-zachary', 'HOST:m-jane']);
    });

    it("a changed row is matched with the editor's rights, not the ones it was saved with", async () => {
      const uid = await janie();
      stored(uid).submitterUid = 'm-publisher';
      await patch(PUBLISHER, uid, { hostName: 'Jane D.', hostEmail: 'jane@example.org' });
      expect(await hostOf(uid)).toBeNull();
      expect(going(uid)).not.toContain('m-jane:host');
      // The old name back: nothing is remembered.
      await patch(PUBLISHER, uid, { hostName: 'Janie Doe', hostEmail: 'jane@example.org' });
      expect(await hostOf(uid)).toBeNull();
    });

    it('a co-host whose name or email changes is matched again; a removed one is no longer going', async () => {
      const uid = await janie();
      await patch(ADMIN, uid, {
        coHosts: [
          { name: 'Zac Stone', email: 'nobody@example.org' },
          { name: 'Alex Kim', email: 'alex2@example.org' },
        ],
      });
      expect(await coHostsOf(uid)).toEqual([null, 'member:m-alex-2']);
      await patch(ADMIN, uid, { coHosts: [{ name: 'Alex Kim' }] });
      expect(await coHostsOf(uid)).toEqual([null]);
      expect(links(uid)).toEqual(['HOST:m-jane']);
      expect(going(uid)).toEqual(['m-jane:host']);
    });

    it('approval keeps the match and marks the member going', async () => {
      const uid = await submit(READER, { hostName: 'Janie Doe', hostEmail: 'jane@example.org' });
      expect(links(uid)).toEqual(['HOST:m-jane']);
      expect(going(uid)).toEqual([]);
      await curation.decide(uid, 'APPROVED', null);
      expect(await hostOf(uid)).toBe('member:m-jane');
      expect(going(uid)).toEqual(['m-jane:host']);
    });

    it('an event saved before this change is not matched by an edit that leaves the row as it was', async () => {
      const uid = await submit(ADMIN, { hostName: 'Janie Doe', hostEmail: 'nobody@example.org' });
      const old = stored(uid);
      old.privateDetails = { hostEmail: 'jane@example.org', hostLink: null, coHosts: [], address: {} };
      await patch(ADMIN, uid, { name: 'New name', hostName: 'Janie Doe', hostEmail: 'jane@example.org' });
      expect(await hostOf(uid)).toBeNull();
    });
  });

  describe('a matched record that is hidden later', () => {
    it('falls back to the name, on reads and on the next save', async () => {
      const uid = await submit(ADMIN, { hostName: 'Hidden Person', hostEmail: 'namesake@example.org' });
      member('m-rejected').memberApproval = { state: 'APPROVED' };
      expect(await hostOf(uid)).toBe('member:m-namesake');
      member('m-namesake').deletedAt = new Date('2026-12-01');
      expect(await hostOf(uid)).toBe('member:m-rejected');
      await patch(ADMIN, uid, { name: 'New name' });
      expect(links(uid)).toEqual(['HOST:m-rejected']);
      expect(going(uid)).toEqual(['m-rejected:host']);
    });

    it('is linked to nobody when no one has the name', async () => {
      const uid = await submit(ADMIN, { hostName: 'Protocol Labs Events', hostEmail: 'events@pl.xyz' });
      expect(await hostOf(uid)).toBe('team:t-pl');
      db.all('team').find((row) => row.uid === 't-pl')!.accessLevel = 'L0';
      expect(await hostOf(uid)).toBeNull();
    });
  });

  describe('partner keys', () => {
    const EVENT = {
      name: 'Partner Night',
      startDate: '2027-07-24T18:00:00Z',
      format: 'IN_PERSON',
      address: { city: 'Lisbon', country: 'Portugal' },
    };

    it('upsert, batch and patch link teams by email and members by name only', async () => {
      const team = await curation.upsert('t-curator', 'e-1', {
        ...EVENT,
        hostName: 'Protocol Labs Events',
        hostEmail: 'events@pl.xyz',
      });
      expect(await hostOf(team.uid)).toBe('team:t-pl');

      const body = {
        ...EVENT,
        hostName: 'Janie Doe',
        hostEmail: 'jane@example.org',
        coHosts: [
          { name: 'Zac Stone', email: 'zac@example.org' },
          { name: 'Zachary Stone', email: 'zac@example.org' },
        ],
      };
      const [batch] = (await curation.upsertBatch('t-curator', [
        { ...body, name: 'Batch Night', externalId: 'e-2' },
      ])) as Array<{ uid: string }>;
      await curation.patch('t-curator', team.uid, { hostName: 'Janie Doe', hostEmail: 'jane@example.org' });
      expect(await hostOf(team.uid)).toBeNull();
      expect(links(team.uid)).toEqual([]);
      expect(await hostOf(batch.uid)).toBeNull();
      expect(await coHostsOf(batch.uid)).toEqual([null, 'member:m-zachary']);
      expect(going(batch.uid)).toEqual(['m-zachary:host']);
    });

    it('the curation item is the same for a known and an unknown address, and never holds a match', async () => {
      const item = async (externalId: string, email: string) => {
        const body = { ...EVENT, hostName: 'Janie Doe', hostEmail: email, coHosts: [{ name: 'Janie Doe', email }] };
        const { uid } = await curation.upsert('t-curator', externalId, { ...body, name: `Night ${externalId}` });
        const { hostName, hostEmail, coHosts, associations } = await curation.item(uid, 't-curator');
        return JSON.stringify({ hostName, hostEmail, coHosts, associations }).split(email).join('<email>');
      };
      expect(await item('a', 'jane@example.org')).toBe(await item('b', 'nobody@example.org'));

      const matched = await submit(ADMIN, { hostName: 'Janie Doe', hostEmail: 'jane@example.org' });
      const seen = JSON.stringify(await curation.item(matched, 't-curator'));
      expect(seen).not.toContain('m-jane');
      expect(seen).not.toContain('emailMatch');
    });
  });

  describe('queries', () => {
    it('a save with no email, or with nothing changed, looks nobody up by email', async () => {
      const uid = await submit(READER, { hostName: 'Janie Doe', hostEmail: 'jane@example.org' });
      hasPermission.mockClear();
      await patch(READER, uid, { name: 'New name' });
      await submit(READER, { hostName: 'Jane Doe' });
      expect(hasPermission.mock.calls.map(([, code]) => code)).not.toContain('member.contacts.read');
    });

    it('a read of rows with email matches makes one members and one teams query for the matches', async () => {
      const uid = await submit(ADMIN, {
        hostName: 'Janie Doe',
        hostEmail: 'jane@example.org',
        coHosts: [
          { name: 'Protocol Labs Events', email: 'events@pl.xyz' },
          { name: 'Zac Stone', email: 'zac@example.org' },
        ],
      });
      const before = [db.findManyCalls('member'), db.findManyCalls('team')];
      await http().get(`/v1/irl/events/${uid}`);
      expect([db.findManyCalls('member') - before[0], db.findManyCalls('team') - before[1]]).toEqual([1, 1]);
    });
  });
});
