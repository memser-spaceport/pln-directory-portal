import { INestApplication, UnauthorizedException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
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
import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import { PushNotificationsController } from './push-notifications.controller';
import { PushNotificationsService } from './push-notifications.service';

const row = (id: number, uid: string, fields: object = {}) => ({
  id,
  uid,
  isPublic: false,
  recipientUid: null,
  isRead: false,
  accessLevels: [],
  requiredPermissions: [],
  ...fields,
});

function setup() {
  const memory = new InMemoryPrisma({
    pushNotification: [
      row(1, 'own', { recipientUid: 'ada' }),
      row(2, 'own-read', { recipientUid: 'ada', isRead: true }),
      row(3, 'bobs', { recipientUid: 'bob' }),
      row(4, 'public', { isPublic: true }),
      row(5, 'public-read', { isPublic: true }),
      row(6, 'allowed', { requiredPermissions: ['x.no', 'x.yes'] }),
      row(7, 'refused', { requiredPermissions: ['x.no'] }),
      row(8, 'not-sent', { recipientUid: 'ada' }),
      row(9, 'old-level', { accessLevels: ['L5'] }),
      row(11, 'old-level-too', { accessLevels: ['L5'], requiredPermissions: ['x.yes'] }),
      row(10, 'allowed-too', { requiredPermissions: ['x.yes'] }),
    ],
    pushNotificationReadStatus: [
      { notificationId: 5, memberUid: 'ada' },
      { notificationId: 4, memberUid: 'bob' },
    ],
  });
  const prisma = memory.client() as any;
  const socket = { notifyUpdate: jest.fn(), notifyCount: jest.fn() };
  const access = { hasPermission: jest.fn(async (_uid: string, code: string) => ({ allowed: code === 'x.yes' })) };
  const service = new PushNotificationsService(prisma, socket as any, {} as any, {} as any, access as any);
  const stored = () => ({
    private: memory
      .all('pushNotification')
      .filter((item) => item.isRead)
      .map((item) => item.uid),
    statuses: memory.all('pushNotificationReadStatus').map((item) => `${item.memberUid}:${item.notificationId}`),
  });
  return { prisma, socket, access, service, stored };
}

const BEFORE = { private: ['own-read'], statuses: ['ada:5', 'bob:4'] };
const ALL = [
  'own',
  'own-read',
  'bobs',
  'public',
  'public-read',
  'allowed',
  'refused',
  'old-level',
  'old-level-too',
  'allowed-too',
  'nope',
];

describe('marking a list of notifications as read (LAB-3834)', () => {
  it('marks the ones of the member, in every shape, and leaves the others as they are', async () => {
    const { service, stored } = setup();
    const { uids } = await service.markManyAsRead(ALL, 'ada');
    expect([...uids].sort()).toEqual(['allowed', 'allowed-too', 'own', 'own-read', 'public', 'public-read']);
    expect(stored()).toEqual({
      private: ['own', 'own-read'],
      statuses: ['ada:5', 'bob:4', 'ada:4', 'ada:6', 'ada:10'],
    });
  });

  it('sends one socket message, with only the ones that were unread', async () => {
    const { service, socket } = setup();
    await service.markManyAsRead(ALL, 'ada');
    expect(socket.notifyUpdate).toHaveBeenCalledTimes(1);
    const [memberUid, payload] = socket.notifyUpdate.mock.calls[0];
    expect(memberUid).toBe('ada');
    expect({ ...payload, ids: [...payload.ids].sort() }).toEqual({
      ids: ['allowed', 'allowed-too', 'own', 'public'],
      status: 'read',
    });
    expect(socket.notifyCount).not.toHaveBeenCalled();
  });

  it('a second request gives the same answer, writes nothing and sends no message', async () => {
    const { service, socket, stored } = setup();
    const first = await service.markManyAsRead(ALL, 'ada');
    const after = stored();
    socket.notifyUpdate.mockClear();
    expect(await service.markManyAsRead(ALL, 'ada')).toEqual(first);
    expect(stored()).toEqual(after);
    expect(socket.notifyUpdate).not.toHaveBeenCalled();
  });

  it('a repeated id is in the answer once', async () => {
    const { service, stored } = setup();
    expect(await service.markManyAsRead(['public', 'public', 'own', 'own'], 'ada')).toEqual({
      uids: ['own', 'public'],
    });
    expect(stored().statuses).toEqual(['ada:5', 'bob:4', 'ada:4']);
  });

  it('a read that fails halfway stores nothing and sends no message', async () => {
    const { prisma, service, socket, stored } = setup();
    prisma.pushNotificationReadStatus.createMany = async () => Promise.reject(new Error('db down'));
    await expect(service.markManyAsRead(ALL, 'ada')).rejects.toThrow('db down');
    expect(stored()).toEqual(BEFORE);
    expect(socket.notifyUpdate).not.toHaveBeenCalled();
  });

  it('200 of them take one read, one write per kind and one question per permission', async () => {
    const { prisma, socket, access } = setup();
    const memory = new InMemoryPrisma({
      pushNotification: Array.from({ length: 200 }, (_, i) =>
        row(i + 1, `n${i}`, [{ recipientUid: 'ada' }, { isPublic: true }, { requiredPermissions: ['x.yes'] }][i % 3])
      ),
      pushNotificationReadStatus: [],
    });
    Object.assign(prisma, memory.client());
    const calls: string[] = [];
    for (const table of ['pushNotification', 'pushNotificationReadStatus']) {
      for (const [name, run] of Object.entries<any>(prisma[table])) {
        prisma[table][name] = (args) => {
          calls.push(`${table}.${name}`);
          return run(args);
        };
      }
    }
    const service = new PushNotificationsService(prisma, socket as any, {} as any, {} as any, access as any);
    const { uids } = await service.markManyAsRead(
      Array.from({ length: 200 }, (_, i) => `n${i}`),
      'ada'
    );
    expect(uids).toHaveLength(200);
    expect(calls).toEqual([
      'pushNotification.findMany',
      'pushNotification.updateMany',
      'pushNotificationReadStatus.createMany',
    ]);
    expect(access.hasPermission).toHaveBeenCalledTimes(1);
  });

  describe('POST /v1/push-notifications/read', () => {
    let app: INestApplication;
    let run: ReturnType<typeof setup>;

    beforeEach(async () => {
      run = setup();
      const members = {
        findMemberByEmail: async (email: string) => (email === 'ada@example.com' ? { uid: 'ada' } : null),
      };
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
    });

    afterEach(() => app.close());

    const post = (body: any, who: string | null = 'ada') => {
      const call = request(app.getHttpServer()).post('/v1/push-notifications/read');
      return (who ? call.set('authorization', `Bearer ${who}`) : call).send(body);
    };

    it('answers 200 with the ids of the member', async () => {
      const response = await post({ uids: ['own', 'bobs', 'nope'] });
      expect([response.status, response.body]).toEqual([200, { uids: ['own'] }]);
      expect(run.stored().private).toEqual(['own', 'own-read']);
    });

    it.each([
      ['no body', undefined],
      ['no list', {}],
      ['an empty list', { uids: [] }],
      ['201 ids', { uids: Array.from({ length: 201 }, () => 'own') }],
      ['an empty id', { uids: ['own', ''] }],
      ['a number', { uids: ['own', 1] }],
      ['one string', { uids: 'own' }],
      ['another field', { uids: ['own'], memberUid: 'bob' }],
    ])('%s is a 400 and stores nothing', async (_what, body) => {
      expect((await post(body)).status).toBe(400);
      expect(run.stored()).toEqual(BEFORE);
    });

    it('200 ids are accepted', async () => {
      expect((await post({ uids: Array.from({ length: 200 }, (_, i) => `x${i}`) })).body).toEqual({ uids: [] });
    });

    it('is closed without a session, and gives nothing to a session with no member', async () => {
      expect((await post({ uids: ['own'] }, null)).status).toBe(401);
      const response = await post({ uids: ['own', 'public'] }, 'nobody');
      expect([response.status, response.body]).toEqual([200, { uids: [] }]);
      expect(run.stored()).toEqual(BEFORE);
    });

    it('the route for one notification stays', async () => {
      const response = await request(app.getHttpServer())
        .patch('/v1/push-notifications/own/read')
        .set('authorization', 'Bearer ada');
      expect([response.status, response.body.success]).toEqual([200, true]);
      expect(run.socket.notifyUpdate).toHaveBeenCalledWith('ada', { id: 'own', status: 'read' });
    });
  });
});
