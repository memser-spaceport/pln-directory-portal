// The services' own imports reach heavy graphs; the scan only calls `create`.
jest.mock('../push-notifications/push-notifications.service', () => ({ PushNotificationsService: class {} }));

import { verifyCalendarUpdateEmailStopToken } from '../activation-emails/activation-email-token.util';
import { calendarUpdateEmail, CALENDAR_EMAIL_MAX_EVENTS, CalendarEmailEntry } from './pl-event-calendar-email';
import { PLEventCalendarEmailService } from './pl-event-calendar-email.service';
import * as switches from './pl-event-calendar-notifications.constants';
import { PLEventCalendarScanService } from './pl-event-calendar-scan.service';
import { PLEventCalendarsService } from './pl-event-calendars.service';
import { memoryDatabase, postgresDatabase, ScanDatabase, testDatabaseUrl } from './fixtures/calendar-scan-harness';

/**
 * LAB-3751 stage 2: the daily calendar update email. The scenarios run in memory, and on a real Postgres too with
 * `EVENT_CALENDAR_TEST_DATABASE_URL` (docs/EVENTS.md): the advisory lock and the unique day claim are the database's.
 */

const T0 = new Date('2027-03-01T10:00:00.000Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const LONG_AGO = new Date('2027-01-01T00:00:00.000Z');
const DAY = 24 * 60;
/** 14:00 UTC, the daily run, `days` after T0's day. */
const runAt = (days = 0) => at(days * DAY + 4 * 60);

const ENV: Record<string, string> = {
  EVENT_CALENDAR_IN_APP_ENABLED: 'true',
  EVENT_CALENDAR_EMAIL_ENABLED: 'true',
  EVENT_CALENDAR_EMAIL_DRY_RUN: 'false',
  ACTIVATION_EMAIL_TOKEN_SECRET: 'calendar-test-secret',
  WEB_API_BASE_URL: 'https://api.test',
  WEB_UI_BASE_URL: 'https://app.test',
};

const url = testDatabaseUrl();
const BACKENDS: [string, () => ScanDatabase][] = [['in memory', memoryDatabase]];
if (url) BACKENDS.push(['on Postgres', () => postgresDatabase(url)]);

type Mail = { to: string[]; subject: string; html: string; text: string; headers: Record<string, string>; maxRetries?: number };

describe.each(BACKENDS)('calendar update email %s', (_name, open) => {
  let database: ScanDatabase;
  let mails: Mail[];
  let ses: { isEmailServiceEnabled: jest.Mock; sendHtmlEmail: jest.Mock };
  let scanner: PLEventCalendarScanService;
  let emails: PLEventCalendarEmailService;
  const db = () => database.prisma;
  const savedEnv = { ...process.env };

  beforeAll(() => {
    database = open();
  });
  afterAll(async () => {
    process.env = { ...savedEnv };
    await database.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await database.reset();
    process.env = { ...savedEnv, ...ENV };
    mails = [];
    ses = {
      isEmailServiceEnabled: jest.fn(() => true),
      sendHtmlEmail: jest.fn(async (mail: Mail) => {
        mails.push(mail);
        return { MessageId: `msg-${mails.length}` };
      }),
    };
    scanner = new PLEventCalendarScanService(db(), { create: jest.fn() } as any);
    emails = newEmails();
    await gathering('lisbon', 'Lisbon, Portugal', 'Europe/Lisbon');
    await gathering('berlin', 'Berlin', 'Europe/Berlin');
    await member('bob');
    await scan(0);
    // The first real run: from here on subscriptions bring emails.
    await emails.run(at(1));
    await follow('bob', 'CITY', 'lisbon', at(2));
  });

  function newEmails() {
    const service = new PLEventCalendarEmailService(db(), ses as any);
    (service as any).pause = jest.fn(async () => undefined);
    return service;
  }

  const gathering = (uid: string, location: string, timezone: string | null = null) =>
    db().pLEventLocation.create({ data: { uid, location, timezone, updatedAt: LONG_AGO } });

  async function member(uid: string, data: Record<string, unknown> = {}) {
    await db().member.create({ data: { uid, name: `Name ${uid}`, email: `${uid}@example.com`, ...data } });
    await db().memberApproval.create({ data: { memberUid: uid, state: 'APPROVED' } });
    return uid;
  }

  const follow = (memberUid: string, entityType: string, entityUid: string, createdAt = LONG_AGO) =>
    db().follow.create({ data: { memberUid, entityType, entityUid, createdAt } });

  const calendar = (uid: string, ownerUid: string, data: Record<string, unknown> = {}) =>
    db().pLEventCalendar.create({
      data: {
        uid,
        ownerUid,
        name: `Calendar ${uid}`,
        focus: [],
        city: ['Lisbon'],
        host: [],
        topic: [],
        visibility: 'PRIVATE',
        createdAt: LONG_AGO,
        ...data,
      },
    });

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
        updatedAt: LONG_AGO,
        ...data,
      },
    });

  const edit = (uid: string, minutes: number, data: Record<string, unknown>) =>
    db().pLEvent.update({ where: { uid }, data: { ...data, updatedAt: at(minutes) } });

  const scan = (minutes: number) => scanner.scan(at(minutes));
  /** Scans often enough between two moments that the next one is no gap. */
  async function keepScanning(from: number, to: number) {
    for (let minutes = from + 30; minutes < to; minutes += 30) await scan(minutes);
  }

  /** An event the scan knows, learned before bob subscribed: no item for it. */
  async function known(uid: string, data: Record<string, unknown> = {}) {
    await event(uid, data);
    await scan(3);
  }

  /** "title | text" per card, from the text part. */
  const cards = (mail: Mail) => {
    const lines = mail.text.split('\n');
    return lines.flatMap((line, index) =>
      /^(View event|View calendars): /.test(line) ? [`${lines[index - 2]} | ${lines[index - 1]}`] : []
    );
  };
  const items = () => db().pLEventCalendarEmailItem.findMany({ orderBy: { createdAt: 'asc' } });
  const rows = () => db().pLEventCalendarEmail.findMany();

  describe('what an email says', () => {
    it('a new event reaches a subscriber at the next run, once, with the stop link and headers', async () => {
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      expect(await items()).toEqual([expect.objectContaining({ memberUid: 'bob', eventUid: 'fresh', closedAt: null })]);

      expect(await emails.run(runAt())).toMatchObject({ outcome: 'ran', members: ['bob'], sent: 1 });
      expect(mails).toHaveLength(1);
      const [mail] = mails;
      expect(mail.to).toEqual(['bob@example.com']);
      expect(mail.subject).toBe('New event: Event fresh');
      expect(cards(mail)).toEqual(['New event: Event fresh | Apr 10 in Lisbon.']);
      expect(mail.text).toContain('View event: https://app.test/events/all?event=fresh&utm_source=calendar_update_email');
      expect(mail.maxRetries).toBe(0);
      expect(mail.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
      const header = mail.headers['List-Unsubscribe'].match(
        /^<https:\/\/api\.test\/v1\/calendar-update-emails\/stop\?token=([^>]+)>$/
      );
      expect(verifyCalendarUpdateEmailStopToken(decodeURIComponent(header![1])).memberUid).toBe('bob');
      expect(mail.text).toContain('https://app.test/settings/email/calendar-updates/stop?token=');
      expect(mail.text).toContain('You received this email because you subscribed to or created an event calendar.');

      const [row] = await rows();
      expect(row).toMatchObject({ memberUid: 'bob', day: '2027-03-01', status: 'SENT', events: 1, sesMessageId: 'msg-1' });
      expect(await items()).toEqual([expect.objectContaining({ emailUid: row.uid, closedAt: runAt() })]);

      expect(await emails.run(at(4 * 60 + 5))).toMatchObject({ members: [], sent: 0 });
      expect(await emails.run(runAt(1))).toMatchObject({ members: [], sent: 0 });
      expect(mails).toHaveLength(1);
    });

    it('a member in three matching calendars hears of the event once', async () => {
      await follow('bob', 'FOCUS_AREA', 'FA4', at(2));
      await calendar('mine', 'bob', { ownerNotifiedAt: at(2) });
      await member('ann');
      await calendar('shared', 'ann', { visibility: 'MEMBERS', ownerNotified: false });
      await follow('bob', 'EVENT_CALENDAR', 'shared', at(2));
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      expect((await items()).map((item: any) => item.memberUid)).toEqual(['bob']);
      await emails.run(runAt());
      expect(mails.map(cards)).toEqual([['New event: Event fresh | Apr 10 in Lisbon.']]);
    });

    it('two date changes are one line: what bob knew against the event now', async () => {
      await known('e');
      await edit('e', 4, { startDate: new Date('2027-04-12T09:00:00Z'), endDate: new Date('2027-04-12T17:00:00Z') });
      await scan(7);
      await edit('e', 8, { startDate: new Date('2027-04-14T09:00:00Z'), endDate: new Date('2027-04-14T17:00:00Z') });
      await scan(11);
      expect(await items()).toHaveLength(2);
      await emails.run(runAt());
      expect(mails.map(cards)).toEqual([['Event e has a new date | Now Apr 14 in Lisbon.']]);
      expect((await items()).every((item: any) => item.emailUid && item.closedAt)).toBe(true);
    });

    it('a new event changed later is still "new", with what it is now', async () => {
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      await edit('fresh', 7, { locationUid: 'berlin' });
      await scan(10);
      await emails.run(runAt());
      expect(mails.map(cards)).toEqual([['New event: Event fresh | Apr 10 in Berlin.']]);
    });

    it('added then removed, and changed back, are nothing: no email, the items close', async () => {
      await event('gone', { updatedAt: at(3) });
      await known('back');
      await scan(6);
      await edit('gone', 7, { isDeleted: true });
      await edit('back', 7, { startDate: new Date('2027-04-12T09:00:00Z'), endDate: new Date('2027-04-12T17:00:00Z') });
      await scan(10);
      await edit('back', 11, { startDate: new Date('2027-04-10T09:00:00Z'), endDate: new Date('2027-04-10T17:00:00Z') });
      await scan(14);
      expect(await items()).toHaveLength(4);
      expect(await emails.run(runAt())).toMatchObject({ members: [], sent: 0 });
      expect(mails).toEqual([]);
      expect(await rows()).toEqual([]);
      expect((await items()).map((item: any) => [item.emailUid, item.closedAt])).toEqual(
        Array(4).fill([null, runAt()])
      );
    });

    it('a removed event says "was removed from Events" and links the calendars, not the event', async () => {
      await known('r');
      await edit('r', 4, { isDeleted: true });
      await scan(7);
      await emails.run(runAt());
      expect(mails.map(cards)).toEqual([['Event r was removed from Events | It was listed for Apr 10 in Lisbon.']]);
      expect(mails[0].text).toContain('View calendars: https://app.test/events/calendars?utm_source=');
      expect(mails[0].text).not.toContain('event=r');
    });

    it('a removal is nothing once a copy of the event is on the page; the copy is told as new', async () => {
      await known('r');
      await edit('r', 4, { isDeleted: true });
      await scan(7);
      await event('copy', { name: 'Event r', updatedAt: at(8) });
      await scan(11);
      await emails.run(runAt());
      expect(mails.map(cards)).toEqual([['New event: Event r | Apr 10 in Lisbon.']]);
    });

    it('an event that is over by the run is dropped, new or removed', async () => {
      await event('today', { startDate: at(30), endDate: at(60), updatedAt: at(3) });
      await known('ending', { startDate: at(40), endDate: at(90) });
      await scan(6);
      await edit('ending', 7, { isDeleted: true });
      await scan(10);
      expect(await items()).toHaveLength(2);
      expect(await emails.run(runAt())).toMatchObject({ members: [] });
      expect(mails).toEqual([]);
      expect((await items()).every((item: any) => item.closedAt)).toBe(true);
    });

    it('an event back in review waits; approved again, it goes the next day', async () => {
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      await edit('fresh', 7, { status: 'PENDING' });
      await emails.run(runAt());
      expect(mails).toEqual([]);
      expect(await items()).toEqual([expect.objectContaining({ closedAt: null })]);
      await edit('fresh', 5 * 60, { status: 'APPROVED' });
      await emails.run(runAt(1));
      expect(mails.map(cards)).toEqual([['New event: Event fresh | Apr 10 in Lisbon.']]);
    });

    it('soonest event first; more than 10 events show 10 and "and N more"', async () => {
      for (let day = 14; day >= 1; day -= 1) {
        const date = `2027-04-${String(day).padStart(2, '0')}`;
        await event(`e${day}`, {
          startDate: new Date(`${date}T09:00:00Z`),
          endDate: new Date(`${date}T17:00:00Z`),
          updatedAt: at(3),
        });
      }
      await scan(6);
      expect(await emails.run(runAt())).toMatchObject({ sent: 1 });
      const [mail] = mails;
      expect(mail.subject).toBe('14 updates to events in your calendars');
      expect(cards(mail)).toHaveLength(CALENDAR_EMAIL_MAX_EVENTS);
      expect(cards(mail)[0]).toBe('New event: Event e1 | Apr 1 in Lisbon.');
      expect(cards(mail)[9]).toBe('New event: Event e10 | Apr 10 in Lisbon.');
      expect(mail.text).toContain('and 4 more: https://app.test/events/calendars?');
      expect((await rows())[0].events).toBe(14);
    });

    it('names no calendar: not in the subject, the html, the text or the headers', async () => {
      await calendar('secret-uid', 'bob', { name: 'Secret Plans', ownerNotifiedAt: at(2) });
      await follow('bob', 'CITY', 'berlin', at(2));
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      await emails.run(runAt());
      expect(mails).toHaveLength(1);
      const all = JSON.stringify(mails);
      expect(all).not.toMatch(/Secret Plans|secret-uid|Calendar /);
    });
  });

  describe('who gets it', () => {
    it('only subscriptions from the first real run on (Q2): an older follower gets nothing', async () => {
      await member('ann');
      await follow('ann', 'CITY', 'lisbon', LONG_AGO);
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      await emails.run(runAt());
      expect(mails.map((mail) => mail.to[0])).toEqual(['bob@example.com']);
    });

    it('the one place that decides it can let every subscription count', async () => {
      jest.spyOn(switches, 'calendarEmailSubscribedFrom').mockReturnValue(undefined);
      await member('ann');
      await follow('ann', 'CITY', 'lisbon', LONG_AGO);
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      await emails.run(runAt());
      expect(mails.map((mail) => mail.to[0]).sort()).toEqual(['ann@example.com', 'bob@example.com']);
    });

    it('nobody counts before the first real run: a dry run on a new database sets no start', async () => {
      await db().pLEventCalendarEmailState.deleteMany({});
      process.env.EVENT_CALENDAR_EMAIL_DRY_RUN = 'true';
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      expect(await emails.run(runAt())).toMatchObject({ outcome: 'dry-run', members: [] });
      expect(await db().pLEventCalendarEmailState.findMany()).toEqual([]);
    });

    it('an owner: a calendar turned on after the first run counts, an older one does not', async () => {
      await member('olga');
      await member('oleg');
      await calendar('old', 'olga', { city: ['Berlin'] });
      await calendar('new', 'oleg', { city: ['Berlin'], ownerNotifiedAt: at(2) });
      await event('fresh', { locationUid: 'berlin', updatedAt: at(3) });
      await scan(6);
      await emails.run(runAt());
      expect(mails.map((mail) => mail.to[0])).toEqual(['oleg@example.com']);
    });

    it('turning the owner notices back on stores when, once', async () => {
      await member('olga');
      await calendar('c', 'olga');
      const calendars = new PLEventCalendarsService(db());
      await calendars.unfollow('olga', { type: 'EVENT_CALENDAR', value: 'c' } as any);
      expect((await db().pLEventCalendar.findUnique({ where: { uid: 'c' } })).ownerNotifiedAt).toBeNull();
      await calendars.follow('olga', { type: 'EVENT_CALENDAR', value: 'c' } as any);
      const first = (await db().pLEventCalendar.findUnique({ where: { uid: 'c' } })).ownerNotifiedAt;
      expect(first).toBeInstanceOf(Date);
      await calendars.follow('olga', { type: 'EVENT_CALENDAR', value: 'c' } as any);
      expect((await db().pLEventCalendar.findUnique({ where: { uid: 'c' } })).ownerNotifiedAt).toEqual(first);
    });

    it('unsubscribed between the scan and the run: nothing, the item closes', async () => {
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      await db().follow.deleteMany({ where: { memberUid: 'bob' } });
      await emails.run(runAt());
      expect(mails).toEqual([]);
      expect(await items()).toEqual([expect.objectContaining({ closedAt: runAt(), emailUid: null })]);
    });

    it('preference off: no email, the items close, and turning it on sends no backlog', async () => {
      await db().notificationSetting.create({ data: { memberUid: 'bob', calendarUpdateEmailsEnabled: false } });
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      await emails.run(runAt());
      expect(mails).toEqual([]);
      expect(await items()).toEqual([expect.objectContaining({ closedAt: runAt() })]);
      await db().notificationSetting.updateMany({ where: { memberUid: 'bob' }, data: { calendarUpdateEmailsEnabled: true } });
      await emails.run(runAt(1));
      expect(mails).toEqual([]);
    });

    it.each<[string, Record<string, unknown>]>([
      ['no email', { email: null }],
      ['an inactive email', { hasInactiveEmail: true }],
      ['a service account', { isServiceAccount: true }],
    ])('%s: nothing', async (_what, data) => {
      await member('cat', data);
      await follow('cat', 'CITY', 'lisbon', at(2));
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      await emails.run(runAt());
      expect(mails.map((mail) => mail.to[0])).toEqual(['bob@example.com']);
    });

    it('not held back by the activation 7-day gap, and it adds no activation send', async () => {
      await db().activationEmailSend.create({
        data: { uid: 'act-1', memberUid: 'bob', kind: 'member-viewers', sentAt: at(-60) },
      });
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      await emails.run(runAt());
      expect(mails).toHaveLength(1);
      expect(await db().activationEmailSend.findMany()).toHaveLength(1);
    });
  });

  describe('once a day, at most once', () => {
    it('a later change waits for the next day when today’s email went', async () => {
      await event('first', { updatedAt: at(3) });
      await scan(6);
      await emails.run(runAt());
      await keepScanning(6, 4 * 60 + 20);
      await event('second', { updatedAt: at(4 * 60 + 10) });
      await scan(4 * 60 + 20);
      await emails.run(at(4 * 60 + 30));
      expect(mails).toHaveLength(1);
      await emails.run(runAt(1));
      expect(mails.map(cards)).toEqual([
        ['New event: Event first | Apr 10 in Lisbon.'],
        ['New event: Event second | Apr 10 in Lisbon.'],
      ]);
    });

    it('two runs at once send one email', async () => {
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      const second = newEmails();
      const results = await Promise.all([emails.run(runAt()), second.run(runAt())]);
      expect(mails).toHaveLength(1);
      expect(results.reduce((sum, result) => sum + result.sent, 0)).toBe(1);
      expect(await rows()).toHaveLength(1);
    });

    it('a dry run writes nothing a real run needs; the real run the same day sends once', async () => {
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      const state = await db().pLEventCalendarEmailState.findUnique({ where: { id: 1 } });
      process.env.EVENT_CALENDAR_EMAIL_DRY_RUN = 'True';
      expect(await emails.run(runAt())).toMatchObject({ outcome: 'dry-run', members: ['bob'], sent: 0 });
      expect(ses.sendHtmlEmail).not.toHaveBeenCalled();
      expect(await rows()).toEqual([]);
      expect(await items()).toEqual([expect.objectContaining({ closedAt: null, emailUid: null })]);
      expect(await db().pLEventCalendarEmailState.findUnique({ where: { id: 1 } })).toEqual(state);

      process.env.EVENT_CALENDAR_EMAIL_DRY_RUN = 'false';
      expect(await emails.run(at(4 * 60 + 1))).toMatchObject({ outcome: 'ran', sent: 1 });
      expect(await emails.run(at(4 * 60 + 2))).toMatchObject({ sent: 0 });
      expect(mails).toHaveLength(1);
    });

    it('a crash after the claim: the CLAIMED row counts as sent, its items are never sent again', async () => {
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      const crashing = newEmails();
      (crashing as any).deliver = jest.fn(async () => {
        throw new Error('pod stopped');
      });
      await expect(crashing.run(runAt())).rejects.toThrow('pod stopped');
      const [row] = await rows();
      expect(row.status).toBe('CLAIMED');
      expect(await items()).toEqual([expect.objectContaining({ emailUid: row.uid, closedAt: runAt() })]);

      await emails.run(at(4 * 60 + 5));
      await emails.run(runAt(1));
      expect(mails).toEqual([]);
    });

    it('SES may have it (a 5xx): no retry, kept as CLAIMED, never sent again', async () => {
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      ses.sendHtmlEmail.mockRejectedValueOnce(Object.assign(new Error('Service Unavailable'), { statusCode: 503 }));
      expect(await emails.run(runAt())).toMatchObject({ unconfirmed: 1, sent: 0 });
      expect(ses.sendHtmlEmail).toHaveBeenCalledTimes(1);
      expect((await rows())[0]).toMatchObject({ status: 'CLAIMED', error: 'Service Unavailable' });
      await emails.run(runAt(1));
      expect(ses.sendHtmlEmail).toHaveBeenCalledTimes(1);
    });

    it('SES refused it before taking it: tried again, sent once', async () => {
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      const throttled = Object.assign(new Error('Rate exceeded'), { statusCode: 400, code: 'Throttling' });
      ses.sendHtmlEmail.mockRejectedValueOnce(throttled).mockRejectedValueOnce(throttled);
      expect(await emails.run(runAt())).toMatchObject({ sent: 1, failed: 0 });
      expect(ses.sendHtmlEmail).toHaveBeenCalledTimes(3);
      expect(mails).toHaveLength(1);
      expect((await rows())[0]).toMatchObject({ status: 'SENT', sesMessageId: 'msg-1' });
    });

    it('refused on every try: FAILED, and the event goes with the next day’s email', async () => {
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      ses.sendHtmlEmail.mockRejectedValue(Object.assign(new Error('Rate exceeded'), { statusCode: 400 }));
      expect(await emails.run(runAt())).toMatchObject({ failed: 1, sent: 0 });
      expect(ses.sendHtmlEmail).toHaveBeenCalledTimes(3);
      expect((await rows())[0]).toMatchObject({ status: 'FAILED', error: 'Rate exceeded' });
      expect(await items()).toEqual([expect.objectContaining({ closedAt: null, emailUid: null })]);

      ses.sendHtmlEmail.mockImplementation(async (mail: Mail) => {
        mails.push(mail);
        return { MessageId: 'later' };
      });
      await emails.run(runAt(1));
      expect(mails.map(cards)).toEqual([['New event: Event fresh | Apr 10 in Lisbon.']]);
    });

    it('IS_EMAIL_ENABLED off: a preview file, no SES call, and it counts as sent', async () => {
      ses.isEmailServiceEnabled.mockReturnValue(false);
      await event('fresh', { updatedAt: at(3) });
      await scan(6);
      expect(await emails.run(runAt())).toMatchObject({ previews: 1, sent: 0 });
      expect(ses.sendHtmlEmail).not.toHaveBeenCalled();
      expect((await rows())[0].status).toBe('PREVIEW');
      await emails.run(runAt(1));
      expect(ses.sendHtmlEmail).not.toHaveBeenCalled();
    });

    it('no backlog: changes older than two days, or found while the email was off, are not sent', async () => {
      await event('old', { updatedAt: at(3) });
      await scan(6);
      process.env.EVENT_CALENDAR_EMAIL_ENABLED = 'false';
      expect(await emails.run(runAt())).toMatchObject({ outcome: 'off' });
      await keepScanning(6, 60);
      await event('unseen', { updatedAt: at(50) });
      await scan(60);
      expect(await items()).toHaveLength(1);

      process.env.EVENT_CALENDAR_EMAIL_ENABLED = 'true';
      await emails.run(runAt(3));
      expect(mails).toEqual([]);
      expect(await items()).toEqual([expect.objectContaining({ closedAt: runAt(3), emailUid: null })]);
    });

    it('switched off, the run touches no table', async () => {
      process.env.EVENT_CALENDAR_EMAIL_ENABLED = 'false';
      const spy = jest.spyOn(db(), '$transaction');
      expect(await emails.run(runAt())).toMatchObject({ outcome: 'off' });
      expect(spy).not.toHaveBeenCalled();
    });
  });
});

