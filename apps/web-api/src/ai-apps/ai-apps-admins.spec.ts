jest.mock('axios', () => ({
  post: jest.fn(),
  get: jest.fn(),
  delete: jest.fn(),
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

import { ForbiddenException } from '@nestjs/common';
import { AiAppsAccessService } from './ai-apps-access.service';
import { AiAppsController } from './ai-apps.controller';
import { AiAppsService } from './ai-apps.service';

const OWNER = 'owner-1';
const ADMIN = 'admin-1';
const VIEWER = 'viewer-1';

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
  iconUrl: 'https://cdn.example.test/demo.png',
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

function build() {
  const prisma: any = {
    aiApp: {
      findUnique: jest.fn(async ({ where }: any) => {
        if (where.uid) return APP;
        if (where.memberUid_appId?.memberUid === OWNER) return APP;
        return null;
      }),
      findFirst: jest.fn(async ({ where }: any) => (where.uid?.in?.includes(APP.uid) ? APP : null)),
      upsert: jest.fn(async ({ create, update }: any) => ({ ...APP, ...create, ...update })),
      update: jest.fn(async ({ data }: any) => ({ ...APP, ...data })),
    },
    aiAppAdmin: {
      findMany: jest.fn(async ({ where }: any) =>
        where.memberUid === ADMIN ? [{ appUid: APP.uid, memberUid: ADMIN, addedByUid: OWNER, createdAt: new Date() }] : []
      ),
      findUnique: jest.fn(async ({ where }: any) =>
        where.appUid_memberUid?.memberUid === ADMIN ? { memberUid: ADMIN } : null
      ),
      create: jest.fn(async ({ data }: any) => data),
      delete: jest.fn(async () => ({})),
    },
    member: {
      findUnique: jest.fn(async () => ({ memberRoles: [], uid: VIEWER, deletedAt: null })),
      findMany: jest.fn(async () => []),
    },
    aiAppAllowedMember: {
      findMany: jest.fn(async () => []),
      findUnique: jest.fn(async () => null),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      createMany: jest.fn(async () => ({ count: 0 })),
    },
    aiAppEvent: { create: jest.fn(async () => ({})) },
    aiAppTarget: { upsert: jest.fn(async () => ({})), findMany: jest.fn(async () => []) },
    aiAppActiveMember: { groupBy: jest.fn(async () => []) },
    $transaction: jest.fn(async (ops: Array<Promise<unknown>>) => Promise.all(ops)),
  };
  const queue = { add: jest.fn(async () => ({})) };
  const service = new AiAppsService(prisma, { uploadFileToS3: jest.fn(async () => undefined) } as any, { create: jest.fn() } as any, {
    trackEvent: jest.fn(),
  } as any, queue as any);
  return { prisma, service, queue };
}

describe('AI app admins', () => {
  it('lets an app admin manage the app and deploy the owner row', async () => {
    const { service, prisma, queue } = build();
    await expect(service.canManageApp(ADMIN, APP)).resolves.toBe(true);
    await expect(service.canViewApp(ADMIN, APP as any)).resolves.toBe(true);

    const access = new AiAppsAccessService(prisma, service, { hasPermission: jest.fn(async () => false) } as any, {
      hasPermission: jest.fn(async () => ({ allowed: false })),
    } as any);
    const saved = await access.updateAccess(ADMIN, APP.uid, { access: 'PRIVATE', memberUids: [] } as any);
    expect(saved.access).toBe('PRIVATE');

    await service.deploy(
      ADMIN,
      { appId: 'demo', name: 'Demo', description: 'Demo', deploymentId: 'd2' } as any,
      { buffer: Buffer.from('zip') } as any
    );
    expect(prisma.aiApp.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { memberUid_appId: { memberUid: OWNER, appId: 'demo' } } })
    );
    expect(queue.add).toHaveBeenCalled();
  });

  it('refuses delete and teardown for an app admin', async () => {
    const { service } = build();
    await expect(service.deleteApp(ADMIN, APP.uid)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.deleteTarget(ADMIN, APP.uid, 'prod')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses audience routes for a member who is only on the private list', async () => {
    const apps = {
      requireManageableApp: jest.fn(async () => {
        throw new ForbiddenException('Only the app creator, an app admin, or a directory admin can manage this app');
      }),
    };
    const audience = { getAudience: jest.fn(), updateAudience: jest.fn() };
    const controller = new AiAppsController(
      apps as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      audience as any
    );
    const req = { user: { memberUid: VIEWER } };
    await expect(controller.getAudience(APP.uid, req)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      controller.updateAudience(APP.uid, { policyCodes: [], permissionCodes: [], memberUids: [] } as any, req)
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(audience.updateAudience).not.toHaveBeenCalled();
  });
});
