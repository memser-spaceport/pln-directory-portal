// The services' own imports reach heavy graphs; the scan only calls `create`.
jest.mock('../push-notifications/push-notifications.service', () => ({ PushNotificationsService: class {} }));

// Jest 27 does not read axios's "exports", and its "main" is an ES module.
jest.mock('axios', () => jest.requireActual('axios/dist/node/axios.cjs'));

import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { CacheService } from '../utils/cache/cache.service';
import { PLEventCalendarScanJob } from './pl-event-calendar-scan.job';
import { PLEventCalendarScanService } from './pl-event-calendar-scan.service';
import { PLEventCalendarsService } from './pl-event-calendars.service';
import { memoryDatabase, postgresDatabase, ScanDatabase, testDatabaseUrl } from './fixtures/calendar-scan-harness';

/**
 * LAB-3751: the calendar scan and its in-app notices. The scenarios run in memory, and on a real Postgres too with
 * `EVENT_CALENDAR_TEST_DATABASE_URL` (docs/EVENTS.md): the prefilter, the lock and the unique claims are the database's.
 */

/** Friday: default events on Apr 10 start before the next Monday 08:00 send, so they still get an individual notice. */
const T0 = new Date('2027-04-09T10:00:00.000Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const LONG_AGO = new Date('2027-01-01T00:00:00.000Z');
const DAY = 24 * 60;
const tokyo = { timezone: 'Asia/Tokyo' };

const url = testDatabaseUrl();
const BACKENDS: [string, () => ScanDatabase][] = [['in memory', memoryDatabase]];
if (url) BACKENDS.push(['on Postgres', () => postgresDatabase(url)]);

describe.each(BACKENDS)('calendar scan %s', (_name, open) => {
  let database: ScanDatabase;
  let sent: Record<string, any>[];
  let push: { create: jest.Mock };
  let cache: { revalidateTags: jest.Mock; warmPages: jest.Mock };
  let scanner: PLEventCalendarScanService;
  let calendars: PLEventCalendarsService;
  const db = () => database.prisma;

  beforeAll(() => {
    database = open();
  });
  afterAll(() => database.close());

  beforeEach(async () => {
    await database.reset();
    sent = [];
    push = {
      create: jest.fn(async (dto) => {
        sent.push(dto);
      }),
    };
    // False: no call was made, so the other scenarios do not wait the second before the warm call.
    cache = { revalidateTags: jest.fn(async () => false), warmPages: jest.fn(async () => undefined) };
    scanner = new PLEventCalendarScanService(db(), push as any, cache as any);
    calendars = new PLEventCalendarsService(db());
    await gathering('lisbon', 'Lisbon, Portugal', 'Europe/Lisbon');
    await gathering('berlin', 'Berlin', 'Europe/Berlin');
  });

  const gathering = (uid: string, location: string, timezone: string | null = null) =>
    db().pLEventLocation.create({ data: { uid, location, timezone, updatedAt: LONG_AGO } });

  async function member(uid: string, data: Record<string, unknown> = {}, approval: string | null = 'APPROVED') {
    await db().member.create({ data: { uid, name: `Name ${uid}`, ...data } });
    if (approval) await db().memberApproval.create({ data: { memberUid: uid, state: approval } });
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

  /** `startDate` and `endDate` given as text, for the `it.each` tables. */
  const dates = (data: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(data).map(([key, value]) => [key, /Date$/.test(key) ? new Date(value as string) : value])
    );

  const edit = (uid: string, minutes: number, data: Record<string, unknown>) =>
    db().pLEvent.update({ where: { uid }, data: { ...data, updatedAt: at(minutes) } });

  /** Notices as `member: title`, sorted. */
  const told = () => sent.map((dto) => `${dto.recipientUid}: ${dto.title}`).sort();
  const scan = (minutes: number) => scanner.scan(at(minutes));
  /** Scans often enough between two moments that the next one is no gap. */
  async function keepScanning(from: number, to: number) {
    for (let minutes = from + 30; minutes < to; minutes += 30) await scan(minutes);
  }

  /** A follower of Lisbon, and the first, silent scan. */
  async function started() {
    await member('ann');
    await follow('ann', 'CITY', 'lisbon');
    await scan(0);
  }

  describe('what is a change', () => {
    it('the first scan learns the events and tells nobody; a later new event is told once', async () => {
      await event('old');
      await started();
      expect(sent).toEqual([]);
      await event('fresh', { updatedAt: at(1) });
      expect(await scan(4)).toMatchObject({ outcome: 'scanned', changes: 1, sent: 1 });
      expect(await scan(5)).toMatchObject({ outcome: 'scanned', changes: 0, sent: 0 });
      expect(sent).toEqual([
        {
          category: 'EVENT',
          recipientUid: 'ann',
          isPublic: false,
          title: 'New event: Event fresh',
          description: 'Apr 10 in Lisbon.',
          link: '/events/all?event=fresh',
          linkText: 'View event',
          metadata: { trigger: 'event-calendar', change: 'NEW', eventUid: 'fresh' },
        },
      ]);
    });

    it('waits until the last edit is 2 minutes old: a submission and its quick fix are one notice', async () => {
      await started();
      await event('e', { updatedAt: at(1) });
      await scan(2);
      await edit('e', 2.5, { startDate: new Date('2027-04-12T09:00:00Z'), endDate: new Date('2027-04-12T17:00:00Z') });
      await scan(3);
      await scan(4);
      expect(sent).toEqual([]);
      await scan(4.5);
      await scan(6);
      expect(sent.map((dto) => dto.description)).toEqual(['Apr 12 in Lisbon.']);
    });

    it('a new date, time and place, with what it is now', async () => {
      await event('d');
      await event('t');
      await event('p');
      await event('dp');
      await started();
      const later = { startDate: new Date('2027-04-12T09:00:00Z'), endDate: new Date('2027-04-13T17:00:00Z') };
      await edit('d', 1, later);
      await edit('t', 1, { startDate: new Date('2027-04-10T10:30:00Z') });
      await edit('p', 1, { venueAddress: 'Rua Augusta 1, Lisbon' });
      await edit('dp', 1, { ...later, locationUid: 'berlin' });
      await scan(4);
      expect(Object.fromEntries(sent.map((dto) => [dto.title, dto.description]))).toEqual({
        'Event d has a new date': 'Now Apr 12–13 in Lisbon.',
        'Event t has a new time': 'Now Apr 10, 11:30 AM – 6:00 PM (UTC+1) in Lisbon.',
        'Event p has a new place': 'Now Apr 10 at Rua Augusta 1, Lisbon.',
        'Event dp has a new date and place': 'Now Apr 12–13 in Berlin.',
      });
      expect(sent.every((dto) => dto.metadata.change === 'UPDATED')).toBe(true);
    });

    it.each<[string, Record<string, unknown>, Record<string, unknown>, string | null]>([
      ['another zone, the same instant', {}, { timezone: 'Asia/Tokyo' }, null],
      [
        'an end past midnight instead of at it',
        { endDate: '2027-04-10T23:00:00Z' },
        { endDate: '2027-04-11T00:00:00Z' },
        'date',
      ],
      ['an end at midnight instead of before it', {}, { endDate: '2027-04-10T23:00:00Z' }, 'time'],
      ['only the end', {}, { endDate: '2027-04-10T18:00:00Z' }, 'time'],
      ['all day now, the same day', {}, { isAllDay: true }, 'time'],
      ['all day, stored another way', { isAllDay: true }, { startDate: '2027-04-10T00:00:00Z' }, null],
      ['all day, a day longer', { isAllDay: true }, { endDate: '2027-04-11T17:00:00Z' }, 'date'],
      ['the same address in another spelling', { venueAddress: 'Rua São 1' }, { venueAddress: ' rua  sao 1 ' }, null],
      ['the pin only', {}, { latitude: 1.5, longitude: 2.5 }, null],
      ['no gathering any more', {}, { locationUid: null }, 'place'],
    ])('%s', async (_what, first, then, field) => {
      await event('e', dates(first));
      await started();
      await edit('e', 1, dates(then));
      await scan(4);
      expect(told()).toEqual(field ? [`ann: Event e has a new ${field}`] : []);
    });

    it.each([
      ['Rua X 1', 'Now Apr 10 at Rua X 1, Berlin.'],
      ['Rua X 1, 10115 BERLIN', 'Now Apr 10 at Rua X 1, 10115 BERLIN.'],
      ['Berliner Allee 2, Hamburg', 'Now Apr 10 at Berliner Allee 2, Hamburg, Berlin.'],
    ])('a new city with the address %s is named', async (venueAddress, description) => {
      await event('e', { venueAddress });
      await started();
      await edit('e', 1, { locationUid: 'berlin' });
      await scan(4);
      expect(sent.map((dto) => dto.description)).toEqual([description]);
    });

    // Shapes of public events: the gathering is not always the address's own city.
    it.each([
      ['Colorado', 'Denver, CO, USA'],
      ['London', 'San Francisco, CA'],
      ['New York, USA', 'Queens, NY'],
      ['Lisboa', 'Lisbon'],
    ])('in %s, a new address alone adds no city: %s', async (location, venueAddress) => {
      await gathering('g', location);
      await follow(await member('fan'), 'FOCUS_AREA', 'FA4');
      await event('e', { locationUid: 'g', venueAddress: 'Old Street 1' });
      await scan(0);
      await edit('e', 1, { venueAddress });
      // The same city in another spelling is no new city.
      await db().pLEventLocation.update({
        where: { uid: 'g' },
        data: { location: location.toUpperCase(), updatedAt: at(1) },
      });
      await scan(4);
      expect(sent.map((dto) => dto.description)).toEqual([`Now Apr 10 at ${venueAddress}.`]);
    });

    it.each([
      ['2028-04-10T09:00:00Z', '2028-04-10T17:00:00Z', 'Now Apr 10, 2028 in Lisbon.'],
      ['2028-04-10T09:00:00Z', '2028-04-12T17:00:00Z', 'Now Apr 10–12, 2028 in Lisbon.'],
      ['2027-12-30T09:00:00Z', '2028-01-02T17:00:00Z', 'Now Dec 30, 2027 – Jan 2, 2028 in Lisbon.'],
      // Midnight in Lisbon: the last day is still Dec 31, 2027.
      ['2027-12-31T09:00:00Z', '2028-01-01T00:00:00Z', 'Now Dec 31 in Lisbon.'],
    ])('the year is shown when it is another one: %s to %s', async (start, end, description) => {
      await event('e');
      await started();
      await edit('e', 1, { startDate: new Date(start), endDate: new Date(end) });
      await scan(4);
      expect(sent.map((dto) => dto.description)).toEqual([description]);
    });

    it('the year is shown when only the first day was in another one', async () => {
      await event('e');
      await started();
      await edit('e', 1, {
        startDate: new Date('2028-01-01T09:00:00Z'),
        endDate: new Date('2028-01-02T17:00:00Z'),
      });
      await scan(4);
      expect(sent.map((dto) => dto.description)).toEqual(['Now Jan 1–2, 2028 in Lisbon.']);
    });

    it('an event moved online says so', async () => {
      await event('e');
      await started();
      await edit('e', 1, { format: 'VIRTUAL' });
      await scan(4);
      expect(sent[0]).toMatchObject({ title: 'Event e has a new place', description: 'Now Apr 10 online.' });
    });

    it('a tag, host, name or description edit says nothing, and calendars match the new tags from then on', async () => {
      await event('e');
      await started();
      await member('bea');
      await follow('bea', 'FOCUS_AREA', 'FA2');
      await edit('e', 1, { tags: ['FA2'], hostName: 'Someone', name: 'Renamed', description: 'x', format: 'HYBRID' });
      await scan(4);
      expect(sent).toEqual([]);
      await edit('e', 10, { isDeleted: true });
      await scan(13);
      expect(told()).toEqual(['ann: Renamed was removed from Events', 'bea: Renamed was removed from Events']);
    });

    it('a renamed gathering moves its events, though their rows are not touched', async () => {
      await event('e');
      await event('other', { locationUid: 'berlin' });
      await started();
      const rename = (location: string, minutes: number) =>
        db().pLEventLocation.update({ where: { uid: 'lisbon' }, data: { location, updatedAt: at(minutes) } });
      await rename('LISBON', 1);
      await scan(4);
      expect(sent).toEqual([]);
      await rename('Porto, Portugal', 5);
      await scan(6);
      expect(sent).toEqual([]);
      await scan(8);
      expect(sent.map((dto) => [dto.title, dto.description])).toEqual([
        ['Event e has a new place', 'Now Apr 10 in Porto.'],
      ]);
    });

    it('a move is told to the followers of the city it left and of the one it went to, once each', async () => {
      await event('e');
      await started();
      await member('ben');
      await follow('ben', 'CITY', 'Berlin');
      await follow('ann', 'CITY', 'Berlin');
      await edit('e', 1, { locationUid: 'berlin' });
      await scan(4);
      expect(told()).toEqual(['ann: Event e has a new place', 'ben: Event e has a new place']);
    });

    it.each([
      ['deleted', (uid: string) => edit(uid, 1, { isDeleted: true })],
      ['rejected', (uid: string) => edit(uid, 1, { status: 'REJECTED' })],
      ['deleted from the database', (uid: string) => db().pLEvent.delete({ where: { uid } })],
    ])('an event %s was removed, not cancelled: told once, and opens the calendars', async (_how, remove) => {
      await event('e');
      await started();
      await remove('e');
      await scan(4);
      await scan(5);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        title: 'Event e was removed from Events',
        description: 'It was listed for Apr 10 in Lisbon.',
        link: '/events/calendars',
        linkText: 'View calendars',
        metadata: { trigger: 'event-calendar', change: 'REMOVED', eventUid: 'e' },
      });
    });

    it('a delete is told after 2 minutes, so one taken back at once is not', async () => {
      await event('e');
      await started();
      await edit('e', 1, { isDeleted: true });
      await scan(2);
      await edit('e', 2, { isDeleted: false });
      await scan(5);
      expect(sent).toEqual([]);
    });

    it('an event that ends, or is deleted after its end, says nothing', async () => {
      await event('e', { startDate: at(-60), endDate: at(10) });
      await started();
      await scan(11);
      await edit('e', 12, { isDeleted: true });
      await scan(20);
      await db().pLEvent.delete({ where: { uid: 'e' } });
      await scan(21);
      expect(sent).toEqual([]);
    });

    it('an all-day event runs to the end of its last day in its own zone', async () => {
      // Stored as the start of its last day; 01:00 UTC on Apr 10 is still Apr 9 in New York.
      await gathering('ny', 'New York', 'America/New_York');
      const day = {
        isAllDay: true,
        startDate: new Date('2027-04-09T04:00:00Z'),
        endDate: new Date('2027-04-09T04:00:00Z'),
      };
      await event('open', { locationUid: 'ny', ...day });
      await started();
      await follow('ann', 'CITY', 'New York');
      await edit('open', 15 * 60, { isDeleted: true });
      await keepScanning(0, 15 * 60 + 10);
      expect(sent).toEqual([]);
      await scan(15 * 60 + 10);
      expect(told()).toEqual(['ann: Event open was removed from Events']);
    });

    it('an all-day event that moves on its last day is told', async () => {
      const day = {
        isAllDay: true,
        startDate: new Date('2027-04-09T00:00:00Z'),
        endDate: new Date('2027-04-09T00:00:00Z'),
      };
      await event('e', day);
      await started();
      await edit('e', 1, { locationUid: 'berlin' });
      await scan(4);
      expect(told()).toEqual(['ann: Event e has a new place']);
    });

    it('a pending event is new when approved; one sent back and approved again is not', async () => {
      await event('p', { status: 'PENDING' });
      await event('a');
      await started();
      await edit('a', 1, { status: 'PENDING' });
      await scan(4);
      await edit('a', 5, { status: 'APPROVED' });
      await edit('p', 5, { status: 'APPROVED' });
      await scan(8);
      expect(told()).toEqual(['ann: New event: Event p']);
      await edit('a', 9, { status: 'PENDING' });
      await scan(12);
      await edit('a', 13, { status: 'REJECTED' });
      await scan(16);
      expect(told()).toEqual(['ann: Event a was removed from Events', 'ann: New event: Event p']);
    });

    describe('a copy of the removed event', () => {
      const removal = 'ann: Event e was removed from Events';
      const copy = (data: Record<string, unknown> = {}) => event('copy', { name: 'Event e', ...data });

      it.each<[string, (uid: string) => Promise<unknown>]>([
        ['deleted', (uid) => edit(uid, 1, { isDeleted: true })],
        ['rejected', (uid) => edit(uid, 1, { status: 'REJECTED' })],
        ['deleted from the database', (uid) => db().pLEvent.delete({ where: { uid } })],
      ])('is still shown: the one %s says nothing, then or later', async (_how, remove) => {
        await event('e');
        await copy();
        await event('alone');
        await started();
        await remove('e');
        await edit('alone', 1, { isDeleted: true });
        expect(await scan(4)).toMatchObject({ changes: 1, sent: 1 });
        await scan(5);
        expect(told()).toEqual(['ann: Event alone was removed from Events']);
        // The one that stayed is told when it goes too.
        await edit('copy', 6, { isDeleted: true });
        await scan(9);
        expect(told()).toEqual(['ann: Event alone was removed from Events', removal]);
      });

      it.each<[string, Record<string, unknown>, Record<string, unknown>, boolean]>([
        ['the name in another case, with spaces around it', {}, { name: '  EVENT E ' }, true],
        ['another name', {}, { name: 'Event e 2' }, false],
        ['another hour of the day', {}, { startDate: '2027-04-10T16:00:00Z' }, true],
        ['the next day', {}, { startDate: '2027-04-11T09:00:00Z', endDate: '2027-04-11T17:00:00Z' }, false],
        ['another city', {}, { locationUid: 'berlin' }, true],
        ['the same day, all day', {}, { isAllDay: true, startDate: '2027-04-09T23:00:00Z' }, true],
        ['the same first day, longer', {}, { endDate: '2027-04-13T17:00:00Z' }, true],
        // Each start is read in its own event's zone.
        ['the same day in Tokyo, the day before in UTC', {}, { ...tokyo, startDate: '2027-04-09T23:00:00Z' }, true],
        ['the next day in Tokyo, the same in UTC', {}, { ...tokyo, startDate: '2027-04-10T16:00:00Z' }, false],
        [
          'the same day at the two ends of the earth',
          { timezone: 'Pacific/Kiritimati', startDate: '2027-04-09T10:30:00Z' },
          { timezone: 'Pacific/Pago_Pago', startDate: '2027-04-11T10:30:00Z', endDate: '2027-04-11T10:45:00Z' },
          true,
        ],
        [
          'the same day at the two ends of the earth, the other way round',
          { timezone: 'Pacific/Pago_Pago', startDate: '2027-04-11T10:30:00Z', endDate: '2027-04-11T10:45:00Z' },
          { timezone: 'Pacific/Kiritimati', startDate: '2027-04-09T10:30:00Z' },
          true,
        ],
        ['a pending one', {}, { status: 'PENDING' }, false],
        ['a draft', {}, { status: 'DRAFT' }, false],
        ['a rejected one', {}, { status: 'REJECTED' }, false],
        ['a deleted one', {}, { isDeleted: true }, false],
      ])('%s', async (_what, removed, other, silent) => {
        await event('e', dates(removed));
        await copy(dates(other));
        await started();
        await edit('e', 1, { isDeleted: true });
        await scan(4);
        expect(told()).toEqual(silent ? [] : [removal]);
      });

      it('that is over does not count', async () => {
        await event('e', { startDate: at(-60), endDate: at(60) });
        await copy({ startDate: at(-60), endDate: at(3) });
        await started();
        await edit('e', 1, { isDeleted: true });
        await scan(4);
        expect(told()).toEqual([removal]);
      });

      it('removed with it is no copy that stays: both are told', async () => {
        await event('e');
        await copy();
        await started();
        await edit('e', 1, { isDeleted: true });
        await edit('copy', 1, { isDeleted: true });
        await scan(4);
        expect(told()).toEqual([removal, removal]);
      });

      it('published while a claim waited: the claim is skipped, for good', async () => {
        await event('e');
        await event('alone');
        await started();
        await edit('e', 1, { isDeleted: true });
        await edit('alone', 1, { isDeleted: true });
        const stopped = new PLEventCalendarScanService(db(), push as any, cache as any);
        jest.spyOn(stopped as any, 'deliver').mockResolvedValue(0);
        await stopped.scan(at(4));
        await copy({ updatedAt: at(5) });
        await scan(6);
        expect(told()).toEqual(['ann: Event alone was removed from Events']);
        await edit('copy', 6.5, { status: 'PENDING' });
        await scan(9);
        expect(told()).toEqual(['ann: Event alone was removed from Events']);
      });
    });

    it('a pending event that is rejected or deleted was never announced, so nobody is told', async () => {
      await event('p', { status: 'PENDING' });
      await started();
      await edit('p', 1, { status: 'REJECTED' });
      await scan(4);
      expect(sent).toEqual([]);
    });
  });

  describe('a gap since the last scan', () => {
    async function changesAfter(minutes: number) {
      await event('gone');
      await event('moved');
      await started();
      await event('fresh', { updatedAt: at(5) });
      await edit('gone', 5, { isDeleted: true });
      await edit('moved', 5, { locationUid: 'berlin' });
      return scan(minutes);
    }

    it('of 30 minutes, as a restart, still tells what happened in it', async () => {
      expect(await changesAfter(30)).toMatchObject({ outcome: 'scanned', changes: 3, sent: 3 });
    });

    it('of more tells nothing, then or later, and tells the next change', async () => {
      expect(await changesAfter(31)).toMatchObject({ outcome: 'refilled', changes: 0, sent: 0 });
      await scan(32);
      expect(sent).toEqual([]);
      await edit('fresh', 33, { locationUid: 'berlin' });
      await scan(36);
      expect(told()).toEqual(['ann: Event fresh has a new place']);
    });

    it('keeps what it knew of an event that is back in pending', async () => {
      await event('e');
      await started();
      await edit('e', 1, { status: 'PENDING' });
      await scan(7 * 60);
      await edit('e', 7 * 60 + 1, { status: 'APPROVED' });
      await scan(7 * 60 + 4);
      expect(sent).toEqual([]);
    });
  });

  describe('who is told', () => {
    it('followers of a matching focus area, city and shared calendar, and owners; nobody else', async () => {
      for (const uid of ['focus', 'city', 'shared', 'link', 'owner', 'sharer', 'elsewhere', 'team', 'nobody']) {
        await member(uid);
      }
      await follow('focus', 'FOCUS_AREA', 'FA4');
      await follow('city', 'CITY', 'LISBON');
      await calendar('private', 'owner');
      await calendar('members', 'sharer', { visibility: 'MEMBERS', topic: ['ai'] });
      await calendar('link', 'elsewhere', { visibility: 'LINK', city: [], topic: ['AI'], ownerNotified: false });
      await follow('shared', 'EVENT_CALENDAR', 'members');
      await follow('link', 'EVENT_CALENDAR', 'link');
      await follow('elsewhere', 'CITY', 'Berlin');
      await follow('elsewhere', 'FOCUS_AREA', 'FA1');
      await follow('team', 'TEAM', 'FA4');
      await follow('team', 'EVENT_CALENDAR', 'unknown');
      await scan(0);
      await event('e', { updatedAt: at(1) });
      await scan(4);
      expect(sent.map((dto) => dto.recipientUid).sort()).toEqual([
        'city',
        'focus',
        'link',
        'owner',
        'shared',
        'sharer',
      ]);
    });

    it('not a follower of a calendar that is private again; its owner still is', async () => {
      await member('owner');
      await member('fan');
      await calendar('c', 'owner', { visibility: 'PRIVATE' });
      await follow('fan', 'EVENT_CALENDAR', 'c');
      await scan(0);
      await event('e', { updatedAt: at(1) });
      await scan(4);
      expect(told()).toEqual(['owner: New event: Event e']);
    });

    it('nobody through a calendar row with no filter at all', async () => {
      await member('owner');
      await calendar('c', 'owner', { city: [] });
      await scan(0);
      await event('e', { updatedAt: at(1) });
      expect(await scan(4)).toMatchObject({ changes: 1, sent: 0 });
    });

    it('not members who are hidden, pending, rejected, deleted or service accounts', async () => {
      await member('ok');
      await member('no-level', { accessLevel: null });
      await member('pending', {}, 'PENDING');
      await member('none', {}, null);
      await member('rejected', {}, 'REJECTED');
      await member('rejected-level', { accessLevel: 'Rejected' });
      await member('deleted', { deletedAt: LONG_AGO });
      await member('robot', { isServiceAccount: true });
      const all = ['ok', 'no-level', 'pending', 'none', 'rejected', 'rejected-level', 'deleted', 'robot'];
      for (const uid of all) await follow(uid, 'CITY', 'Lisbon');
      for (const uid of all) await calendar(`c-${uid}`, uid);
      await scan(0);
      await event('e', { updatedAt: at(1) });
      await scan(4);
      expect(told()).toEqual(['no-level: New event: Event e', 'ok: New event: Event e']);
    });

    it('not the submitter, nor a host or co-host; a speaker is', async () => {
      for (const uid of ['submitter', 'host', 'cohost', 'guesthost', 'speaker', 'guest']) {
        await member(uid);
        await follow(uid, 'CITY', 'Lisbon');
      }
      await scan(0);
      await event('e', { submitterUid: 'submitter', updatedAt: at(1) });
      const link = (memberUid: string, role: string) =>
        db().pLEventAssociation.create({ data: { eventUid: 'e', entityType: 'MEMBER', memberUid, role } });
      await link('host', 'HOST');
      await link('cohost', 'CO_HOST');
      await link('speaker', 'SPEAKER');
      const guest = (memberUid: string, isHost: boolean) =>
        db().pLEventGuest.create({ data: { eventUid: 'e', memberUid, isHost, locationUid: 'lisbon', topics: [] } });
      await guest('guesthost', true);
      await guest('guest', false);
      await scan(4);
      expect(told()).toEqual(['guest: New event: Event e', 'speaker: New event: Event e']);

      // Gone with its links: the snapshot remembers whose event it was.
      sent = [];
      await db().pLEventAssociation.deleteMany({ where: { eventUid: 'e' } });
      await db().pLEventGuest.deleteMany({ where: { eventUid: 'e' } });
      await db().pLEvent.delete({ where: { uid: 'e' } });
      await scan(5);
      expect(told()).toEqual(['guest: Event e was removed from Events', 'speaker: Event e was removed from Events']);
    });

    describe('only who subscribed before the change, not before the scan that found it', () => {
      it('a new event: not who followed, or made a calendar, after it was published', async () => {
        await member('before');
        await member('late');
        await member('owner');
        await member('earlyowner');
        await scan(0);
        await event('e', { updatedAt: at(1) });
        await follow('before', 'CITY', 'Lisbon', at(1));
        await calendar('early', 'earlyowner', { createdAt: at(0.9) });
        await follow('late', 'CITY', 'Lisbon', at(2.5));
        await calendar('c', 'owner', { createdAt: at(3), visibility: 'LINK' });
        await follow('late', 'EVENT_CALENDAR', 'c', at(3.5));
        await scan(4);
        expect(told()).toEqual(['before: New event: Event e', 'earlyowner: New event: Event e']);
      });

      it('a move while no scan ran: not who followed the new city after it', async () => {
        await event('e');
        await started();
        await edit('e', 1, { locationUid: 'berlin' });
        await member('ben');
        await member('late');
        await follow('ben', 'CITY', 'Berlin', at(0.5));
        await follow('late', 'CITY', 'Berlin', at(15));
        await scan(25);
        expect(told()).toEqual(['ann: Event e has a new place', 'ben: Event e has a new place']);
      });

      it('each change of one scan has its own time', async () => {
        await member('mid');
        await scan(0);
        await event('early', { updatedAt: at(1) });
        await event('later', { updatedAt: at(5) });
        await follow('mid', 'CITY', 'Lisbon', at(3));
        await scan(8);
        expect(told()).toEqual(['mid: New event: Event later']);
      });

      it.each<[string, number, number, string[]]>([
        ['followed between an old edit of the event and the rename', 3, 2, ['ann', 'mid']],
        ['followed after the rename, before a tag edit of the event', 1, 4, ['ann']],
      ])('a renamed gathering counts from the rename: %s', async (_what, renamed, tagged, names) => {
        await event('e');
        await started();
        await member('mid');
        await follow('mid', 'FOCUS_AREA', 'FA4', at(2.5));
        await db().pLEventLocation.update({
          where: { uid: 'lisbon' },
          data: { location: 'Porto', updatedAt: at(renamed) },
        });
        await edit('e', tagged, { tags: ['FA4', 'other'] });
        await scan(8);
        expect(told()).toEqual(names.map((uid) => `${uid}: Event e has a new place`));
      });

      it('a rename and then a new date: who followed between them is told', async () => {
        await event('e');
        await started();
        await member('mid');
        await follow('mid', 'FOCUS_AREA', 'FA4', at(2.5));
        await db().pLEventLocation.update({ where: { uid: 'lisbon' }, data: { location: 'Porto', updatedAt: at(1) } });
        await edit('e', 4, { endDate: new Date('2027-04-12T17:00:00Z') });
        await scan(8);
        expect(told()).toEqual(['ann: Event e has a new date and place', 'mid: Event e has a new date and place']);
      });

      it('an event that moved counts from its own edit, not from an edit of the gathering it moved to', async () => {
        await event('e');
        await started();
        await member('mid');
        await follow('mid', 'FOCUS_AREA', 'FA4', at(2.5));
        await edit('e', 1, { locationUid: 'berlin' });
        await db().pLEventLocation.update({ where: { uid: 'berlin' }, data: { flag: 'x', updatedAt: at(4) } });
        await scan(8);
        expect(told()).toEqual(['ann: Event e has a new place']);
      });

      it('a removed event: not who followed after it; one gone from the database has no time but now', async () => {
        await event('deleted');
        await event('gone');
        await started();
        await member('late');
        await follow('late', 'CITY', 'Lisbon', at(2));
        await edit('deleted', 1, { isDeleted: true });
        await db().pLEvent.delete({ where: { uid: 'gone' } });
        await scan(4);
        expect(told()).toEqual([
          'ann: Event deleted was removed from Events',
          'ann: Event gone was removed from Events',
          'late: Event gone was removed from Events',
        ]);
      });
    });
  });

  describe('an owner and their own calendar', () => {
    it('is told by default, can stop and start again through follow and unfollow, private or shared', async () => {
      await member('owner');
      await member('fan');
      for (const visibility of ['PRIVATE', 'LINK'] as const) {
        sent = [];
        const base = visibility === 'LINK' ? 100 : 0;
        const own = await calendars.create('owner', {
          name: 'Mine',
          description: null,
          filters: { focus: [], city: ['Lisbon'], host: [], topic: [] },
          visibility,
        });
        await db().pLEventCalendar.update({
          where: { uid: own.uid },
          data: { createdAt: LONG_AGO, updatedAt: LONG_AGO },
        });
        const target = { type: 'EVENT_CALENDAR' as const, value: own.uid };
        const state = async () => (await calendars.read(own.uid, { uid: 'owner' })).isFollowed;
        await scan(base);
        await event(`a${base}`, { updatedAt: at(base + 1) });
        await scan(base + 4);
        expect(await state()).toBe(true);
        expect(sent).toHaveLength(1);

        expect(await calendars.unfollow('owner', target)).toEqual({ following: false, ...target });
        await event(`b${base}`, { updatedAt: at(base + 5) });
        await scan(base + 8);
        expect(await state()).toBe(false);
        expect(sent).toHaveLength(1);

        expect(await calendars.follow('owner', target)).toEqual({ following: true, ...target });
        await event(`c${base}`, { updatedAt: at(base + 9) });
        await scan(base + 12);
        expect(await state()).toBe(true);
        expect(sent).toHaveLength(2);
        // Nothing another member can read changed: no follow row, and the calendar was not edited.
        expect(await db().follow.count()).toBe(0);
        expect((await calendars.read(own.uid, { uid: 'owner' })).updatedAt).toBe(LONG_AGO.toISOString());
        await calendars.remove(own.uid, 'owner');
      }
    });

    it("turning yours off does not touch anyone else's, and a stray follow of your own does not bring it back", async () => {
      await member('owner');
      await member('fan');
      await calendar('c', 'owner', { visibility: 'LINK' });
      await follow('fan', 'EVENT_CALENDAR', 'c');
      await calendars.unfollow('fan', { type: 'EVENT_CALENDAR', value: 'unknown' });
      await calendars.unfollow('owner', { type: 'EVENT_CALENDAR', value: 'c' });
      await follow('owner', 'EVENT_CALENDAR', 'c');
      await scan(0);
      await event('e', { updatedAt: at(1) });
      await scan(4);
      expect(told()).toEqual(['fan: New event: Event e']);

      await calendars.follow('owner', { type: 'EVENT_CALENDAR', value: 'c' });
      await calendars.unfollow('fan', { type: 'EVENT_CALENDAR', value: 'c' });
      expect((await calendars.read('c', { uid: 'owner' })).isFollowed).toBe(true);
      expect((await calendars.read('c', { uid: 'fan' })).isFollowed).toBe(false);
    });
  });

  describe('one notice per change, five a day', () => {
    it('three matching calendars and a follow are one notice; a later change is another', async () => {
      await member('ann');
      await member('bob');
      await follow('ann', 'CITY', 'Lisbon');
      await follow('ann', 'FOCUS_AREA', 'FA4');
      await calendar('own', 'ann');
      await calendar('theirs', 'bob', { visibility: 'LINK', ownerNotified: false });
      await follow('ann', 'EVENT_CALENDAR', 'theirs');
      await scan(0);
      await event('e', { updatedAt: at(1) });
      await scan(4);
      expect(told()).toEqual(['ann: New event: Event e']);
      await edit('e', 5, { locationUid: 'berlin' });
      await scan(8);
      expect(told()).toEqual(['ann: Event e has a new place', 'ann: New event: Event e']);
    });

    const onDay = (minute: number) => ({
      startDate: new Date(Date.UTC(2027, 3, 10, 9, minute)),
      endDate: new Date(Date.UTC(2027, 3, 10, 17, minute)),
    });

    it('30 new events at once: the 5 soonest, then one summary without a number', async () => {
      await started();
      for (let day = 30; day >= 1; day -= 1) await event(`e${day}`, { ...onDay(day), updatedAt: at(1) });
      await scan(4);
      expect(sent.map((dto) => dto.title)).toEqual([
        'New event: Event e1',
        'New event: Event e2',
        'New event: Event e3',
        'New event: Event e4',
        'New event: Event e5',
        'More changes in your calendars today',
      ]);
      expect(sent[5]).toEqual({
        category: 'EVENT',
        recipientUid: 'ann',
        isPublic: false,
        title: 'More changes in your calendars today',
        description: 'Open your calendars to see them.',
        link: '/events/calendars',
        linkText: 'View calendars',
        metadata: { trigger: 'event-calendar', change: 'SUMMARY' },
      });
    });

    it('counts the whole UTC day over scans, per member, and starts again the next day', async () => {
      await started();
      const add = (uid: string, minutes: number) => event(uid, { updatedAt: at(minutes) });
      for (let i = 1; i <= 3; i += 1) await add(`a${i}`, 1);
      await scan(4);
      for (let i = 1; i <= 2; i += 1) await add(`b${i}`, 5);
      await scan(8);
      // Exactly five: no summary.
      expect(sent).toHaveLength(5);
      expect(told().join()).not.toContain('More changes');
      await member('new');
      await follow('new', 'CITY', 'Lisbon');
      await add('c1', 9);
      await scan(12);
      await add('c2', 13);
      await scan(16);
      const summaries = (uid: string) =>
        sent.filter((dto) => dto.recipientUid === uid && dto.metadata.change === 'SUMMARY').length;
      expect(sent.filter((dto) => dto.recipientUid === 'ann')).toHaveLength(6);
      expect(summaries('ann')).toBe(1);
      expect(sent.filter((dto) => dto.recipientUid === 'new')).toHaveLength(2);
      expect(summaries('new')).toBe(0);

      // 14 hours after 10:00 is midnight UTC.
      await keepScanning(16, 14 * 60 + 3);
      sent = [];
      await add('d1', 14 * 60);
      await scan(14 * 60 + 3);
      expect(told()).toEqual(['ann: New event: Event d1', 'new: New event: Event d1']);

      // The summary is once a day, not once ever.
      for (let i = 2; i <= 6; i += 1) await add(`d${i}`, 14 * 60 + 4);
      await scan(14 * 60 + 7);
      expect(summaries('ann')).toBe(1);
    });
  });

  describe('sending', () => {
    it('a notice that fails is not sent again, and the others still go', async () => {
      await started();
      await member('bob');
      await follow('bob', 'CITY', 'Lisbon');
      push.create.mockRejectedValueOnce(new Error('socket'));
      await event('e', { updatedAt: at(1) });
      expect(await scan(4)).toMatchObject({ changes: 1, sent: 1 });
      expect(await scan(5)).toMatchObject({ sent: 0 });
      expect(push.create).toHaveBeenCalledTimes(2);
    });

    it('claims a stopped pod left are sent by the next scan, once', async () => {
      await started();
      await event('e', { updatedAt: at(1) });
      const stopped = new PLEventCalendarScanService(db(), push as any, cache as any);
      jest.spyOn(stopped as any, 'deliver').mockResolvedValue(0);
      await stopped.scan(at(4));
      expect(sent).toEqual([]);
      const deliver = () => (scanner as any).deliver(at(5));
      expect((await Promise.all([deliver(), deliver()])).sort()).toEqual([0, 1]);
      await scan(6);
      expect(told()).toEqual(['ann: New event: Event e']);
    });

    /** A pod that stopped after storing its claims, before sending one. */
    async function stoppedScan(minutes: number) {
      const stopped = new PLEventCalendarScanService(db(), push as any, cache as any);
      jest.spyOn(stopped as any, 'deliver').mockResolvedValue(0);
      await stopped.scan(at(minutes));
      expect(sent).toEqual([]);
    }

    it('claims of another scan are left alone until they are 30 seconds old: that scan may be about to send', async () => {
      await started();
      await event('e', { updatedAt: at(1) });
      await stoppedScan(4);
      expect(await scan(4 + 29 / 60)).toMatchObject({ sent: 0 });
      expect(await db().pLEventCalendarNotice.count({ where: { sentAt: null, skippedAt: null } })).toBe(1);
      expect(await scan(4.5)).toMatchObject({ sent: 1 });
      expect(told()).toEqual(['ann: New event: Event e']);
    });

    it.each([
      [30, 1],
      [31, 0],
    ])('claims left for %i minutes: %i sent', async (minutes, count) => {
      await started();
      await event('e', { updatedAt: at(1) });
      await stoppedScan(4);
      await scan(4 + minutes);
      expect(sent).toHaveLength(count);
    });

    it.each<[string, () => Promise<unknown>]>([
      ['the member stopped following', () => db().follow.deleteMany({ where: { memberUid: 'ann' } })],
      ['the member is deleted', () => db().member.update({ where: { uid: 'ann' }, data: { deletedAt: at(5) } })],
      [
        'the member is Rejected',
        () => db().member.update({ where: { uid: 'ann' }, data: { accessLevel: 'Rejected' } }),
      ],
      [
        'the member is not shown any more',
        () => db().memberApproval.updateMany({ where: { memberUid: 'ann' }, data: { state: 'REJECTED' } }),
      ],
      ['the event is deleted', () => edit('e', 5, { isDeleted: true })],
      ['the event is deleted in review', () => edit('e', 5, { isDeleted: true, status: 'PENDING' })],
      ['the event is gone', () => db().pLEvent.delete({ where: { uid: 'e' } })],
      [
        'the member hosts it now',
        () =>
          db().pLEventAssociation.create({
            data: { eventUid: 'e', entityType: 'MEMBER', memberUid: 'ann', role: 'HOST' },
          }),
      ],
    ])('a left claim is skipped, for good, when %s; the other one goes', async (what, change) => {
      await started();
      await member('bob');
      await follow('bob', 'CITY', 'Lisbon');
      await event('e', { updatedAt: at(1) });
      await event('other', { updatedAt: at(1) });
      await stoppedScan(4);
      await change();
      await scan(6);
      await scan(6.5);
      // A row gone from the database is a removed event too, told at once: only the left claims count here.
      const of = (uid: string) =>
        sent
          .filter((dto) => dto.recipientUid === uid && dto.metadata.change === 'NEW')
          .map((dto) => dto.metadata.eventUid);
      const aboutEvent = /^the event/.test(what);
      const aboutHost = /hosts/.test(what);
      expect(of('ann').sort()).toEqual(aboutEvent || aboutHost ? ['other'] : []);
      expect(of('bob').sort()).toEqual(aboutEvent ? ['other'] : ['e', 'other']);
      expect(await db().pLEventCalendarNotice.count({ where: { sentAt: null, skippedAt: null } })).toBe(0);
    });

    it.each(['PENDING', 'DRAFT'])(
      'a left claim waits while its event is %s, and goes when it is back',
      async (status) => {
        await started();
        await event('e', { updatedAt: at(1) });
        await event('other', { updatedAt: at(1) });
        await stoppedScan(4);
        await edit('e', 5, { status });
        await scan(6);
        await scan(7);
        expect(told()).toEqual(['ann: New event: Event other']);
        await edit('e', 20, { status: 'APPROVED' });
        await scan(23);
        await scan(24);
        expect(told()).toEqual(['ann: New event: Event e', 'ann: New event: Event other']);
      }
    );

    it('a left claim about a removed event goes also when the event is in review again', async () => {
      await event('e');
      await started();
      await edit('e', 1, { status: 'REJECTED' });
      await stoppedScan(4);
      await edit('e', 5, { status: 'PENDING' });
      await scan(6);
      expect(told()).toEqual(['ann: Event e was removed from Events']);
    });

    it('a claim that waited is checked again, and dropped after 30 minutes', async () => {
      await started();
      await member('bob');
      await follow('bob', 'CITY', 'Lisbon');
      await event('e', { updatedAt: at(1) });
      await stoppedScan(4);
      await edit('e', 5, { status: 'PENDING' });
      await scan(6);
      await db().follow.deleteMany({ where: { memberUid: 'bob' } });
      await edit('e', 7, { status: 'APPROVED' });
      await scan(8);
      expect(told()).toEqual(['ann: New event: Event e']);

      sent = [];
      await event('f', { updatedAt: at(9) });
      await stoppedScan(12);
      await edit('f', 13, { status: 'PENDING' });
      await scan(30);
      await edit('f', 41, { status: 'APPROVED' });
      await scan(43);
      await scan(44);
      expect(sent).toEqual([]);
    });

    it.each<[string, number, () => Promise<unknown>]>([
      ['skipped', 5, () => db().follow.deleteMany({ where: { memberUid: 'ann' } })],
      ['dropped after 30 minutes', 40, async () => undefined],
    ])('claims that were %s use up neither the 5 of the day nor its summary', async (_what, minutes, change) => {
      await started();
      for (let i = 0; i < 8; i += 1) await event(`a${i}`, { updatedAt: at(1) });
      await stoppedScan(4);
      await change();
      await scan(minutes);
      expect(sent).toEqual([]);
      await db().follow.deleteMany({ where: { memberUid: 'ann' } });
      await follow('ann', 'CITY', 'Lisbon', at(minutes));
      const later = async (prefix: string, count: number, from: number) => {
        for (let i = 0; i < count; i += 1) await event(`${prefix}${i}`, { updatedAt: at(from) });
        await scan(from + 3);
        return sent.map((dto) => dto.metadata.change);
      };
      expect(await later('b', 2, minutes + 1)).toEqual(['NEW', 'NEW']);
      expect(await later('c', 4, minutes + 5)).toEqual(['NEW', 'NEW', 'NEW', 'NEW', 'NEW', 'SUMMARY']);
      expect(await later('d', 1, minutes + 9)).toHaveLength(6);
    });

    it("a left claim of an owner, or of a calendar's follower, follows the calendar as it is", async () => {
      for (const uid of ['on', 'off', 'fan', 'lost']) await member(uid);
      await calendar('kept', 'on', { visibility: 'LINK' });
      await calendar('closed', 'off', { visibility: 'LINK' });
      await follow('fan', 'EVENT_CALENDAR', 'kept');
      await follow('lost', 'EVENT_CALENDAR', 'closed');
      await scan(0);
      await event('e', { updatedAt: at(1) });
      await stoppedScan(4);
      await calendars.unfollow('off', { type: 'EVENT_CALENDAR', value: 'closed' });
      await calendars.update('closed', 'off', { visibility: 'PRIVATE' });
      await scan(5);
      expect(told()).toEqual(['fan: New event: Event e', 'on: New event: Event e']);
    });

    it('a left claim about a removed event is skipped when the event is back, and sent when it is not', async () => {
      await event('back');
      await event('off');
      await started();
      await edit('back', 1, { isDeleted: true });
      await edit('off', 1, { isDeleted: true });
      await stoppedScan(4);
      await edit('back', 5, { isDeleted: false });
      await scan(6);
      expect(told()).toEqual(['ann: Event off was removed from Events']);
    });

    it('a left summary goes only to a member who still has a calendar', async () => {
      await started();
      await member('bob');
      await member('own');
      await member('elsewhere', { accessLevel: 'Rejected' });
      await follow('bob', 'CITY', 'Lisbon');
      await calendar('c', 'own');
      for (const uid of ['off', 'fan', 'lost']) await member(uid);
      await calendar('closed', 'off', { visibility: 'LINK' });
      await calendar('open', 'elsewhere', { visibility: 'LINK' });
      await follow('lost', 'EVENT_CALENDAR', 'closed');
      await follow('fan', 'EVENT_CALENDAR', 'open');
      for (let i = 0; i < 6; i += 1) await event(`e${i}`, { updatedAt: at(1) });
      await stoppedScan(4);
      await db().follow.deleteMany({ where: { memberUid: 'bob' } });
      await calendars.unfollow('off', { type: 'EVENT_CALENDAR', value: 'closed' });
      await calendars.update('closed', 'off', { visibility: 'PRIVATE' });
      await scan(5);
      const summaries = sent.filter((dto) => dto.metadata.change === 'SUMMARY').map((dto) => dto.recipientUid);
      expect(summaries.sort()).toEqual(['ann', 'fan', 'own']);
      expect(sent).toHaveLength(18);
    });

    it('forgets rows older than 90 days', async () => {
      await event('e', { startDate: at(-60), endDate: at(60) });
      await started();
      await event('f', { startDate: at(-60), endDate: at(60), updatedAt: at(1) });
      await scan(4);
      const rows = async () => [
        await db().pLEventCalendarSnapshot.count(),
        await db().pLEventCalendarChange.count(),
        await db().pLEventCalendarNotice.count(),
      ];
      expect(await rows()).toEqual([2, 1, 1]);
      await scan(89 * DAY);
      expect(await rows()).toEqual([2, 1, 1]);
      await scan(91 * DAY);
      expect(await rows()).toEqual([0, 0, 0]);
    });
  });

  describe("the web app's cached events list", () => {
    it('is dropped and read again once per scan with changes, before its first notice', async () => {
      await event('moved');
      await started();
      await follow(await member('bob'), 'CITY', 'Lisbon');
      const order: string[] = [];
      let dropped = 0;
      let pause = 0;
      cache.revalidateTags.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        order.push('drop');
        dropped = Date.now();
        return true;
      });
      cache.warmPages.mockImplementation(async () => {
        pause = Date.now() - dropped;
        await new Promise((resolve) => setTimeout(resolve, 20));
        order.push('warm');
      });
      push.create.mockImplementation(async () => order.push('notice'));
      await edit('moved', 1, { startDate: new Date('2027-04-09T09:00:00Z') });
      await event('fresh', { updatedAt: at(1) });
      expect(await scan(4)).toMatchObject({ changes: 2, sent: 4 });
      expect(cache.revalidateTags.mock.calls).toEqual([[['all-events'], 2000]]);
      expect(cache.warmPages.mock.calls).toEqual([[['/events/all', '/api/events/past'], 2000]]);
      // The dropped tag needs a moment to reach every region of the web app's host.
      expect(pause).toBeGreaterThanOrEqual(990);
      expect(order).toEqual(['drop', 'warm', 'notice', 'notice', 'notice', 'notice']);
    });

    it('is dropped for a change nobody is told about', async () => {
      cache.revalidateTags.mockResolvedValue(true);
      await scan(0);
      await event('fresh', { updatedAt: at(1) });
      expect(await scan(4)).toMatchObject({ changes: 1, sent: 0 });
      expect(cache.revalidateTags).toHaveBeenCalledTimes(1);
      expect(cache.warmPages).toHaveBeenCalledTimes(1);
    });

    it('is not read again when it was not dropped', async () => {
      await started();
      await event('fresh', { updatedAt: at(1) });
      expect(await scan(4)).toMatchObject({ changes: 1, sent: 1 });
      expect(cache.revalidateTags).toHaveBeenCalledTimes(1);
      expect(cache.warmPages).not.toHaveBeenCalled();
    });

    it('is left alone by the silent fill, first or after a gap, and by a scan that finds no change', async () => {
      await event('e');
      await started();
      await scan(1);
      await edit('e', 2, { tags: ['FA2'] });
      expect(await scan(5)).toMatchObject({ outcome: 'scanned', changes: 0 });
      await event('fresh', { updatedAt: at(6) });
      expect(await scan(60)).toMatchObject({ outcome: 'refilled', changes: 0 });
      expect(cache.revalidateTags).not.toHaveBeenCalled();
      expect(cache.warmPages).not.toHaveBeenCalled();
    });

    it('is dropped before the notices also when another pod scans meanwhile: it leaves them alone', async () => {
      await started();
      await event('fresh', { updatedAt: at(1) });
      const order: string[] = [];
      push.create.mockImplementation(async () => order.push('notice'));
      const otherCache = { revalidateTags: jest.fn(), warmPages: jest.fn() };
      const otherPod = new PLEventCalendarScanService(db(), push as any, otherCache as any);
      cache.revalidateTags.mockImplementation(async () => {
        order.push('drop');
        // The first scan has committed and freed the lock; its notices still wait for the web app.
        const other = await otherPod.scan(new Date(at(4).getTime() + 2000));
        expect(other).toMatchObject({ outcome: 'scanned', changes: 0, sent: 0 });
        order.push('dropped');
        return true;
      });
      cache.warmPages.mockImplementation(async () => {
        order.push('warm');
      });
      expect(await scan(4)).toMatchObject({ changes: 1, sent: 1 });
      expect(order).toEqual(['drop', 'dropped', 'warm', 'notice']);
      expect(otherCache.revalidateTags).not.toHaveBeenCalled();
      expect(await scan(5)).toMatchObject({ sent: 0 });
    });

    it.each(['revalidateTags', 'warmPages'] as const)('the notices go out also when %s throws', async (method) => {
      cache.revalidateTags.mockResolvedValue(true);
      cache[method].mockRejectedValue(new Error('boom'));
      const error = jest.spyOn((scanner as any).logger, 'error').mockImplementation(() => undefined);
      await started();
      await event('fresh', { updatedAt: at(1) });
      expect(await scan(4)).toMatchObject({ changes: 1, sent: 1 });
      expect(told()).toEqual(['ann: New event: Event fresh']);
      expect(error.mock.calls).toEqual([['The events list of the web app was not refreshed: boom']]);
    });

    describe('with the real calls', () => {
      const env = { ...process.env };
      let server: Server;
      let answers: Record<string, number | 'never'>;
      let requests: { call: string; authorization?: string; body: string }[];
      let log: { info: jest.Mock; error: jest.Mock };

      beforeEach(async () => {
        requests = [];
        server = createServer((request, response) => {
          let body = '';
          request.on('data', (part) => (body += part));
          request.on('end', () => {
            requests.push({
              call: `${request.method} ${request.url}`,
              authorization: request.headers.authorization,
              body,
            });
            const answer = answers[request.method as string];
            if (answer !== 'never') response.writeHead(answer).end('{}');
          });
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        process.env.WEB_UI_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        process.env.REVALIDATE_API_TOKEN = 'secret-token';
        log = { info: jest.fn(), error: jest.fn() };
        scanner = new PLEventCalendarScanService(db(), push as any, new CacheService({} as any, log as any));
      });
      afterEach(async () => {
        for (const key of ['WEB_UI_BASE_URL', 'REVALIDATE_API_TOKEN']) {
          if (env[key] === undefined) delete process.env[key];
          else process.env[key] = env[key];
        }
        // Also the sockets still open, or Jest would wait for them.
        (server as any).closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      });

      const DROP = 'Error calling revalidate API: ';
      const PAGES = ['/api/events/past', '/events/all'];
      it.each<[number | 'never', number | 'never', number, string[]]>([
        [200, 200, 1000, []],
        [500, 200, 1000, [`${DROP}Request failed with status code 500`]],
        ['never', 200, 3000, [`${DROP}no answer within 2000 ms`]],
        [200, 500, 1000, PAGES.map((path) => `Error warming ${path}: Request failed with status code 500`)],
        // A page over the limit is expected on a cold cache: info, no error.
        [200, 'never', 3000, []],
        ['never', 'never', 5000, [`${DROP}no answer within 2000 ms`]],
      ])('drop answers %s, warm %s: the notices go out after %i ms', async (drop, warm, wait, problems) => {
        answers = { POST: drop, GET: warm };
        await started();
        await event('e', { updatedAt: at(1) });
        const start = Date.now();
        expect(await scan(4)).toMatchObject({ changes: 1, sent: 1 });
        const took = Date.now() - start;
        expect(took).toBeGreaterThanOrEqual(wait - 50);
        expect(took).toBeLessThan(wait + 1500);
        expect(told()).toEqual(['ann: New event: Event e']);
        expect(await db().pLEventCalendarNotice.count({ where: { sentAt: at(4) } })).toBe(1);
        // The two pages are opened at the same time.
        const [first, ...pages] = requests;
        expect([first, ...pages.sort((a, b) => (a.call < b.call ? -1 : 1))]).toEqual([
          { call: 'POST /api/revalidate', authorization: 'Bearer secret-token', body: '{"tags":["all-events"]}' },
          { call: 'GET /api/events/past', authorization: undefined, body: '' },
          { call: 'GET /events/all', authorization: undefined, body: '' },
        ]);
        expect(log.error.mock.calls.map(([line]) => line).sort()).toEqual([...problems].sort());
        const late = log.info.mock.calls.map(([line]) => line).filter((line) => line.startsWith('Warming'));
        expect(late.sort()).toEqual(
          warm === 'never' ? PAGES.map((path) => `Warming ${path}: no answer within 2000 ms`) : []
        );
        expect(JSON.stringify([log.error.mock.calls, log.info.mock.calls])).not.toContain('secret-token');
      });
    });
  });

  it("no notice names a calendar, its uid or its owner: a private calendar's name is its owner's only", async () => {
    await member('owner', { name: 'Olive Secretowner' });
    await member('fan');
    await calendar('secretuid', 'owner', { name: 'Secretname', description: 'Secretabout', visibility: 'LINK' });
    await calendar('secretuid2', 'owner', { name: 'Secretname two', topic: ['ai'] });
    await follow('fan', 'EVENT_CALENDAR', 'secretuid');
    await scan(0);
    for (let i = 0; i < 7; i += 1) await event(`e${i}`, { updatedAt: at(1) });
    await scan(4);
    for (const [uid, change] of [
      ['e0', { isDeleted: true }],
      ['e1', { locationUid: 'berlin' }],
    ] as const) {
      await edit(uid, DAY, change);
    }
    await keepScanning(4, DAY + 3);
    await scan(DAY + 3);
    expect(new Set(sent.map((dto) => dto.metadata.change))).toEqual(new Set(['NEW', 'SUMMARY', 'REMOVED', 'UPDATED']));
    for (const dto of sent) {
      expect(JSON.stringify(dto)).not.toMatch(/secret/i);
      expect(Object.keys(dto.metadata).every((key) => ['trigger', 'change', 'eventUid'].includes(key))).toBe(true);
    }
  });

  describe('soon notices and the Monday summary', () => {
    /** Monday 2027-04-12 08:00 in New York, the fallback zone of a member with no location. */
    const MONDAY_8AM = (12 - 9) * DAY + 2 * 60;
    const later = {
      startDate: new Date('2027-04-20T09:00:00.000Z'),
      endDate: new Date('2027-04-20T17:00:00.000Z'),
    };

    it('a soon new event still gets an individual notice', async () => {
      await started();
      await event('soon', { updatedAt: at(1) });
      await scan(4);
      expect(told()).toEqual(['ann: New event: Event soon']);
    });

    it('a later new event waits, then one Monday summary, even for a single change', async () => {
      await started();
      await event('later', { ...later, updatedAt: at(1) });
      await scan(4);
      expect(sent).toEqual([]);
      await keepScanning(4, MONDAY_8AM);
      await scan(MONDAY_8AM);
      expect(sent).toEqual([
        {
          category: 'EVENT',
          recipientUid: 'ann',
          isPublic: false,
          title: 'New events this week',
          description: 'Open your calendars to see them.',
          link: '/events/calendars',
          linkText: 'View calendars',
          metadata: { trigger: 'event-calendar', change: 'WEEKLY' },
        },
      ]);
      await scan(MONDAY_8AM + 1);
      expect(sent).toHaveLength(1);
    });

    it('sends the Monday summary later that Monday when 08:00 was missed', async () => {
      await started();
      await event('later', { ...later, updatedAt: at(1) });
      await scan(4);
      await keepScanning(4, MONDAY_8AM - 20);
      expect(sent).toEqual([]);
      await scan(MONDAY_8AM + 3 * 60);
      expect(told()).toEqual(['ann: New events this week']);
    });

    it('sends no Monday summary when the week had nothing to tell', async () => {
      await started();
      await keepScanning(0, MONDAY_8AM);
      await scan(MONDAY_8AM);
      expect(sent).toEqual([]);
    });

    it('a member without the calendar gets neither the soon notice nor the Monday summary', async () => {
      await member('ann');
      await scan(0);
      await event('soon', { updatedAt: at(1) });
      await event('later', { ...later, updatedAt: at(1) });
      await scan(4);
      await keepScanning(4, MONDAY_8AM);
      await scan(MONDAY_8AM);
      expect(sent).toEqual([]);
    });

    it('a move from soon to later still gets an individual notice, as the old start is soon', async () => {
      await event('e');
      await started();
      await edit('e', 1, later);
      await scan(4);
      expect(told()).toEqual(['ann: Event e has a new date']);
    });

    it('a later removal waits for the Monday summary', async () => {
      await event('e', later);
      await started();
      await edit('e', 1, { isDeleted: true });
      await scan(4);
      expect(sent).toEqual([]);
      await keepScanning(4, MONDAY_8AM);
      await scan(MONDAY_8AM);
      expect(told()).toEqual(['ann: New events this week']);
    });

    it('does not send the Monday summary before 08:00 in the member zone', async () => {
      await started();
      await event('later', { ...later, updatedAt: at(1) });
      await scan(4);
      await keepScanning(4, MONDAY_8AM - 60);
      await scan(MONDAY_8AM - 60);
      expect(sent).toEqual([]);
    });
  });
});