describe('calendar update email template', () => {
  const savedEnv = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example';
  });
  afterAll(() => {
    process.env = { ...savedEnv };
  });

  const state = (name: string) => ({
    name,
    startDate: '2027-04-10T09:00:00.000Z',
    endDate: '2027-04-10T17:00:00.000Z',
    isAllDay: false,
    timezone: 'UTC',
    city: 'Lisbon',
    online: false,
    address: null,
    facets: { focus: [], city: ['Lisbon'], host: [], topic: [] },
  });
  const entry = (uid: string, name = `Event ${uid}`): CalendarEmailEntry => ({
    eventUid: uid,
    kind: 'NEW',
    fields: [],
    before: null,
    after: state(name),
  });

  it('escapes event names and builds every link on WEB_UI_BASE_URL', () => {
    const email = calendarUpdateEmail({
      memberName: 'Ada <b>Lovelace</b>',
      entries: [entry('a', 'Demo <script>x</script> & Co')],
      stopUrl: 'https://ui.example/settings/email/calendar-updates/stop?token=t',
    });
    expect(email.html).not.toContain('<script>x');
    expect(email.html).toContain('Demo &lt;script&gt;x&lt;/script&gt; &amp; Co');
    const hrefs = [...email.html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
    expect(hrefs.filter((href) => !href.startsWith('https://ui.example/'))).toEqual([
      expect.stringMatching(/^https:\/\/fonts\.googleapis\.com\//),
    ]);
    expect(email.html).toContain('You received this email because you subscribed to or created an event calendar.');
  });

  it('exactly 10 events: no "and N more"', () => {
    const email = calendarUpdateEmail({
      memberName: null,
      entries: Array.from({ length: 10 }, (_v, index) => entry(`e${index}`)),
      stopUrl: 'https://ui.example/stop',
    });
    expect(email.text).not.toContain('more:');
    expect(email.text.startsWith('Hi there,')).toBe(true);
  });

  it('refuses to render an email with no event', () => {
    expect(() => calendarUpdateEmail({ memberName: null, entries: [], stopUrl: 'x' })).toThrow();
  });
});
