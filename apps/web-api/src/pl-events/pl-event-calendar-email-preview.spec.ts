// The services' own imports reach heavy graphs; the scan only calls `create`.
jest.mock('../push-notifications/push-notifications.service', () => ({ PushNotificationsService: class {} }));
jest.mock('../utils/cache/cache.service', () => ({ CacheService: class {} }));

import { INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { verifyCalendarEmailStopToken } from '../activation-emails/activation-email-token.util';
import { memoryDatabase, postgresDatabase, ScanDatabase, testDatabaseUrl } from './fixtures/calendar-scan-harness';
import { PLEventCalendarEmailPreviewController } from './pl-event-calendar-email-preview.controller';
import { PLEventCalendarEmailSender } from './pl-event-calendar-email-sender';
import { PLEventCalendarEmailService } from './pl-event-calendar-email.service';
import * as recipients from './pl-event-calendar-recipients';
import { PLEventCalendarScanService } from './pl-event-calendar-scan.service';

/**
 * LAB-3751: `POST v1/service/calendar-emails/preview`, over HTTP with the real guards, planner and templates. In memory,
 * and on Postgres too with `EVENT_CALENDAR_TEST_DATABASE_URL`, as `pl-event-calendar-email.spec.ts`.
 *
 * T0 is Wednesday 2027-03-03 10:00 in New York, the zone of a member without a location; their next weekly email goes
 * on Monday 2027-03-08 at 08:00 = 13:00 UTC.
 */

const T0 = new Date('2027-03-03T15:00:00.000Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const LONG_AGO = new Date('2027-01-01T00:00:00.000Z');
const NOW = at(7).toISOString();
const MONDAY_RUN = '2027-03-08T13:05:00.000Z';
/** Friday 2027-03-05: before the member's next weekly send, so it goes right away. */
const SOON = { startDate: new Date('2027-03-05T18:00:00Z'), endDate: new Date('2027-03-05T21:00:00Z') };
const PATH = '/v1/service/calendar-emails/preview';

const ENV: Record<string, string> = {
  EVENT_CALENDAR_IN_APP_ENABLED: 'true',
  EVENT_CALENDAR_EMAIL_ENABLED: 'true',
  EVENT_CALENDAR_EMAIL_DRY_RUN: 'false',
  EVENT_CALENDAR_EMAIL_PREVIEW_ENABLED: 'true',
  ACTIVATION_EMAIL_TOKEN_SECRET: 'calendar-test-secret',
  INTERNAL_SERVICE_SECRET: 'service-secret',
  WEB_API_BASE_URL: 'https://api.test',
  WEB_UI_BASE_URL: 'https://app.test',
};

/** Every table a real run or the scan writes. */
const WRITTEN = [
  'pLEventCalendarEmailState',
  'pLEventCalendarEmailItem',
  'pLEventCalendarEmail',
  'pLEventCalendarEmailSetting',
  'pLEventCalendarChange',
  'pLEventCalendarSnapshot',
  'pLEventCalendarNotice',
  'pLEventCalendarScanState',
  'notificationSetting',
  'activationEmailSend',
];

const url = testDatabaseUrl();
const BACKENDS: [string, () => ScanDatabase][] = [['in memory', memoryDatabase]];
if (url) BACKENDS.push(['on Postgres', () => postgresDatabase(url)]);

describe.each(BACKENDS)('calendar email preview route %s', (name, open) => {
  let database: ScanDatabase;
  let app: INestApplication;
  let base: string;
  let service: PLEventCalendarEmailService;
  let sender: PLEventCalendarEmailSender;
  let scanner: PLEventCalendarScanService;
  const ses = { isEmailServiceEnabled: jest.fn(() => true), sendHtmlEmail: jest.fn() };
  const savedEnv = { ...process.env };
  const db = () => database.prisma;

  beforeAll(async () => {
    process.env = { ...savedEnv, ...ENV };
    database = open();
    // The service is made again for each test (the in-memory database is); the app keeps one door to it.
    @Module({
      controllers: [PLEventCalendarEmailPreviewController],
      providers: [
        {
          provide: PLEventCalendarEmailService,
          useValue: { preview: (uids: string[], now?: Date) => service.preview(uids, now) },
        },
      ],
    })
    class PreviewTestModule {}
    app = await NestFactory.create(PreviewTestModule, { logger: false });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
    await database.close();
    process.env = { ...savedEnv };
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    process.env = { ...savedEnv, ...ENV };
    ses.isEmailServiceEnabled = jest.fn(() => true);
    ses.sendHtmlEmail = jest.fn(async () => ({ MessageId: 'msg' }));
    await database.reset();
    scanner = new PLEventCalendarScanService(db(), { create: jest.fn() } as any, { revalidateTags: jest.fn() } as any);
    sender = new PLEventCalendarEmailSender(db(), ses as any);
    service = new PLEventCalendarEmailService(db(), sender);
    await db().pLEventLocation.create({
      data: { uid: 'lisbon', location: 'Lisbon, Portugal', timezone: 'Europe/Lisbon', updatedAt: LONG_AGO },
    });
    await member('bob');
    await scan(0);
    // The first real run: from here on subscriptions bring emails.
    await service.runInstant(at(1));
    await follow('bob', at(2));
  });

  async function member(uid: string) {
    await db().member.create({ data: { uid, name: `Name ${uid}`, email: `${uid}@example.com` } });
    await db().memberApproval.create({ data: { memberUid: uid, state: 'APPROVED' } });
  }
  const follow = (memberUid: string, createdAt: Date, entityType = 'CITY', entityUid = 'Lisbon') =>
    db().follow.create({ data: { memberUid, entityType, entityUid, createdAt } });
  const event = (uid: string, data: Record<string, unknown> = {}) =>
    db().pLEvent.create({
      data: {
        uid,
        name: `Event ${uid}`,
        slugURL: uid,
        startDate: new Date('2027-04-10T09:00:00.000Z'),
        endDate: new Date('2027-04-10T17:00:00.000Z'),
        isAllDay: false,
        isFeatured: false,
        format: 'IN_PERSON',
        locationUid: 'lisbon',
        tags: ['FA4', 'AI'],
        createdAt: LONG_AGO,
        updatedAt: at(3),
        ...data,
      },
    });
  const scan = (minutes: number) => scanner.scan(at(minutes));

  const post = (body: unknown, auth: string | null = 'Basic service-secret') => {
    const call = request(base).post(PATH);
    return (auth ? call.set('Authorization', auth) : call).send(body as object);
  };
  const preview = async (memberUids: string[], when: string = NOW) => {
    const response = await post({ memberUids, at: when });
    expect(response.status).toBe(200);
    return response.body as { emails: any[]; held: any[] };
  };
  const contents = async () => {
    const tables: Record<string, string[]> = {};
    for (const table of WRITTEN) {
      tables[table] = (await db()[table].findMany({})).map((row: unknown) => JSON.stringify(row)).sort();
    }
    return tables;
  };
  /** The same email, but for the tokens: they carry the second they were issued in. */
  const untokened = (text: string) => text.replace(/token=[\w.%-]+/g, 'token=T');

  describe('who may call it', () => {
    it('no secret or a wrong one: 401', async () => {
      const spy = jest.spyOn(service, 'preview');
      expect((await post({ memberUids: ['bob'] }, null)).status).toBe(401);
      expect((await post({ memberUids: ['bob'] }, 'Basic wrong')).status).toBe(401);
      expect(spy).not.toHaveBeenCalled();
      expect((await post({ memberUids: ['bob'] })).status).toBe(200);
    });

    it.each([undefined, '', 'false', 'True', ' true ', '1'])(
      'the flag is %p, not exactly "true": the 404 of an unknown route, with or without the secret',
      async (value) => {
        if (value === undefined) delete process.env.EVENT_CALENDAR_EMAIL_PREVIEW_ENABLED;
        else process.env.EVENT_CALENDAR_EMAIL_PREVIEW_ENABLED = value;
        const spy = jest.spyOn(service, 'preview');
        const unknown = await request(base).post('/v1/service/no-such-route').send({});
        expect(unknown.status).toBe(404);
        const expected = JSON.parse(JSON.stringify(unknown.body).replace('/v1/service/no-such-route', PATH));
        for (const auth of ['Basic service-secret', null]) {
          const response = await post({ memberUids: ['bob'] }, auth);
          expect(response.status).toBe(404);
          expect(response.body).toEqual(expected);
        }
        expect(spy).not.toHaveBeenCalled();
      }
    );
  });

  describe('the body', () => {
    const uids = (count: number) => Array.from({ length: count }, (_, index) => `m-${index}`);

    it.each<[string, unknown]>([
      ['no body', undefined],
      ['no memberUids', { at: NOW }],
      ['no uid in the list', { memberUids: [] }],
      ['21 uids', { memberUids: uids(21) }],
      ['a blank uid', { memberUids: [' '] }],
      ['a uid that is not text', { memberUids: [1] }],
      ['a time that is not one', { memberUids: ['bob'], at: 'next Monday' }],
      ['a month that is not one', { memberUids: ['bob'], at: '2027-13-08T13:05:00Z' }],
      ['a day that is not in the month', { memberUids: ['bob'], at: '2027-02-30T10:00:00Z' }],
      ['29 February out of a leap year', { memberUids: ['bob'], at: '2027-02-29T10:00:00Z' }],
      ['a year before 2000', { memberUids: ['bob'], at: '1999-12-31T23:59:00Z' }],
      ['year 0000', { memberUids: ['bob'], at: '0000-03-08T13:05:00Z' }],
      ['a year after 2100', { memberUids: ['bob'], at: '2101-01-01T00:00:00Z' }],
      ['a uid with a NUL character', { memberUids: ['bob\u0000'] }],
      ['a uid with a control character', { memberUids: ['bo\u0007b'] }],
      ['a uid with a space inside', { memberUids: ['bo b'] }],
      ['a time without an offset', { memberUids: ['bob'], at: '2027-03-08T13:05:00' }],
      ['a date only', { memberUids: ['bob'], at: '2027-03-08' }],
      ['an unknown key', { memberUids: ['bob'], At: NOW }],
    ])('400 with a text message: %s', async (_what, body) => {
      const spy = jest.spyOn(service, 'preview');
      const response = await post(body);
      expect(response.status).toBe(400);
      expect(response.body.message).toEqual(expect.stringContaining('memberUids must be 1 to 20'));
      expect(spy).not.toHaveBeenCalled();
    });

    it.each(['2000-01-01T00:00:00Z', '2028-02-29T10:00:00Z', '2100-12-31T23:59:00-05:00'])(
      'a real date within 2000 to 2100 passes: %s',
      async (when) => {
        expect((await post({ memberUids: ['ck9_Ab-1'], at: when })).status).toBe(200);
      }
    );

    it('20 uids pass, and an offset in the time is honoured', async () => {
      const spy = jest.spyOn(service, 'preview');
      expect((await post({ memberUids: uids(20), at: '2027-03-08T08:05:00-05:00' })).status).toBe(200);
      expect(spy).toHaveBeenCalledWith(uids(20), new Date(MONDAY_RUN));
    });
  });

  describe('what it answers', () => {
    it('the right-away email, exactly as the real run then sends it', async () => {
      await event('soon', SOON);
      await scan(6);
      const { emails, held } = await preview(['bob']);
      expect(held).toEqual([]);
      expect(emails).toHaveLength(1);
      expect(Object.keys(emails[0]).sort()).toEqual(
        ['html', 'kind', 'memberUid', 'preheader', 'sendKey', 'subject', 'text'].sort()
      );
      expect(emails[0]).toMatchObject({
        memberUid: 'bob',
        kind: 'instant',
        subject: 'New in Lisbon: Event soon, this Friday',
      });
      expect(emails[0].preheader).toBeTruthy();

      await service.runInstant(at(7));
      expect(ses.sendHtmlEmail).toHaveBeenCalledTimes(1);
      const [[sent]] = ses.sendHtmlEmail.mock.calls as any;
      expect(emails[0].subject).toBe(sent.subject);
      expect(untokened(emails[0].html)).toBe(untokened(sent.html));
      expect(untokened(emails[0].text)).toBe(untokened(sent.text));
      const [row] = await db().pLEventCalendarEmail.findMany({});
      expect(row.sendKey).toBe(emails[0].sendKey);
      // Sent: a real run would not send it again, so the preview does not show it.
      expect((await preview(['bob'])).emails).toEqual([]);
    });

    it('its stop links are live, issued now and not at the asked time', async () => {
      await event('soon', SOON);
      await scan(6);
      const before = Math.floor(Date.now() / 1000);
      const [email] = (await preview(['bob'])).emails;
      const token = decodeURIComponent(email.text.match(/Unsubscribe from Lisbon: \S*?token=([^&\s]+)/)[1]);
      const payload = verifyCalendarEmailStopToken(token);
      expect(payload).toMatchObject({ memberUid: 'bob', scope: { kind: 'CITY', value: 'Lisbon' } });
      expect(payload.iat).toBeGreaterThanOrEqual(before);
      expect(payload.iat).toBeLessThanOrEqual(Math.ceil(Date.now() / 1000));
    });

    it('"at" on the member’s Monday from 08:00 shows the weekly email; before it, nothing', async () => {
      await event('later');
      await scan(6);
      expect((await preview(['bob'])).emails).toEqual([]);
      expect((await preview(['bob'], '2027-03-08T12:59:00Z')).emails).toEqual([]);
      const { emails } = await preview(['bob'], MONDAY_RUN);
      expect(emails).toEqual([
        expect.objectContaining({
          memberUid: 'bob',
          kind: 'weekly',
          sendKey: 'weekly:2027-W10',
          subject: 'This week in your calendars: 1 new event',
        }),
      ]);
      expect((await preview(['bob'], '2027-03-09T05:00:00Z')).emails).toEqual([]);
    });

    it('an email whose key a real run claimed is not shown, also with items still open', async () => {
      await event('later');
      await scan(6);
      const [email] = (await preview(['bob'], MONDAY_RUN)).emails;
      await db().pLEventCalendarEmail.create({
        data: { memberUid: 'bob', sendKey: email.sendKey, status: 'SENT', events: 1, createdAt: at(7) },
      });
      expect((await preview(['bob'], MONDAY_RUN)).emails).toEqual([]);
    });

    it('only the members asked for, in every kind of email', async () => {
      await member('cat');
      await follow('cat', at(2));
      for (const uid of ['a', 'b', 'c', 'd']) await event(uid, SOON);
      await scan(6);
      expect(new Set((await preview(['cat'])).emails.map((email) => email.memberUid))).toEqual(new Set(['cat']));
      expect((await preview(['cat'])).held).toEqual([{ memberUid: 'cat', eventUid: 'd' }]);
      const weekly = await preview(['cat'], '2027-03-05T13:05:00Z');
      expect(weekly.emails.every((email) => email.memberUid === 'cat')).toBe(true);
      // A real run holds each member's fourth: the combined email of the one asked for.
      await service.runInstant(at(7));
      const { emails } = await preview(['bob'], at(8).toISOString());
      expect(emails.map(({ memberUid, kind }) => ({ memberUid, kind }))).toEqual([
        { memberUid: 'bob', kind: 'combined' },
      ]);
      await event('later');
      await scan(9);
      const monday = await preview(['bob'], MONDAY_RUN);
      expect(monday.emails.filter((email) => email.kind === 'weekly').map((email) => email.memberUid)).toEqual(['bob']);
      expect(monday.emails.every((email) => email.memberUid === 'bob')).toBe(true);
    });

    it('a member with nothing to get, and one nobody knows: an empty list', async () => {
      await member('dan');
      await event('soon', SOON);
      await scan(6);
      expect(await preview(['dan', 'nobody'])).toEqual({ emails: [], held: [] });
    });

    it('works in a dry run and with the emails off: it has its own switch', async () => {
      await event('soon', SOON);
      await scan(6);
      process.env.EVENT_CALENDAR_EMAIL_DRY_RUN = 'true';
      expect((await preview(['bob'])).emails).toHaveLength(1);
      process.env.EVENT_CALENDAR_EMAIL_ENABLED = 'false';
      expect((await preview(['bob'])).emails).toHaveLength(1);
    });
  });

  describe('the rules of a real run', () => {
    it('a subscription from before the first real run brings nothing', async () => {
      await member('old');
      await follow('old', LONG_AGO);
      // As if the scan had written an item for old too: the preview asks the rule again.
      await event('soon', SOON);
      await scan(6);
      const [item] = await db().pLEventCalendarEmailItem.findMany({});
      await db().pLEventCalendarEmailItem.create({
        data: { memberUid: 'old', eventUid: 'soon', changeUid: item.changeUid, createdAt: at(6) },
      });
      expect((await preview(['old', 'bob'])).emails.map((email) => email.memberUid)).toEqual(['bob']);
    });

    it('before the first real run: nothing for anybody', async () => {
      await event('soon', SOON);
      await scan(6);
      expect((await preview(['bob'])).emails).toHaveLength(1);
      await db().pLEventCalendarEmailState.updateMany({ where: { id: 1 }, data: { emailSendingStartedAt: null } });
      expect((await preview(['bob'])).emails).toEqual([]);
    });

    it('a calendar made private: its owner sees its name, its follower gets nothing', async () => {
      await member('ann');
      await member('cat');
      await db().pLEventCalendar.create({
        data: {
          uid: 'anns',
          ownerUid: 'ann',
          name: 'Ann’s secret plan',
          focus: [],
          city: ['Lisbon'],
          host: [],
          topic: [],
          visibility: 'MEMBERS',
          createdAt: LONG_AGO,
          ownerNotifiedAt: at(2),
        },
      });
      await follow('cat', at(2), 'EVENT_CALENDAR', 'anns');
      await follow('bob', at(2), 'EVENT_CALENDAR', 'anns');
      await event('soon', SOON);
      await scan(6);
      expect((await preview(['cat'])).emails).toHaveLength(1);
      await db().pLEventCalendar.update({ where: { uid: 'anns' }, data: { visibility: 'PRIVATE' } });
      const { emails } = await preview(['ann', 'bob', 'cat']);
      const by = new Map(emails.map((email) => [email.memberUid, email]));
      expect([...by.keys()].sort()).toEqual(['ann', 'bob']);
      expect(by.get('ann').html).toContain('secret plan');
      // Bob gets the event through Lisbon: the private calendar is not named to him.
      expect(JSON.stringify(by.get('bob'))).not.toContain('secret plan');
    });
  });

  describe('read-only', () => {
    it('right away, held, combined and weekly: no row changes, no lock, no claim, no SES call', async () => {
      for (const uid of ['a', 'b', 'c', 'd']) await event(uid, SOON);
      await scan(6);
      await service.runInstant(at(7));
      await event('later');
      for (const uid of ['e', 'f']) await event(uid, SOON);
      await scan(9);
      // One with nothing to tell any more, which a real run would close.
      await db().pLEvent.update({ where: { uid: 'e' }, data: { isDeleted: true } });
      ses.sendHtmlEmail.mockClear();
      ses.isEmailServiceEnabled.mockClear();
      const before = await contents();
      expect(before.pLEventCalendarEmailItem.length).toBeGreaterThan(4);
      const claim = jest.spyOn(sender, 'claim');
      const send = jest.spyOn(sender, 'send');
      const statements = jest.spyOn(service as any, 'start');

      const today = await preview(['bob'], at(10).toISOString());
      expect(today.emails.map((email) => email.kind)).toEqual(['combined']);
      expect(today.held).toEqual([{ memberUid: 'bob', eventUid: 'f' }]);
      // 5 days ahead: a real run would also close everything as a long gap.
      const monday = await preview(['bob'], MONDAY_RUN);
      expect(monday.emails.map((email) => email.kind)).toContain('weekly');

      expect(await contents()).toEqual(before);
      for (const spy of [claim, send, statements]) expect(spy).not.toHaveBeenCalled();
      expect(ses.sendHtmlEmail).not.toHaveBeenCalled();
      expect(ses.isEmailServiceEnabled).not.toHaveBeenCalled();

      // The positive twin: a real run at the same time does change them.
      await service.runInstant(at(10));
      expect(await contents()).not.toEqual(before);
    });

    it('does not take the lock of the runs: it asks for none', async () => {
      await event('soon', SOON);
      await scan(6);
      const asked: string[] = [];
      const real = db().$transaction.bind(db());
      jest.spyOn(db(), '$transaction').mockImplementation(((run: any, options: any) =>
        real(
          (tx: any) =>
            run(
              new Proxy(tx, {
                get: (target, key) =>
                  key === '$queryRaw' || key === '$executeRaw'
                    ? (query: any, ...values: unknown[]) => {
                        asked.push((query.strings ?? query).join('?'));
                        return target[key](query, ...values);
                      }
                    : target[key],
              })
            ),
          options
        )) as any);
      expect((await preview(['bob'])).emails).toHaveLength(1);
      expect(asked[0]).toBe('SET TRANSACTION READ ONLY');
      expect(asked.join('\n')).not.toMatch(/lock/i);
      await service.runInstant(at(7));
      expect(asked.join('\n')).toMatch(/pg_try_advisory_xact_lock/);
    });

    (name === 'on Postgres' ? it : it.skip)('the database refuses a write a plan would make', async () => {
      await event('soon', SOON);
      await scan(6);
      const before = await contents();
      jest.spyOn(recipients, 'calendarChangeMatches').mockImplementation(async (tx: any) => {
        await tx.pLEventCalendarEmailItem.updateMany({ data: { weeklyClosedAt: at(7) } });
        return [];
      });
      await expect(service.preview(['bob'], at(7))).rejects.toThrow(/read-only transaction/);
      expect(await contents()).toEqual(before);
    });
  });

  it('logs one info line with counts only', async () => {
    await event('soon', SOON);
    await scan(6);
    const logger = (service as any).logger;
    const lines: unknown[][] = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose']) {
      jest.spyOn(logger, level).mockImplementation((...args: unknown[]) => void lines.push([level, ...args]));
    }
    await preview(['bob', 'nobody']);
    expect(lines).toEqual([['log', 'info', 'Calendar email preview for a service caller: 2 member uids, 1 emails']]);
  });
});
