// FEATURE-ENV ONLY, never merge (branch lab-3751-env-seed only).
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import {
  FollowEntityType,
  PLEventCalendarEmailFrequency,
  PLEventCalendarVisibility,
  PLEventFormat,
  Prisma,
} from '@prisma/client';
import moment from 'moment-timezone';
import { PrismaService } from '../shared/prisma.service';
import { CALENDAR_SCAN_EVENT_SELECT, CalendarScanEvent, snapshotOf } from './pl-event-calendar-changes';
import { calendarEmailMode } from './pl-event-calendar-notifications.constants';
import { PLEventCalendarScanService, SCAN_LOCK_KEY } from './pl-event-calendar-scan.service';

/**
 * FEATURE-ENV ONLY, never merge. Test data for the calendar emails (LAB-3751) on the lab-3751 env, so that the preview
 * route shows every case with nobody signing in or editing an event.
 *
 * It writes only what people and the clock would have written: members, follows, frequencies, events, and what the scan
 * knew of the events before they changed (snapshots of the old values, made with the scan's own `snapshotOf`). The next
 * normal scan (every minute) finds the changes and writes the notices and email items itself, and the preview plans the
 * emails from them. No change, notice, item or email is written here.
 *
 * On start, only when `FEATURE_ENV_SEED_CALENDAR_EMAILS` is exactly `true`, and only in a dry run with
 * `IS_EMAIL_ENABLED` off. Once per database: everything is one transaction, and when member A is there it does nothing,
 * so a redeploy or a second pod adds no row and opens no change again.
 */

const ID = 'env-seed-lab-3751';

export const QA_MEMBERS = { a: `${ID}-member-a`, b: `${ID}-member-b`, c: `${ID}-member-c` } as const;
export const QA_PRIVATE_CALENDAR = { uid: `${ID}-private-calendar`, name: 'QA LAB-3751 private' } as const;
export const qaEventUid = (key: string) => `${ID}-event-${key}`;

/**
 * Fixed times, in the order the rules ask: first real run, subscriptions, last edit of the events. All before
 * 2026-12-17, when members could first follow a focus area or a city: a real member copied from dev subscribed after
 * these edits, so the scan tells no real member about a QA event.
 */
const SENDING_STARTED_AT = new Date('2026-10-01T00:00:00Z');
const SUBSCRIBED_AT = new Date('2026-10-02T00:00:00Z');
const FIRST_SAVED_AT = new Date('2026-10-02T12:00:00Z');
const EDITED_AT = new Date('2026-10-03T12:00:00Z');

const AI = 'FA3';
const LISBON = 'Europe/Lisbon';
const SAN_FRANCISCO = 'America/Los_Angeles';
const TOKYO = 'Asia/Tokyo';

const PLACES = {
  lisbon: { uid: `${ID}-lisbon`, location: 'Lisbon, Portugal', country: 'Portugal', timezone: LISBON },
  sf: { uid: `${ID}-sf`, location: 'San Francisco, USA', country: 'United States', timezone: SAN_FRANCISCO },
  tokyo: { uid: `${ID}-tokyo`, location: 'Tokyo, Japan', country: 'Japan', timezone: TOKYO },
} as const;

/** A public picture of an older event: https and JPEG, as an email needs. */
const BANNER = {
  uid: `${ID}-banner`,
  url: 'https://plabs-assets.s3.us-west-1.amazonaws.com/ZK-Banner+image+-+Upgraded.jpg',
};

/** Day (counted from the Monday), start and end in the event's zone. */
type When = [day: number, start: string, end: string];

type SeedEvent = {
  key: string;
  name: string;
  place: keyof typeof PLACES | 'online';
  tags: string[];
  when: When;
  address?: string;
  banner?: boolean;
  submitterUid?: string;
  /** What the scan knew before the last edit. None: the event is new. */
  before?: { when?: When; address?: string };
  removed?: boolean;
};

const COPIED_NAME = 'QA LAB-3751 Listed twice, one entry removed';

