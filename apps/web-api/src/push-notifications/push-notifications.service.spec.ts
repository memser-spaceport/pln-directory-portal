// Mocked as modules, not instances: the service's own imports chain into
// websocket.gateway/axios (ESM) and other heavy graphs jest can't transform.
// Same pattern as roadmap-pins.service.spec.ts.
jest.mock('../websocket/websocket.service', () => ({
  WebSocketService: jest.fn(),
}));
jest.mock('../notifications/notification-service.client', () => ({
  NotificationServiceClient: jest.fn(),
}));
jest.mock('../pl-events/pl-event-guests.service', () => ({
  PLEventGuestsService: jest.fn(),
}));
jest.mock('../access-control-v2/services/access-control-v2.service', () => ({
  AccessControlV2Service: jest.fn(),
}));

import type { PrismaService } from '../shared/prisma.service';
import type { WebSocketService } from '../websocket/websocket.service';
import type { NotificationServiceClient } from '../notifications/notification-service.client';
import type { PLEventGuestsService } from '../pl-events/pl-event-guests.service';
import type { AccessControlV2Service } from '../access-control-v2/services/access-control-v2.service';
import { PushNotificationsService } from './push-notifications.service';

describe('PushNotificationsService.markAllAsRead', () => {
  let service: PushNotificationsService;

  const pushNotificationFindMany = jest.fn();
  const pushNotificationUpdateMany = jest.fn();
  const readStatusCreateMany = jest.fn();
  const transaction = jest.fn();
  const notifyCount = jest.fn();
  const hasPermission = jest.fn();

  const prismaMock = {
    pushNotification: {
      findMany: pushNotificationFindMany,
      updateMany: pushNotificationUpdateMany,
    },
    pushNotificationReadStatus: {
      createMany: readStatusCreateMany,
    },
    $transaction: transaction,
  } as unknown as PrismaService;

  const webSocketMock = { notifyCount } as unknown as WebSocketService;
  const accessControlMock = { hasPermission } as unknown as AccessControlV2Service;

  beforeEach(() => {
    jest.clearAllMocks();
    // findMany is called public-first, gated-second; default both to empty.
    pushNotificationFindMany.mockResolvedValue([]);
    pushNotificationUpdateMany.mockResolvedValue({ count: 0 });
    readStatusCreateMany.mockResolvedValue({ count: 0 });
    // Array form: the operations are already promises built by the mocks above.
    transaction.mockImplementation((ops: Promise<unknown>[]) => Promise.all(ops));
    notifyCount.mockResolvedValue(undefined);
    hasPermission.mockResolvedValue({ allowed: false });

    service = new PushNotificationsService(
      prismaMock,
      webSocketMock,
      {} as NotificationServiceClient,
      {} as PLEventGuestsService,
      accessControlMock
    );
  });

  it('marks private notifications read inside the transaction', async () => {
    const result = await service.markAllAsRead('member-1');

    expect(pushNotificationUpdateMany).toHaveBeenCalledWith({
      where: { recipientUid: 'member-1', isPublic: false, isRead: false },
      data: { isRead: true },
    });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ success: true });
  });

  it('creates read statuses for every unread public notification', async () => {
    pushNotificationFindMany.mockResolvedValueOnce([{ id: 1 }, { id: 2 }]); // public
    pushNotificationFindMany.mockResolvedValueOnce([]); // permission-gated

    await service.markAllAsRead('member-1');

    expect(readStatusCreateMany).toHaveBeenCalledWith({
      data: [
        { notificationId: 1, memberUid: 'member-1' },
        { notificationId: 2, memberUid: 'member-1' },
      ],
      skipDuplicates: true,
    });
  });

  it('marks only the permission-gated notifications the member can see, resolving each code once', async () => {
    pushNotificationFindMany.mockResolvedValueOnce([]); // public
    pushNotificationFindMany.mockResolvedValueOnce([
      { id: 10, requiredPermissions: ['members:read', 'admin'] },
      { id: 11, requiredPermissions: ['members:read'] },
      { id: 12, requiredPermissions: ['admin'] },
    ]);
    hasPermission.mockImplementation(async (_memberUid: string, code: string) => ({
      allowed: code === 'members:read',
    }));

    await service.markAllAsRead('member-1');

    // Two distinct codes across three notifications → exactly two checks.
    expect(hasPermission).toHaveBeenCalledTimes(2);
    expect(readStatusCreateMany).toHaveBeenCalledWith({
      data: [
        { notificationId: 10, memberUid: 'member-1' },
        { notificationId: 11, memberUid: 'member-1' },
      ],
      skipDuplicates: true,
    });
  });

  it('is a graceful no-op with zero unread notifications', async () => {
    const result = await service.markAllAsRead('member-1');

    expect(readStatusCreateMany).not.toHaveBeenCalled();
    expect(hasPermission).not.toHaveBeenCalled();
    expect(result).toEqual({ success: true });
  });

  it('pushes unreadCount 0 over the websocket after the writes commit', async () => {
    await service.markAllAsRead('member-1');

    expect(notifyCount).toHaveBeenCalledWith('member-1', { unreadCount: 0 });
  });

  it('does not tell other tabs "all read" when the transaction fails', async () => {
    transaction.mockRejectedValue(new Error('db down'));

    await expect(service.markAllAsRead('member-1')).rejects.toThrow('db down');
    expect(notifyCount).not.toHaveBeenCalled();
  });
});

