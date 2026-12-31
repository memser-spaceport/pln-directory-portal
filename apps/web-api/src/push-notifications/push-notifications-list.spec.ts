import { INestApplication, UnauthorizedException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PushNotificationCategory } from '@prisma/client';
import request from 'supertest';

// Mocked as modules: their import chains do not load in Jest (see push-notifications.service.spec.ts).
jest.mock('../websocket/websocket.service', () => ({ WebSocketService: class {} }));
jest.mock('../notifications/notification-service.client', () => ({ NotificationServiceClient: class {} }));
jest.mock('../pl-events/pl-event-guests.service', () => ({ PLEventGuestsService: class {} }));
jest.mock('../access-control-v2/services/access-control-v2.service', () => ({ AccessControlV2Service: class {} }));
jest.mock('../members/members.service', () => ({ MembersService: class {} }));
// The token names the member: "Bearer ada" is ada@example.com.
jest.mock('../guards/user-token-validation.guard', () => ({
  UserTokenValidation: class {
    canActivate(context) {
      const req = context.switchToHttp().getRequest();
      const name = req.headers.authorization?.replace('Bearer ', '');
      if (!name) throw new UnauthorizedException();
      req.userEmail = `${name}@example.com`;
      return true;
    }
  },
}));

import { MembersService } from '../members/members.service';
import { notificationMatcher } from './notification-search';
import { PushNotificationsController } from './push-notifications.controller';
import { PushNotificationsService } from './push-notifications.service';

type Row = Record<string, any>;
let id = 0;
/** Newer rows have a higher `day`. `read` is about ada, for a private and for a shared row. */
const row = (uid: string, day: number, read: boolean, fields: Row = {}): Row => ({
  id: (id += 1),
  uid,
  category: 'SYSTEM',
  title: `Title of ${uid}`,
  description: null,
  metadata: {},
  isPublic: false,
  recipientUid: null,
  accessLevels: [],
  requiredPermissions: [],
  isRead: !!fields.recipientUid && read,
  read,
  createdAt: new Date(Date.UTC(2026, 0, day)),
  ...fields,
});

const ROWS = () => [
  row('own-new', 9, false, { recipientUid: 'ada', title: 'Lunch in Lisbon' }),
  row('own-old', 1, true, { recipientUid: 'ada', description: '<p>Talk about <b>Filecoin</b>&nbsp;storage</p>' }),
  row('bobs', 8, true, { recipientUid: 'bob', title: 'Filecoin for Bob' }),
  row('public-new', 7, false, { isPublic: true, category: 'DEMO_DAY_LIKE' }),
  row('public-old', 3, true, { isPublic: true, title: '100% of a_b done' }),
  row('allowed', 6, false, { requiredPermissions: ['x.yes'], title: 'Filecoin deal' }),
  row('allowed-old', 4, true, { requiredPermissions: ['x.yes'], title: 'FILECOIN deal, the old one' }),
  row('refused', 5, true, { requiredPermissions: ['x.no'], title: 'Filecoin for others' }),
  row('news', 2, true, {
    isPublic: true,
    category: 'TEAM_NEWS',
    description: 'New updates from Zeta',
    metadata: { teamUids: ['t-zeta', 't-yota', 't-lava'] },
  }),
];

function setup(rows: Row[] = ROWS()) {
  const prisma = {
    member: { findFirst: async () => ({ createdAt: new Date(0) }) },
    pushNotification: {
      findMany: jest.fn(async ({ where, include }: any) =>
        rows
          .filter((item) => (where.recipientUid ? item.recipientUid === where.recipientUid : !item.recipientUid))
          .filter((item) => item.isPublic === where.isPublic)
          .filter((item) => !where.requiredPermissions || item.requiredPermissions.length > 0)
          .filter((item) => where.isRead === undefined || item.isRead === where.isRead)
          .filter((item) => !where.readStatuses || !item.read)
          .map((item) => ({ ...item, ...(include ? { readStatuses: item.read ? [{}] : [] } : {}) }))
      ),
    },
    follow: { findMany: async () => [{ entityUid: 't-lava' }] },
    team: {
      findMany: async () => [
        { uid: 't-zeta', name: 'Zeta' },
        { uid: 't-lava', name: 'Lava Network' },
      ],
    },
  };
  const access = { hasPermission: jest.fn(async (_uid: string, code: string) => ({ allowed: code === 'x.yes' })) };
  const service = new PushNotificationsService(prisma as any, {} as any, {} as any, {} as any, access as any);
  return { service, access };
}

