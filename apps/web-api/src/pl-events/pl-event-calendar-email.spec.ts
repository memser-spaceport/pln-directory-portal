// The services' own imports reach heavy graphs; the scan only calls `create`.
jest.mock('../push-notifications/push-notifications.service', () => ({ PushNotificationsService: class {} }));
jest.mock('../utils/cache/cache.service', () => ({ CacheService: class {} }));
// The AWS SDK itself, under the real AwsService: "SES is never called" is checked on the SES client, not on a wrapper.
jest.mock('aws-sdk', () => {
  const sendRawEmail = jest.fn();
  const SES = jest.fn(() => ({ sendRawEmail }));
  return { __esModule: true, default: { SES, S3: jest.fn() }, SES, sendRawEmail };
});

import { AwsService } from '../utils/aws/aws.service';

import { verifyCalendarEmailStopToken } from '../activation-emails/activation-email-token.util';
import {
  beforeNextWeekly,
  finalEntry,
  instantRule,
  PLEventCalendarEmailService,
} from './pl-event-calendar-email.service';
import { combinedEmail, newEventEmail, updatedEventEmail, weeklyEmail } from './pl-event-calendar-email';
import { FAILED_KEY_MARK, PLEventCalendarEmailSender } from './pl-event-calendar-email-sender';
import moment from 'moment-timezone';
import { memberEmailZone, nextWeeklySend, thisWeeklySend, weeklyWindow } from './pl-event-calendar-email-timing';
import * as switches from './pl-event-calendar-notifications.constants';
import * as recipients from './pl-event-calendar-recipients';
import * as tokens from '../activation-emails/activation-email-token.util';
import { PLEventCalendarScanService } from './pl-event-calendar-scan.service';
import { PLEventCalendarsService } from './pl-event-calendars.service';
import { CalendarUpdateEmailPreferenceService } from './calendar-update-email-preference.service';
import { memoryDatabase, postgresDatabase, ScanDatabase, testDatabaseUrl } from './fixtures/calendar-scan-harness';

/**
 * LAB-3751 stage 2: the calendar emails. Right away (S1 new, S2 changed or removed), the combined email past the
 * day's cap, and the weekly email (S3). The scenarios run in memory, and on a real Postgres too with
 * `EVENT_CALENDAR_TEST_DATABASE_URL` (docs/EVENTS.md): the advisory lock and the unique claims are the database's.
 *
 * T0 is Wednesday 2027-03-03 10:00 in New York, the zone of a member without a location. Their next weekly send is
 * Monday 2027-03-08 08:00 New York = 13:00 UTC. SOON starts before it, the default event (April 10) after it.
 */

