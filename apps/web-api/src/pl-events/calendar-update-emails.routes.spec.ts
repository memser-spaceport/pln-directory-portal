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
  issueCalendarEmailStopToken,
  verifyActivationEmailStopToken,
  verifyCalendarEmailStopToken,
} from '../activation-emails/activation-email-token.util';
import { ActivationEmailPreferenceService } from '../activation-emails/activation-email-preference.service';
import { ActivationEmailsPublicController } from '../activation-emails/activation-emails-public.controller';
import { NotificationSettingsController } from '../notification-settings/notification-settings.controller';
import { CalendarUpdateEmailPreferenceService } from './calendar-update-email-preference.service';
import { CalendarUpdateEmailsPublicController } from './calendar-update-emails-public.controller';
import { InMemoryPrisma } from './fixtures/in-memory-prisma';

const OLD = new Date('2027-01-01T00:00:00.000Z');
const at = (day: number) => new Date(Date.UTC(2027, 0, day));

/**
 * m1 (Ada) owns two calendars with notices on (one PRIVATE) and one with them off; follows Bea's shared calendar, the
 * city Lisbon, Bea's calendar made private again, Neurotech (FA4) and a team. Bea (m3) owns both of hers.
 */
function setup(extra: { notificationSetting?: any[]; pLEventCalendarEmailSetting?: any[] } = {}) {
  const store = new InMemoryPrisma({
    member: [
      { uid: 'm1', name: 'Ada', email: 'ada@example.com' },
      { uid: 'm3', name: 'Bea', email: 'bea@example.com' },
      { uid: 'admin-1', name: 'Admin', email: 'admin@example.com' },
    ],
    pLEventCalendar: [
      {
        uid: 'own-old',
        ownerUid: 'm1',
        name: 'Ada’s private',
        visibility: 'PRIVATE',
        ownerNotified: true,
        createdAt: at(1),
      },
      { uid: 'own-new', ownerUid: 'm1', name: 'Ada’s new', visibility: 'LINK', ownerNotified: true, createdAt: at(5) },
      {
        uid: 'own-quiet',
        ownerUid: 'm1',
        name: 'Ada’s quiet',
        visibility: 'PRIVATE',
        ownerNotified: false,
        createdAt: at(6),
      },
      {
        uid: 'bea-shared',
        ownerUid: 'm3',
        name: 'Bea’s shared',
        visibility: 'MEMBERS',
        ownerNotified: true,
        createdAt: OLD,
      },
      {
        uid: 'bea-hidden',
        ownerUid: 'm3',
        name: 'Bea’s hidden',
        visibility: 'PRIVATE',
        ownerNotified: true,
        createdAt: OLD,
      },
    ],
    follow: [
      { memberUid: 'm1', entityType: 'EVENT_CALENDAR', entityUid: 'bea-shared', createdAt: at(1) },
      { memberUid: 'm1', entityType: 'CITY', entityUid: 'Lisbon', createdAt: at(2) },
      { memberUid: 'm1', entityType: 'EVENT_CALENDAR', entityUid: 'bea-hidden', createdAt: at(3) },
      { memberUid: 'm1', entityType: 'FOCUS_AREA', entityUid: 'FA4', createdAt: at(4) },
      { memberUid: 'm1', entityType: 'TEAM', entityUid: 'team-1', createdAt: at(4) },
    ],
    notificationSetting: extra.notificationSetting ?? [],
    pLEventCalendarEmailSetting: extra.pLEventCalendarEmailSetting ?? [],
  });
  const prisma = store.client() as any;
  const preference = new CalendarUpdateEmailPreferenceService(prisma);
  const controller = new CalendarUpdateEmailsPublicController(preference);
  const frequencies = () =>
    store
      .all('pLEventCalendarEmailSetting')
      .map(
        (row) => `${row.memberUid} ${row.calendarKind} ${row.calendarValue} ${row.frequency} ${row.frequencyBeforeStop}`
      );
  return { store, prisma, preference, controller, frequencies };
}

const ALL_CALENDARS = [
  { kind: 'EVENT_CALENDAR', value: 'own-new', name: 'Ada’s new', own: true, frequency: 'WEEKLY' },
  { kind: 'EVENT_CALENDAR', value: 'own-old', name: 'Ada’s private', own: true, frequency: 'WEEKLY' },
  { kind: 'FOCUS_AREA', value: 'FA4', name: 'Neurotech', own: false, frequency: 'WEEKLY' },
  { kind: 'CITY', value: 'Lisbon', name: 'Lisbon', own: false, frequency: 'WEEKLY' },
  { kind: 'EVENT_CALENDAR', value: 'bea-shared', name: 'Bea’s shared', own: false, frequency: 'WEEKLY' },
];

