// Same module stubs as notification-settings.controller.spec.ts: the real ones pull in ESM-only dependencies.
jest.mock('axios', () => ({ __esModule: true, default: { post: jest.fn() } }));
jest.mock('../members/members.service', () => ({ MembersService: class MembersService {} }));
jest.mock('./notification-settings.service', () => ({
  NotificationSettingsService: class NotificationSettingsService {},
}));
jest.mock('../notifications/notification-service.client', () => ({
  NotificationServiceClient: class NotificationServiceClient {},
}));
jest.mock('../access-control-v2/services/access-control-v2.service', () => ({
  AccessControlV2Service: class AccessControlV2Service {},
}));

(globalThis as { Request?: unknown }).Request ??= class Request {};

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ActivationEmailPreferenceService } from '../activation-emails/activation-email-preference.service';
import { NotificationSettingsController } from './notification-settings.controller';

/** `GET`/`PUT v1/notification/settings/:memberUid/activation-emails` (LAB-3506): the member themself only. */
describe('NotificationSettingsController activation-emails routes', () => {
  const MEMBERS: Record<string, { uid: string; isDirectoryAdmin: boolean }> = {
    'ada@example.com': { uid: 'm1', isDirectoryAdmin: false },
    'admin@example.com': { uid: 'admin-1', isDirectoryAdmin: true },
  };

  function setup(row: { activationEmailsEnabled: boolean } | null = null) {
    let setting = row ? { memberUid: 'm1', ...row } : null;
    const prisma = {
      member: { findUnique: jest.fn(async ({ where }) => ({ uid: where.uid, email: 'ada@example.com' })) },
      notificationSetting: {
        findUnique: jest.fn(async () => setting),
        upsert: jest.fn(async ({ update, create }) => {
          setting = setting ? { ...setting, ...update } : create;
          return setting;
        }),
      },
    };
    const analytics = { trackEvent: jest.fn().mockResolvedValue(undefined) };
    const findMemberFromEmail = jest.fn(async (email: string) => MEMBERS[email]);
    const controller = new NotificationSettingsController(
      {} as never,
      { findMemberFromEmail, checkIfAdminUser: (m: { isDirectoryAdmin: boolean }) => m.isDirectoryAdmin } as never,
      {} as never,
      {} as never,
      {} as never,
      new ActivationEmailPreferenceService(prisma as never),
      analytics as never,
      {} as never
    );
    const request = (email: string) => ({ userEmail: email } as never);
    return { controller, prisma, analytics, request };
  }

  it('reads the member’s own preference; on without a row', async () => {
    const { controller, request } = setup();
    await expect(controller.getActivationEmailsSettings('m1', request('ada@example.com'))).resolves.toEqual({
      memberUid: 'm1',
      activationEmailsEnabled: true,
    });
  });

  it('turns them off for themself and tracks via settings', async () => {
    const { controller, prisma, analytics, request } = setup();
    await expect(
      controller.updateActivationEmailsSettings('m1', { activationEmailsEnabled: false }, request('ada@example.com'))
    ).resolves.toEqual({ memberUid: 'm1', activationEmailsEnabled: false });
    expect(prisma.notificationSetting.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { activationEmailsEnabled: false } })
    );
    expect(analytics.trackEvent).toHaveBeenCalledWith({
      name: 'activation-emails-stopped',
      distinctId: 'm1',
      properties: { via: 'settings' },
    });
  });

  it('turns them back on and tracks the change; an unchanged value is not tracked', async () => {
    const { controller, analytics, request } = setup({ activationEmailsEnabled: false });
    await controller.updateActivationEmailsSettings(
      'm1',
      { activationEmailsEnabled: true },
      request('ada@example.com')
    );
    expect(analytics.trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'activation-emails-resumed', properties: { via: 'settings' } })
    );
    await controller.updateActivationEmailsSettings(
      'm1',
      { activationEmailsEnabled: true },
      request('ada@example.com')
    );
    expect(analytics.trackEvent).toHaveBeenCalledTimes(1);
  });

  it('answers 403 for another member, admins included, and changes nothing', async () => {
    const { controller, prisma, request } = setup();
    await expect(controller.getActivationEmailsSettings('m1', request('admin@example.com'))).rejects.toBeInstanceOf(
      ForbiddenException
    );
    await expect(
      controller.updateActivationEmailsSettings('m1', { activationEmailsEnabled: false }, request('admin@example.com'))
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.notificationSetting.upsert).not.toHaveBeenCalled();
  });

  it.each([[{}], [{ activationEmailsEnabled: 'false' }], [null]])('answers 400 for the body %j', async (body) => {
    const { controller, prisma, request } = setup();
    await expect(
      controller.updateActivationEmailsSettings('m1', body, request('ada@example.com'))
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.notificationSetting.upsert).not.toHaveBeenCalled();
  });
});
