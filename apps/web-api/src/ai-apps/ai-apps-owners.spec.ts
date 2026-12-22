jest.mock('axios', () => ({
  post: jest.fn(),
  get: jest.fn(),
  delete: jest.fn(async () => ({ status: 200, data: {} })),
  isAxiosError: jest.fn(() => false),
}));
jest.mock('./ai-apps.constants', () => ({
  ...jest.requireActual('./ai-apps.constants'),
  AI_APPS_S3_BUCKET: 'test-bucket',
}));
jest.mock('../push-notifications/push-notifications.service', () => ({
  PushNotificationsService: jest.fn().mockImplementation(() => ({ create: jest.fn() })),
}));
jest.mock('../analytics/service/analytics.service', () => ({
  AnalyticsService: jest.fn(),
}));

import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import axios from 'axios';
import { AiAppsService } from './ai-apps.service';

const OWNER = 'owner-1';
const COOWNER = 'coowner-1';
const ADMIN = 'admin-1';
const NEW_OWNER = 'owner-2';

const APP = {
  uid: 'app-1',
  memberUid: OWNER,
  appId: 'demo',
  name: 'Demo',
  description: 'Demo',
  status: 'READY',
  access: 'PRIVATE',
  previewAccess: 'PRIVATE',
  notes: null,
  tags: [] as string[],
  publicPaths: [] as string[],
  requiredEnvVars: [] as string[],
  providedEnvVars: [] as string[],
  audiencePolicyCodes: [] as string[],
  audiencePermissionCodes: [] as string[],
  showInMore: false,
  path: 'demo-path',
  iconUrl: null,
  hideTopNav: false,
  directLinkGateReady: true,
  publicPathsGateReady: true,
  lastDeployedAt: new Date('2026-01-01T00:00:00.000Z'),
  deploymentId: 'd1',
  s3Key: 'apps/demo/d1/app.zip',
  url: 'https://demo.example.test',
  httpUrl: null,
  host: null,
  port: null,
  viewCount: 0,
  announcedAt: new Date('2026-01-01T00:00:00.000Z'),
  failureStream: null,
  database: null,
  deployPhase: null,
  deployAttemptId: null,
  kitVersion: null,
  agentClient: null,
  agentModel: null,
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
};