describe('GET /v1/push-notifications: read ones and search (LAB-3838)', () => {
  let app: INestApplication;
  let access: ReturnType<typeof setup>['access'];

  const start = async (rows?: Row[]) => {
    const run = setup(rows);
    access = run.access;
    const members = { findMemberByEmail: async (email: string) => (email.startsWith('ada') ? { uid: 'ada' } : null) };
    const module = {
      module: class RootModule {},
      controllers: [PushNotificationsController],
      providers: [
        { provide: PushNotificationsService, useValue: run.service },
        { provide: MembersService, useValue: members },
      ],
    };
    app = await NestFactory.create(module, { logger: false, abortOnError: false });
    await app.listen(0);
  };
  beforeEach(() => start());
  afterEach(() => app.close());

  const get = async (query: string | Record<string, unknown> = {}, who = 'ada') => {
    const { status, body } = await request(app.getHttpServer())
      .get('/v1/push-notifications')
      .query(query)
      .set('authorization', `Bearer ${who}`);
    return { status, ...body, uids: body.notifications?.map((item: Row) => item.uid) };
  };

  const UNREAD = ['own-new', 'public-new', 'allowed'];
  const READ = ['allowed-old', 'public-old', 'news', 'own-old'];

  it('an old call gets the same list as before, unread first', async () => {
    expect(await get()).toMatchObject({
      status: 200,
      uids: [...UNREAD, ...READ],
      total: 7,
      unreadCount: 3,
      applied: { view: 'all', search: '' },
    });
    expect(await get({ unreadOnly: 'true' })).toMatchObject({ uids: UNREAD, total: 3, applied: { view: 'unread' } });
    expect((await get({ limit: 2, offset: 1 })).uids).toEqual(['public-new', 'allowed']);
  });

  it('readOnly gives the read ones, newest first, in pages, and does not change the unread count', async () => {
    expect(await get({ readOnly: 'true' })).toMatchObject({
      uids: READ,
      total: 4,
      unreadCount: 3,
      applied: { view: 'read', search: '' },
    });
    expect(await get({ readOnly: 'true', limit: 3, offset: 3 })).toMatchObject({ uids: ['own-old'], total: 4 });
  });

  it.each(['false', '1', 'TRUE', ''])('readOnly=%s is not set', async (readOnly) => {
    expect(await get({ readOnly })).toMatchObject({ total: 7, applied: { view: 'all' } });
  });

  it('search looks through all updates of the member, not through one page, and never through those of others', async () => {
    const found = await get({ search: ' filecoin ', limit: 1 });
    expect(found).toMatchObject({ uids: ['allowed'], total: 3, unreadCount: 3 });
    expect(found.applied).toEqual({ view: 'all', search: 'filecoin' });
    expect((await get({ search: 'filecoin', limit: 5, offset: 1 })).uids).toEqual(['allowed-old', 'own-old']);
  });

  it('search works together with a view', async () => {
    expect((await get({ search: 'filecoin', readOnly: 'true' })).uids).toEqual(['allowed-old', 'own-old']);
    expect((await get({ search: 'filecoin', unreadOnly: 'true' })).uids).toEqual(['allowed']);
  });

  it.each([
    ['text over a tag and a hard space', 'about filecoin storage', ['own-old']],
    ['two spaces', 'about  filecoin', ['own-old']],
    ['the name of a tag', '<b>', []],
    ['the category label', 'demo day', ['public-new']],
    ['a percent sign', '%', ['public-old']],
    ['an underscore', '_', ['public-old']],
    ['a percent sign in the middle', 'l%n', []],
    ['a backslash', '\\', []],
    ['signs of a pattern', '.*', []],
    ['the news as this member sees them', 'lava network', ['news']],
    ['a name that only the stored news have first', 'from zeta', []],
    ['nothing found', 'no such text', []],
  ])('search: %s', async (_what, search, uids) => {
    expect(await get({ search })).toMatchObject({ status: 200, uids, total: uids.length });
  });

  it('names the followed teams in the news with and without a search', async () => {
    for (const query of [{ readOnly: 'true' }, { search: 'lava' }]) {
      const news = (await get(query)).notifications.find((item: Row) => item.uid === 'news');
      expect(news.description).toBe('New updates from companies like Lava Network, Zeta + 1 more');
    }
  });

  it('an empty search is no search', async () => {
    expect(await get({ search: '   ' })).toMatchObject({ total: 7, applied: { view: 'all', search: '' } });
  });

  it.each([
    ['both views', 'readOnly=true&unreadOnly=true'],
    ['201 characters', `search=${'a'.repeat(201)}`],
    ['two searches', 'search=a&search=b'],
  ])('%s is a 400', async (_what, query) => {
    expect((await get(query)).status).toBe(400);
  });

  it('200 characters are accepted', async () => {
    expect((await get({ search: 'a'.repeat(200) })).status).toBe(200);
  });

  it('a session with no member gets an empty list with the same fields', async () => {
    const { status, uids, total, unreadCount, applied } = await get({ readOnly: 'true', search: 'x' }, 'nobody');
    expect([status, uids, total, unreadCount, applied]).toEqual([200, [], 0, 0, { view: 'read', search: 'x' }]);
  });

  it('asks for each permission once, however many updates need it', async () => {
    await app.close();
    await start(
      Array.from({ length: 300 }, (_, i) => row(`p${i}`, 1, i % 2 === 0, { requiredPermissions: ['x.yes'] }))
    );
    expect(await get({ search: 'title' })).toMatchObject({ total: 300, unreadCount: 150 });
    expect(access.hasPermission).toHaveBeenCalledTimes(1);
  });

  it('has a label for every category', () => {
    const shown = Object.keys(PushNotificationCategory).filter((category) =>
      notificationMatcher('system')({ title: '', description: null, category: category as PushNotificationCategory })
    );
    expect(shown).toEqual(['SYSTEM']);
  });
});
