// Same module stubs as notification-settings-activation-emails.spec.ts: the real ones pull in ESM-only dependencies.
jest.mock('axios', () => ({ __esModule: true, default: { post: jest.fn() } }));
jest.mock('../members/members.service', () => ({ MembersService: class MembersService {} }));
jest.mock('../notification-settings/notification-settings.service', () => ({
  NotificationSettingsService: class NotificationSettingsService {},
}));
jest.mock('../notifications/notification-service.client', () => ({
  NotificationServiceClient: class NotificationServiceClient {},
}));
jest.mock('../access-control-v2/services/access-control-v2.service', () => ({
  AccessControlV2Service: class AccessControlV2Service {},
}));

(globalThis as { Request?: unknown }).Request ??= class Request {};

import { BadRequestException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import {
  issueActivationEmailStopToken,
  issueCalendarUpdateEmailStopToken,
  verifyActivationEmailStopToken,
} from '../activation-emails/activation-email-token.util';
import { ActivationEmailPreferenceService } from '../activation-emails/activation-email-preference.service';
import { ActivationEmailsPublicController } from '../activation-emails/activation-emails-public.controller';
import { NotificationSettingsController } from '../notification-settings/notification-settings.controller';
import { CalendarUpdateEmailPreferenceService } from './calendar-update-email-preference.service';
import { CalendarUpdateEmailsPublicController } from './calendar-update-emails-public.controller';

/** The member's whole NotificationSetting row, so a test sees that the calendar switch touches nothing else. */
type Row = { memberUid: string; calendarUpdateEmailsEnabled: boolean; activationEmailsEnabled: boolean };

function setup(rows: Row[] = []) {
  const settings = new Map(rows.map((row) => [row.memberUid, { ...row }]));
  const members = new Map([
    ['m1', { uid: 'm1', email: 'ada@example.com' }],
    ['m2', { uid: 'm2', email: null }],
    ['admin-1', { uid: 'admin-1', email: 'admin@example.com' }],
  ]);
  const prisma = {
    member: { findUnique: jest.fn(async ({ where }) => members.get(where.uid) ?? null) },
    notificationSetting: {
      findUnique: jest.fn(async ({ where }) => settings.get(where.memberUid) ?? null),
      upsert: jest.fn(async ({ where, update, create }) => {
        const existing = settings.get(where.memberUid);
        const next = existing
          ? { ...existing, ...update }
          : { activationEmailsEnabled: true, calendarUpdateEmailsEnabled: true, ...create };
        settings.set(where.memberUid, next);
        return next;
      }),
    },
  };
  const preference = new CalendarUpdateEmailPreferenceService(prisma as never);
  const controller = new CalendarUpdateEmailsPublicController(preference);
  return { controller, preference, prisma, settings };
}

describe('POST v1/calendar-update-emails/stop and /resume (LAB-3751)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.ACTIVATION_EMAIL_TOKEN_SECRET = 'activation-secret';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('one click stops them: the calendar email off, the email returned, the activation emails untouched', async () => {
    const { controller, settings } = setup([
      { memberUid: 'm1', calendarUpdateEmailsEnabled: true, activationEmailsEnabled: true },
    ]);
    const token = issueCalendarUpdateEmailStopToken('m1', 'ada@example.com');
    await expect(controller.stop({ token }, undefined)).resolves.toEqual({
      email: 'ada@example.com',
      calendarUpdateEmailsEnabled: false,
    });
    expect(settings.get('m1')).toEqual({ memberUid: 'm1', calendarUpdateEmailsEnabled: false, activationEmailsEnabled: true });
  });

  it('stops a member without a setting row, and resume turns it back on; repeats succeed', async () => {
    const { controller, settings } = setup();
    const token = issueCalendarUpdateEmailStopToken('m1', 'ada@example.com');
    await controller.stop({ token }, undefined);
    await controller.stop({ token }, undefined);
    expect(settings.get('m1')?.calendarUpdateEmailsEnabled).toBe(false);
    await expect(controller.resume({ token }, undefined)).resolves.toEqual({
      email: 'ada@example.com',
      calendarUpdateEmailsEnabled: true,
    });
  });

  it('takes the token from the query for a mail client’s one-click POST (form body)', async () => {
    const { controller, settings } = setup();
    const token = issueCalendarUpdateEmailStopToken('m1', 'ada@example.com');
    await controller.stop({ 'List-Unsubscribe': 'One-Click' }, token);
    expect(settings.get('m1')?.calendarUpdateEmailsEnabled).toBe(false);
  });

  it('shows the email only when it is the address the email went to', async () => {
    const { controller } = setup();
    const old = issueCalendarUpdateEmailStopToken('m1', 'old@example.com');
    await expect(controller.stop({ token: old }, undefined)).resolves.toEqual({
      email: null,
      calendarUpdateEmailsEnabled: false,
    });
  });

  it('400 without a token, 401 for a bad one, 404 for an unknown member', async () => {
    const { controller } = setup();
    await expect(controller.stop({}, undefined)).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.stop({ token: '  ' }, undefined)).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.stop({ token: 'v1.abc.def' }, undefined)).rejects.toBeInstanceOf(UnauthorizedException);
    const unknown = issueCalendarUpdateEmailStopToken('nobody', 'x@example.com');
    await expect(controller.stop({ token: unknown }, undefined)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses an activation email token, and the activation routes refuse a calendar one: nothing changes', async () => {
    const { controller, settings, prisma } = setup();
    const activation = issueActivationEmailStopToken('m1', 'ada@example.com');
    await expect(controller.stop({ token: activation }, undefined)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.notificationSetting.upsert).not.toHaveBeenCalled();

    const calendar = issueCalendarUpdateEmailStopToken('m1', 'ada@example.com');
    expect(() => verifyActivationEmailStopToken(calendar)).toThrow('Wrong token purpose');
    const activationController = new ActivationEmailsPublicController(
      new ActivationEmailPreferenceService(prisma as never),
      { trackEvent: jest.fn() } as never
    );
    await expect(activationController.stop({ token: calendar }, undefined)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(settings.size).toBe(0);
  });

  it('an activation token is the same as before the change (same purpose, fields and order)', () => {
    const token = issueActivationEmailStopToken('m1', 'ada@example.com', 1_700_000_000_000);
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString('utf-8'));
    expect(Object.keys(payload)).toEqual(['purpose', 'memberUid', 'emailHash', 'iat']);
    expect(payload.purpose).toBe('activation-emails-stop');
  });
});