const EVENTS: SeedEvent[] = [
  // Lisbon only: A's weekly calendar. The first starts before the weekly email goes, the second an hour after it.
  {
    key: 'monday-0700',
    name: 'QA LAB-3751 Monday 7:00 breakfast',
    place: 'lisbon',
    tags: ['Community'],
    when: [0, '07:00', '07:45'],
    address: 'Rua Augusta 10, Lisbon',
  },
  {
    key: 'monday-0900',
    name: 'QA LAB-3751 Monday 9:00 walk',
    place: 'lisbon',
    tags: ['Community'],
    when: [0, '09:00', '11:00'],
    address: 'Rua Augusta 10, Lisbon',
  },
  // AI & Robotics: A as it happens, B weekly.
  {
    key: 'banner',
    name: 'QA LAB-3751 Robotics evening (banner)',
    place: 'lisbon',
    tags: [AI, 'Robotics'],
    when: [0, '18:00', '21:00'],
    address: 'Avenida da Liberdade 1, Lisbon',
    banner: true,
  },
  {
    key: 'new-date',
    name: 'QA LAB-3751 Agents workshop (new date)',
    place: 'lisbon',
    tags: [AI, 'AI'],
    when: [1, '10:00', '12:00'],
    address: 'Avenida da Liberdade 1, Lisbon',
    before: { when: [2, '10:00', '12:00'] },
  },
  {
    key: 'no-banner',
    name: 'QA LAB-3751 Robotics demo day (no banner)',
    place: 'lisbon',
    tags: [AI, 'Robotics'],
    when: [2, '14:00', '18:00'],
    address: 'Avenida da Liberdade 1, Lisbon',
  },
  {
    key: 'tokyo',
    name: 'QA LAB-3751 Tokyo robotics meetup',
    place: 'tokyo',
    tags: [AI, 'Robotics'],
    when: [4, '10:00', '12:00'],
    address: '1-1 Marunouchi, Tokyo',
  },
  { key: 'online', name: 'QA LAB-3751 Online AI talk', place: 'online', tags: [AI, 'AI'], when: [5, '16:00', '17:00'] },
  {
    key: 'more',
    name: 'QA LAB-3751 Tokyo AI breakfast',
    place: 'tokyo',
    tags: [AI, 'AI'],
    when: [7, '08:00', '09:30'],
    address: '1-1 Marunouchi, Tokyo',
  },
  // Tokyo only: C's right-away email with a time in the event's own zone (it is still Sunday evening for C).
  {
    key: 'tokyo-monday',
    name: 'QA LAB-3751 Tokyo Monday 10:00 walk',
    place: 'tokyo',
    tags: ['Community'],
    when: [0, '10:00', '12:00'],
    address: '1-1 Marunouchi, Tokyo',
  },
  // Two entries of one event: the first is removed, the second stays, so nobody hears of it.
  {
    key: 'copy-removed',
    name: COPIED_NAME,
    place: 'lisbon',
    tags: [AI],
    when: [2, '15:00', '16:00'],
    before: {},
    removed: true,
  },
  { key: 'copy-listed', name: COPIED_NAME, place: 'lisbon', tags: [AI], when: [2, '15:00', '16:00'], before: {} },
  // AI & Robotics in San Francisco: also C's private calendar.
  {
    key: 'private-moved',
    name: 'QA LAB-3751 SF robotics night (moved from Sunday)',
    place: 'sf',
    tags: [AI, 'Robotics'],
    when: [3, '18:00', '21:00'],
    address: '1 Market St, San Francisco',
    before: { when: [-1, '18:00', '21:00'] },
  },
  {
    key: 'private-new',
    name: 'QA LAB-3751 SF AI brunch',
    place: 'sf',
    tags: [AI, 'AI'],
    when: [3, '10:00', '12:00'],
    address: '1 Market St, San Francisco',
  },
  {
    key: 'own',
    name: 'QA LAB-3751 SF AI hack day (submitted by C)',
    place: 'sf',
    tags: [AI, 'AI'],
    when: [4, '12:00', '18:00'],
    address: '1 Market St, San Francisco',
    submitterUid: QA_MEMBERS.c,
  },
  // San Francisco only, before B's weekly email: B's right-away changes.
  {
    key: 'new-time',
    name: 'QA LAB-3751 SF run (new time)',
    place: 'sf',
    tags: ['Community'],
    when: [0, '07:00', '12:00'],
    address: '1 Market St, San Francisco',
    before: { when: [0, '06:30', '12:00'] },
  },
  {
    key: 'removed',
    name: 'QA LAB-3751 SF coffee (removed)',
    place: 'sf',
    tags: ['Community'],
    when: [0, '07:15', '12:00'],
    address: '1 Market St, San Francisco',
    before: {},
    removed: true,
  },
  {
    key: 'new-place',
    name: 'QA LAB-3751 SF breakfast (new place)',
    place: 'sf',
    tags: ['Community'],
    when: [0, '07:30', '12:00'],
    address: '500 Howard St, San Francisco',
    before: { address: '1 Market St, San Francisco' },
  },
];