(url ? describe : describe.skip)('calendar scan: what only Postgres shows', () => {
  let database: ScanDatabase;
  const push = { create: jest.fn(async () => undefined) };
  const cache = { revalidateTags: jest.fn() };
  const scanner = () => new PLEventCalendarScanService(database.prisma, push as any, cache as any);

  beforeAll(() => {
    database = postgresDatabase(url as string);
  });
  afterAll(() => database.close());
  beforeEach(async () => {
    await database.reset();
    push.create.mockClear();
    cache.revalidateTags.mockReset();
    const { prisma } = database;
    await prisma.member.create({ data: { uid: 'ann', name: 'Ann' } });
    await prisma.memberApproval.create({ data: { memberUid: 'ann', state: 'APPROVED' } });
    await prisma.follow.create({
      data: { memberUid: 'ann', entityType: 'CITY', entityUid: 'Lisbon', createdAt: LONG_AGO },
    });
    await prisma.pLEventLocation.create({ data: { uid: 'lisbon', location: 'Lisbon', updatedAt: LONG_AGO } });
  });

  const events = (prefix: string, count: number, updatedAt = LONG_AGO) =>
    database.prisma.pLEvent.createMany({
      data: Array.from({ length: count }, (_, i) => ({
        uid: `${prefix}${i}`,
        name: `${prefix}${i}`,
        slugURL: `${prefix}${i}`,
        locationUid: 'lisbon',
        startDate: new Date('2027-04-10T09:00:00.000Z'),
        endDate: new Date('2027-04-10T17:00:00.000Z'),
        updatedAt,
      })),
    });

  it('a scan with nothing changed reads no event; one edit reads one', async () => {
    await events('e', 50);
    expect(await scanner().scan(at(0))).toMatchObject({ outcome: 'refilled', read: 50 });
    expect(await scanner().scan(at(1))).toEqual({ outcome: 'scanned', read: 0, changes: 0, sent: 0 });
    await database.prisma.pLEvent.update({ where: { uid: 'e7' }, data: { priority: 3, updatedAt: at(2) } });
    expect(await scanner().scan(at(5))).toEqual({ outcome: 'scanned', read: 1, changes: 0, sent: 0 });
    expect(await scanner().scan(at(6))).toMatchObject({ read: 0 });
  });

  it('the quiet time is measured in UTC, whatever the time zone of the session', async () => {
    await scanner().scan(at(0));
    await events('e', 1, at(1));
    expect(await scanner().scan(at(2.9))).toMatchObject({ read: 0 });
    expect(await scanner().scan(at(3))).toMatchObject({ read: 1, changes: 1 });
  });

  it('two pods at once send each notice once', async () => {
    await scanner().scan(at(0));
    await events('e', 4, at(1));
    const results = await Promise.all([scanner().scan(at(4)), scanner().scan(at(4)), scanner().scan(at(4))]);
    expect(results.reduce((sum, result) => sum + result.changes, 0)).toBe(4);
    expect(push.create).toHaveBeenCalledTimes(4);
    expect(await database.prisma.pLEventCalendarChange.count()).toBe(4);
  });

  it('a scan while another holds the lock does nothing', async () => {
    await scanner().scan(at(0));
    await events('e', 1, at(1));
    await database.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('pl-event-calendar-scan'))::text`;
      expect(await scanner().scan(at(4))).toEqual({ outcome: 'locked', read: 0, changes: 0, sent: 0 });
      expect(cache.revalidateTags).not.toHaveBeenCalled();
    });
    expect(await scanner().scan(at(5))).toMatchObject({ changes: 1, sent: 1 });
  });

  it("the web app's list is dropped after the commit: the change is stored and the lock is free", async () => {
    await scanner().scan(at(0));
    await events('e', 1, at(1));
    const seen: unknown[] = [];
    cache.revalidateTags.mockImplementation(async () => {
      const [lock] = await database.prisma.$queryRaw`
        SELECT pg_try_advisory_xact_lock(hashtext('pl-event-calendar-scan')) AS "free"`;
      seen.push([lock.free, await database.prisma.pLEventCalendarChange.count()]);
    });
    await scanner().scan(at(4));
    expect(seen).toEqual([[true, 1]]);
  });

  it('a scan that fails half way stores nothing, and the next one tells the change', async () => {
    await scanner().scan(at(0));
    await events('e', 1, at(1));
    const broken = scanner();
    jest.spyOn(broken as any, 'claim').mockRejectedValue(new Error('down'));
    await expect(broken.scan(at(4))).rejects.toThrow('down');
    expect(await scanner().scan(at(5))).toMatchObject({ changes: 1, sent: 1 });
  });
});

describe('the job', () => {
  const before = process.env.EVENT_CALENDAR_IN_APP_ENABLED;
  afterEach(() => {
    if (before === undefined) delete process.env.EVENT_CALENDAR_IN_APP_ENABLED;
    else process.env.EVENT_CALENDAR_IN_APP_ENABLED = before;
  });

  it('runs every minute', () => {
    expect(Reflect.getMetadata('SCHEDULE_CRON_OPTIONS', PLEventCalendarScanJob.prototype.run)).toMatchObject({
      cronTime: '*/1 * * * *',
    });
  });

  it.each([
    [undefined, 0],
    ['false', 0],
    ['True', 1],
  ])('EVENT_CALENDAR_IN_APP_ENABLED=%s: %i scans', async (value, scans) => {
    if (value === undefined) delete process.env.EVENT_CALENDAR_IN_APP_ENABLED;
    else process.env.EVENT_CALENDAR_IN_APP_ENABLED = value;
    const scanner = { scan: jest.fn(async () => undefined) };
    await new PLEventCalendarScanJob(scanner as any).run();
    expect(scanner.scan).toHaveBeenCalledTimes(scans);
  });

  it('skips a minute while the last scan runs, and goes on after a failed one', async () => {
    process.env.EVENT_CALENDAR_IN_APP_ENABLED = 'true';
    let fail: (error: Error) => void = () => undefined;
    const scanner = { scan: jest.fn(() => new Promise((_resolve, reject) => (fail = reject))) };
    const job = new PLEventCalendarScanJob(scanner as any);
    const first = job.run();
    await job.run();
    expect(scanner.scan).toHaveBeenCalledTimes(1);
    fail(new Error('down'));
    await first;
    void job.run();
    expect(scanner.scan).toHaveBeenCalledTimes(2);
  });
});
