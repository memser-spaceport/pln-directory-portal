// FEATURE-ENV ONLY, never merge (branch lab-3751-env-seed only).
// The services' own imports reach heavy graphs; the scan only calls `create`.
jest.mock('../push-notifications/push-notifications.service', () => ({ PushNotificationsService: class {} }));

import {
  EnvSeedCalendarEmailsService,
  QA_MEMBERS,
  QA_PRIVATE_CALENDAR,
  qaEventUid,
  qaMonday,
} from './env-seed-calendar-emails.service';
import { memoryDatabase, postgresDatabase, ScanDatabase, testDatabaseUrl } from './fixtures/calendar-scan-harness';
import { PLEventCalendarEmailSender } from './pl-event-calendar-email-sender';
import { PLEventCalendarEmailService } from './pl-event-calendar-email.service';
import { PLEventCalendarScanService } from './pl-event-calendar-scan.service';

/**
 * The seed, then the real scan and the real preview: nothing between them is mocked but the in-app sender. In memory,
 * and on Postgres with `EVENT_CALENDAR_TEST_DATABASE_URL`. The env starts on Thursday 2026-12-24; Monday is 2026-12-28.
 */
const BOOT = new Date('2026-12-24T10:00:00Z');
const after = (minutes: number) => new Date(BOOT.getTime() + minutes * 60_000);
const MONDAY = {
  a: new Date('2026-12-28T08:05:00Z'),
  b: new Date('2026-12-28T16:05:00Z'),
  c: new Date('2026-12-28T13:05:00Z'),
};
const { a: A, b: B, c: C } = QA_MEMBERS;
const D = 'made-up-dev-member';

const ENV: Record<string, string> = {
  FEATURE_ENV_SEED_CALENDAR_EMAILS: 'true',
  EVENT_CALENDAR_IN_APP_ENABLED: 'true',
  EVENT_CALENDAR_EMAIL_ENABLED: 'true',
  EVENT_CALENDAR_EMAIL_DRY_RUN: 'true',
  IS_EMAIL_ENABLED: 'false',
  ACTIVATION_EMAIL_TOKEN_SECRET: 'calendar-test-secret',
  WEB_UI_BASE_URL: 'https://app.test',
};

const TABLES = [
  'member',
  'memberApproval',
  'location',
  'image',
  'follow',
  'pLEvent',
  'pLEventLocation',
  'pLEventCalendar',
  'pLEventCalendarSnapshot',
  'pLEventCalendarScanState',
  'pLEventCalendarChange',
  'pLEventCalendarNotice',
  'pLEventCalendarEmailState',
  'pLEventCalendarEmailItem',
  'pLEventCalendarEmail',
  'pLEventCalendarEmailSetting',
];

const url = testDatabaseUrl();
const BACKENDS: [string, () => ScanDatabase][] = [['in memory', memoryDatabase]];
if (url) BACKENDS.push(['on Postgres', () => postgresDatabase(url)]);

describe('qaMonday', () => {
  it.each([
    ['Thursday', '2026-12-24T10:00:00Z', '2026-12-28'],
    ['Sunday night', '2026-12-27T23:00:00Z', '2026-12-28'],
    ['Monday, an hour before the first event', '2026-12-28T06:00:00Z', '2026-12-28'],
    ['Monday, 59 minutes before it', '2026-12-28T06:01:00Z', '2027-01-04'],
    ['Monday afternoon', '2026-12-28T15:00:00Z', '2027-01-04'],
  ])('%s', (_name, now, monday) => expect(qaMonday(new Date(now))).toBe(monday));
});