/** `GET`/`PUT v1/notification/settings/:memberUid/calendar-update-emails`: the member themself only, as activation. */
describe('NotificationSettingsController calendar-update-emails routes (LAB-3751)', () => {
  const MEMBERS: Record<string, { uid: string; isDirectoryAdmin: boolean }> = {
    'ada@example.com': { uid: 'm1', isDirectoryAdmin: false },
    'bea@example.com': { uid: 'm3', isDirectoryAdmin: false },
    'admin@example.com': { uid: 'admin-1', isDirectoryAdmin: true },
  };

  function settingsController(rows: Row[] = []) {
    const { prisma, settings } = setup(rows);
    const controller = new NotificationSettingsController(
      {} as never,
      {
        findMemberFromEmail: jest.fn(async (email: string) => MEMBERS[email]),
        checkIfAdminUser: (m: { isDirectoryAdmin: boolean }) => m.isDirectoryAdmin,
      } as never,
      {} as never,
      {} as never,
      {} as never,
      new ActivationEmailPreferenceService(prisma as never),
      { trackEvent: jest.fn() } as never,
      new CalendarUpdateEmailPreferenceService(prisma as never)
    );
    const request = (email: string) => ({ userEmail: email } as never);
    return { controller, prisma, settings, request };
  }

  it('reads the member’s own preference, on without a row, and never creates one', async () => {
    const { controller, request, prisma } = settingsController();
    await expect(controller.getCalendarUpdateEmailsSettings('m1', request('ada@example.com'))).resolves.toEqual({
      memberUid: 'm1',
      calendarUpdateEmailsEnabled: true,
    });
    expect(prisma.notificationSetting.upsert).not.toHaveBeenCalled();
  });

  it('turns it off and on for themself; the activation emails stay as they were', async () => {
    const { controller, request, settings } = settingsController([
      { memberUid: 'm1', calendarUpdateEmailsEnabled: true, activationEmailsEnabled: false },
    ]);
    await expect(
      controller.updateCalendarUpdateEmailsSettings(
        'm1',
        { calendarUpdateEmailsEnabled: false },
        request('ada@example.com')
      )
    ).resolves.toEqual({ memberUid: 'm1', calendarUpdateEmailsEnabled: false });
    expect(settings.get('m1')).toEqual({ memberUid: 'm1', calendarUpdateEmailsEnabled: false, activationEmailsEnabled: false });
    await controller.updateCalendarUpdateEmailsSettings('m1', { calendarUpdateEmailsEnabled: true }, request('ada@example.com'));
    expect(settings.get('m1')?.calendarUpdateEmailsEnabled).toBe(true);
  });

  it.each([
    ['another member', 'bea@example.com'],
    ['a directory admin who is not the member', 'admin@example.com'],
  ])('403 for %s, reading or writing, and nothing is written', async (_who, email) => {
    const { controller, request, prisma } = settingsController();
    await expect(controller.getCalendarUpdateEmailsSettings('m1', request(email))).rejects.toBeInstanceOf(
      ForbiddenException
    );
    await expect(
      controller.updateCalendarUpdateEmailsSettings('m1', { calendarUpdateEmailsEnabled: false }, request(email))
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.notificationSetting.upsert).not.toHaveBeenCalled();
    expect(prisma.notificationSetting.findUnique).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ['no body', undefined],
    ['a string', { calendarUpdateEmailsEnabled: 'false' }],
    ['the activation key', { activationEmailsEnabled: false }],
  ])('400 for %s, with a text message', async (_what, body) => {
    const { controller, request, prisma } = settingsController();
    const call = controller.updateCalendarUpdateEmailsSettings('m1', body, request('ada@example.com'));
    await expect(call).rejects.toBeInstanceOf(BadRequestException);
    await expect(call).rejects.toThrow('calendarUpdateEmailsEnabled must be a boolean');
    expect(prisma.notificationSetting.upsert).not.toHaveBeenCalled();
  });
});