const FOLLOWS: [memberUid: string, type: FollowEntityType, value: string, frequency: PLEventCalendarEmailFrequency][] =
  [
    [QA_MEMBERS.a, FollowEntityType.FOCUS_AREA, AI, PLEventCalendarEmailFrequency.INSTANT],
    [QA_MEMBERS.a, FollowEntityType.CITY, 'Lisbon', PLEventCalendarEmailFrequency.WEEKLY],
    [QA_MEMBERS.b, FollowEntityType.FOCUS_AREA, AI, PLEventCalendarEmailFrequency.WEEKLY],
    [QA_MEMBERS.b, FollowEntityType.CITY, 'San Francisco', PLEventCalendarEmailFrequency.WEEKLY],
    [QA_MEMBERS.c, FollowEntityType.CITY, 'Lisbon', PLEventCalendarEmailFrequency.OFF],
    [QA_MEMBERS.c, FollowEntityType.CITY, 'Tokyo', PLEventCalendarEmailFrequency.WEEKLY],
  ];

/** The Monday the events are placed around: the first whose 07:00 in Lisbon is at least an hour away. */
export function qaMonday(now: Date): string {
  const monday = moment.tz(now, LISBON).isoWeekday(1).startOf('day').hour(7);
  while (monday.diff(now, 'minutes') < 60) monday.add(1, 'week');
  return monday.format('YYYY-MM-DD');
}

type SeedOutcome = 'off' | 'refused' | 'present' | 'seeded' | 'locked';

const ATTEMPTS = 60;
const RETRY_MS = 2000;