describe('PushNotificationsService.getUnreadLinksForUser', () => {
  let service: PushNotificationsService;

  const memberFindFirst = jest.fn();
  const pushNotificationFindMany = jest.fn();
  const getMemberAccess = jest.fn();
  const hasPermission = jest.fn();

  const prismaMock = {
    member: { findFirst: memberFindFirst },
    pushNotification: { findMany: pushNotificationFindMany },
  } as unknown as PrismaService;

  const accessControlMock = { getMemberAccess, hasPermission } as unknown as AccessControlV2Service;

  // getUnreadLinksForUser issues three findMany calls in a fixed order:
  // private, public, then permission-based.
  const setLinks = (
    priv: Array<Record<string, unknown>>,
    pub: Array<Record<string, unknown>>,
    perm: Array<Record<string, unknown>>
  ) => {
    pushNotificationFindMany.mockResolvedValueOnce(priv).mockResolvedValueOnce(pub).mockResolvedValueOnce(perm);
  };

  beforeEach(() => {
    jest.clearAllMocks();
    memberFindFirst.mockResolvedValue({ createdAt: new Date('2025-01-01T00:00:00Z') });
    pushNotificationFindMany.mockResolvedValue([]);
    getMemberAccess.mockResolvedValue({ effectivePermissions: [] });
    // Present so the OLD per-notification path still filters correctly in this suite.
    hasPermission.mockResolvedValue({ allowed: false });

    service = new PushNotificationsService(
      prismaMock,
      {} as WebSocketService,
      {} as NotificationServiceClient,
      {} as PLEventGuestsService,
      accessControlMock
    );
  });

  it('keeps only the gated links the member holds a required permission for', async () => {
    setLinks(
      [{ uid: 'priv-1', link: '/p/1', requiredPermissions: [] }],
      [{ uid: 'pub-1', link: '/n/1', requiredPermissions: [] }],
      [
        { uid: 'g-read', link: '/g/1', requiredPermissions: ['members:read', 'admin'] },
        { uid: 'g-read-only', link: '/g/2', requiredPermissions: ['members:read'] },
        { uid: 'g-admin', link: '/g/3', requiredPermissions: ['admin'] },
      ]
    );
    getMemberAccess.mockResolvedValue({ effectivePermissions: ['members:read'] });
    // Mirror the same grant so this semantic guard holds on either implementation.
    hasPermission.mockImplementation(async (_m: string, code: string) => ({ allowed: code === 'members:read' }));

    const result = await service.getUnreadLinksForUser('member-1');

    expect(result).toEqual([
      { uid: 'priv-1', link: '/p/1' },
      { uid: 'pub-1', link: '/n/1' },
      { uid: 'g-read', link: '/g/1' },
      { uid: 'g-read-only', link: '/g/2' },
    ]);
  });

  it('resolves the member access set once, not once per gated notification', async () => {
    setLinks(
      [],
      [],
      [
        { uid: 'g-1', link: '/g/1', requiredPermissions: ['members:read'] },
        { uid: 'g-2', link: '/g/2', requiredPermissions: ['members:read'] },
        { uid: 'g-3', link: '/g/3', requiredPermissions: ['admin'] },
      ]
    );
    getMemberAccess.mockResolvedValue({ effectivePermissions: ['members:read'] });

    await service.getUnreadLinksForUser('member-1');

    // One access read regardless of how many gated notifications are returned.
    expect(getMemberAccess).toHaveBeenCalledTimes(1);
    expect(getMemberAccess).toHaveBeenCalledWith('member-1');
  });

  it('does not read member access when no link is gated', async () => {
    setLinks(
      [{ uid: 'priv-1', link: '/p/1', requiredPermissions: [] }],
      [{ uid: 'pub-1', link: '/n/1', requiredPermissions: [] }],
      []
    );

    const result = await service.getUnreadLinksForUser('member-1');

    expect(getMemberAccess).not.toHaveBeenCalled();
    expect(result).toEqual([
      { uid: 'priv-1', link: '/p/1' },
      { uid: 'pub-1', link: '/n/1' },
    ]);
  });

  // A private notification can itself carry requiredPermissions. On its own it is the only
  // gated link, so the gate decides the whole result: kept when the member holds the right,
  // dropped otherwise. This isolates the private-bucket gate (nothing else in the result).
  it('keeps a private link that needs a right when the member holds it', async () => {
    setLinks([{ uid: 'priv-gated', link: '/p/9', requiredPermissions: ['teams:private'] }], [], []);
    getMemberAccess.mockResolvedValue({ effectivePermissions: ['teams:private'] });
    hasPermission.mockImplementation(async (_m: string, code: string) => ({ allowed: code === 'teams:private' }));

    const result = await service.getUnreadLinksForUser('member-1');

    expect(result).toEqual([{ uid: 'priv-gated', link: '/p/9' }]);
  });

  it('drops a private link that needs a right the member does not hold', async () => {
    setLinks([{ uid: 'priv-gated', link: '/p/9', requiredPermissions: ['teams:private'] }], [], []);
    getMemberAccess.mockResolvedValue({ effectivePermissions: [] });
    hasPermission.mockResolvedValue({ allowed: false });

    const result = await service.getUnreadLinksForUser('member-1');

    expect(result).toEqual([]);
  });
});