const T0 = new Date('2027-03-03T15:00:00.000Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const LONG_AGO = new Date('2027-01-01T00:00:00.000Z');
const utc = (iso: string) => new Date(iso);
/** Friday 2027-03-05, 18:00 in Lisbon: before the member's next weekly send. */
const SOON = { startDate: utc('2027-03-05T18:00:00Z'), endDate: utc('2027-03-05T21:00:00Z') };
const MONDAY_8AM = utc('2027-03-08T13:00:00Z');
const MONDAY_RUN = utc('2027-03-08T13:05:00Z');

const ENV: Record<string, string> = {
  EVENT_CALENDAR_IN_APP_ENABLED: 'true',
  EVENT_CALENDAR_EMAIL_ENABLED: 'true',
  EVENT_CALENDAR_EMAIL_DRY_RUN: 'false',
  ACTIVATION_EMAIL_TOKEN_SECRET: 'calendar-test-secret',
  WEB_API_BASE_URL: 'https://api.test',
  WEB_UI_BASE_URL: 'https://app.test',
};

const awsSdk = jest.requireMock('aws-sdk') as { SES: jest.Mock; sendRawEmail: jest.Mock };

const url = testDatabaseUrl();
const BACKENDS: [string, () => ScanDatabase][] = [['in memory', memoryDatabase]];
if (url) BACKENDS.push(['on Postgres', () => postgresDatabase(url)]);

type Mail = {
  to: string[];
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
  maxRetries?: number;
};

describe.each(BACKENDS)('calendar emails %s', (_name, open) => {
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
    scanner = new PLEventCalendarScanService(db(), { create: jest.fn() } as any, { revalidateTags: jest.fn() } as any);
    emails = keptAlive(newEmails());
    await gathering('lisbon', 'Lisbon, Portugal', 'Europe/Lisbon');
    await gathering('berlin', 'Berlin', 'Europe/Berlin');
    await member('bob');
    await scan(0);
    // The first real run: from here on subscriptions bring emails.
    await emails.runInstant(at(1));
    await follow('bob', 'CITY', 'Lisbon', at(2));
  });

  function newEmails() {
    const sender = new PLEventCalendarEmailSender(db(), ses as any);
    (sender as any).pause = jest.fn(async () => undefined);
    return new PLEventCalendarEmailService(db(), sender);
  }

  /**
   * In production the right-away job runs every minute, so a real run is never days after the last one. The spec's
   * calls jump days (Wednesday, then Monday): this wrapper sets `lastRunAt` a minute before each call, as those runs
   * would have. The tests of a long gap (off, a dry run) use `newEmails()` itself.
   */
  function keptAlive(service: PLEventCalendarEmailService): PLEventCalendarEmailService {
    const touch = (now: Date) =>
      db().pLEventCalendarEmailState.updateMany({
        where: { id: 1, lastRunAt: { lt: new Date(now.getTime() - 60_000) } },
        data: { lastRunAt: new Date(now.getTime() - 60_000) },
      });
    return new Proxy(service, {
      get: (target, key) =>
        key === 'runInstant' || key === 'runHourly'
          ? async (now: Date) => {
              // Only real runs move `lastRunAt`: a dry run or the switch off does not.
              if (switches.calendarEmailMode() === 'on') await touch(now);
              return (target as any)[key](now);
            }
          : (target as any)[key],
    });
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

  const frequency = (memberUid: string, calendarKind: string, calendarValue: string, value: string) =>
    db().pLEventCalendarEmailSetting.create({ data: { memberUid, calendarKind, calendarValue, frequency: value } });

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
        startDate: utc('2027-04-10T09:00:00.000Z'),
        endDate: utc('2027-04-10T17:00:00.000Z'),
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

  const edit = (uid: string, minutes: number, data: Record<string, unknown>) =>
    db().pLEvent.update({ where: { uid }, data: { ...data, updatedAt: at(minutes) } });

  const scan = (minutes: number) => scanner.scan(at(minutes));
  /** An event the scan knows, learned before bob subscribed: no item for it. */
  async function known(uid: string, data: Record<string, unknown> = {}) {
    await event(uid, { updatedAt: LONG_AGO, ...data });
    await scan(1.5);
  }

  const items = () => db().pLEventCalendarEmailItem.findMany({ orderBy: [{ createdAt: 'asc' }, { eventUid: 'asc' }] });
  const rows = () => db().pLEventCalendarEmail.findMany({ orderBy: { createdAt: 'asc' } });
  const subjects = () => mails.map((mail) => mail.subject);
  const linkAfter = (mail: Mail, label: string) => mail.text.match(new RegExp(`${label}: (\\S+)`))![1];
  const tokenOf = (link: string) => decodeURIComponent(new URL(link).searchParams.get('token')!);

  describe('right away: S1 and S2', () => {
    it('a new event before the next weekly send: S1 once, with both stop links and the headers', async () => {
      await event('soon', SOON);
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ outcome: 'ran', emails: ['instant bob 1'], sent: 1 });
      const [mail] = mails;
      expect(mail.to).toEqual(['bob@example.com']);
      expect(mail.subject).toBe('New in Lisbon: Event soon, this Friday');
      // Heading only: no "This one’s soon, so we didn’t wait for Monday’s email." (LAB-3752).
      expect(mail.text).toContain('New event in Lisbon\n\nNew: Event soon');
      expect(mail.text + mail.html).not.toMatch(/wait for Monday|This one’s soon/);
      expect(mail.text).toContain('View event: https://app.test/events/all?event=soon&utm_source=calendar_email');
      expect(mail.maxRetries).toBe(0);
      expect(mail.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
      const header = mail.headers['List-Unsubscribe'].match(
        /^<https:\/\/api\.test\/v1\/calendar-update-emails\/stop\?token=([^>]+)>$/
      );
      expect(verifyCalendarEmailStopToken(decodeURIComponent(header![1]))).toMatchObject({
        memberUid: 'bob',
        scope: 'all',
      });
      const calendarStop = linkAfter(mail, 'Unsubscribe from Lisbon');
      expect(calendarStop.startsWith('https://app.test/settings/email/calendar-updates/stop?token=')).toBe(true);
      expect(verifyCalendarEmailStopToken(tokenOf(calendarStop)).scope).toEqual({ kind: 'CITY', value: 'Lisbon' });
      expect(verifyCalendarEmailStopToken(tokenOf(linkAfter(mail, '\nUnsubscribe'))).scope).toBe('all');

      const [row] = await rows();
      expect(row).toMatchObject({ memberUid: 'bob', sendKey: expect.stringMatching(/^instant:soon:/), status: 'SENT' });
      expect(await items()).toEqual([
        expect.objectContaining({ instantEmailUid: row.uid, instantClosedAt: at(7), weeklyClosedAt: null }),
      ]);
      expect(await emails.runInstant(at(8))).toMatchObject({ emails: [] });
      expect(mails).toHaveLength(1);
    });

    it('a new event after the next weekly send waits: no S1, it comes in the weekly email', async () => {
      await event('later');
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ emails: [] });
      expect(mails).toEqual([]);
      expect(await items()).toEqual([expect.objectContaining({ instantClosedAt: at(7), weeklyClosedAt: null })]);
    });

    it('the border is the weekly SEND, not Monday 00:00: Monday 07:00 added on Sunday goes right away', () => {
      const sunday = utc('2027-03-07T20:00:00Z');
      const zone = 'America/New_York';
      const border = nextWeeklySend(zone, sunday);
      expect(border).toEqual(MONDAY_8AM);
      const entry = (startDate: string) =>
        finalEntry('x', null, { state: { ...stateOf('x'), startDate }, endsAt: utc('2027-12-01') } as any, sunday)!;
      expect(beforeNextWeekly(entry('2027-03-08T12:00:00.000Z'), border)).toBe(true);
      expect(beforeNextWeekly(entry('2027-03-08T14:00:00.000Z'), border)).toBe(false);
      const group = (startDate: string) => ({ memberUid: 'm', entry: entry(startDate), keys: [CITY_KEY] });
      expect(instantRule(group('2027-03-08T12:00:00.000Z'), { zone }, new Map(), sunday)).toBe('soon');
      expect(instantRule(group('2027-03-08T14:00:00.000Z'), { zone }, new Map(), sunday)).toBeNull();
      // At 08:00 on Monday the border moves a week on: that run is the weekly email's.
      expect(nextWeeklySend(zone, MONDAY_8AM)).toEqual(utc('2027-03-15T12:00:00Z'));
    });

    it('S2: a new date that moves an event before the border, or away from it, goes right away', async () => {
      await known('in');
      await known('out', SOON);
      await known('stays');
      await edit('in', 4, SOON);
      await edit('out', 4, { startDate: utc('2027-04-20T09:00:00Z'), endDate: utc('2027-04-20T17:00:00Z') });
      await edit('stays', 4, { startDate: utc('2027-04-21T09:00:00Z'), endDate: utc('2027-04-21T17:00:00Z') });
      await scan(7);
      await emails.runInstant(at(8));
      expect(subjects().sort()).toEqual(['New date: Event in is now Mar 5', 'New date: Event out is now Apr 20']);
      const out = mails.find((mail) => mail.subject.includes('Event out'))!;
      expect(out.text + out.html).not.toMatch(/wait for Monday|It was planned for|It’s now/);
      expect(out.text).toContain('Was: Friday, March 5');
    });

    it('S2 removed: "was removed from Events", never "cancelled", and links the calendars', async () => {
      await known('r', SOON);
      await edit('r', 4, { isDeleted: true });
      await scan(7);
      await emails.runInstant(at(8));
      expect(subjects()).toEqual(['Event r was removed from Events']);
      expect(mails[0].text + mails[0].html).not.toMatch(/wait for Monday|It was planned for/);
      expect(mails[0].text).toContain(
        'See your calendars: https://app.test/events/calendars?utm_source=calendar_email'
      );
      expect(JSON.stringify(mails)).not.toMatch(/cancel/i);
    });

    it('a removal says nothing when a copy is shown by the time of the email', async () => {
      await known('r', SOON);
      await edit('r', 4, { isDeleted: true });
      await scan(7);
      expect((await items()).map((item: any) => item.eventUid)).toEqual(['r']);
      // The copy: same name, same start day, added after the scan found the removal.
      await event('r2', { ...SOON, name: 'Event r', updatedAt: at(8) });
      await scan(11);
      await emails.runInstant(at(12));
      expect(mails).toHaveLength(1);
      expect(subjects()).toEqual(['New in Lisbon: Event r, this Friday']);
    });

    it('an event the member was never told of is new, also when it changed since: S1 with what it is now', async () => {
      await event('april');
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ emails: [] });
      await edit('april', 8, SOON);
      await scan(11);
      await emails.runInstant(at(12));
      expect(subjects()).toEqual(['New in Lisbon: Event april, this Friday']);
      // Removed before anyone told them: nothing.
      await event('gone');
      await scan(14);
      await edit('gone', 15, { isDeleted: true });
      await scan(18);
      expect(await emails.runInstant(at(19))).toMatchObject({ emails: [] });
    });

    it('an event a Monday email told, moved before the next one: a new date, not a new event', async () => {
      await event('april');
      await scan(6);
      expect(await emails.runHourly(MONDAY_RUN)).toMatchObject({ emails: ['weekly bob 1'] });
      // Tuesday 9 March: the scan runs every minute; the event moves to Friday 12 March.
      const tuesday = 6 * 24 * 60;
      await scan(tuesday - 10);
      await edit('april', tuesday - 9, {
        startDate: utc('2027-03-12T18:00:00Z'),
        endDate: utc('2027-03-12T21:00:00Z'),
      });
      await scan(tuesday);
      expect(await emails.runInstant(at(tuesday + 1))).toMatchObject({ emails: ['instant bob 1'] });
      expect(mails[1].subject).toBe('New date: Event april is now Mar 12');
    });

    it('date, time and place changed in one edit: no "is the same" sentence about nothing', async () => {
      await known('all', SOON);
      await edit('all', 4, {
        startDate: utc('2027-03-06T10:00:00Z'),
        endDate: utc('2027-03-06T12:00:00Z'),
        locationUid: 'berlin',
      });
      await scan(7);
      await emails.runInstant(at(8));
      expect(mails).toHaveLength(1);
      expect(mails[0].html).not.toContain('undefined');
      expect(mails[0].text).not.toContain('undefined');
      expect(mails[0].html).not.toMatch(/is the same|are the same/);
    });

    it('only the end time changed: the subject and the old line show the range, not the same start twice', async () => {
      await known('t', SOON);
      await edit('t', 4, { endDate: utc('2027-03-05T22:00:00Z') });
      await scan(7);
      await emails.runInstant(at(8));
      expect(mails[0].subject).toBe('New time: Event t is now 6:00 – 10:00 PM WET');
      expect(mails[0].html).toContain('It was 6:00 – 9:00 PM WET.');
    });

    it('an event back in review waits; it is not told as removed, and goes when it is approved again', async () => {
      await known('k', SOON);
      await edit('k', 4, { startDate: utc('2027-03-06T18:00:00Z'), endDate: utc('2027-03-06T21:00:00Z') });
      await scan(7);
      await edit('k', 8, { status: 'PENDING' });
      expect(await emails.runInstant(at(9))).toMatchObject({ emails: [] });
      expect((await items())[0]).toMatchObject({ instantClosedAt: null });
      await edit('k', 10, { status: 'APPROVED' });
      await emails.runInstant(at(11));
      expect(subjects()).toEqual(['New date: Event k is now Mar 6']);
    });

    it('"As it happens": every new event right away, without the "didn’t wait" line', async () => {
      await frequency('bob', 'CITY', 'Lisbon', 'INSTANT');
      await event('later');
      await scan(6);
      await emails.runInstant(at(7));
      expect(subjects()).toEqual(['New in Lisbon: Event later, Apr 10']);
      expect(mails[0].text).not.toContain('didn’t wait');
    });

    it('OFF: nothing right away and nothing on Monday', async () => {
      await frequency('bob', 'CITY', 'Lisbon', 'OFF');
      await event('soon', SOON);
      await event('later');
      await scan(6);
      await emails.runInstant(at(7));
      await emails.runHourly(MONDAY_RUN);
      expect(mails).toEqual([]);
      expect((await items()).every((item: any) => item.instantClosedAt && item.weeklyClosedAt)).toBe(true);
    });

    it('one event in three calendars is one email; the highest frequency wins; Monday names the weekly ones', async () => {
      await follow('bob', 'FOCUS_AREA', 'FA4', at(2));
      await frequency('bob', 'FOCUS_AREA', 'FA4', 'INSTANT');
      await calendar('mine', 'bob', { ownerNotifiedAt: at(2) });
      await event('later');
      await scan(6);
      expect(await items()).toHaveLength(1);
      await emails.runInstant(at(7));
      expect(subjects()).toEqual(['New in Neurotech: Event later, Apr 10']);
      expect(mails[0].text).not.toContain('didn’t wait');
      await emails.runHourly(MONDAY_RUN);
      expect(subjects()[1]).toBe('This week in your calendars: 1 new event');
      expect(mails[1].text).toContain('Calendar mine, Lisbon\nView event');
      expect(mails[1].text).not.toMatch(/Neurotech/);
    });

    it('the owner of a private calendar sees its name ("You created"); a follower of one made private gets nothing', async () => {
      await member('ann');
      await calendar('anns', 'ann', {
        visibility: 'MEMBERS',
        city: ['Berlin'],
        ownerNotifiedAt: at(2),
        name: 'Ann’s Berlin',
      });
      await member('cat');
      await follow('cat', 'EVENT_CALENDAR', 'anns', at(2));
      await event('b', { ...SOON, locationUid: 'berlin' });
      await scan(6);
      expect((await items()).map((item: any) => item.memberUid).sort()).toEqual(['ann', 'cat']);
      await db().pLEventCalendar.update({ where: { uid: 'anns' }, data: { visibility: 'PRIVATE' } });
      await emails.runInstant(at(7));
      expect(mails.map((mail) => mail.to[0])).toEqual(['ann@example.com']);
      expect(mails[0].subject).toBe('New in Ann’s Berlin: Event b, this Friday');
      expect(mails[0].text).toContain('You created the Ann’s Berlin calendar, so we email you');
    });

    it('a calendar made private is not named to a follower whom another calendar brings the event', async () => {
      await member('ann');
      await calendar('anns', 'ann', {
        visibility: 'MEMBERS',
        city: ['Berlin'],
        ownerNotifiedAt: at(2),
        name: 'Ann’s Berlin',
      });
      await member('cat');
      await follow('cat', 'EVENT_CALENDAR', 'anns', at(2));
      await follow('cat', 'CITY', 'Berlin', at(2));
      await event('b', { ...SOON, locationUid: 'berlin' });
      await scan(6);
      await db().pLEventCalendar.update({ where: { uid: 'anns' }, data: { visibility: 'PRIVATE' } });
      await emails.runInstant(at(7));
      const cat = mails.find((mail) => mail.to[0] === 'cat@example.com')!;
      expect(cat.subject).toBe('New in Berlin: Event b, this Friday');
      expect(JSON.stringify(cat)).not.toContain('Ann’s Berlin');
      // A calendar the reader may not open is not counted either: "the Berlin calendar", not "and 1 other" (LAB-3752).
      expect(cat.text).toContain('You’re subscribed to the Berlin calendar, so we email you');
      expect(mails.find((mail) => mail.to[0] === 'ann@example.com')!.subject).toContain('Ann’s Berlin');
    });

    it('the owner: notices off, or their calendar set to OFF, means no email', async () => {
      await member('ann');
      await member('olga');
      await calendar('quiet', 'ann', { city: ['Berlin'], ownerNotified: false, ownerNotifiedAt: at(2) });
      await calendar('off', 'olga', { city: ['Berlin'], ownerNotifiedAt: at(2) });
      await frequency('olga', 'EVENT_CALENDAR', 'off', 'OFF');
      await event('b', { ...SOON, locationUid: 'berlin' });
      await scan(6);
      await emails.runInstant(at(7));
      expect(mails).toEqual([]);
    });

    it('added then removed, changed back, or over by the run: nothing in either lane', async () => {
      await event('gone', SOON);
      await known('back', SOON);
      await event('over', { startDate: at(20), endDate: at(30) });
      await scan(6);
      await edit('gone', 7, { isDeleted: true });
      await edit('back', 7, { startDate: utc('2027-03-06T18:00:00Z'), endDate: utc('2027-03-06T21:00:00Z') });
      await scan(10);
      await edit('back', 11, SOON);
      await scan(14);
      await emails.runInstant(at(40));
      await emails.runHourly(MONDAY_RUN);
      expect(mails).toEqual([]);
      expect(await rows()).toEqual([]);
      expect((await items()).every((item: any) => item.instantClosedAt && item.weeklyClosedAt)).toBe(true);
    });

    it('a subscription made after the change does not bring it', async () => {
      await member('late');
      await event('soon', SOON);
      await scan(6);
      await follow('late', 'CITY', 'Lisbon', at(6.5));
      await emails.runInstant(at(7));
      expect(mails.map((mail) => mail.to[0])).toEqual(['bob@example.com']);
    });
  });

  describe('the cap and the combined email', () => {
    const soonOn = (day: number) => ({
      startDate: utc(`2027-03-0${day}T18:00:00Z`),
      endDate: utc(`2027-03-0${day}T21:00:00Z`),
    });

    it('3 right-away emails a day; the rest go together at the next hourly run, once; nothing is dropped', async () => {
      for (const [index, day] of [4, 5, 6, 7, 4].entries()) await event(`e${index}`, soonOn(day));
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ sent: 3, held: 2 });
      expect((await items()).filter((item: any) => item.instantHeldAt)).toHaveLength(2);
      expect(await emails.runInstant(at(8))).toMatchObject({ sent: 0, held: 0 });

      // Another one later that day: the day's cap is used, it is held too.
      await event('e5', { ...soonOn(5), updatedAt: at(30) });
      await scan(33);
      expect(await emails.runInstant(at(34))).toMatchObject({ sent: 0, held: 1 });

      expect(await emails.runHourly(utc('2027-03-03T16:05:00Z'))).toMatchObject({
        emails: ['combined bob 3'],
        sent: 1,
      });
      const combined = mails[3];
      expect(combined.subject).toBe('More from your calendars: 3 new events');
      // The combined email keeps its words as on develop (LAB-3791 leaves it out of scope).
      expect(combined.text).toContain('More from your calendars\n3 new events that couldn’t wait for Monday.');
      expect((await rows()).map((row: any) => row.sendKey)).toContain('combined:2027-03-03T16');
      expect(await emails.runHourly(utc('2027-03-03T16:35:00Z'))).toMatchObject({ emails: [] });
      expect(await emails.runHourly(utc('2027-03-03T17:05:00Z'))).toMatchObject({ emails: [] });
      expect(mails).toHaveLength(4);
      // Every item went out in one email or the other.
      expect((await items()).every((item: any) => item.instantEmailUid)).toBe(true);
    });

    it('a right-away run still sending while another run holds its items: each event once, 3 right away', async () => {
      for (const [index, day] of [4, 5, 6].entries()) await event(`e${index}`, soonOn(day));
      await scan(6);
      // Run A stops inside its first send; e1 and e2 are planned by it, not claimed yet.
      let resume!: () => void;
      let entered!: () => void;
      const inside = new Promise<void>((resolve) => (entered = resolve));
      const gate = new Promise<void>((resolve) => (resume = resolve));
      ses.sendHtmlEmail.mockImplementationOnce(async (mail: Mail) => {
        mails.push(mail);
        entered();
        await gate;
        return { MessageId: 'a' };
      });
      const runA = emails.runInstant(at(7));
      await inside;
      // Run B, a minute later on another pod: two sooner events take the day's last 2 places, e1 and e2 are held.
      await event('n0', {
        startDate: utc('2027-03-04T09:00:00Z'),
        endDate: utc('2027-03-04T10:00:00Z'),
        updatedAt: at(8),
      });
      await event('n1', {
        startDate: utc('2027-03-04T10:00:00Z'),
        endDate: utc('2027-03-04T11:00:00Z'),
        updatedAt: at(8),
      });
      await scan(11);
      expect(await newEmails().runInstant(at(12))).toMatchObject({ sent: 2, held: 2 });
      resume();
      // A does not send what B held.
      expect(await runA).toMatchObject({ sent: 1 });
      expect(await emails.runHourly(utc('2027-03-03T16:05:00Z'))).toMatchObject({ emails: ['combined bob 2'] });
      const told = mails.flatMap((mail) => [...new Set(mail.text.match(/Event [en]\d/g) ?? [])]);
      expect([...told].sort()).toEqual(['Event e0', 'Event e1', 'Event e2', 'Event n0', 'Event n1']);
      expect(mails.filter((mail) => !mail.subject.startsWith('More from'))).toHaveLength(3);
    });

    it('a claim that finds an item closed since the plan is undone; the next run sends the rest', async () => {
      for (const [index, day] of [4, 5, 6, 7, 4].entries()) await event(`e${index}`, soonOn(day));
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ held: 2 });
      const [first, second] = (await items()).filter((item: any) => item.instantHeldAt);
      const sender = (emails as any).sender;
      const claim = sender.claim.bind(sender);
      // Between the plan and the claim another run closes one of the two held items.
      jest.spyOn(sender, 'claim').mockImplementationOnce(async (...args: any[]) => {
        await db().pLEventCalendarEmailItem.update({ where: { uid: first.uid }, data: { instantClosedAt: at(50) } });
        return claim(...args);
      });
      expect(await emails.runHourly(utc('2027-03-03T16:05:00Z'))).toMatchObject({ emails: [], sent: 0 });
      expect((await rows()).filter((row: any) => row.sendKey.startsWith('combined:'))).toEqual([]);
      expect((await items()).find((item: any) => item.uid === second.uid)).toMatchObject({
        instantEmailUid: null,
        instantClosedAt: null,
      });
      expect(await emails.runHourly(utc('2027-03-03T17:05:00Z'))).toMatchObject({
        emails: ['combined bob 1'],
        sent: 1,
      });
    });

    it('an urgent removal is never behind "And N more": listed first, the cap counts the rest', async () => {
      await known('gone', soonOn(5));
      for (let index = 0; index < 13; index += 1) {
        await event(`x${index}`, {
          startDate: utc(`2027-03-04T${10 + (index % 9)}:00:00Z`),
          endDate: utc('2027-03-04T21:00:00Z'),
        });
      }
      await edit('gone', 4, { isDeleted: true });
      await scan(7);
      expect(await emails.runInstant(at(8))).toMatchObject({ sent: 3, held: 11 });
      await emails.runHourly(utc('2027-03-03T16:05:00Z'));
      const combined = mails[3];
      expect(combined.subject).toBe('More from your calendars: 10 new events, 1 update');
      expect(combined.text).toContain('Event gone');
      expect(combined.text.match(/View event:/g)).toHaveLength(9);
      expect(combined.text).toContain('And 1 more: https://app.test/events/calendars?utm_source=calendar_email');
    });

    it('a held item with nothing left to tell is closed, and alone it sends nothing', async () => {
      for (const [index, day] of [4, 5, 6, 7].entries()) await event(`e${index}`, soonOn(day));
      await scan(6);
      await emails.runInstant(at(7));
      const held = (await items()).find((item: any) => item.instantHeldAt);
      await edit(held.eventUid, 8, { isDeleted: true });
      await scan(11);
      expect(await emails.runHourly(utc('2027-03-03T16:05:00Z'))).toMatchObject({ emails: [] });
      expect((await items()).find((item: any) => item.uid === held.uid)).toMatchObject({
        instantClosedAt: utc('2027-03-03T16:05:00Z'),
        instantEmailUid: null,
      });
    });

    it('the next local day has room again', async () => {
      for (const [index, day] of [4, 5, 6].entries()) await event(`e${index}`, soonOn(day));
      await scan(6);
      await emails.runInstant(at(7));
      expect(mails).toHaveLength(3);
      // Thursday 06:00 in New York: a new day for bob.
      const thursday = (utc('2027-03-04T11:00:00Z').getTime() - T0.getTime()) / 60_000;
      for (let minutes = 36; minutes < thursday; minutes += 30) await scan(minutes);
      await event('e3', { ...soonOn(6), updatedAt: at(thursday - 10) });
      await scan(thursday);
      expect(await emails.runInstant(at(thursday + 1))).toMatchObject({ sent: 1, held: 0 });
    });

    it('the day is the member’s: after UTC midnight it is still Wednesday in New York', async () => {
      for (const [index, day] of [4, 5, 6].entries()) await event(`e${index}`, soonOn(day));
      await scan(6);
      await emails.runInstant(at(7));
      expect(mails).toHaveLength(3);
      // Thursday 00:30 UTC is Wednesday 19:30 in New York: the cap is used.
      const late = (utc('2027-03-04T00:30:00Z').getTime() - T0.getTime()) / 60_000;
      for (let minutes = 36; minutes < late; minutes += 30) await scan(minutes);
      await event('e3', { ...soonOn(6), updatedAt: at(late - 10) });
      await scan(late);
      expect(await emails.runInstant(at(late + 1))).toMatchObject({ sent: 0, held: 1 });
    });

    it('held items are never dropped for their age: the combined email still carries them days later', async () => {
      for (const [index, day] of [4, 5, 6, 7, 4].entries()) await event(`e${index}`, soonOn(day));
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ sent: 3, held: 2 });
      const later = 2.5 * 24 * 60;
      expect(await emails.runHourly(at(later))).toMatchObject({ emails: ['combined bob 2'], sent: 1 });
    });

    it('a calendar set to off after the hold: no combined email, and nothing names it', async () => {
      await follow('bob', 'FOCUS_AREA', 'FA4', at(2));
      for (const [index, day] of [4, 5, 6, 7, 4].entries()) await event(`e${index}`, soonOn(day));
      await scan(6);
      await emails.runInstant(at(7));
      await frequency('bob', 'FOCUS_AREA', 'FA4', 'OFF');
      await emails.runHourly(utc('2027-03-03T16:05:00Z'));
      const combined = mails[3];
      expect(combined.subject).toBe('More from your calendars: 2 new events');
      expect(combined.text).not.toContain('Neurotech');
      expect(combined.text).toContain('You’re subscribed to the Lisbon calendar');
    });

    it('every calendar of the held items set to off: no combined email', async () => {
      for (const [index, day] of [4, 5, 6, 7, 4].entries()) await event(`e${index}`, soonOn(day));
      await scan(6);
      await emails.runInstant(at(7));
      await frequency('bob', 'CITY', 'Lisbon', 'OFF');
      expect(await emails.runHourly(utc('2027-03-03T16:05:00Z'))).toMatchObject({ emails: [] });
      expect(mails).toHaveLength(3);
    });

    it('at most 10 events in a combined email, then "and N more" to the calendars page', async () => {
      const days = [4, 4, 4, 5, 5, 5, 6, 6, 6, 7, 7, 7, 4, 5, 6];
      for (const [index, day] of days.entries()) await event(`e${index}`, soonOn(day));
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ sent: 3, held: 12 });
      await emails.runHourly(utc('2027-03-03T16:05:00Z'));
      const combined = mails[3];
      expect(combined.subject).toBe('More from your calendars: 12 new events');
      expect(combined.text.match(/View event:/g)).toHaveLength(10);
      expect(combined.text).toContain(
        'And 2 more: https://app.test/events/calendars?utm_source=calendar_email&utm_medium=email'
      );
      expect(combined.html).toContain('And 2 more');
    });
  });

  describe('weekly: S3', () => {
    it('from Monday 08:00 their time, once per week; right-away items appear once more', async () => {
      await known('moved', SOON);
      await event('later');
      await edit('moved', 4, { startDate: utc('2027-04-01T09:00:00Z'), endDate: utc('2027-04-01T17:00:00Z') });
      await scan(7);
      await emails.runInstant(at(8));
      expect(subjects()).toEqual(['New date: Event moved is now Apr 1']);
      expect(await emails.runHourly(utc('2027-03-08T12:05:00Z'))).toMatchObject({ emails: [] });
      expect(await emails.runHourly(MONDAY_RUN)).toMatchObject({ emails: ['weekly bob 2'] });
      const weekly = mails[1];
      expect(weekly.subject).toBe('This week in your calendars: 1 new event, 1 update');
      // LAB-3791: the heading is "New events this week"; the subject and the count subtitle stay.
      expect(weekly.text).toContain('New events this week\n1 new event and 1 update since last Monday.');
      expect(weekly.html).toContain('>New events this week</p>');
      expect(weekly.html).not.toContain('>This week in your calendars</p>');
      expect(weekly.text.indexOf('Event later')).toBeLessThan(weekly.text.indexOf('Event moved'));
      expect(weekly.text).toContain('Thu, Apr 1 (was Fri, Mar 5)');
      expect(weekly.text).toContain('Change frequency: https://app.test/settings/email');
      expect((await rows()).map((row: any) => row.sendKey)).toContain('weekly:2027-W10');
      expect(await emails.runHourly(utc('2027-03-08T14:05:00Z'))).toMatchObject({ emails: [] });
      expect(await emails.runHourly(utc('2027-03-09T13:05:00Z'))).toMatchObject({ emails: [] });
      expect(mails).toHaveLength(2);
    });

    it('an outage at 08:00: the run at 23:30 their Monday still sends; after midnight it waits a week', async () => {
      await event('later');
      await scan(6);
      expect(await emails.runHourly(utc('2027-03-09T04:30:00Z'))).toMatchObject({ emails: ['weekly bob 1'] });

      await event('next', { updatedAt: at(20) });
      await scan(23);
      expect(await emails.runHourly(utc('2027-03-09T05:30:00Z'))).toMatchObject({ emails: [] });
      expect(await items()).toEqual(
        expect.arrayContaining([expect.objectContaining({ eventUid: 'next', weeklyClosedAt: null })])
      );
      // Daylight saving started on March 14: 08:00 in New York is 12:00 UTC.
      expect(await emails.runHourly(utc('2027-03-15T12:05:00Z'))).toMatchObject({ emails: ['weekly bob 1'] });
    });

    it('the reason names only the calendars that brought something into this email', async () => {
      await follow('bob', 'CITY', 'Berlin', at(2));
      await follow('bob', 'FOCUS_AREA', 'FA4', at(2));
      await event('april', { tags: ['AI'] });
      await scan(6);
      await emails.runHourly(MONDAY_RUN);
      expect(mails[0].text).toContain('You’re subscribed to the Lisbon calendar, so every Monday');
      expect(mails[0].text).not.toMatch(/Berlin|Neurotech/);
    });

    it('names each calendar that brought an event into it', async () => {
      await follow('bob', 'CITY', 'Berlin', at(2));
      await event('lisbon');
      await event('berlin', { locationUid: 'berlin' });
      await scan(6);
      await emails.runHourly(MONDAY_RUN);
      expect(mails[0].subject).toBe('This week in your calendars: 2 new events');
      expect(mails[0].text).toContain('You’re subscribed to the Berlin and Lisbon calendars, so every Monday');
    });

    it('leaves out an event that is over by Monday, also one told right away', async () => {
      await event('past', SOON);
      await event('april');
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ emails: ['instant bob 1'] });
      expect(await emails.runHourly(MONDAY_RUN)).toMatchObject({ emails: ['weekly bob 1'] });
      expect(mails[1].subject).toBe('This week in your calendars: 1 new event');
      expect(mails[1].text).toContain('Event april');
      expect(mails[1].text).not.toContain('Event past');
    });

    it('nothing since last Monday: no email', async () => {
      expect(await emails.runHourly(MONDAY_RUN)).toMatchObject({ emails: [] });
      expect(await rows()).toEqual([]);
    });

    it('a member in Berlin gets it at 08:00 Berlin time', async () => {
      await db().location.create({
        data: {
          uid: 'loc-berlin',
          placeId: 'p-berlin',
          country: 'Germany',
          continent: 'Europe',
          latitude: 52.5,
          longitude: 13.4,
        },
      });
      await member('ute', { locationUid: 'loc-berlin' });
      await follow('ute', 'CITY', 'Lisbon', at(2));
      await event('later');
      await scan(6);
      expect(await emails.runHourly(utc('2027-03-08T06:55:00Z'))).toMatchObject({ emails: [] });
      expect(await emails.runHourly(utc('2027-03-08T07:05:00Z'))).toMatchObject({ emails: ['weekly ute 1'] });
    });
  });

  describe('weekly: what goes, and when', () => {
    it('a calendar switched to As it happens after the event waited: Monday still tells it', async () => {
      await event('april');
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ emails: [] });
      await frequency('bob', 'CITY', 'Lisbon', 'INSTANT');
      expect(await emails.runHourly(MONDAY_RUN)).toMatchObject({ emails: ['weekly bob 1'] });
    });

    it('told right away through an As it happens calendar: not again on Monday', async () => {
      await frequency('bob', 'CITY', 'Lisbon', 'INSTANT');
      await event('april');
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ emails: ['instant bob 1'] });
      expect(await emails.runHourly(MONDAY_RUN)).toMatchObject({ emails: [] });
    });

    it('told right away, a change waited under Weekly, then As it happens again: Monday tells the new date', async () => {
      await frequency('bob', 'CITY', 'Lisbon', 'INSTANT');
      await event('ev');
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ emails: ['instant bob 1'] });
      await db().pLEventCalendarEmailSetting.updateMany({ where: { memberUid: 'bob' }, data: { frequency: 'WEEKLY' } });
      await edit('ev', 10, { startDate: utc('2027-04-12T09:00:00Z'), endDate: utc('2027-04-12T17:00:00Z') });
      await scan(13);
      expect(await emails.runInstant(at(14))).toMatchObject({ emails: [] });
      await db().pLEventCalendarEmailSetting.updateMany({
        where: { memberUid: 'bob' },
        data: { frequency: 'INSTANT' },
      });
      expect(await emails.runInstant(at(15))).toMatchObject({ emails: [] });
      // Monday: the member knows Apr 10 from the right-away email; Apr 12 is an update, not a new event.
      expect(await emails.runHourly(MONDAY_RUN)).toMatchObject({ emails: ['weekly bob 1'] });
      expect(mails[1].subject).toBe('This week in your calendars: 1 update');
      expect(mails[1].text).toContain('Mon, Apr 12');
      expect(mails[1].text).toContain('(was Sat, Apr 10)');
    });

    it('told right away twice, then a change waited: Monday compares with the last right-away email', async () => {
      await frequency('bob', 'CITY', 'Lisbon', 'INSTANT');
      await event('ev');
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ emails: ['instant bob 1'] });
      await edit('ev', 10, { startDate: utc('2027-04-12T09:00:00Z'), endDate: utc('2027-04-12T17:00:00Z') });
      await scan(13);
      expect(await emails.runInstant(at(14))).toMatchObject({ emails: ['instant bob 1'] });
      await db().pLEventCalendarEmailSetting.updateMany({ where: { memberUid: 'bob' }, data: { frequency: 'WEEKLY' } });
      await edit('ev', 20, { startDate: utc('2027-04-14T09:00:00Z'), endDate: utc('2027-04-14T17:00:00Z') });
      await scan(23);
      expect(await emails.runInstant(at(24))).toMatchObject({ emails: [] });
      await db().pLEventCalendarEmailSetting.updateMany({
        where: { memberUid: 'bob' },
        data: { frequency: 'INSTANT' },
      });
      expect(await emails.runHourly(MONDAY_RUN)).toMatchObject({ emails: ['weekly bob 1'] });
      expect(mails[2].subject).toBe('This week in your calendars: 1 update');
      expect(mails[2].text).toContain('Wed, Apr 14');
      expect(mails[2].text).toContain('(was Mon, Apr 12)');
    });

    it('told right away and nothing since: a switch to Weekly and back does not tell it again on Monday', async () => {
      await frequency('bob', 'CITY', 'Lisbon', 'INSTANT');
      await event('ev');
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ emails: ['instant bob 1'] });
      await db().pLEventCalendarEmailSetting.updateMany({ where: { memberUid: 'bob' }, data: { frequency: 'WEEKLY' } });
      await db().pLEventCalendarEmailSetting.updateMany({
        where: { memberUid: 'bob' },
        data: { frequency: 'INSTANT' },
      });
      expect(await emails.runHourly(MONDAY_RUN)).toMatchObject({ emails: [] });
    });

    it('held for the combined email on an As it happens calendar: in that email only, not also on Monday', async () => {
      await frequency('bob', 'CITY', 'Lisbon', 'INSTANT');
      for (let index = 0; index < 4; index += 1) await event(`a${index}`);
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ sent: 3, held: 1 });
      expect(await emails.runHourly(MONDAY_RUN)).toMatchObject({ emails: ['combined bob 1'] });
    });

    it('told right away, removed while on Weekly and a copy is shown by Monday: Monday says nothing', async () => {
      await frequency('bob', 'CITY', 'Lisbon', 'INSTANT');
      await event('r');
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ emails: ['instant bob 1'] });
      await db().pLEventCalendarEmailSetting.updateMany({ where: { memberUid: 'bob' }, data: { frequency: 'WEEKLY' } });
      await edit('r', 10, { isDeleted: true });
      await scan(13);
      expect(await emails.runInstant(at(14))).toMatchObject({ emails: [] });
      await db().pLEventCalendarEmailSetting.updateMany({
        where: { memberUid: 'bob' },
        data: { frequency: 'INSTANT' },
      });
      // The copy: same name and day, told right away as new.
      await event('r2', { name: 'Event r', updatedAt: at(15) });
      await scan(18);
      expect(await emails.runInstant(at(19))).toMatchObject({ emails: ['instant bob 1'] });
      expect(await emails.runHourly(MONDAY_RUN)).toMatchObject({ emails: [] });
    });

    it('after a quiet week, what is added on Monday after 08:00 waits for next Monday', async () => {
      // Monday 2027-03-08, 15:00 in New York: a refill scan, then an event for April.
      await scanner.scan(utc('2027-03-08T19:50:00Z'));
      await event('late', { updatedAt: utc('2027-03-08T19:52:00Z') });
      await scanner.scan(utc('2027-03-08T19:55:00Z'));
      expect((await items()).map((item: any) => item.eventUid)).toEqual(['late']);
      expect(await emails.runHourly(utc('2027-03-08T20:05:00Z'))).toMatchObject({ emails: [] });
      // Next Monday 08:00 in New York (summer time from 14 March) = 12:00 UTC.
      expect(await emails.runHourly(utc('2027-03-15T12:05:00Z'))).toMatchObject({ emails: ['weekly bob 1'] });
    });

    describe('a late weekly email (LAB-3790)', () => {
      // Monday 2027-03-08, 10:00 in New York (after the 08:00 send); the email goes late, at 11:05.
      const MONDAY_10AM = (utc('2027-03-08T15:00:00Z').getTime() - T0.getTime()) / 60_000;
      const LATE_RUN = utc('2027-03-08T16:05:00Z');
      const NEXT_MONDAY_RUN = utc('2027-03-15T12:05:00Z');
      const day = (date: string) => ({ startDate: utc(`${date}T09:00:00Z`), endDate: utc(`${date}T17:00:00Z`) });

      async function lateEmail() {
        await known('t');
        await edit('t', 4, day('2027-04-11'));
        await scan(7);
        // After this Monday's send, before the email goes: the email tells the event as it is now. First a refill scan
        // after the days without one.
        await scan(MONDAY_10AM - 10);
        await edit('t', MONDAY_10AM, day('2027-04-12'));
        await scan(MONDAY_10AM + 5);
        // A scan less than 30 minutes before the email: it tells the event as that scan recorded it.
        await scan(MONDAY_10AM + 50);
        expect(await emails.runHourly(LATE_RUN)).toMatchObject({ emails: ['weekly bob 1'] });
        expect(mails[0].text).toContain('Mon, Apr 12');
        expect(await items()).toEqual([
          expect.objectContaining({ weeklyClosedAt: LATE_RUN }),
          expect.objectContaining({ weeklyClosedAt: LATE_RUN }),
        ]);
      }

      it('a change it told is not told again next Monday', async () => {
        await lateEmail();
        expect(await emails.runHourly(NEXT_MONDAY_RUN)).toMatchObject({ emails: [] });
        expect(mails).toHaveLength(1);
      });

      it('a change after it goes next Monday, compared with what it told', async () => {
        await lateEmail();
        await scan(MONDAY_10AM + 110);
        await edit('t', MONDAY_10AM + 120, day('2027-04-13'));
        await scan(MONDAY_10AM + 125);
        expect(await emails.runHourly(NEXT_MONDAY_RUN)).toMatchObject({ emails: ['weekly bob 1'] });
        expect(mails[1].text).toContain('Tue, Apr 13');
        expect(mails[1].text).toContain('was Mon, Apr 12');
      });

      it('a change the scan has not recorded yet waits for next Monday, and goes once', async () => {
        await known('t');
        await edit('t', 4, day('2027-04-11'));
        await scan(7);
        await scan(MONDAY_10AM - 10);
        await scan(MONDAY_10AM + 50);
        // Saved after the last scan: the email does not tell it, and leaves no item open for it.
        await edit('t', MONDAY_10AM + 55, day('2027-04-12'));
        expect(await emails.runHourly(LATE_RUN)).toMatchObject({ emails: ['weekly bob 1'] });
        expect(mails[0].text).toContain('Sun, Apr 11');
        expect(mails[0].text).not.toContain('Apr 12');
        await scan(MONDAY_10AM + 70);
        expect(await emails.runHourly(NEXT_MONDAY_RUN)).toMatchObject({ emails: ['weekly bob 1'] });
        expect(mails[1].text).toContain('Mon, Apr 12');
        expect(mails[1].text).toContain('was Sun, Apr 11');
        expect(await emails.runHourly(utc('2027-03-22T12:05:00Z'))).toMatchObject({ emails: [] });
      });

      it('a scan that commits while the email is planned: the event waits, then goes once', async () => {
        await known('t');
        await edit('t', 4, day('2027-04-11'));
        await scan(7);
        await scan(MONDAY_10AM - 10);
        // The last scan before the email is less than 30 minutes old, so the email uses the record.
        await scan(MONDAY_10AM + 40);
        await edit('t', MONDAY_10AM + 45, day('2027-04-12'));
        const snapshots = db().pLEventCalendarSnapshot;
        const read = snapshots.findMany.bind(snapshots);
        jest.spyOn(snapshots, 'findMany').mockImplementationOnce(async (...args: any[]) => {
          // After the plan read the last scan time, before it reads the record.
          await scan(MONDAY_10AM + 55);
          return (read as any)(...args);
        });
        expect(await emails.runHourly(LATE_RUN)).toMatchObject({ emails: [] });
        expect(await emails.runHourly(NEXT_MONDAY_RUN)).toMatchObject({ emails: ['weekly bob 1'] });
        expect(mails[0].text).toContain('Mon, Apr 12');
        expect(await emails.runHourly(utc('2027-03-22T12:05:00Z'))).toMatchObject({ emails: [] });
      });

      it('no scan for more than 30 minutes: it tells the date of now, and the refill does not tell it again', async () => {
        await known('t');
        await edit('t', 4, day('2027-04-11'));
        await scan(7);
        // The scans stop. The event moves before the next scan, and the email goes first.
        await edit('t', MONDAY_10AM, day('2027-04-12'));
        expect(await emails.runHourly(LATE_RUN)).toMatchObject({ emails: ['weekly bob 1'] });
        expect(mails[0].text).toContain('Mon, Apr 12');
        expect(mails[0].text).not.toContain('Apr 11');
        // The first scan after the gap refills the record with no change.
        await scan(MONDAY_10AM + 70);
        expect(await emails.runHourly(NEXT_MONDAY_RUN)).toMatchObject({ emails: [] });
        expect(mails).toHaveLength(1);
      });
    });

    it('only the end time changed: the weekly row shows the range', async () => {
      await known('t');
      await edit('t', 4, { endDate: utc('2027-04-10T18:00:00Z') });
      await scan(7);
      await emails.runHourly(MONDAY_RUN);
      expect(mails[0].text).toContain('Sat, Apr 10 · 10:00 AM – 7:00 PM WEST (was 10:00 AM – 6:00 PM WEST)');
    });

    it('"Change frequency": the query goes before the anchor', async () => {
      await event('april');
      await scan(6);
      await emails.runHourly(MONDAY_RUN);
      expect(mails[0].text).toContain(
        'Change frequency: https://app.test/settings/email?utm_source=calendar_email&utm_medium=email#event-calendars'
      );
    });

    it('the cap counts updates too: 8 new and 5 updated list 8 and 2, then "And 3 more"', async () => {
      for (let index = 0; index < 5; index += 1) await known(`u${index}`);
      for (let index = 0; index < 5; index += 1) {
        await edit(`u${index}`, 4, { startDate: utc('2027-04-11T09:00:00Z'), endDate: utc('2027-04-11T17:00:00Z') });
      }
      for (let index = 0; index < 8; index += 1) await event(`n${index}`);
      await scan(7);
      await emails.runHourly(MONDAY_RUN);
      expect(mails[0].subject).toBe('This week in your calendars: 8 new events, 5 updates');
      expect(mails[0].text.match(/View event:/g)).toHaveLength(10);
      expect(mails[0].text).toContain('And 3 more: https://app.test/events/calendars?utm_source=calendar_email');
    });

    it('at most 10 events in the weekly email, then "and N more"', async () => {
      for (let index = 0; index < 14; index += 1) await event(`w${index}`);
      await scan(6);
      await emails.runHourly(MONDAY_RUN);
      expect(mails[0].subject).toBe('This week in your calendars: 14 new events');
      expect(mails[0].text.match(/View event:/g)).toHaveLength(10);
      expect(mails[0].text).toContain('And 4 more: https://app.test/events/calendars?utm_source=calendar_email');
    });
  });

  describe('who gets it', () => {
    it('only subscriptions from the first real run on (Q2): an older follower gets nothing', async () => {
      await member('ann');
      await follow('ann', 'CITY', 'Lisbon', LONG_AGO);
      await event('soon', SOON);
      await scan(6);
      await emails.runInstant(at(7));
      expect(mails.map((mail) => mail.to[0])).toEqual(['bob@example.com']);
    });

    it('the one place that decides it can let every subscription count', async () => {
      jest.spyOn(switches, 'calendarEmailSubscribedFrom').mockReturnValue(undefined);
      await member('ann');
      await follow('ann', 'CITY', 'Lisbon', LONG_AGO);
      await event('soon', SOON);
      await scan(6);
      await emails.runInstant(at(7));
      expect(mails.map((mail) => mail.to[0]).sort()).toEqual(['ann@example.com', 'bob@example.com']);
    });

    it('unsubscribing drops the calendar’s frequency: subscribing again starts at weekly (followers and owners)', async () => {
      const calendars = new PLEventCalendarsService(db());
      const preference = new CalendarUpdateEmailPreferenceService(db());
      await calendar('mine', 'bob', { ownerNotifiedAt: at(2) });
      await member('ann');
      await calendar('gone', 'ann', { visibility: 'MEMBERS' });
      await follow('bob', 'EVENT_CALENDAR', 'gone', at(2));
      await frequency('bob', 'CITY', 'Lisbon', 'OFF');
      await frequency('bob', 'EVENT_CALENDAR', 'mine', 'INSTANT');
      await frequency('bob', 'EVENT_CALENDAR', 'gone', 'INSTANT');
      await frequency('bob', 'FOCUS_AREA', 'FA4', 'OFF');

      await calendars.unfollow('bob', { type: 'CITY', value: 'LISBON' } as any);
      await calendars.unfollow('bob', { type: 'EVENT_CALENDAR', value: 'mine' } as any);
      await calendars.remove('gone', 'ann');
      const left = await db().pLEventCalendarEmailSetting.findMany();
      // Only the focus area, which bob never followed and so never unfollowed, keeps its row.
      expect(left.map((row: any) => `${row.calendarKind} ${row.calendarValue}`)).toEqual(['FOCUS_AREA FA4']);

      await calendars.follow('bob', { type: 'CITY', value: 'Lisbon' } as any);
      await calendars.follow('bob', { type: 'EVENT_CALENDAR', value: 'mine' } as any);
      const listed = await preference.calendars('bob');
      expect(listed.map((row) => `${row.value} ${row.frequency}`)).toEqual(['mine WEEKLY', 'Lisbon WEEKLY']);
    });

    it('who gets it is asked as of the change: a subscription made after it does not make it right away', async () => {
      await event('later');
      await scan(6);
      expect((await items()).map((item: any) => item.memberUid)).toEqual(['bob']);
      // After the change bob also follows a focus area of the event, "As it happens".
      await follow('bob', 'FOCUS_AREA', 'FA4', at(6.5));
      await frequency('bob', 'FOCUS_AREA', 'FA4', 'INSTANT');
      expect(await emails.runInstant(at(7))).toMatchObject({ sent: 0 });
      expect(await emails.runHourly(MONDAY_RUN)).toMatchObject({ emails: ['weekly bob 1'] });
      expect(mails).toHaveLength(1);
    });

    it('a service account gets nothing', async () => {
      await member('svc', { isServiceAccount: true });
      await follow('svc', 'CITY', 'Lisbon', at(2));
      await event('soon', SOON);
      await scan(6);
      await emails.runInstant(at(7));
      expect(mails.map((mail) => mail.to[0])).toEqual(['bob@example.com']);
    });

    it('the send-time check drops service accounts too, even if the recipient rule let one in', async () => {
      await member('svc', { isServiceAccount: true });
      const mailable: Map<string, unknown> = await (newEmails() as any).mailable(db(), ['svc', 'bob'], at(7));
      expect([...mailable.keys()]).toEqual(['bob']);
    });

    it('the cut-off for old subscriptions holds at send time too: an older As it happens follow does not count', async () => {
      await follow('bob', 'FOCUS_AREA', 'FA4', LONG_AGO);
      await frequency('bob', 'FOCUS_AREA', 'FA4', 'INSTANT');
      await event('april');
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ emails: [] });
      await emails.runHourly(MONDAY_RUN);
      expect(mails[0].text).not.toContain('Neurotech');
    });

    it('preference off: nothing, and the right-away items close', async () => {
      await db().notificationSetting.create({ data: { memberUid: 'bob', calendarUpdateEmailsEnabled: false } });
      await event('soon', SOON);
      await scan(6);
      await emails.runInstant(at(7));
      await emails.runHourly(MONDAY_RUN);
      expect(mails).toEqual([]);
      expect(await items()).toEqual([expect.objectContaining({ instantClosedAt: at(7), instantEmailUid: null })]);
    });

    it.each<[string, Record<string, unknown>]>([
      ['no email', { email: null }],
      ['an inactive email', { hasInactiveEmail: true }],
      ['a service account', { isServiceAccount: true }],
    ])('%s: nothing', async (_what, data) => {
      await member('cat', data);
      await follow('cat', 'CITY', 'Lisbon', at(2));
      await event('soon', SOON);
      await scan(6);
      await emails.runInstant(at(7));
      expect(mails.map((mail) => mail.to[0])).toEqual(['bob@example.com']);
    });

    it('not held back by the activation 7-day gap, and it adds no activation send', async () => {
      await db().activationEmailSend.create({
        data: { uid: 'act-1', memberUid: 'bob', kind: 'member-viewers', sentAt: at(-60) },
      });
      await event('soon', SOON);
      await scan(6);
      await emails.runInstant(at(7));
      expect(mails).toHaveLength(1);
      expect(await db().activationEmailSend.findMany()).toHaveLength(1);
    });
  });

  (_name === 'on Postgres' ? it : it.skip)('a run while another holds the lock sends and closes nothing', async () => {
    await event('soon', SOON);
    await scan(6);
    await db().$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('pl-event-calendar-email'))::text`;
      expect(await emails.runInstant(at(7))).toMatchObject({ outcome: 'locked', sent: 0 });
    });
    expect(mails).toEqual([]);
    expect((await items()).every((item: any) => !item.instantEmailUid && !item.instantClosedAt)).toBe(true);
    expect(await emails.runInstant(at(8))).toMatchObject({ outcome: 'ran', sent: 1 });
  });

  describe('IS_EMAIL_ENABLED not exactly "true": the SES client is never called, on any path', () => {
    let previews: jest.SpyInstance;

    beforeEach(() => {
      awsSdk.SES.mockClear();
      awsSdk.sendRawEmail.mockReset();
      // Were it called, SES would refuse every email (a 400): the retry and FAILED path would run.
      awsSdk.sendRawEmail.mockImplementation(() => ({
        promise: () => Promise.reject(Object.assign(new Error('Address refused'), { statusCode: 400 })),
      }));
      // The preview file, not written in a spec.
      previews = jest.spyOn(PLEventCalendarEmailSender.prototype as any, 'preview').mockImplementation(() => undefined);
    });

    /** The real AwsService under the sender: its own IS_EMAIL_ENABLED check is the second guard. */
    function realEmails() {
      const sender = new PLEventCalendarEmailSender(db(), new AwsService());
      (sender as any).pause = jest.fn(async () => undefined);
      return keptAlive(new PLEventCalendarEmailService(db(), sender));
    }

    const soonOn = (day: number) => ({
      startDate: utc(`2027-03-0${day}T18:00:00Z`),
      endDate: utc(`2027-03-0${day}T21:00:00Z`),
    });

    /** S1, S2 (a new date), S2 (removed), the combined email past the cap, then S3 on Monday. */
    async function everyPath(service: PLEventCalendarEmailService) {
      await known('moved', SOON);
      await known('gone', SOON);
      await event('new', SOON);
      await edit('moved', 4, soonOn(6));
      await edit('gone', 4, { isDeleted: true });
      await scan(7);
      const instant = await service.runInstant(at(8));
      await event('c1', { ...soonOn(6), updatedAt: at(10) });
      await event('c2', { ...soonOn(7), updatedAt: at(10) });
      await scan(13);
      const held = await service.runInstant(at(14));
      const combined = await service.runHourly(utc('2027-03-03T16:05:00Z'));
      // Within the scan's 30-minute gap, else the scan refills and tells nobody.
      await event('april', { updatedAt: at(20) });
      await scan(25);
      const weekly = await service.runHourly(MONDAY_RUN);
      return { instant, held, combined, weekly };
    }

    it.each<[string, string | undefined]>([
      ['unset', undefined],
      ['empty', ''],
      ['"false"', 'false'],
      ['"FALSE"', 'FALSE'],
      ['"0"', '0'],
      ['"1"', '1'],
      ['"yes"', 'yes'],
      ['"TRUE " (a space after)', 'TRUE '],
      ['" true" (a space before)', ' true'],
      ['"true\\n"', 'true\n'],
    ])('%s: previews only, the SES client is never made or called', async (_name, value) => {
      if (value === undefined) delete process.env.IS_EMAIL_ENABLED;
      else process.env.IS_EMAIL_ENABLED = value;
      const runs = await everyPath(realEmails());

      expect(runs.instant).toMatchObject({
        outcome: 'ran',
        emails: ['instant bob 1', 'instant bob 1', 'instant bob 1'],
      });
      expect(runs.instant).toMatchObject({ previews: 3, sent: 0, failed: 0, unconfirmed: 0, errors: 0 });
      expect(runs.held).toMatchObject({ held: 2, sent: 0 });
      expect(runs.combined).toMatchObject({ emails: ['combined bob 2'], previews: 1, sent: 0, failed: 0 });
      expect(runs.weekly).toMatchObject({ emails: ['weekly bob 1'], previews: 1, sent: 0, failed: 0 });
      expect(awsSdk.SES).not.toHaveBeenCalled();
      expect(awsSdk.sendRawEmail).not.toHaveBeenCalled();
      expect((await rows()).map((row) => row.status)).toEqual(['PREVIEW', 'PREVIEW', 'PREVIEW', 'PREVIEW', 'PREVIEW']);
      expect(previews).toHaveBeenCalledTimes(5);
    });

    // The second guard, behind the sender's own check: AwsService.sendHtmlEmail refuses by itself too.
    it.each([undefined, '', 'false', 'TRUE ', ' true', 'yes'])(
      'AwsService.sendHtmlEmail with IS_EMAIL_ENABLED %p: null, no SES client',
      async (value) => {
        if (value === undefined) delete process.env.IS_EMAIL_ENABLED;
        else process.env.IS_EMAIL_ENABLED = value;
        const mail = {
          from: 'Member Services <members@example.com>',
          to: ['bob@example.com'],
          subject: 's',
          html: 'h',
          text: 't',
        };
        await expect(new AwsService().sendHtmlEmail(mail)).resolves.toBeNull();
        expect(awsSdk.SES).not.toHaveBeenCalled();
        expect(awsSdk.sendRawEmail).not.toHaveBeenCalled();
      }
    );

    // The positive twins: the same paths do reach the SES client when the value is "true".
    it.each(['true', 'TRUE', 'True'])('"%s": the same paths call the SES client', async (value) => {
      process.env.IS_EMAIL_ENABLED = value;
      awsSdk.sendRawEmail.mockImplementation(() => ({ promise: () => Promise.resolve({ MessageId: 'm' }) }));
      const runs = await everyPath(realEmails());
      expect([runs.instant.sent, runs.combined.sent, runs.weekly.sent]).toEqual([3, 1, 1]);
      expect(awsSdk.sendRawEmail).toHaveBeenCalledTimes(5);
      expect((await rows()).map((row) => row.status)).toEqual(['SENT', 'SENT', 'SENT', 'SENT', 'SENT']);
      expect(previews).not.toHaveBeenCalled();
    });

    it.each<[string, string | undefined, 'never on' | 'on before']>([
      ['unset, never on before', undefined, 'never on'],
      ['"false", never on before', 'false', 'never on'],
      ['unset, on before', undefined, 'on before'],
      ['"false", on before', 'false', 'on before'],
    ])(
      'EVENT_CALENDAR_EMAIL_ENABLED %s, in-app on: no SES, no email item, and the switch-on sends nothing old',
      async (_name, value, history) => {
        // SES would be live: only the email switch keeps it quiet.
        process.env.IS_EMAIL_ENABLED = 'true';
        awsSdk.sendRawEmail.mockImplementation(() => ({ promise: () => Promise.resolve({ MessageId: 'm' }) }));
        if (history === 'never on') await db().pLEventCalendarEmailState.deleteMany({});
        if (value === undefined) delete process.env.EVENT_CALENDAR_EMAIL_ENABLED;
        else process.env.EVENT_CALENDAR_EMAIL_ENABLED = value;
        const service = realEmails();

        // Changes the in-app notices tell: a new event soon, one in April, a new date and a removal.
        await known('moved', SOON);
        await known('gone', SOON);
        await event('new', SOON);
        await event('april');
        await edit('moved', 4, soonOn(6));
        await edit('gone', 4, { isDeleted: true });
        expect(await scanner.scan(at(7))).toMatchObject({ outcome: 'scanned', changes: 4 });
        expect(await service.runInstant(at(8))).toMatchObject({ outcome: 'off' });
        expect(await service.runHourly(at(9))).toMatchObject({ outcome: 'off' });
        expect(await db().pLEventCalendarEmailItem.count()).toBe(0);
        expect(await rows()).toEqual([]);

        // Switched on: nothing from the time it was off goes, right away or on Monday.
        process.env.EVENT_CALENDAR_EMAIL_ENABLED = 'true';
        await scan(10);
        expect(await service.runInstant(at(11))).toMatchObject({ outcome: 'ran', emails: [] });
        expect(await service.runHourly(MONDAY_RUN)).toMatchObject({ outcome: 'ran', emails: [] });
        expect(awsSdk.SES).not.toHaveBeenCalled();
        expect(awsSdk.sendRawEmail).not.toHaveBeenCalled();
        expect(await rows()).toEqual([]);
      }
    );

    it('"true" and SES refusing: the retry and FAILED path calls the SES client', async () => {
      process.env.IS_EMAIL_ENABLED = 'true';
      await event('new', SOON);
      await scan(7);
      expect(await realEmails().runInstant(at(8))).toMatchObject({ failed: 1, sent: 0 });
      expect(awsSdk.sendRawEmail).toHaveBeenCalledTimes(3);
      expect((await rows())[0].status).toBe('FAILED');
    });
  });

  describe('one email at a time', () => {
    const others = async () => {
      for (const uid of ['ann', 'cid', 'dan']) {
        await member(uid);
        await follow(uid, 'CITY', 'Lisbon', at(2));
      }
    };

    it('each email is claimed right before it is sent', async () => {
      await others();
      await event('soon', SOON);
      await scan(6);
      const claimedWhenSent: number[] = [];
      ses.sendHtmlEmail.mockImplementation(async (mail: Mail) => {
        claimedWhenSent.push((await rows()).length);
        mails.push(mail);
        return { MessageId: 'm' };
      });
      expect(await emails.runInstant(at(7))).toMatchObject({ sent: 4 });
      expect(claimedWhenSent).toEqual([1, 2, 3, 4]);
    });

    it('a database error on one email does not stop the others', async () => {
      await others();
      await event('soon', SOON);
      await scan(6);
      const real = db().$transaction.bind(db());
      let calls = 0;
      jest.spyOn(db(), '$transaction').mockImplementation(((...args: any[]) => {
        calls += 1;
        // The claim of the first email (after the plan) meets a pool error.
        if (calls === 2) return Promise.reject(new Error('Timed out fetching a new connection from the pool'));
        return (real as any)(...args);
      }) as any);
      const result = await emails.runInstant(at(7));
      expect(result).toMatchObject({ sent: 3, errors: 1 });
      expect(mails).toHaveLength(3);
    });

    it('an error before SES was called releases the email: the next run sends it', async () => {
      await event('soon', SOON);
      await scan(6);
      const issue = tokens.issueCalendarEmailStopToken;
      jest.spyOn(tokens, 'issueCalendarEmailStopToken').mockImplementationOnce(() => {
        throw new Error('signing failed');
      });
      expect(await emails.runInstant(at(7))).toMatchObject({ sent: 0, errors: 1 });
      expect(await rows()).toEqual([]);
      expect(await items()).toEqual([expect.objectContaining({ instantClosedAt: null, instantEmailUid: null })]);
      (tokens.issueCalendarEmailStopToken as jest.Mock).mockImplementation(issue);
      expect(await emails.runInstant(at(8))).toMatchObject({ sent: 1 });
    });

    it('an error after SES was called keeps the row: never sent twice', async () => {
      await event('soon', SOON);
      await scan(6);
      const sender = new PLEventCalendarEmailSender(db(), ses as any);
      const raw = new PLEventCalendarEmailService(db(), sender);
      const send = sender.send.bind(sender);
      jest.spyOn(sender, 'send').mockImplementationOnce(async (...args: Parameters<typeof send>) => {
        await send(...args);
        throw new Error('connection lost after SES');
      });
      expect(await raw.runInstant(at(7))).toMatchObject({ errors: 1 });
      expect(await rows()).toEqual([expect.objectContaining({ status: 'SENT' })]);
      await raw.runInstant(at(8));
      expect(mails).toHaveLength(1);
    });

    it('another run closed the items between the plan and the claim: no email, no row', async () => {
      await event('soon', SOON);
      await scan(6);
      const raw = newEmails() as any;
      const claimOne = raw.claimOne.bind(raw);
      raw.claimOne = jest.fn(async (tx: any, email: any, now: Date) => {
        await tx.pLEventCalendarEmailItem.updateMany({ data: { instantClosedAt: now } });
        return claimOne(tx, email, now);
      });
      expect(await raw.runInstant(at(7))).toMatchObject({ emails: [], sent: 0 });
      expect(await rows()).toEqual([]);
      expect(mails).toEqual([]);
    });

    it('matches each change once, whatever the number of members', async () => {
      for (let index = 0; index < 30; index += 1) {
        await member(`m${index}`);
        await follow(`m${index}`, 'CITY', 'Lisbon', at(2));
      }
      for (const uid of ['a', 'b', 'c']) await event(uid);
      await scan(6);
      const spy = jest.spyOn(recipients, 'calendarChangeMatches');
      await emails.runInstant(at(7));
      await emails.runHourly(MONDAY_RUN);
      expect(spy).toHaveBeenCalled();
      for (const [, changes] of spy.mock.calls) expect(changes.length).toBeLessThanOrEqual(3);
    });
  });

  describe('a long gap', () => {
    it('emails off for 5 weeks: what was open then goes out neither right away nor on Monday', async () => {
      const raw = newEmails();
      await frequency('bob', 'CITY', 'Lisbon', 'INSTANT');
      const june = (day: number) => ({
        startDate: utc(`2027-06-0${day}T18:00:00Z`),
        endDate: utc(`2027-06-0${day}T21:00:00Z`),
      });
      for (const day of [1, 2, 3, 4, 5]) await event(`j${day}`, june(day));
      await scan(6);
      expect(await raw.runInstant(at(7))).toMatchObject({ sent: 3, held: 2 });
      process.env.EVENT_CALENDAR_EMAIL_ENABLED = 'false';
      expect(await raw.runHourly(utc('2027-03-15T12:05:00Z'))).toMatchObject({ outcome: 'off' });
      process.env.EVENT_CALENDAR_EMAIL_ENABLED = 'true';
      // The scan kept running meanwhile (here: one refill), and writes a new event a few minutes before the first real
      // run; that one still goes.
      await scanner.scan(utc('2027-04-12T11:55:00Z'));
      await event('fresh', { ...june(9), updatedAt: utc('2027-04-12T11:58:00Z') });
      await scanner.scan(utc('2027-04-12T12:01:00Z'));
      expect(await raw.runInstant(utc('2027-04-12T12:04:00Z'))).toMatchObject({
        outcome: 'ran',
        emails: ['instant bob 1'],
      });
      expect(mails).toHaveLength(4);
      expect(mails[3].subject).toContain('Event fresh');
      // Monday 12 April, 08:05 in New York: nothing old in the weekly email either.
      expect(await raw.runHourly(utc('2027-04-12T12:05:00Z'))).toMatchObject({ outcome: 'ran', emails: [] });
      expect(
        (await items())
          .filter((item: any) => item.eventUid !== 'fresh')
          .every((item: any) => item.instantClosedAt && item.weeklyClosedAt)
      ).toBe(true);
    });

    it('a dry run for 3 weeks: what it saw is no backlog for the first real Monday', async () => {
      const raw = newEmails();
      process.env.EVENT_CALENDAR_EMAIL_DRY_RUN = 'true';
      await event('april');
      await scan(6);
      expect(await raw.runInstant(at(7))).toMatchObject({ outcome: 'dry-run' });
      expect(await raw.runHourly(MONDAY_RUN)).toMatchObject({ outcome: 'dry-run', emails: ['weekly bob 1'] });
      process.env.EVENT_CALENDAR_EMAIL_DRY_RUN = 'false';
      expect(await raw.runHourly(utc('2027-03-22T12:05:00Z'))).toMatchObject({ outcome: 'ran', emails: [] });
    });

    it('a dry run before the first real run says how many would get items if old subscriptions counted', async () => {
      await db().pLEventCalendarEmailState.deleteMany({});
      process.env.EVENT_CALENDAR_EMAIL_DRY_RUN = 'true';
      const log = jest.spyOn((scanner as any).logger, 'log');
      await event('april');
      await scan(6);
      expect(await items()).toEqual([]);
      // Level first: web-api's winston logger takes `log(level, text)`, a bare `log(text)` is no log line there.
      expect(log.mock.calls.map(([level, line]) => `${level} ${line}`)).toContainEqual(
        'info ' +
          'Calendar email dry run: no email items, as only subscriptions from the first real run count; ' +
          'if every subscription counted, 1 member would get items for 1 change'
      );
    });

    it('a gap under 3 days is an outage: Monday still sends what was open', async () => {
      const raw = newEmails();
      await event('april');
      await scan(6);
      await raw.runInstant(utc('2027-03-06T12:00:00Z'));
      expect(await raw.runHourly(MONDAY_RUN)).toMatchObject({ emails: ['weekly bob 1'] });
    });
  });

  describe('at most once', () => {
    it('two runs at once send one email', async () => {
      await event('soon', SOON);
      await scan(6);
      const second = newEmails();
      const results = await Promise.all([emails.runInstant(at(7)), second.runInstant(at(7))]);
      expect(mails).toHaveLength(1);
      expect(results.reduce((sum, result) => sum + result.sent, 0)).toBe(1);
      expect(await rows()).toHaveLength(1);
    });

    it('a dry run writes nothing a real run needs; the real run then sends once', async () => {
      await event('soon', SOON);
      await scan(6);
      const state = await db().pLEventCalendarEmailState.findUnique({ where: { id: 1 } });
      await event('later');
      await scan(9);
      const before = await items();
      process.env.EVENT_CALENDAR_EMAIL_DRY_RUN = 'True';
      expect(await emails.runInstant(at(10))).toMatchObject({ outcome: 'dry-run', emails: ['instant bob 1'], sent: 0 });
      expect(await emails.runHourly(MONDAY_RUN)).toMatchObject({ outcome: 'dry-run', emails: ['weekly bob 1'] });
      expect(ses.sendHtmlEmail).not.toHaveBeenCalled();
      expect(await rows()).toEqual([]);
      expect(await items()).toEqual(before);
      expect(await db().pLEventCalendarEmailState.findUnique({ where: { id: 1 } })).toEqual(state);

      process.env.EVENT_CALENDAR_EMAIL_DRY_RUN = 'false';
      expect(await emails.runInstant(at(11))).toMatchObject({ outcome: 'ran', sent: 1 });
      expect(await emails.runInstant(at(12))).toMatchObject({ sent: 0 });
      expect(mails).toHaveLength(1);
    });

    it('switch-on: what the scan wrote before the first real run is no backlog, in either lane', async () => {
      jest.spyOn(switches, 'calendarEmailSubscribedFrom').mockReturnValue(undefined);
      await db().pLEventCalendarEmailState.deleteMany({});
      process.env.EVENT_CALENDAR_EMAIL_DRY_RUN = 'true';
      await event('soon', SOON);
      await event('later');
      await scan(6);
      expect(await items()).toHaveLength(2);
      expect(await emails.runInstant(at(7))).toMatchObject({ outcome: 'dry-run' });
      expect(await db().pLEventCalendarEmailState.findMany()).toEqual([]);

      process.env.EVENT_CALENDAR_EMAIL_DRY_RUN = 'false';
      expect(await emails.runInstant(at(8))).toMatchObject({ outcome: 'ran', emails: [] });
      expect(await emails.runHourly(MONDAY_RUN)).toMatchObject({ emails: [] });
      expect(mails).toEqual([]);
      const state = await db().pLEventCalendarEmailState.findUnique({ where: { id: 1 } });
      expect(state.emailSendingStartedAt).toEqual(at(8));
    });

    it('start lines: the mode once per process, the first real run with the count of closed items', async () => {
      jest.spyOn(switches, 'calendarEmailSubscribedFrom').mockReturnValue(undefined);
      await db().pLEventCalendarEmailState.deleteMany({});
      await event('soon', SOON);
      await event('later');
      await scan(6);
      const fresh = newEmails();
      const log = jest.spyOn((fresh as any).logger, 'log');
      const lines = () =>
        log.mock.calls
          .map((call) => call.join(' | '))
          .filter((line) => /Calendar emails: (mode|first real run)/.test(line));

      process.env.EVENT_CALENDAR_EMAIL_DRY_RUN = 'true';
      await fresh.runInstant(at(7));
      await fresh.runHourly(at(7));
      expect(lines()).toEqual(['info | Calendar emails: mode dry run (nothing is sent)']);

      // One item already closed in the right-away lane (as the 24-hour rule does) is still open for Monday: it counts,
      // once.
      const [first] = await items();
      await db().pLEventCalendarEmailItem.update({ where: { uid: first.uid }, data: { instantClosedAt: at(7) } });
      process.env.EVENT_CALENDAR_EMAIL_DRY_RUN = 'false';
      await fresh.runInstant(at(8));
      await fresh.runHourly(at(8));
      await fresh.runInstant(at(9));
      expect(lines()).toEqual([
        'info | Calendar emails: mode dry run (nothing is sent)',
        'info | Calendar emails: mode on',
        'info | Calendar emails: first real run, sending starts now, 2 open items closed',
      ]);
      // A process started after the first real run says only its mode; no member uid or address in a start line.
      const next = newEmails();
      const nextLog = jest.spyOn((next as any).logger, 'log');
      await next.runInstant(at(10));
      await next.runInstant(at(11));
      expect(nextLog.mock.calls.filter((call) => /Calendar emails: (mode|first)/.test(call.join(' ')))).toEqual([
        ['info', 'Calendar emails: mode on'],
      ]);
      expect(JSON.stringify(lines())).not.toMatch(/bob|@/);
    });

    it('start lines: off says so once, and with IS_EMAIL_ENABLED off "on" says previews only', async () => {
      const off = newEmails();
      const log = jest.spyOn((off as any).logger, 'log');
      process.env.EVENT_CALENDAR_EMAIL_ENABLED = 'false';
      await off.runInstant(at(7));
      await off.runHourly(at(7));
      expect(log.mock.calls).toEqual([['info', 'Calendar emails: mode off']]);

      ses.isEmailServiceEnabled.mockReturnValue(false);
      process.env.EVENT_CALENDAR_EMAIL_ENABLED = 'true';
      const previews = newEmails();
      const previewLog = jest.spyOn((previews as any).logger, 'log');
      await previews.runInstant(at(8));
      expect(previewLog.mock.calls.filter((call) => /mode/.test(call.join(' ')))).toEqual([
        ['info', 'Calendar emails: mode on, IS_EMAIL_ENABLED is not true: previews only, no SES'],
      ]);
    });

    it('a crash after the claim: the CLAIMED row counts as sent, its items are never sent again', async () => {
      await event('soon', SOON);
      await scan(6);
      const crashing = newEmails();
      // The pod stops between the claim and SES: nothing of this run runs after it, the release neither.
      const stop = async () => {
        throw new Error('pod stopped');
      };
      (crashing as any).deliver = jest.fn(stop);
      (crashing as any).release = jest.fn(stop);
      await expect(crashing.runInstant(at(7))).rejects.toThrow('pod stopped');
      const [row] = await rows();
      expect(row.status).toBe('CLAIMED');
      expect(await items()).toEqual([expect.objectContaining({ instantEmailUid: row.uid, instantClosedAt: at(7) })]);
      await emails.runInstant(at(8));
      await emails.runInstant(at(60));
      expect(mails).toEqual([]);
    });

    it('SES may have it (a 5xx): no retry, kept as CLAIMED, never sent again', async () => {
      await event('soon', SOON);
      await scan(6);
      ses.sendHtmlEmail.mockRejectedValueOnce(Object.assign(new Error('Service Unavailable'), { statusCode: 503 }));
      expect(await emails.runInstant(at(7))).toMatchObject({ unconfirmed: 1, sent: 0 });
      expect((await rows())[0]).toMatchObject({ status: 'CLAIMED', error: 'Service Unavailable' });
      await emails.runInstant(at(8));
      expect(ses.sendHtmlEmail).toHaveBeenCalledTimes(1);
    });

    it('SES refused it before taking it: tried again in the run, sent once', async () => {
      await event('soon', SOON);
      await scan(6);
      const throttled = Object.assign(new Error('Rate exceeded'), { statusCode: 400, code: 'Throttling' });
      ses.sendHtmlEmail.mockRejectedValueOnce(throttled).mockRejectedValueOnce(throttled);
      expect(await emails.runInstant(at(7))).toMatchObject({ sent: 1, failed: 0 });
      expect(ses.sendHtmlEmail).toHaveBeenCalledTimes(3);
      expect((await rows())[0]).toMatchObject({ status: 'SENT', sesMessageId: 'msg-1' });
    });

    it('a failed run frees the key and the next run sends it', async () => {
      await event('soon', SOON);
      await scan(6);
      const refused = Object.assign(new Error('Rate exceeded'), { statusCode: 400 });
      ses.sendHtmlEmail.mockRejectedValueOnce(refused).mockRejectedValueOnce(refused).mockRejectedValueOnce(refused);
      expect(await emails.runInstant(at(7))).toMatchObject({ failed: 1 });
      expect((await rows())[0]).toMatchObject({ status: 'FAILED', sendKey: expect.stringContaining(FAILED_KEY_MARK) });
      expect(await items()).toEqual([expect.objectContaining({ instantClosedAt: null, instantEmailUid: null })]);
      expect(await emails.runInstant(at(8))).toMatchObject({ sent: 1 });
      expect(subjects()).toEqual(['New in Lisbon: Event soon, this Friday']);
    });

    describe('SES refused it and the FAILED write meets a database error (LAB-3790)', () => {
      const refuseAll = () =>
        ses.sendHtmlEmail.mockRejectedValue(Object.assign(new Error('Address refused'), { statusCode: 400 }));
      const sendAgain = () =>
        ses.sendHtmlEmail.mockImplementation(async (mail: Mail) => {
          mails.push(mail);
          return { MessageId: 'again' };
        });
      /** The FAILED writes: the transactions after the 3 refusals, up to `failing` of them. */
      function failedWrites(failing: number, commitFirst: boolean) {
        const real = db().$transaction.bind(db());
        let tries = 0;
        jest.spyOn(db(), '$transaction').mockImplementation((async (...args: any[]) => {
          if (ses.sendHtmlEmail.mock.calls.length < 3 || tries >= failing) return (real as any)(...args);
          tries += 1;
          // Committed, and the answer is lost on the way back.
          if (commitFirst) await (real as any)(...args);
          throw new Error('Connection terminated unexpectedly');
        }) as any);
        return () => tries;
      }

      it('a commit whose answer is lost: tried again, FAILED once, the key renamed once', async () => {
        await event('soon', SOON);
        await scan(6);
        refuseAll();
        const tries = failedWrites(1, true);
        expect(await emails.runInstant(at(7))).toMatchObject({ failed: 1, errors: 0 });
        expect(tries()).toBe(1);
        const [row] = await rows();
        expect(row.status).toBe('FAILED');
        expect(row.sendKey.split(FAILED_KEY_MARK)).toHaveLength(2);
        expect(await items()).toEqual([expect.objectContaining({ instantClosedAt: null, instantEmailUid: null })]);
        jest.restoreAllMocks();
        sendAgain();
        expect(await emails.runInstant(at(8))).toMatchObject({ sent: 1 });
        expect(await emails.runInstant(at(9))).toMatchObject({ emails: [] });
        expect(mails).toHaveLength(1);
      });

      it('the 3 tries in the send fail: once more after the run, FAILED, and the next run sends it once', async () => {
        await event('soon', SOON);
        await scan(6);
        refuseAll();
        const tries = failedWrites(3, false);
        expect(await emails.runInstant(at(7))).toMatchObject({ failed: 1, errors: 0, unconfirmed: 0 });
        expect(tries()).toBe(3);
        const [row] = await rows();
        // The count of failed runs stays: the key is renamed as for any FAILED row.
        expect(row.status).toBe('FAILED');
        expect(row.sendKey.split(FAILED_KEY_MARK)).toHaveLength(2);
        expect(await items()).toEqual([expect.objectContaining({ instantClosedAt: null, instantEmailUid: null })]);
        jest.restoreAllMocks();
        sendAgain();
        expect(await emails.runInstant(at(8))).toMatchObject({ sent: 1 });
        expect(await emails.runInstant(at(9))).toMatchObject({ emails: [] });
        expect(mails).toHaveLength(1);
      });

      it('every FAILED write fails: kept CLAIMED, lost and never doubled', async () => {
        await event('soon', SOON);
        await scan(6);
        refuseAll();
        const tries = failedWrites(6, false);
        expect(await emails.runInstant(at(7))).toMatchObject({ failed: 1, errors: 0 });
        expect(tries()).toBe(6);
        expect(await rows()).toEqual([expect.objectContaining({ status: 'CLAIMED' })]);
        jest.restoreAllMocks();
        sendAgain();
        expect(await emails.runInstant(at(8))).toMatchObject({ emails: [] });
        expect(mails).toHaveLength(0);
      });

      it('SES may have it: kept CLAIMED and never sent again, also when the row write fails', async () => {
        await event('soon', SOON);
        await scan(6);
        ses.sendHtmlEmail.mockRejectedValueOnce(Object.assign(new Error('Service unavailable'), { statusCode: 503 }));
        const record = jest
          .spyOn(db().pLEventCalendarEmail, 'updateMany')
          .mockRejectedValueOnce(new Error('Connection terminated unexpectedly'));
        expect(await emails.runInstant(at(7))).toMatchObject({ unconfirmed: 1, failed: 0 });
        expect(record).toHaveBeenCalledTimes(1);
        record.mockRestore();
        expect(await rows()).toEqual([expect.objectContaining({ status: 'CLAIMED' })]);
        expect(await emails.runInstant(at(8))).toMatchObject({ emails: [] });
        expect(ses.sendHtmlEmail).toHaveBeenCalledTimes(1);
      });
    });

    it('refused in 3 runs: it stops trying right away, and the weekly email still carries the event', async () => {
      // Monday 07:00 in New York: right away now, and still on when the weekly email goes at 08:00.
      await event('soon', { startDate: utc('2027-03-08T12:00:00Z'), endDate: utc('2027-03-08T20:00:00Z') });
      await scan(6);
      ses.sendHtmlEmail.mockRejectedValue(Object.assign(new Error('Rate exceeded'), { statusCode: 400 }));
      for (const minutes of [7, 8, 9]) expect(await emails.runInstant(at(minutes))).toMatchObject({ failed: 1 });
      expect(await emails.runInstant(at(10))).toMatchObject({ emails: [] });
      expect(ses.sendHtmlEmail).toHaveBeenCalledTimes(9);
      ses.sendHtmlEmail.mockImplementation(async (mail: Mail) => {
        mails.push(mail);
        return { MessageId: 'later' };
      });
      await emails.runHourly(MONDAY_RUN);
      expect(subjects()).toEqual(['This week in your calendars: 1 new event']);
    });

    it('IS_EMAIL_ENABLED off: a preview file, no SES call, and it counts as sent', async () => {
      ses.isEmailServiceEnabled.mockReturnValue(false);
      await event('soon', SOON);
      await scan(6);
      expect(await emails.runInstant(at(7))).toMatchObject({ previews: 1, sent: 0 });
      expect(ses.sendHtmlEmail).not.toHaveBeenCalled();
      expect((await rows())[0].status).toBe('PREVIEW');
      await emails.runInstant(at(8));
      expect(ses.sendHtmlEmail).not.toHaveBeenCalled();
    });

    it('right-away items older than two days are not sent right away (a long outage)', async () => {
      await event('soon', { startDate: utc('2027-03-07T18:00:00Z'), endDate: utc('2027-03-07T21:00:00Z') });
      await scan(6);
      expect(await emails.runInstant(at(3 * 24 * 60))).toMatchObject({ emails: [] });
      expect(await items()).toEqual([
        expect.objectContaining({ instantClosedAt: at(3 * 24 * 60), weeklyClosedAt: null }),
      ]);
    });

    it('switched off, a run touches no table', async () => {
      process.env.EVENT_CALENDAR_EMAIL_ENABLED = 'false';
      const spy = jest.spyOn(db(), '$transaction');
      expect(await emails.runInstant(at(7))).toMatchObject({ outcome: 'off' });
      expect(await emails.runHourly(at(7))).toMatchObject({ outcome: 'off' });
      expect(spy).not.toHaveBeenCalled();
    });
  });
});

const CITY_KEY = { kind: 'CITY' as const, value: 'Lisbon', own: false };

function stateOf(name: string) {
  return {
    name,
    startDate: '2027-04-10T09:00:00.000Z',
    endDate: '2027-04-10T17:00:00.000Z',
    isAllDay: false,
    timezone: 'UTC',
    city: 'Lisbon',
    online: false,
    address: null,
    facets: { focus: [], city: ['Lisbon'], host: [], topic: [] },
  };
}

describe('calendar email timing', () => {
  const now = utc('2027-03-03T15:00:00Z');

  it.each<[string, any, string]>([
    ['San Francisco', { country: 'United States', latitude: 37.8, longitude: -122.4 }, 'America/Los_Angeles'],
    ['Boston', { country: 'USA', latitude: 42.4, longitude: -71.1 }, 'America/New_York'],
    ['Berlin', { country: 'Germany', latitude: 52.5, longitude: 13.4 }, 'Europe/Berlin'],
    ['a country with one zone and no point', { country: 'Japan', latitude: null, longitude: null }, 'Asia/Tokyo'],
    ['no location', null, 'America/New_York'],
    ['a country nobody knows', { country: 'Atlantis', latitude: 0, longitude: 0 }, 'America/New_York'],
  ])('the zone of a member in %s', (_where, place, zone) => {
    expect(memberEmailZone(place)).toBe(zone);
  });

  describe.each([
    ['January', utc('2027-01-13T15:00:00Z')],
    ['July', utc('2027-07-14T15:00:00Z')],
  ])('the zone in %s, by the nearest zone with the member’s country', (_month, when) => {
    it.each<[string, string, number, number, string]>([
      ['New York', 'United States', 40.71, -74.0, 'America/New_York'],
      ['San Francisco', 'United States', 37.77, -122.42, 'America/Los_Angeles'],
      ['Chicago', 'United States', 41.88, -87.63, 'America/Chicago'],
      ['Austin', 'United States', 30.27, -97.74, 'America/Chicago'],
      ['Toronto', 'Canada', 43.65, -79.38, 'America/Toronto'],
      ['Lisbon', 'Portugal', 38.72, -9.14, 'Europe/Lisbon'],
      ['Madrid', 'Spain', 40.42, -3.7, 'Europe/Madrid'],
      ['Sydney', 'Australia', -33.87, 151.21, 'Australia/Sydney'],
      // Same offset in January, not in July: the clock is both months.
      ['Denver', 'United States', 39.74, -104.99, 'America/Denver'],
      ['Phoenix', 'United States', 33.45, -112.07, 'America/Phoenix'],
    ])('%s', (_city, country, latitude, longitude, zone) => {
      const found = memberEmailZone({ country, latitude, longitude });
      expect(found).toBe(zone);
      // The weekly email that week goes at 08:00 on the member's clock, summer time or not.
      expect(moment.tz(thisWeeklySend(found, when), zone).format('ddd HH:mm')).toBe('Mon 08:00');
    });
  });

  it('the weekly window and its key', () => {
    const zone = 'America/New_York';
    expect(weeklyWindow(zone, utc('2027-03-08T12:59:00Z'))).toEqual({ open: false, key: 'weekly:2027-W10' });
    expect(weeklyWindow(zone, utc('2027-03-08T13:00:00Z'))).toEqual({ open: true, key: 'weekly:2027-W10' });
    expect(weeklyWindow(zone, utc('2027-03-09T04:59:00Z'))).toEqual({ open: true, key: 'weekly:2027-W10' });
    expect(weeklyWindow(zone, utc('2027-03-09T05:00:00Z'))).toEqual({ open: false, key: 'weekly:2027-W10' });
    // Days at the start of a year can belong to the last ISO week of the year before.
    expect(weeklyWindow('UTC', utc('2027-01-01T09:00:00Z')).key).toBe('weekly:2026-W53');
  });
});

describe('calendar email words: the calendars the reason names (LAB-3752)', () => {
  const savedEnv = { ...process.env };
  beforeAll(() => {
    process.env = { ...savedEnv, WEB_UI_BASE_URL: 'https://app.test', WEB_API_BASE_URL: 'https://api.test' };
  });
  afterAll(() => {
    process.env = { ...savedEnv };
  });
  const NOW = new Date('2027-03-03T15:00:00.000Z');
  const links = { stopAll: 'https://app.test/stop', stopCalendar: 'https://app.test/stop-one' };
  const state = {
    name: 'Event a',
    startDate: '2027-04-10T09:00:00.000Z',
    endDate: '2027-04-10T17:00:00.000Z',
    isAllDay: false,
    timezone: 'Europe/Lisbon',
    city: 'Lisbon',
    online: false,
    address: null,
    facets: { focus: [], city: ['Lisbon'], host: [], topic: [] },
  };
  type Cal = { name: string | null; own: boolean; id?: string };
  const sub = (name: string | null, id = `c:${name}`): Cal => ({ name, own: false, id });
  const own = (name: string, id = `o:${name}`): Cal => ({ name, own: true, id });
  const event = (uid: string, calendars: Cal[]) => ({ uid, state, hostedBy: null, banner: null, calendars });
  const weekly = (...perEvent: Cal[][]) =>
    weeklyEmail({
      added: perEvent.map((calendars, index) => event(`e${index}`, calendars)),
      updated: [],
      calendars: perEvent.flat(),
      calendarsUrl: 'https://app.test/events/calendars',
      changeFrequencyUrl: 'https://app.test/settings/email#event-calendars',
      links: { stopAll: links.stopAll },
    }).text;
  const reason = (text: string) => (text.match(/(You[^\n]*?) calendars?[^\n]*?, so|(You[^\n]*?), so/) ?? [''])[0];

  it.each([
    [[[sub('Neurotech')]], 'You’re subscribed to the Neurotech calendar, so'],
    [[[sub('Neurotech')], [sub('Lisbon')]], 'You’re subscribed to the Neurotech and Lisbon calendars, so'],
    [
      [[sub('Neurotech'), sub('Lisbon')], [sub('Berlin')]],
      'You’re subscribed to the Neurotech, Lisbon and Berlin calendars, so',
    ],
    [
      [
        [sub('Neurotech'), sub('Lisbon')],
        [sub('Berlin'), sub('AI')],
      ],
      'You’re subscribed to the Neurotech, Lisbon and 2 other calendars, so',
    ],
    // A calendar the reader may not see named counts in N, and is never named.
    [
      [
        [sub('Neurotech'), sub(null, 'c:secret1')],
        [sub('Lisbon'), sub(null, 'c:secret2'), sub('Berlin')],
      ],
      'You’re subscribed to the Neurotech, Lisbon and 3 other calendars, so',
    ],
    [
      [[sub('Neurotech'), sub('Lisbon'), sub(null, 'c:secret')]],
      'You’re subscribed to the Neurotech, Lisbon and 1 other calendar, so',
    ],
    [[[sub('Neurotech'), sub(null, 'c:secret')]], 'You’re subscribed to the Neurotech calendar and 1 other, so'],
    [[[sub(null, 'c:secret')]], 'You’re subscribed to an event calendar, so'],
    [[[sub(null, 'c:s1')], [sub(null, 'c:s2')]], 'You’re subscribed to 2 event calendars, so'],
    // The same calendar on two events is one.
    [
      [[sub('Neurotech')], [sub('Neurotech')], [sub(null, 'c:s')], [sub(null, 'c:s')]],
      'You’re subscribed to the Neurotech calendar and 1 other, so',
    ],
    // Without an id an unnamed calendar still counts; two calendars with one name read as one.
    [[[sub('Neurotech'), { name: null, own: false }]], 'You’re subscribed to the Neurotech calendar and 1 other, so'],
    [[[sub('Berlin', 'c:city')], [sub('Berlin', 'c:shared')]], 'You’re subscribed to the Berlin calendar, so'],
    // Owners.
    // Owners read "You’re subscribed to" too, as on develop and in Figma (tl, 2026-12-23).
    [[[own('Bay Area Neuro')]], 'You’re subscribed to the Bay Area Neuro calendar, so'],
    [
      [[own('Bay Area Neuro')], [own('Berlin Talks')]],
      'You’re subscribed to the Bay Area Neuro and Berlin Talks calendars, so',
    ],
    [[[own('Bay Area Neuro')], [sub('Lisbon')]], 'You’re subscribed to the Bay Area Neuro and Lisbon calendars, so'],
  ] as [Cal[][], string][])('%j', (perEvent, expected) => {
    expect(reason(weekly(...perEvent))).toBe(expected);
  });

  // LAB-3791 changes the calendar names of S3 only: S1 and S2 name the one calendar their heading and "Unsubscribe
  // from" name, as on develop.
  it('S1 names the one calendar its heading and "Unsubscribe from" name', () => {
    const email = newEventEmail({ event: event('e', [sub('Neurotech'), sub('Lisbon')]), now: NOW, links });
    expect(email.text).toContain('You’re subscribed to the Neurotech calendar, so we email you');
    expect(email.text).toContain('Unsubscribe from Neurotech: https://app.test/stop-one');
    expect(email.text).toContain('New event in Neurotech\n');
  });

  describe('at most 10 rows, removals included (review r2, LOW)', () => {
    const named = (prefix: string, index: number) => ({
      ...event(`${prefix}${index}`, [sub('Neurotech')]),
      state: { ...state, name: `${prefix}-${String(index).padStart(2, '0')}` },
    });
    const list = (removals: number) =>
      weeklyEmail({
        added: [1, 2, 3].map((index) => named('Fresh', index)),
        updated: [
          ...[1, 2].map((index) => ({ ...named('Moved', index), change: 'DATE' as const, before: state })),
          ...Array.from({ length: removals }, (_, index) => ({
            ...named('Gone', index),
            change: 'REMOVED' as const,
            before: state,
          })),
        ],
        calendars: [sub('Neurotech')],
        calendarsUrl: 'https://app.test/events/calendars',
        changeFrequencyUrl: 'https://app.test/settings/email#event-calendars',
        links: { stopAll: links.stopAll },
      });
    const rows = (text: string, prefix: string) => (text.match(new RegExp(`^${prefix}-\\d\\d$`, 'gm')) ?? []).length;

    it.each([
      [0, { gone: 0, fresh: 3, moved: 2, more: 0 }],
      [9, { gone: 9, fresh: 1, moved: 0, more: 4 }],
      [10, { gone: 10, fresh: 0, moved: 0, more: 5 }],
      [11, { gone: 10, fresh: 0, moved: 0, more: 6 }],
      [60, { gone: 10, fresh: 0, moved: 0, more: 55 }],
    ])('%i removals', (removals, expected) => {
      const { text, subject } = list(removals);
      expect({
        gone: rows(text, 'Gone'),
        fresh: rows(text, 'Fresh'),
        moved: rows(text, 'Moved'),
        more: Number(text.match(/^And (\d+) more:/m)?.[1] ?? 0),
      }).toEqual(expected);
      // The counts still say all.
      expect(subject).toContain(`3 new events, ${removals + 2} updates`);
    });

    // The lead's check: what the email lists plus "And N more" is every change the subline counts, in each case.
    const counted = (removals: number, fresh: number, moved: number, layout: typeof weeklyEmail) =>
      layout({
        added: Array.from({ length: fresh }, (_, index) => named('Fresh', index)),
        updated: [
          ...Array.from({ length: moved }, (_, index) => ({
            ...named('Moved', index),
            change: 'DATE' as const,
            before: state,
          })),
          ...Array.from({ length: removals }, (_, index) => ({
            ...named('Gone', index),
            change: 'REMOVED' as const,
            before: state,
          })),
        ],
        calendars: [sub('Neurotech')],
        calendarsUrl: 'https://app.test/events/calendars',
        changeFrequencyUrl: 'https://app.test/settings/email#event-calendars',
        links: { stopAll: links.stopAll },
      });
    const cases = [0, 9, 10, 11, 60].flatMap((removals) =>
      [
        [0, 0],
        [3, 0],
        [0, 2],
        [3, 2],
        [12, 4],
      ]
        .filter(([fresh, moved]) => removals + fresh + moved > 0)
        .map(([fresh, moved]) => [removals, fresh, moved] as [number, number, number])
    );
    it.each(cases)(
      '%i removals, %i new, %i other updates: rows + "And N more" = the subline',
      (removals, fresh, moved) => {
        for (const [layout, subline] of [
          [weeklyEmail, / since last Monday\.$/],
          [combinedEmail, / that couldn’t wait for Monday\.$/],
        ] as const) {
          const { text } = counted(removals, fresh, moved, layout);
          const shown = rows(text, 'Gone') + rows(text, 'Fresh') + rows(text, 'Moved');
          const more = Number(text.match(/^And (\d+) more:/m)?.[1] ?? 0);
          const line = text.split('\n')[1];
          expect(line).toMatch(subline);
          const total = [...line.matchAll(/(\d+) (?:new events?|updates?)/g)].reduce((sum, m) => sum + Number(m[1]), 0);
          expect(total).toBe(removals + fresh + moved);
          expect(shown + more).toBe(total);
          expect(shown).toBe(Math.min(10, total));
          expect(rows(text, 'Gone')).toBe(Math.min(10, removals));
        }
      }
    );

    it('60 removals: the email stays under the size Gmail clips at', () => {
      const { html } = list(60);
      expect(Buffer.byteLength(html)).toBeLessThan(100 * 1024);
      expect(html).toContain('Unsubscribe');
    });
  });

  describe('place words (env seed proof)', () => {
    const sf = (address: string | null) => ({
      ...state,
      timezone: 'America/Los_Angeles',
      city: 'San Francisco',
      address,
      facets: { ...state.facets, city: ['San Francisco'] },
    });
    const moved = (before: string | null, after: string | null) => ({
      ...event('e', [sub('Neurotech')]),
      state: sf(after),
      change: 'PLACE' as const,
      before: sf(before),
    });
    const weeklyText = (update: ReturnType<typeof moved>) =>
      weeklyEmail({
        added: [],
        updated: [update],
        calendars: update.calendars,
        calendarsUrl: 'https://app.test/events/calendars',
        changeFrequencyUrl: 'https://app.test/settings/email#event-calendars',
        links: { stopAll: links.stopAll },
      }).text;

    it('weekly: a new street in the same city shows the street, never "X (was X)"', () => {
      const text = weeklyText(moved('500 Howard St', '1 Market St'));
      expect(text).toContain('1 Market St, San Francisco (was 500 Howard St, San Francisco)');
      expect(text).not.toMatch(/(\S[^\n()]*) \(was \1\)/);
    });

    it('weekly: a new city still shows the city alone', () => {
      const update = moved('500 Howard St', '1 Market St');
      const text = weeklyText({ ...update, before: { ...update.before, city: 'Oakland' } });
      expect(text).toContain('San Francisco (was Oakland)');
    });

    it('weekly: an address that ends with the city does not repeat it', () => {
      const text = weeklyText(moved('500 Howard St, San Francisco', '1 Market St, San Francisco'));
      expect(text).toContain('1 Market St, San Francisco (was 500 Howard St, San Francisco)');
      expect(text).not.toMatch(/San Francisco,\s*San Francisco/);
    });

    it('S2: an address that ends with the city does not repeat it, in the card or the preview text', () => {
      const email = updatedEventEmail({
        event: moved('500 Howard St, San Francisco', '1 Market St, San Francisco'),
        now: NOW,
        links,
      });
      expect(email.preheader).toBe('It was at 500 Howard St, San Francisco. Date and time are the same.');
      expect(email.text).toContain('1 Market St, San Francisco\nWas: 500 Howard St, San Francisco');
      expect(email.text + email.html).not.toMatch(/San Francisco[,\s]*(<[^>]*>\s*)*San Francisco/);
    });

    it('an edit that only adds the city to the address is no place change: nothing to tell', () => {
      const snapshot = (address: string) =>
        ({ state: sf(address), endsAt: new Date('2027-05-01T00:00:00.000Z') } as any);
      expect(finalEntry('e', sf('1 Market St'), snapshot('1 Market St, San Francisco'), NOW)).toBeNull();
      expect(finalEntry('e', sf('1 Market St, San Francisco'), snapshot('1 Market St'), NOW)).toBeNull();
      // With another change, only that one is told.
      const moved = {
        ...sf('1 Market St, San Francisco'),
        startDate: '2027-04-11T09:00:00.000Z',
        endDate: '2027-04-11T17:00:00.000Z',
      };
      expect(
        finalEntry('e', sf('1 Market St'), { state: moved, endsAt: new Date('2027-05-01T00:00:00.000Z') } as any, NOW)
          ?.fields
      ).toEqual(['date']);
      // A real move still is one.
      expect(finalEntry('e', sf('500 Howard St'), snapshot('1 Market St'), NOW)?.fields).toEqual(['place']);
    });

    it('S2: a new date with the city added to the address: the place is the same, nothing struck', () => {
      const moved = {
        ...sf('1 Market St, San Francisco'),
        startDate: '2027-04-11T09:00:00.000Z',
        endDate: '2027-04-11T17:00:00.000Z',
      };
      const email = updatedEventEmail({
        event: { ...event('e', [sub('Neurotech')]), state: moved, change: 'DATE', before: sf('1 Market St') },
        now: NOW,
        links,
      });
      expect(email.preheader).toBe('It was Apr 10. Time and place are the same.');
      expect(email.text).toContain('1 Market St, San Francisco\n');
      expect(email.text).not.toContain('Was: 1 Market St');
    });

    it('a city the address already names, with any separator, is not repeated', () => {
      const dubai = (address: string) => ({ ...sf(address), city: 'Dubai', timezone: 'Asia/Dubai' });
      const email = updatedEventEmail({
        event: {
          ...event('e', [sub('Neurotech')]),
          state: dubai('Dubai Harbour'),
          change: 'PLACE',
          before: dubai('Dubai - United Arab Emirates'),
        },
        now: NOW,
        links,
      });
      expect(email.preheader).toBe('It was at Dubai - United Arab Emirates. Date and time are the same.');
      expect(email.text).toContain('Dubai Harbour\nWas: Dubai - United Arab Emirates\n');
      // Must stay: a word that only starts with the city's name does not name it.
      const tower = updatedEventEmail({
        event: {
          ...event('e', [sub('Neurotech')]),
          state: dubai('Dubaian Tower 3'),
          change: 'PLACE',
          before: dubai('Old Souk 1'),
        },
        now: NOW,
        links,
      });
      expect(tower.text).toContain('Dubaian Tower 3\nDubai\nWas: Old Souk 1, Dubai\n');
    });

    it('a city of two words is named only by both; accents and case do not count', () => {
      const place = (address: string, city: string) => ({ ...sf(address), city });
      const email = (now: ReturnType<typeof sf>, before: ReturnType<typeof sf>) =>
        updatedEventEmail({
          event: { ...event('e', [sub('Neurotech')]), state: now, change: 'PLACE', before },
          now: NOW,
          links,
        });
      // "San" alone is not San Francisco.
      expect(email(place('100 San Jose Ave', 'San Francisco'), place('1 Market St', 'San Francisco')).text).toContain(
        '100 San Jose Ave\nSan Francisco\nWas: 1 Market St, San Francisco\n'
      );
      expect(
        email(place('Av. Paulista 1000, SAO PAULO', 'São Paulo'), place('Rua Augusta 1', 'São Paulo')).text
      ).toContain('Av. Paulista 1000, SAO PAULO\nWas: Rua Augusta 1, São Paulo\n');
    });

    it('S2: an address without the city keeps the city line', () => {
      const email = updatedEventEmail({ event: moved('500 Howard St', '1 Market St'), now: NOW, links });
      expect(email.text).toContain('1 Market St\nSan Francisco\nWas: 500 Howard St, San Francisco');
      expect(email.preheader).toBe('It was at 500 Howard St, San Francisco. Date and time are the same.');
    });
  });

  it('S2 for an owner and a follower at once names the owner’s calendar, as on develop', () => {
    const email = updatedEventEmail({
      event: { ...event('e', [own('Bay Area Neuro'), sub('Lisbon')]), change: 'REMOVED', before: state },
      now: NOW,
      links,
    });
    expect(email.text).toContain('You created the Bay Area Neuro calendar, so we email you');
  });

  it('the combined email keeps its words as on develop (LAB-3791: out of scope)', () => {
    const email = combinedEmail({
      added: [event('a', [own('Bay Area Neuro'), sub('Lisbon')]), event('b', [sub('Berlin'), sub('AI')])],
      updated: [],
      calendars: [own('Bay Area Neuro'), sub('Lisbon'), sub('Berlin'), sub('AI')],
      calendarsUrl: 'https://app.test/events/calendars',
      changeFrequencyUrl: 'https://app.test/settings/email#event-calendars',
      links: { stopAll: links.stopAll },
    });
    expect(email.subject).toBe('More from your calendars: 2 new events');
    expect(email.text).toContain('More from your calendars\n2 new events that couldn’t wait for Monday.\n');
    expect(email.text).toContain(
      'You’re subscribed to the Bay Area Neuro, Lisbon and 2 other calendars, so we email you about new events and updates to existing ones. Change frequency: https://app.test/settings/email#event-calendars'
    );
  });

  it('S1, S2 and S3 say Subscribe / Unsubscribe, never Follow / Unfollow (LAB-3791)', () => {
    const update = (change: 'DATE' | 'TIME' | 'PLACE' | 'REMOVED') => ({
      ...event('e', [sub('Neurotech')]),
      change,
      before: { ...state, startDate: '2027-04-11T09:00:00.000Z', endDate: '2027-04-11T17:00:00.000Z', address: 'Old' },
    });
    const rendered = [
      newEventEmail({ event: event('e', [sub('Neurotech')]), now: NOW, links }),
      newEventEmail({ event: event('e', [own('Bay Area Neuro')]), now: NOW, links }),
      ...(['DATE', 'TIME', 'PLACE', 'REMOVED'] as const).map((change) =>
        updatedEventEmail({ event: update(change), now: NOW, links })
      ),
      weeklyEmail({
        added: [event('a', [sub('Neurotech')])],
        updated: [update('DATE')],
        calendars: [sub('Neurotech')],
        calendarsUrl: 'https://app.test/events/calendars',
        changeFrequencyUrl: 'https://app.test/settings/email#event-calendars',
        links: { stopAll: links.stopAll },
      }),
    ];
    for (const email of rendered) {
      const all = [email.subject, email.preheader, email.html, email.text].join('\n');
      expect(all).not.toMatch(/follow/i);
      expect(all).toMatch(/Unsubscribe/);
    }
  });
});