@Injectable()
export class EnvSeedCalendarEmailsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(EnvSeedCalendarEmailsService.name);

  constructor(private readonly prisma: PrismaService, private readonly scanner: PLEventCalendarScanService) {}

  /** Not awaited: a slow first scan must not hold the start of the API. */
  onApplicationBootstrap(): void {
    this.seed().catch((error) =>
      this.logger.error(
        `Calendar email seed failed, nothing written: ${error instanceof Error ? error.message : error}`
      )
    );
  }

  async seed(now?: Date, retryMs = RETRY_MS): Promise<SeedOutcome> {
    if (process.env.FEATURE_ENV_SEED_CALENDAR_EMAILS !== 'true') return 'off';
    if (calendarEmailMode() !== 'dry-run' || process.env.IS_EMAIL_ENABLED?.trim().toLowerCase() === 'true') {
      this.logger.error(
        'Calendar email seed refused, nothing written: it needs EVENT_CALENDAR_IN_APP_ENABLED=true, ' +
          'EVENT_CALENDAR_EMAIL_ENABLED=true, EVENT_CALENDAR_EMAIL_DRY_RUN=true and IS_EMAIL_ENABLED=false'
      );
      return 'refused';
    }
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, retryMs));
      if (await this.present(this.prisma)) return this.done('present');
      const at = now ?? new Date();
      // The database is a copy of dev, so its last scan is old: this one learns every dev event without telling anyone.
      // Without it, the scan that finds the QA changes would be the silent one.
      if ((await this.scanner.scan(at)).outcome === 'locked') continue;
      const outcome = await this.prisma.$transaction((tx) => this.write(tx, at), { maxWait: 10_000, timeout: 60_000 });
      if (outcome !== 'locked') return this.done(outcome);
    }
    this.logger.error('Calendar email seed gave up, nothing written: another scan held the lock');
    return 'locked';
  }

  private done(outcome: 'present' | 'seeded'): SeedOutcome {
    this.logger.log('info', `Calendar email seed: ${outcome}; members ${Object.values(QA_MEMBERS).join(', ')}`);
    return outcome;
  }

  private async present(db: Prisma.TransactionClient): Promise<boolean> {
    return !!(await db.member.findUnique({ where: { uid: QA_MEMBERS.a }, select: { uid: true } }));
  }

  /** Under the scan's lock, so no scan sees half of it and two pods cannot both write. */
  private async write(tx: Prisma.TransactionClient, now: Date): Promise<'locked' | 'present' | 'seeded'> {
    const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(hashtext(${SCAN_LOCK_KEY})) AS "locked"`;
    if (!lock?.locked) return 'locked';
    if (await this.present(tx)) return 'present';

    await this.writeMembers(tx);
    await this.writeCalendars(tx);
    await this.writeEvents(tx, qaMonday(now));
    return 'seeded';
  }

  private async writeMembers(tx: Prisma.TransactionClient): Promise<void> {
    const place = { createdAt: SENDING_STARTED_AT, updatedAt: SENDING_STARTED_AT };
    await tx.location.create({
      data: {
        ...place,
        uid: `${ID}-home-a`,
        placeId: `${ID}-home-a`,
        city: 'Lisbon',
        country: 'Portugal',
        continent: 'Europe',
        latitude: 38.7223,
        longitude: -9.1393,
      },
    });
    await tx.location.create({
      data: {
        ...place,
        uid: `${ID}-home-b`,
        placeId: `${ID}-home-b`,
        city: 'San Francisco',
        country: 'United States',
        continent: 'North America',
        latitude: 37.7749,
        longitude: -122.4194,
      },
    });
    const members = [
      { uid: QA_MEMBERS.a, name: 'QA Calendar Ana', email: `${ID}-a@example.com`, locationUid: `${ID}-home-a` },
      { uid: QA_MEMBERS.b, name: 'QA Calendar Ben', email: `${ID}-b@example.com`, locationUid: `${ID}-home-b` },
      { uid: QA_MEMBERS.c, name: 'QA Calendar Cleo', email: `${ID}-c@example.com` },
    ];
    for (const data of members) {
      await tx.member.create({ data });
      await tx.memberApproval.create({ data: { memberUid: data.uid, state: 'APPROVED' } });
    }
  }

  private async writeCalendars(tx: Prisma.TransactionClient): Promise<void> {
    await tx.pLEventCalendarEmailState.upsert({
      where: { id: 1 },
      create: { id: 1, emailSendingStartedAt: SENDING_STARTED_AT },
      update: { emailSendingStartedAt: SENDING_STARTED_AT },
    });
    for (const [memberUid, entityType, entityUid, frequency] of FOLLOWS) {
      await tx.follow.create({ data: { memberUid, entityType, entityUid, createdAt: SUBSCRIBED_AT } });
      await tx.pLEventCalendarEmailSetting.create({
        data: { memberUid, calendarKind: entityType, calendarValue: entityUid, frequency },
      });
    }
    await tx.pLEventCalendar.create({
      data: {
        ...QA_PRIVATE_CALENDAR,
        ownerUid: QA_MEMBERS.c,
        focus: [AI],
        city: ['San Francisco'],
        host: [],
        topic: [],
        visibility: PLEventCalendarVisibility.PRIVATE,
        createdAt: SUBSCRIBED_AT,
      },
    });
  }

  private async writeEvents(tx: Prisma.TransactionClient, monday: string): Promise<void> {
    for (const place of Object.values(PLACES)) {
      await tx.pLEventLocation.create({
        data: { ...place, createdAt: SENDING_STARTED_AT, updatedAt: SENDING_STARTED_AT },
      });
    }
    await tx.image.create({
      data: {
        ...BANNER,
        cid: BANNER.uid,
        filename: 'ZK-Banner image - Upgraded.jpg',
        width: 772,
        height: 456,
        size: 1,
        type: 'image/jpeg',
        version: 'ORIGINAL',
      },
    });

    for (const event of EVENTS) {
      const uid = qaEventUid(event.key);
      const zone = event.place === 'online' ? 'UTC' : PLACES[event.place].timezone;
      const dates = ([day, start, end]: When) => {
        const date = moment.utc(monday).add(day, 'days').format('YYYY-MM-DD');
        return {
          startDate: moment.tz(`${date} ${start}`, zone).toDate(),
          endDate: moment.tz(`${date} ${end}`, zone).toDate(),
        };
      };
      const { before } = event;
      await tx.pLEvent.create({
        data: {
          uid,
          slugURL: uid,
          name: event.name,
          description: 'Made-up event for testing the calendar emails (LAB-3751).',
          type: event.place === 'online' ? 'VIRTUAL' : 'IN_PERSON',
          format: event.place === 'online' ? PLEventFormat.VIRTUAL : PLEventFormat.IN_PERSON,
          accessOption: 'OPEN',
          status: 'APPROVED',
          tags: event.tags,
          hostName: 'QA Example Host',
          timezone: zone,
          venueAddress: before?.address ?? event.address ?? null,
          ...dates(before?.when ?? event.when),
          locationUid: event.place === 'online' ? null : PLACES[event.place].uid,
          bannerUid: event.banner ? BANNER.uid : null,
          submitterUid: event.submitterUid ?? null,
          createdAt: FIRST_SAVED_AT,
          updatedAt: before ? FIRST_SAVED_AT : EDITED_AT,
        },
      });
      if (!before) continue;
      // pl-event-visibility: the QA event written just above, as the scan would have read it before the edit.
      const saved = await tx.pLEvent.findUnique({ where: { uid }, select: CALENDAR_SCAN_EVENT_SELECT });
      const snapshot = snapshotOf(saved as CalendarScanEvent);
      await tx.pLEventCalendarSnapshot.create({
        data: { ...snapshot, state: snapshot.state as Prisma.InputJsonValue },
      });
      if (!event.removed && !before.when && before.address === undefined) continue;
      await tx.pLEvent.update({
        where: { uid },
        data: {
          ...dates(event.when),
          venueAddress: event.address ?? null,
          isDeleted: !!event.removed,
          updatedAt: EDITED_AT,
        },
      });
    }
  }
}
