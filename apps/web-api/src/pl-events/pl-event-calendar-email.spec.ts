// The services' own imports reach heavy graphs; the scan only calls `create`.
jest.mock('../push-notifications/push-notifications.service', () => ({ PushNotificationsService: class {} }));

import { verifyCalendarEmailStopToken } from '../activation-emails/activation-email-token.util';
import {
  beforeNextWeekly,
  finalEntry,
  instantRule,
  PLEventCalendarEmailService,
} from './pl-event-calendar-email.service';
import { FAILED_KEY_MARK, PLEventCalendarEmailSender } from './pl-event-calendar-email-sender';
import { memberEmailZone, nextWeeklySend, weeklyWindow } from './pl-event-calendar-email-timing';
import * as switches from './pl-event-calendar-notifications.constants';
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
    scanner = new PLEventCalendarScanService(db(), { create: jest.fn() } as any);
    emails = newEmails();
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
      expect(mail.text).toContain('New event in Lisbon\nThis one’s soon, so we didn’t wait for Monday’s email.');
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
      expect(out.text).toContain('It was planned for this Friday, so we didn’t wait for Monday’s email.');
      expect(out.text).toContain('Was: Friday, March 5');
    });

    it('S2 removed: "was removed from Events", never "cancelled", and links the calendars', async () => {
      await known('r', SOON);
      await edit('r', 4, { isDeleted: true });
      await scan(7);
      await emails.runInstant(at(8));
      expect(subjects()).toEqual(['Event r was removed from Events']);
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
      expect(combined.text).toContain('More from your calendars\n3 new events that couldn’t wait for Monday.');
      expect((await rows()).map((row: any) => row.sendKey)).toContain('combined:2027-03-03T16');
      expect(await emails.runHourly(utc('2027-03-03T16:35:00Z'))).toMatchObject({ emails: [] });
      expect(await emails.runHourly(utc('2027-03-03T17:05:00Z'))).toMatchObject({ emails: [] });
      expect(mails).toHaveLength(4);
      // Every item went out in one email or the other.
      expect((await items()).every((item: any) => item.instantEmailUid)).toBe(true);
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
      expect(weekly.text).toContain('1 new event and 1 update since last Monday.');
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

    it('a crash after the claim: the CLAIMED row counts as sent, its items are never sent again', async () => {
      await event('soon', SOON);
      await scan(6);
      const crashing = newEmails();
      (crashing as any).deliver = jest.fn(async () => {
        throw new Error('pod stopped');
      });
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
    expect(memberEmailZone(place, now)).toBe(zone);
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