describe('calendar email settings: GET and PUT v1/notification/settings/:memberUid/calendar-update-emails (LAB-3751)', () => {
  const MEMBERS: Record<string, { uid: string; isDirectoryAdmin: boolean }> = {
    'ada@example.com': { uid: 'm1', isDirectoryAdmin: false },
    'bea@example.com': { uid: 'm3', isDirectoryAdmin: false },
    'admin@example.com': { uid: 'admin-1', isDirectoryAdmin: true },
  };

  function settingsController(extra: Parameters<typeof setup>[0] = {}) {
    const context = setup(extra);
    const controller = new NotificationSettingsController(
      {} as never,
      {
        findMemberFromEmail: jest.fn(async (email: string) => MEMBERS[email]),
        checkIfAdminUser: (m: { isDirectoryAdmin: boolean }) => m.isDirectoryAdmin,
      } as never,
      {} as never,
      {} as never,
      {} as never,
      new ActivationEmailPreferenceService(context.prisma),
      { trackEvent: jest.fn() } as never,
      context.preference
    );
    const request = (email = 'ada@example.com') => ({ userEmail: email } as never);
    return { ...context, settings: controller, request };
  }

  it('lists the calendars the member can open, in "Your calendars" order, weekly by default; writes nothing', async () => {
    const { settings, request, store } = settingsController();
    await expect(settings.getCalendarUpdateEmailsSettings('m1', request())).resolves.toEqual({
      memberUid: 'm1',
      calendarUpdateEmailsEnabled: true,
      calendars: ALL_CALENDARS,
    });
    // Not listed: the own calendar with notices off, the follow of a calendar made private, the team follow.
    expect(store.all('notificationSetting')).toEqual([]);
    expect(store.all('pLEventCalendarEmailSetting')).toEqual([]);
  });

  it('one calendar: only that one changes', async () => {
    const { settings, request, frequencies } = settingsController();
    const answer = await settings.updateCalendarUpdateEmailsSettings(
      'm1',
      { calendars: [{ kind: 'CITY', value: 'Lisbon', frequency: 'INSTANT' }] },
      request()
    );
    expect(answer.calendars.map((c) => `${c.value} ${c.frequency}`)).toEqual([
      'own-new WEEKLY',
      'own-old WEEKLY',
      'FA4 WEEKLY',
      'Lisbon INSTANT',
      'bea-shared WEEKLY',
    ]);
    expect(frequencies()).toEqual(['m1 CITY Lisbon INSTANT null']);
  });

  it('all: every listed calendar; all OFF leaves the switch, all WEEKLY turns it back on', async () => {
    const { settings, request, store } = settingsController({
      notificationSetting: [{ memberUid: 'm1', calendarUpdateEmailsEnabled: false, activationEmailsEnabled: false }],
    });
    const off = await settings.updateCalendarUpdateEmailsSettings('m1', { all: 'OFF' }, request());
    expect(off.calendars.every((c) => c.frequency === 'OFF')).toBe(true);
    expect(off.calendarUpdateEmailsEnabled).toBe(false);
    expect(store.all('pLEventCalendarEmailSetting')).toHaveLength(5);
    const on = await settings.updateCalendarUpdateEmailsSettings('m1', { all: 'WEEKLY' }, request());
    expect(on.calendarUpdateEmailsEnabled).toBe(true);
    expect(on.calendars.every((c) => c.frequency === 'WEEKLY')).toBe(true);
    // The activation emails' switch on the same row is not touched.
    expect(store.all('notificationSetting')[0].activationEmailsEnabled).toBe(false);
  });

  it('the member-wide switch alone keeps every frequency', async () => {
    const { settings, request, frequencies } = settingsController();
    const answer = await settings.updateCalendarUpdateEmailsSettings(
      'm1',
      { calendarUpdateEmailsEnabled: false },
      request()
    );
    expect(answer.calendarUpdateEmailsEnabled).toBe(false);
    expect(frequencies()).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a calendar made private again', { kind: 'EVENT_CALENDAR', value: 'bea-hidden', frequency: 'INSTANT' }],
    ['an own calendar with notices off', { kind: 'EVENT_CALENDAR', value: 'own-quiet', frequency: 'INSTANT' }],
    ['a city not followed', { kind: 'CITY', value: 'Berlin', frequency: 'INSTANT' }],
  ])('400 for %s, and nothing is written', async (_what, calendar) => {
    const { settings, request, store } = settingsController();
    await expect(
      settings.updateCalendarUpdateEmailsSettings(
        'm1',
        {
          calendarUpdateEmailsEnabled: false,
          calendars: [{ kind: 'CITY', value: 'Lisbon', frequency: 'OFF' }, calendar],
        },
        request()
      )
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(store.all('pLEventCalendarEmailSetting')).toEqual([]);
    expect(store.all('notificationSetting')).toEqual([]);
  });

  it.each<[string, unknown]>([
    ['no body', undefined],
    ['an empty body', {}],
    ['a string switch', { calendarUpdateEmailsEnabled: 'false' }],
    ['the activation key', { activationEmailsEnabled: false }],
    ['an unknown frequency', { all: 'DAILY' }],
    ['a calendar without frequency', { calendars: [{ kind: 'CITY', value: 'Lisbon' }] }],
    ['an empty calendar list alone', { calendars: [] }],
  ])('400 for %s, with a text message', async (_what, body) => {
    const { settings, request, store } = settingsController();
    const call = settings.updateCalendarUpdateEmailsSettings('m1', body, request());
    await expect(call).rejects.toBeInstanceOf(BadRequestException);
    await expect(call).rejects.toThrow(/calendarUpdateEmailsEnabled/);
    expect(store.all('notificationSetting')).toEqual([]);
  });

  it.each([
    ['another member', 'bea@example.com'],
    ['a directory admin who is not the member', 'admin@example.com'],
  ])('403 for %s, reading or writing, and nothing is read or written', async (_who, email) => {
    const { settings, request, store, prisma } = settingsController();
    const read = jest.spyOn(prisma.notificationSetting, 'findUnique');
    await expect(settings.getCalendarUpdateEmailsSettings('m1', request(email))).rejects.toBeInstanceOf(
      ForbiddenException
    );
    await expect(
      settings.updateCalendarUpdateEmailsSettings('m1', { all: 'OFF' }, request(email))
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(read).not.toHaveBeenCalled();
    expect(store.all('pLEventCalendarEmailSetting')).toEqual([]);
  });
});

describe('POST v1/calendar-update-emails/read, /stop and /resume (LAB-3751)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.ACTIVATION_EMAIL_TOKEN_SECRET = 'activation-secret';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  const calendarToken = (kind: 'FOCUS_AREA' | 'CITY' | 'EVENT_CALENDAR', value: string, email = 'ada@example.com') =>
    issueCalendarEmailStopToken('m1', email, { kind, value });
  const allToken = (email = 'ada@example.com') => issueCalendarEmailStopToken('m1', email, 'all');

  it('read changes nothing (a mail scanner may follow the link)', async () => {
    const { controller, store } = setup();
    await expect(controller.read({ token: calendarToken('FOCUS_AREA', 'FA4') })).resolves.toEqual({
      email: 'ada@example.com',
      scope: 'calendar',
      calendarName: 'Neurotech',
      calendarUpdateEmailsEnabled: true,
      frequency: 'WEEKLY',
    });
    await expect(controller.read({ token: allToken() })).resolves.toEqual({
      email: 'ada@example.com',
      scope: 'all',
      calendarName: null,
      calendarUpdateEmailsEnabled: true,
      frequency: null,
    });
    expect(store.all('notificationSetting')).toEqual([]);
    expect(store.all('pLEventCalendarEmailSetting')).toEqual([]);
  });

  it('a calendar stop turns only that calendar off and keeps what it was; resume puts it back', async () => {
    const { controller, frequencies } = setup({
      pLEventCalendarEmailSetting: [
        {
          memberUid: 'm1',
          calendarKind: 'CITY',
          calendarValue: 'Lisbon',
          frequency: 'INSTANT',
          frequencyBeforeStop: null,
        },
      ],
    });
    const token = calendarToken('CITY', 'Lisbon');
    await expect(controller.stop({ token }, undefined)).resolves.toMatchObject({
      scope: 'calendar',
      calendarName: 'Lisbon',
      calendarUpdateEmailsEnabled: true,
      frequency: 'OFF',
    });
    expect(frequencies()).toEqual(['m1 CITY Lisbon OFF INSTANT']);
    // A second click keeps the stored frequency: the resume still gives "As it happens" back.
    await controller.stop({ token }, undefined);
    expect(frequencies()).toEqual(['m1 CITY Lisbon OFF INSTANT']);
    await expect(controller.resume({ token })).resolves.toMatchObject({ frequency: 'INSTANT' });
    expect(frequencies()).toEqual(['m1 CITY Lisbon INSTANT null']);
    await expect(controller.resume({ token })).resolves.toMatchObject({ frequency: 'INSTANT' });
  });

  it('a calendar resume never turns the member-wide switch back on', async () => {
    const { controller, store } = setup({
      notificationSetting: [{ memberUid: 'm1', calendarUpdateEmailsEnabled: false, activationEmailsEnabled: true }],
      pLEventCalendarEmailSetting: [
        {
          memberUid: 'm1',
          calendarKind: 'CITY',
          calendarValue: 'Lisbon',
          frequency: 'OFF',
          frequencyBeforeStop: 'INSTANT',
        },
      ],
    });
    await expect(controller.resume({ token: calendarToken('CITY', 'Lisbon') })).resolves.toMatchObject({
      calendarUpdateEmailsEnabled: false,
      frequency: 'INSTANT',
    });
    await controller.stop({ token: calendarToken('CITY', 'Lisbon') }, undefined);
    expect(store.all('notificationSetting')[0].calendarUpdateEmailsEnabled).toBe(false);
  });

  it('resume of a calendar turned off in settings (nothing kept) gives weekly', async () => {
    const { controller } = setup({
      pLEventCalendarEmailSetting: [
        {
          memberUid: 'm1',
          calendarKind: 'FOCUS_AREA',
          calendarValue: 'FA4',
          frequency: 'OFF',
          frequencyBeforeStop: null,
        },
      ],
    });
    await expect(controller.resume({ token: calendarToken('FOCUS_AREA', 'FA4') })).resolves.toMatchObject({
      frequency: 'WEEKLY',
    });
  });

  it('the owner’s own calendar: the stop turns its emails off, the notices switch is not touched', async () => {
    const { controller, store, frequencies } = setup();
    await expect(
      controller.stop({ token: calendarToken('EVENT_CALENDAR', 'own-old') }, undefined)
    ).resolves.toMatchObject({
      calendarName: 'Ada’s private',
      frequency: 'OFF',
    });
    expect(frequencies()).toEqual(['m1 EVENT_CALENDAR own-old OFF WEEKLY']);
    expect(store.all('pLEventCalendar').find((row) => row.uid === 'own-old')?.ownerNotified).toBe(true);
  });

  it.each([
    // A calendar made private that the member still follows is stored, unnamed: its own test below.
    ['unfollowed', 'CITY', 'Berlin'],
    ['own, notices off', 'EVENT_CALENDAR', 'own-quiet'],
  ] as const)(
    'a calendar the member no longer has (%s): 200, no name, no frequency, nothing written',
    async (_w, kind, value) => {
      const { controller, store } = setup();
      for (const call of [
        () => controller.read({ token: calendarToken(kind, value) }),
        () => controller.stop({ token: calendarToken(kind, value) }, undefined),
        () => controller.resume({ token: calendarToken(kind, value) }),
      ]) {
        await expect(call()).resolves.toEqual({
          email: 'ada@example.com',
          scope: 'calendar',
          calendarName: null,
          calendarUpdateEmailsEnabled: true,
          frequency: null,
        });
      }
      expect(store.all('pLEventCalendarEmailSetting')).toEqual([]);
    }
  );

  it('the footer stop turns every calendar email off and keeps each frequency; resume turns them back on', async () => {
    const { controller, store, frequencies } = setup({
      pLEventCalendarEmailSetting: [
        {
          memberUid: 'm1',
          calendarKind: 'CITY',
          calendarValue: 'Lisbon',
          frequency: 'INSTANT',
          frequencyBeforeStop: null,
        },
      ],
    });
    await expect(controller.stop({ token: allToken() }, undefined)).resolves.toEqual({
      email: 'ada@example.com',
      scope: 'all',
      calendarName: null,
      calendarUpdateEmailsEnabled: false,
      frequency: null,
    });
    expect(store.all('notificationSetting')[0]).toMatchObject({ memberUid: 'm1', calendarUpdateEmailsEnabled: false });
    expect(frequencies()).toEqual(['m1 CITY Lisbon INSTANT null']);
    await expect(controller.resume({ token: allToken() })).resolves.toMatchObject({
      calendarUpdateEmailsEnabled: true,
    });
  });

  it('a calendar made private that the member still follows: the stop is stored, without its name', async () => {
    const { controller, frequencies } = setup();
    const token = calendarToken('EVENT_CALENDAR', 'bea-hidden');
    await expect(controller.read({ token })).resolves.toMatchObject({ calendarName: null, frequency: 'WEEKLY' });
    await expect(controller.stop({ token }, undefined)).resolves.toMatchObject({
      scope: 'calendar',
      calendarName: null,
      frequency: 'OFF',
    });
    expect(frequencies()).toEqual(['m1 EVENT_CALENDAR bea-hidden OFF WEEKLY']);
    await expect(controller.resume({ token })).resolves.toMatchObject({ calendarName: null, frequency: 'WEEKLY' });
    expect(frequencies()).toEqual(['m1 EVENT_CALENDAR bea-hidden WEEKLY null']);
  });

  it('a calendar the member does not follow: nothing is stored', async () => {
    const { controller, frequencies } = setup();
    const token = calendarToken('CITY', 'Porto');
    await expect(controller.stop({ token }, undefined)).resolves.toMatchObject({ calendarName: null, frequency: null });
    expect(frequencies()).toEqual([]);
  });

  it('the one-click POST is form-encoded: the JSON-only middleware leaves the stop route out', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const source: string = require('fs').readFileSync(require('path').join(__dirname, '../app.module.ts'), 'utf8');
    const block = source.slice(source.indexOf('.apply(ContentTypeMiddleware)'));
    const excluded = block.slice(0, block.indexOf('.forRoutes('));
    expect(excluded).toContain("{ path: 'v1/calendar-update-emails/stop', method: RequestMethod.POST }");
  });

  it('takes the token from the query for a mail client’s one-click POST (form body)', async () => {
    const { controller, store } = setup();
    await controller.stop({ 'List-Unsubscribe': 'One-Click' }, allToken());
    expect(store.all('notificationSetting')[0].calendarUpdateEmailsEnabled).toBe(false);
  });

  it('shows the email only when it is the address the email went to', async () => {
    const { controller } = setup();
    await expect(controller.read({ token: allToken('old@example.com') })).resolves.toMatchObject({ email: null });
  });

  it('400 without a token, 401 for a bad one or a bad scope, 404 for an unknown member', async () => {
    const { controller } = setup();
    await expect(controller.stop({}, undefined)).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.read({ token: '  ' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.resume({ token: 'v1.abc.def' })).rejects.toBeInstanceOf(UnauthorizedException);
    const badScope = issueCalendarEmailStopToken('m1', 'ada@example.com', { kind: 'TEAM' as never, value: 't' });
    expect(() => verifyCalendarEmailStopToken(badScope)).toThrow('Malformed token');
    await expect(controller.read({ token: badScope })).rejects.toBeInstanceOf(UnauthorizedException);
    const unknown = issueCalendarEmailStopToken('nobody', 'x@example.com', 'all');
    await expect(controller.read({ token: unknown })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses an activation token, and the activation routes refuse a calendar one: nothing changes', async () => {
    const { controller, prisma, store } = setup();
    const activation = issueActivationEmailStopToken('m1', 'ada@example.com');
    await expect(controller.stop({ token: activation }, undefined)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.read({ token: activation })).rejects.toBeInstanceOf(UnauthorizedException);
    expect(() => verifyActivationEmailStopToken(allToken())).toThrow('Wrong token purpose');
    const activationController = new ActivationEmailsPublicController(new ActivationEmailPreferenceService(prisma), {
      trackEvent: jest.fn(),
    } as never);
    await expect(activationController.stop({ token: allToken() }, undefined)).rejects.toBeInstanceOf(
      UnauthorizedException
    );
    expect(store.all('notificationSetting')).toEqual([]);
  });

  it('tokens: the calendar scope is in the payload; an activation token is the same as before', () => {
    const decode = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString('utf-8'));
    expect(decode(calendarToken('CITY', 'Lisbon'))).toMatchObject({
      purpose: 'calendar-emails-stop',
      memberUid: 'm1',
      scope: { kind: 'CITY', value: 'Lisbon' },
    });
    const activation = decode(issueActivationEmailStopToken('m1', 'ada@example.com', 1_700_000_000_000));
    expect(Object.keys(activation)).toEqual(['purpose', 'memberUid', 'emailHash', 'iat']);
    expect(activation.purpose).toBe('activation-emails-stop');
  });
});