describe.each(BACKENDS)('calendar email env seed %s', (_name, open) => {
  let database: ScanDatabase;
  let scanner: PLEventCalendarScanService;
  let emails: PLEventCalendarEmailService;
  let seeder: EnvSeedCalendarEmailsService;
  let notices: jest.Mock;
  const savedEnv = { ...process.env };
  const db = () => database.prisma;

  beforeAll(() => {
    database = open();
  });
  afterAll(async () => {
    await database.close();
    process.env = { ...savedEnv };
  });

  beforeEach(async () => {
    process.env = { ...savedEnv, ...ENV };
    await database.reset();
    await db().image.deleteMany({ where: { uid: { startsWith: 'env-seed-lab-3751' } } });
    notices = jest.fn();
    scanner = new PLEventCalendarScanService(db(), { create: notices } as any);
    emails = new PLEventCalendarEmailService(
      db(),
      new PLEventCalendarEmailSender(db(), { isEmailServiceEnabled: () => false } as any)
    );
    seeder = new EnvSeedCalendarEmailsService(db(), scanner);
    // The copy of dev: an old scan, an event the scan has not seen, and a member who follows AI & Robotics.
    await db().pLEventCalendarScanState.create({ data: { id: 1, lastScanAt: new Date('2026-12-23T01:00:00Z') } });
    await devEvent('dev-event', new Date('2026-12-23T12:00:00Z'));
    await db().member.create({ data: { uid: D, name: 'Made-up D', email: 'd@example.com' } });
    await db().memberApproval.create({ data: { memberUid: D, state: 'APPROVED' } });
    await db().follow.create({
      data: { memberUid: D, entityType: 'FOCUS_AREA', entityUid: 'FA3', createdAt: new Date('2026-12-18T09:00:00Z') },
    });
  });

  const devEvent = (uid: string, updatedAt: Date) =>
    db().pLEvent.create({
      data: {
        uid,
        name: uid,
        slugURL: uid,
        startDate: new Date('2027-01-20T10:00:00Z'),
        endDate: new Date('2027-01-20T12:00:00Z'),
        isAllDay: false,
        tags: ['FA3'],
        createdAt: updatedAt,
        updatedAt,
      },
    });
  const contents = async () => {
    const tables: Record<string, string[]> = {};
    for (const table of TABLES) {
      tables[table] = (await db()[table].findMany({})).map((row: unknown) => JSON.stringify(row)).sort();
    }
    return tables;
  };
  /** What the env does: start, then the scan of the next minute. */
  const boot = async () => {
    expect(await seeder.seed(BOOT, 0)).toBe('seeded');
    return scanner.scan(after(1));
  };
  const preview = async (memberUid: string, at: Date, kind: string) => {
    const answer = await emails.preview([memberUid], at);
    return {
      emails: answer.emails.filter((email) => email.kind === kind),
      held: answer.held.map((row) => row.eventUid).sort(),
    };
  };
  const eventsIn = (text: string) => [...new Set(text.match(/QA LAB-3751 [^\n]*?(?=\n|$)/g) ?? [])];

  it('the scan finds every change itself, and the dev event is told to nobody', async () => {
    expect(await boot()).toMatchObject({ outcome: 'scanned', changes: 15 });
    const changes = await db().pLEventCalendarChange.findMany({});
    const kinds = Object.fromEntries(
      changes.map((row: any) => [
        row.eventUid.replace('env-seed-lab-3751-event-', ''),
        [row.kind, ...row.fields].join(),
      ])
    );
    expect(kinds).toEqual({
      'monday-0700': 'NEW',
      'monday-0900': 'NEW',
      banner: 'NEW',
      'no-banner': 'NEW',
      tokyo: 'NEW',
      'tokyo-monday': 'NEW',
      online: 'NEW',
      more: 'NEW',
      'private-new': 'NEW',
      own: 'NEW',
      'new-date': 'UPDATED,date',
      'private-moved': 'UPDATED,date',
      'new-time': 'UPDATED,time',
      'new-place': 'UPDATED,place',
      removed: 'REMOVED',
    });
  });

  it('a real follower since 2026-12-18 gets no notice and no item about a QA event, but does about a later dev one', async () => {
    await boot();
    expect(notices).toHaveBeenCalled();
    const rows = async () => [
      ...(await db().pLEventCalendarNotice.findMany({ where: { memberUid: D } })),
      ...(await db().pLEventCalendarEmailItem.findMany({ where: { memberUid: D } })),
    ];
    expect(await rows()).toEqual([]);
    expect(notices.mock.calls.filter(([notice]) => notice.recipientUid === D)).toEqual([]);

    await devEvent('dev-event-2', after(5));
    await scanner.scan(after(8));
    expect(await rows()).toHaveLength(2);
  });

  it('A right away: Monday 7:00 with generated art, the banner event, the new date; seven held', async () => {
    await boot();
    const { emails: sent, held } = await preview(A, after(2), 'instant');
    expect(sent.map((email) => email.sendKey.split(':')[1])).toEqual(
      ['monday-0700', 'banner', 'new-date'].map(qaEventUid)
    );
    const [monday, banner, moved] = sent;
    expect(monday.html).toMatch(/email-event-cover-[\w-]+-wide@2x\.jpg/);
    expect(banner.html).toContain('ZK-Banner+image+-+Upgraded.jpg');
    expect(moved.subject).toContain('new date');
    expect(held).toEqual(
      ['more', 'no-banner', 'online', 'own', 'private-moved', 'private-new', 'tokyo'].map(qaEventUid).sort()
    );
  });

  it('A weekly: without the Monday 7:00 event, with the 9:00 one', async () => {
    await boot();
    const [weekly, ...others] = (await preview(A, MONDAY.a, 'weekly')).emails;
    expect(others).toEqual([]);
    expect(weekly.text).not.toContain('Monday 7:00 breakfast');
    expect(weekly.text).toContain('Monday 9:00 walk');
    expect(weekly.text).not.toMatch(/and \d+ more/i);
  });

  it('B: a new time, a removal and a new place right away, one held; twelve events on Monday, two past the ten', async () => {
    await boot();
    const now = await preview(B, after(2), 'instant');
    expect(now.emails.map((email) => email.sendKey.split(':')[1])).toEqual(
      ['new-time', 'removed', 'new-place'].map(qaEventUid)
    );
    expect(now.emails[1].text).toMatch(/removed from Events/i);
    expect(now.held).toEqual([qaEventUid('private-moved')]);

    const [weekly] = (await preview(B, MONDAY.b, 'weekly')).emails;
    expect(weekly.subject).toMatch(/7 new events.*5 updates/);
    expect(weekly.text).toMatch(/and 2 more/i);
    expect(eventsIn(weekly.text)).toHaveLength(10);
    expect(weekly.text).toContain('Robotics evening (banner)');
    // Friday 10:00 in Tokyo is still Thursday for B: the day is the event's own.
    expect(weekly.text).toMatch(/Tokyo robotics meetup\nFri, Jan 1 · Tokyo/);
  });

  it('C: the private calendar by name, and Tokyo time; not the own event, nor the Lisbon calendar that is off', async () => {
    await boot();
    const [tokyo, now, ...others] = (await preview(C, after(2), 'instant')).emails;
    expect(others).toEqual([]);
    expect(tokyo.sendKey).toContain(qaEventUid('tokyo-monday'));
    expect(tokyo.text).toMatch(/Monday, December 28\n10:00 AM – 12:00 PM JST/);
    expect(now.sendKey).toContain(qaEventUid('private-moved'));
    expect(now.text).toContain(QA_PRIVATE_CALENDAR.name);
    const [weekly] = (await preview(C, MONDAY.c, 'weekly')).emails;
    expect(weekly.subject).toMatch(/3 new events.*1 update$/);
    expect(weekly.text).toContain('SF AI brunch');
    expect(weekly.text).not.toContain('submitted by C');
    expect(weekly.text).toContain(QA_PRIVATE_CALENDAR.name);
    expect(weekly.text).not.toContain('Lisbon');

    // The two reasons, each by its opposite: the calendar on weekly, and the event of somebody else.
    await db().pLEventCalendarEmailSetting.updateMany({ where: { memberUid: C }, data: { frequency: 'WEEKLY' } });
    expect((await preview(C, MONDAY.c, 'weekly')).emails[0].text).toContain('Robotics evening (banner)');
    expect((await preview(B, MONDAY.b, 'weekly')).emails[0].text).toContain('submitted by C');
  });

  it('the private name is in no email of A or B, and the event listed twice is in no email at all', async () => {
    await boot();
    const times = [after(2), MONDAY.a, MONDAY.b, MONDAY.c];
    const all = (await Promise.all(times.map((at) => emails.preview([A, B, C], at)))).flatMap((row) => row.emails);
    expect(all.length).toBeGreaterThan(9);
    const read = (email: any) => email.subject + email.preheader + email.html + email.text;
    all.forEach((email) => {
      expect(read(email)).not.toContain('Listed twice');
      if (email.memberUid !== C) expect(read(email)).not.toContain(QA_PRIVATE_CALENDAR.name);
    });
    // Without the copy it would be told: the copy is the reason.
    const items = await db().pLEventCalendarEmailItem.findMany({ where: { eventUid: qaEventUid('copy-removed') } });
    expect(items).toEqual([]);
    expect(
      await db().pLEventCalendarSnapshot.findUnique({ where: { eventUid: qaEventUid('copy-removed') } })
    ).toBeNull();
  });

  it('later starts change nothing: right after, and days later when the scan was down', async () => {
    await boot();
    await emails.runInstant(after(2));
    await emails.runHourly(MONDAY.a);
    const before = await contents();
    expect(before.pLEventCalendarEmailItem.length).toBeGreaterThan(20);
    expect(await seeder.seed(after(3), 0)).toBe('present');
    expect(await seeder.seed(after(6 * 24 * 60), 0)).toBe('present');
    expect(await contents()).toEqual(before);
    expect(await scanner.scan(after(4))).toMatchObject({ outcome: 'scanned', changes: 0, sent: 0 });
  });

  it.each([
    ['the flag is not set', { FEATURE_ENV_SEED_CALENDAR_EMAILS: undefined }, 'off'],
    ['the flag is "True"', { FEATURE_ENV_SEED_CALENDAR_EMAILS: 'True' }, 'off'],
    ['the emails are off', { EVENT_CALENDAR_EMAIL_ENABLED: 'false' }, 'refused'],
    ['the in-app scan is off', { EVENT_CALENDAR_IN_APP_ENABLED: 'false' }, 'refused'],
    ['real runs are on', { EVENT_CALENDAR_EMAIL_DRY_RUN: 'false' }, 'refused'],
    ['emails can be sent', { IS_EMAIL_ENABLED: 'True' }, 'refused'],
  ])('writes nothing when %s', async (_why, change, outcome) => {
    Object.entries(change as Record<string, string | undefined>).forEach(([key, value]) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
    const before = await contents();
    expect(await seeder.seed(BOOT, 0)).toBe(outcome);
    expect(await contents()).toEqual(before);
  });

  it('waits while another scan holds the lock', async () => {
    const scan = jest.spyOn(scanner, 'scan');
    scan.mockResolvedValueOnce({ outcome: 'locked', read: 0, changes: 0, sent: 0 });
    expect(await seeder.seed(BOOT, 0)).toBe('seeded');
    expect(scan).toHaveBeenCalledTimes(2);
  });
});