function build(opts: { coOwners?: string[]; conflictUid?: string } = {}) {
  const coOwners = [...(opts.coOwners ?? [COOWNER])];
  const admins = new Set([ADMIN]);
  const prisma: any = {
    aiApp: {
      findUnique: jest.fn(async ({ where }: any) => {
        if (where.uid) return { ...APP };
        if (where.memberUid_appId) {
          if (opts.conflictUid && where.memberUid_appId.memberUid === opts.conflictUid) {
            return { uid: 'old-deleted', memberUid: opts.conflictUid, appId: 'demo', status: 'DELETED' };
          }
          if (where.memberUid_appId.memberUid === APP.memberUid) return { ...APP };
          return null;
        }
        return null;
      }),
      findFirst: jest.fn(async ({ where }: any) => (where.uid?.in?.includes(APP.uid) ? { ...APP } : null)),
      findMany: jest.fn(async ({ where }: any) => {
        if (where?.memberUid === APP.memberUid) return [{ uid: APP.uid, memberUid: APP.memberUid }];
        return [];
      }),
      upsert: jest.fn(async ({ create, update }: any) => ({ ...APP, ...create, ...update })),
      update: jest.fn(async ({ data }: any) => {
        Object.assign(APP, data);
        return { ...APP };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (where.uid === APP.uid && where.memberUid === APP.memberUid) {
          Object.assign(APP, data);
          return { count: 1 };
        }
        return { count: 0 };
      }),
    },
    aiAppOwner: {
      findMany: jest.fn(async ({ where }: any) => {
        if (where.memberUid) {
          return coOwners.includes(where.memberUid)
            ? [{ appUid: APP.uid, memberUid: where.memberUid, addedByUid: OWNER, createdAt: new Date() }]
            : [];
        }
        return coOwners.map((memberUid, index) => ({
          appUid: APP.uid,
          memberUid,
          addedByUid: OWNER,
          createdAt: new Date(index),
        }));
      }),
      findUnique: jest.fn(async ({ where }: any) =>
        coOwners.includes(where.appUid_memberUid?.memberUid) ? { memberUid: where.appUid_memberUid.memberUid } : null
      ),
      create: jest.fn(async ({ data }: any) => {
        coOwners.push(data.memberUid);
        return data;
      }),
      delete: jest.fn(async ({ where }: any) => {
        const index = coOwners.indexOf(where.appUid_memberUid.memberUid);
        if (index >= 0) coOwners.splice(index, 1);
        return {};
      }),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
    aiAppAdmin: {
      findMany: jest.fn(async ({ where }: any) =>
        where.memberUid && admins.has(where.memberUid)
          ? [{ appUid: APP.uid, memberUid: where.memberUid, addedByUid: OWNER, createdAt: new Date() }]
          : []
      ),
      findUnique: jest.fn(async ({ where }: any) =>
        admins.has(where.appUid_memberUid?.memberUid) ? { memberUid: where.appUid_memberUid.memberUid } : null
      ),
      create: jest.fn(async ({ data }: any) => data),
      delete: jest.fn(async ({ where }: any) => {
        admins.delete(where.appUid_memberUid.memberUid);
        return {};
      }),
    },
    member: {
      findUnique: jest.fn(async ({ where }: any) => ({
        memberRoles: [],
        uid: where.uid,
        deletedAt: null,
        name: where.uid,
      })),
      findMany: jest.fn(async ({ where }: any) =>
        (where.uid?.in ?? []).map((uid: string) => ({ uid, name: uid, image: null }))
      ),
    },
    aiAppAllowedMember: {
      findMany: jest.fn(async () => []),
      findUnique: jest.fn(async () => null),
    },
    aiAppEvent: { create: jest.fn(async () => ({})) },
    aiAppTarget: {
      upsert: jest.fn(async () => ({})),
      findMany: jest.fn(async () => []),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
    aiAppActiveMember: { groupBy: jest.fn(async () => []) },
    $transaction: jest.fn(async (arg: any) => (typeof arg === 'function' ? arg(prisma) : Promise.all(arg))),
  };
  const queue = { add: jest.fn(async () => ({})) };
  const push = { create: jest.fn(async () => ({})) };
  const service = new AiAppsService(
    prisma,
    { uploadFileToS3: jest.fn(async () => undefined) } as any,
    push as any,
    { trackEvent: jest.fn() } as any,
    queue as any
  );
  return { prisma, service, queue, push, coOwners };
}

describe('AI app owners', () => {
  beforeEach(() => {
    (axios.delete as jest.Mock).mockResolvedValue({ status: 200, data: {} });
  });

  afterEach(() => {
    APP.memberUid = OWNER;
    APP.status = 'READY';
  });

  it('lets a co-owner deploy the owner row and records the co-owner as the actor', async () => {
    const { service, prisma, queue } = build();
    await expect(service.isCreatorOrDirectoryAdmin(COOWNER, APP)).resolves.toBe(true);
    await service.deploy(
      COOWNER,
      { appId: 'demo', name: 'Demo', description: 'Demo', deploymentId: 'd2' } as any,
      { buffer: Buffer.from('zip') } as any
    );
    expect(prisma.aiApp.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { memberUid_appId: { memberUid: OWNER, appId: 'demo' } } })
    );
    expect(prisma.aiAppEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ type: 'DEPLOY_STARTED', memberUid: COOWNER }) })
    );
    expect(queue.add).toHaveBeenCalled();
  });

  it('lets a co-owner delete and tear down', async () => {
    const { service } = build();
    await expect(service.deleteApp(COOWNER, APP.uid)).resolves.toBeDefined();
    APP.status = 'READY';
    await expect(service.isCreatorOrDirectoryAdmin(COOWNER, APP)).resolves.toBe(true);
  });

  it('promotes a co-owner when the primary owner is removed', async () => {
    const { service, prisma } = build();
    const result = await service.removeOwner(OWNER, APP.uid, OWNER);
    expect(prisma.aiApp.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { memberUid: COOWNER } }));
    expect(result.owners.map((owner) => owner.uid)).toEqual([COOWNER]);
    await expect(service.isOwner(OWNER, { uid: APP.uid, memberUid: APP.memberUid })).resolves.toBe(false);
    await expect(service.deleteApp(OWNER, APP.uid)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses to remove the last owner', async () => {
    const { service } = build({ coOwners: [] });
    await expect(service.removeOwner(OWNER, APP.uid, OWNER)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses promotion when every co-owner already has a row with this appId', async () => {
    const { service } = build({ conflictUid: COOWNER });
    await expect(service.removeOwner(OWNER, APP.uid, OWNER)).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses owner routes for an app admin', async () => {
    const { service } = build();
    await expect(service.addOwner(ADMIN, APP.uid, NEW_OWNER)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.removeOwner(ADMIN, APP.uid, COOWNER)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('writes an audit event when an owner is added', async () => {
    const { service, prisma } = build({ coOwners: [] });
    await service.addOwner(OWNER, APP.uid, NEW_OWNER);
    expect(prisma.aiAppEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: 'ACCESS_UPDATED',
          memberUid: OWNER,
          message: `Owner added: ${NEW_OWNER}`,
        }),
      })
    );
  });

  it('notifies every owner except the member who deployed', async () => {
    const { service, push } = build();
    await (service as any).notifyDeployFailed(APP, COOWNER);
    expect(push.create).toHaveBeenCalledTimes(1);
    expect(push.create).toHaveBeenCalledWith(expect.objectContaining({ recipientUid: OWNER }));
  });
});
