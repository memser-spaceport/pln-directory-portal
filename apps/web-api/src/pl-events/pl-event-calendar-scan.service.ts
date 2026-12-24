import { Injectable, Logger } from '@nestjs/common';
import { PLEventCalendarChangeKind, PLEventStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { chunk } from 'lodash';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { PrismaService } from '../shared/prisma.service';
import { CacheService } from '../utils/cache/cache.service';
import {
  CALENDAR_SCAN_EVENT_SELECT,
  CalendarChange,
  CalendarEventState,
  CalendarScanEvent,
  CalendarSnapshot,
  copyKey,
  decideCalendarChange,
  jsonOrNone,
  shownState,
  snapshotOf,
} from './pl-event-calendar-changes';
import {
  calendarChangeNotice,
  CalendarNoticeChange,
  calendarSummaryNotice,
  calendarWeeklyNotice,
} from './pl-event-calendar-notice';
import {
  CALENDAR_EMAIL_FALLBACK_ZONE,
  memberEmailZone,
  MemberPlace,
  nextWeeklySend,
  thisWeeklySend,
  weeklyWindow,
} from './pl-event-calendar-email-timing';
import { calendarEmailMode, calendarEmailSubscribedFrom } from './pl-event-calendar-notifications.constants';
import { calendarChangeRecipients, membersWithCalendars } from './pl-event-calendar-recipients';
import { VISIBLE_PL_EVENT_WHERE, visiblePLEventSql } from './pl-event-visibility';

type Tx = Prisma.TransactionClient;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** An edit is told once it is this old, so a submission and its quick fixes are one notice. */
export const CALENDAR_SCAN_QUIET_MS = 2 * MINUTE_MS;
/**
 * After a longer gap (switched off, an outage) the scan only learns the events, and claims left from before it are
 * dropped: nobody gets a backlog. A restart on deploy is shorter.
 */
export const CALENDAR_SCAN_MAX_GAP_MS = 30 * MINUTE_MS;
/** Notices about single changes per member and UTC day; the next one is the summary, and then none. */
export const CALENDAR_NOTICES_PER_DAY = 5;
const KEEP_MS = 90 * DAY_MS;
/** One calendar day starts and ends at most this far apart over all time zones (UTC-12 to UTC+14). */
const SAME_DAY_MS = 50 * 60 * MINUTE_MS;
/** The web app's cache tag of the events list, which it keeps for 5 minutes, and what reads it: the page, and the past events. */
const WEB_EVENTS_LIST_TAG = 'all-events';
const WEB_EVENTS_LIST_PAGES = ['/events/all', '/api/events/past'];
/** For each call; the pages are opened at the same time. With the pause the notices wait at most 5 seconds. */
const WEB_APP_TIMEOUT_MS = 2_000;
/** A dropped tag reaches all regions of the web app's host in about 300 ms; before that a page may show the old copy. */
const WEB_APP_SPREAD_MS = 1_000;
/**
 * A scan that stored claims frees the lock and then waits for the web app, so another pod's scan leaves claims younger
 * than this to it. More than that wait of 5 seconds, less than the minute to the next scan, which sends what is left.
 */
const OTHER_SCAN_CLAIMS_MS = 30_000;
const SCAN_LOCK_KEY = 'pl-event-calendar-scan';
const WRITE_CHUNK = 1000;

export type CalendarScanResult = {
  /** locked: another pod is scanning. refilled: first scan or a long gap, nobody told. */
  outcome: 'locked' | 'refilled' | 'scanned';
  /** Events read in full. 0 on a scan with nothing changed. */
  read: number;
  changes: number;
  sent: number;
};

/** A UTC instant for a `timestamp` column, whatever the session's time zone. */
const utc = (date: Date) => Prisma.sql`(${date.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

/** Same rule as the calendar emails: a new event, or a change whose old or new start, is before the next Monday send. */
const beforeNextWeekly = (change: Pick<CalendarChange, 'before' | 'after'>, border: Date) =>
  [change.before, change.after].some((state) => !!state && new Date(state.startDate) < border);

const isWeeklyKey = (dedupeKey: string) => dedupeKey.startsWith('weekly:');

/**
 * Finds what changed in the events calendars hold, and tells their followers and owners in the app (LAB-3751).
 *
 * It compares events with `PLEventCalendarSnapshot` instead of hooking the writes: about 15 paths write events, and a
 * renamed gathering moves its events without touching their rows. One transaction under an advisory lock stores the new
 * snapshot, the changes and a claim per notice; the notices go out after the commit. So a failed scan is repeated
 * whole, and a pod that stops half way through sending loses at most the notice it was on; the rest go with the next
 * scan.
 */
@Injectable()
export class PLEventCalendarScanService {
  private readonly logger = new Logger(PLEventCalendarScanService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pushNotifications: PushNotificationsService,
    private readonly cache: CacheService
  ) {}

  async scan(now: Date = new Date()): Promise<CalendarScanResult> {
    const found = await this.prisma.$transaction((tx) => this.record(tx, now), { maxWait: 10_000, timeout: 50_000 });
    if (found.outcome === 'locked') return { ...found, sent: 0 };
    // After the commit: the calls hold neither the transaction nor the lock, and the list read again has the change.
    if (found.changes) await this.refreshWebEventsList();
    const sent = (await this.deliver(now)) + (await this.deliverWeekly(now));
    if (found.changes || found.outcome === 'refilled') {
      this.logger.log('info', `Calendar scan ${found.outcome}: ${found.changes} changes, ${sent} notices sent`);
    }
    return { ...found, sent };
  }

  /**
   * Most writes of events do not go through the web app, so it would show the old date behind a notice about the new
   * one. Drops its events list, then opens its pages once: the web app answers with the old list and reads the new one in
   * the background. So the refresh has started before the first notice, and may end just after it. Never throws.
   */
  private async refreshWebEventsList(): Promise<void> {
    try {
      const asked = await this.cache.revalidateTags([WEB_EVENTS_LIST_TAG], WEB_APP_TIMEOUT_MS);
      if (!asked) return;
      await new Promise((resolve) => setTimeout(resolve, WEB_APP_SPREAD_MS));
      await this.cache.warmPages(WEB_EVENTS_LIST_PAGES, WEB_APP_TIMEOUT_MS);
    } catch (error) {
      const reason = error instanceof Error ? error.message : error;
      this.logger.error(`The events list of the web app was not refreshed: ${reason}`);
    }
  }

  private async record(tx: Tx, now: Date): Promise<Omit<CalendarScanResult, 'sent'>> {
    const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(hashtext(${SCAN_LOCK_KEY})) AS "locked"`;
    if (!lock?.locked) return { outcome: 'locked', read: 0, changes: 0 };

    const last = (await tx.pLEventCalendarScanState.findUnique({ where: { id: 1 } }))?.lastScanAt ?? null;
    await tx.pLEventCalendarScanState.upsert({
      where: { id: 1 },
      create: { id: 1, lastScanAt: now },
      update: { lastScanAt: now },
    });
    if (!last || last.toISOString().slice(0, 10) !== now.toISOString().slice(0, 10)) await this.prune(tx, now);
    if (!last || now.getTime() - last.getTime() > CALENDAR_SCAN_MAX_GAP_MS) {
      return { outcome: 'refilled', read: await this.refill(tx, now), changes: 0 };
    }

    const quietBefore = new Date(now.getTime() - CALENDAR_SCAN_QUIET_MS);
    const eventUids = await this.changedEventUids(tx, now, quietBefore);
    if (!eventUids.length) return { outcome: 'scanned', read: 0, changes: 0 };

    const [events, snapshots] = await Promise.all([
      // pl-event-visibility: a deleted or rejected event is a removed one; `decideCalendarChange` reads the status.
      tx.pLEvent.findMany({ where: { uid: { in: eventUids } }, select: CALENDAR_SCAN_EVENT_SELECT }),
      tx.pLEventCalendarSnapshot.findMany({ where: { eventUid: { in: eventUids } } }),
    ]);
    const eventByUid = new Map(events.map((event) => [event.uid, event as CalendarScanEvent]));
    const knownByUid = new Map(snapshots.map((row) => [row.eventUid, row as unknown as CalendarSnapshot]));
    const decisions = eventUids.map((uid) => ({
      uid,
      ...decideCalendarChange(knownByUid.get(uid) ?? null, eventByUid.get(uid) ?? null, { now, quietBefore }),
    }));
    await this.saveSnapshots(
      tx,
      decisions.filter((decision) => decision.snapshot !== 'keep').map((decision) => decision.uid),
      decisions.flatMap(({ snapshot }) => (typeof snapshot === 'object' ? [snapshot.save] : []))
    );
    const changes = await this.withoutCopies(
      tx,
      decisions.flatMap(({ change }) => (change ? [change] : [])),
      now
    );
    if (changes.length) await this.claim(tx, changes, now);
    return { outcome: 'scanned', read: events.length, changes: changes.length };
  }

  /**
   * The daily email's items (LAB-3751): one per member and change, for the same recipients as the in-app notices, with
   * no daily cap, and only subscriptions from `calendarEmailSubscribedFrom` on. Written while the email is on or in a
   * dry run; the email run decides what is still true.
   */
  private async writeEmailItems(tx: Tx, stored: { uid: string; change: CalendarChange }[], now: Date): Promise<void> {
    if (calendarEmailMode() === 'off') return;
    const state = await tx.pLEventCalendarEmailState.findUnique({ where: { id: 1 } });
    const subscribedFrom = calendarEmailSubscribedFrom(state?.emailSendingStartedAt ?? null, now);
    const recipients = await calendarChangeRecipients(
      tx,
      stored.map(({ change }) => change),
      { subscribedFrom }
    );
    const items = stored.flatMap(({ uid, change }, position) =>
      [...recipients[position]].map((memberUid) => ({
        memberUid,
        changeUid: uid,
        eventUid: change.eventUid,
        createdAt: now,
      }))
    );
    for (const data of chunk(items, WRITE_CHUNK)) {
      await tx.pLEventCalendarEmailItem.createMany({ data, skipDuplicates: true });
    }
    if (calendarEmailMode() === 'dry-run' && !state?.emailSendingStartedAt && subscribedFrom) {
      // Before the first real run the rule above lets no subscription in, so the dry run would show nothing. This line
      // says what it would be if every subscription counted (`calendarEmailSubscribedFrom` returning `undefined`), to
      // decide that rule on real numbers. Counts only, no member uid.
      const everyone = await calendarChangeRecipients(
        tx,
        stored.map(({ change }) => change),
        {}
      );
      const members = new Set(everyone.flatMap((uids) => [...uids]));
      const changes = everyone.filter((uids) => uids.size).length;
      this.logger.log(
        'info',
        `Calendar email dry run: no email items, as only subscriptions from the first real run count; ` +
          `if every subscription counted, ${members.size} member${members.size === 1 ? '' : 's'} would get items ` +
          `for ${changes} change${changes === 1 ? '' : 's'}`
      );
    }
  }

  /**
   * The events that may differ from their snapshot. This is what a quiet minute costs: one statement that returns no
   * row, about 1.5 ms for 6,000 events. It only narrows the list, `decideCalendarChange` decides. Raw SQL, as Prisma
   * cannot join a table without a relation or compare two columns.
   */
  private async changedEventUids(tx: Tx, now: Date, quietBefore: Date): Promise<string[]> {
    const rows = await tx.$queryRaw<{ uid: string }[]>`
      SELECT e."uid"
      FROM "PLEvent" e
      LEFT JOIN "PLEventLocation" l ON l."uid" = e."locationUid"
      LEFT JOIN "PLEventCalendarSnapshot" s ON s."eventUid" = e."uid"
      WHERE ${Prisma.raw(visiblePLEventSql('e'))}
        AND (e."endDate" >= ${utc(now)}
          OR (e."isAllDay" AND e."endDate" >= ${utc(new Date(now.getTime() - DAY_MS))}))
        AND e."updatedAt" <= ${utc(quietBefore)}
        AND (l."uid" IS NULL OR l."updatedAt" <= ${utc(quietBefore)})
        AND (s."eventUid" IS NULL
          OR s."eventUpdatedAt" <> e."updatedAt"
          OR s."gathering" IS DISTINCT FROM l."location"
          OR s."gatheringTimezone" IS DISTINCT FROM l."timezone")
      UNION ALL
      SELECT s."eventUid"
      FROM "PLEventCalendarSnapshot" s
      LEFT JOIN "PLEvent" e ON e."uid" = s."eventUid"
      WHERE s."endsAt" >= ${utc(now)}
        AND (e."uid" IS NULL
          OR ((e."isDeleted" OR e."status" = 'REJECTED') AND e."updatedAt" <= ${utc(quietBefore)}))`;
    return rows.map((row) => row.uid);
  }

  /**
   * `changes` without the removals that leave a copy on the page (`copyKey`): one of two entries of an event was
   * cleaned up, and nothing changed for a member. A copy is an event a page shows that is not over.
   */
  private async withoutCopies<T extends Pick<CalendarChange, 'kind' | 'before'>>(
    db: Tx,
    changes: T[],
    now: Date
  ): Promise<T[]> {
    const removed = changes.flatMap(({ kind, before }) =>
      kind === PLEventCalendarChangeKind.REMOVED && before ? [before] : []
    );
    if (!removed.length) return changes;
    const shownKeys = await shownCopyKeys(db, removed, now);
    return changes.filter(
      ({ kind, before }) => kind !== PLEventCalendarChangeKind.REMOVED || !before || !shownKeys.has(copyKey(before))
    );
  }

  /** Learns every event as it is now, without telling anyone. Returns how many events it read. */
  private async refill(tx: Tx, now: Date): Promise<number> {
    const events = await tx.pLEvent.findMany({
      where: { ...VISIBLE_PL_EVENT_WHERE, endDate: { gte: new Date(now.getTime() - DAY_MS) } },
      select: CALENDAR_SCAN_EVENT_SELECT,
    });
    const current = events.map((event) => snapshotOf(event as CalendarScanEvent)).filter((row) => row.endsAt >= now);
    const known = await tx.pLEventCalendarSnapshot.findMany({
      where: { endsAt: { gte: now } },
      select: { eventUid: true },
    });
    const knownUids = known.map((row) => row.eventUid);
    // pl-event-visibility: an event back in draft or pending keeps its snapshot, so it is not new when approved again.
    const present = await tx.pLEvent.findMany({
      where: { uid: { in: knownUids }, isDeleted: false, status: { not: PLEventStatus.REJECTED } },
      select: { uid: true },
    });
    const presentUids = new Set(present.map((event) => event.uid));
    const gone = knownUids.filter((uid) => !presentUids.has(uid));
    await this.saveSnapshots(tx, [...gone, ...current.map((row) => row.eventUid)], current);
    return events.length;
  }

  private async saveSnapshots(tx: Tx, remove: string[], save: CalendarSnapshot[]): Promise<void> {
    if (remove.length) await tx.pLEventCalendarSnapshot.deleteMany({ where: { eventUid: { in: remove } } });
    for (const rows of chunk(save, WRITE_CHUNK)) {
      await tx.pLEventCalendarSnapshot.createMany({
        data: rows.map((row) => ({ ...row, state: row.state as Prisma.InputJsonValue })),
      });
    }
  }

  /** Stores the changes and one claim per notice, soonest event first, within each member's cap for the UTC day (skipped claims free). */
  private async claim(tx: Tx, changes: CalendarChange[], now: Date): Promise<void> {
    const soonest = [...changes].sort((a, b) => {
      const [x, y] = [shownState(a), shownState(b)];
      return (
        x.startDate.localeCompare(y.startDate) || x.name.localeCompare(y.name) || (a.eventUid < b.eventUid ? -1 : 1)
      );
    });
    const stored = soonest.map((change) => ({ uid: randomUUID(), change }));
    await tx.pLEventCalendarChange.createMany({
      data: stored.map(({ uid, change }) => ({
        uid,
        eventUid: change.eventUid,
        kind: change.kind,
        fields: change.fields,
        before: jsonOrNone(change.before),
        after: jsonOrNone(change.after),
        changedAt: change.changedAt,
        detectedAt: now,
      })),
    });
    await this.writeEmailItems(tx, stored, now);

    const recipients = await calendarChangeRecipients(tx, soonest);
    const members = [...new Set(recipients.flatMap((uids) => [...uids]))];
    if (!members.length) return;
    const zones = await this.memberZones(tx, members);
    const today = now.toISOString().slice(0, 10);
    const claimedToday = await tx.pLEventCalendarNotice.findMany({
      where: {
        memberUid: { in: members },
        createdAt: { gte: new Date(`${today}T00:00:00.000Z`) },
        changeUid: { not: null },
        skippedAt: null,
      },
      select: { memberUid: true },
    });
    const used = new Map<string, number>();
    claimedToday.forEach(({ memberUid }) => used.set(memberUid, (used.get(memberUid) ?? 0) + 1));

    const claims: Prisma.PLEventCalendarNoticeCreateManyInput[] = [];
    const held: Prisma.PLEventCalendarWeeklyItemCreateManyInput[] = [];
    const overCap = new Set<string>();
    stored.forEach(({ uid, change }, position) => {
      for (const memberUid of recipients[position]) {
        const zone = zones.get(memberUid) ?? CALENDAR_EMAIL_FALLBACK_ZONE;
        if (!beforeNextWeekly(change, nextWeeklySend(zone, now))) {
          held.push({ memberUid, changeUid: uid, eventUid: change.eventUid, createdAt: now });
          continue;
        }
        const count = used.get(memberUid) ?? 0;
        if (count >= CALENDAR_NOTICES_PER_DAY) {
          overCap.add(memberUid);
          continue;
        }
        used.set(memberUid, count + 1);
        claims.push({ memberUid, dedupeKey: `change:${uid}`, changeUid: uid, position, createdAt: now });
      }
    });
    for (const data of chunk(held, WRITE_CHUNK)) {
      await tx.pLEventCalendarWeeklyItem.createMany({ data, skipDuplicates: true });
    }
    // A summary that was skipped was never seen: the day still has one.
    if (overCap.size) {
      await tx.pLEventCalendarNotice.deleteMany({
        where: { memberUid: { in: [...overCap] }, dedupeKey: `summary:${today}`, skippedAt: { not: null } },
      });
    }
    for (const memberUid of overCap) {
      claims.push({ memberUid, dedupeKey: `summary:${today}`, position: stored.length, createdAt: now });
    }
    for (const data of chunk(claims, WRITE_CHUNK)) {
      // ON CONFLICT DO NOTHING: the day's summary is there already for a member who is over the cap again.
      await tx.pLEventCalendarNotice.createMany({ data, skipDuplicates: true });
    }
  }

  /**
   * Sends the claims not sent yet: this scan's, and those a stopped pod left, unless they are not true any more or
   * older than `CALENDAR_SCAN_MAX_GAP_MS`. Claims of another scan wait until they are `OTHER_SCAN_CLAIMS_MS` old. Reads a day back, as a claim that is dropped must not count in today's cap.
   * `sentAt` is set first and only once, so two pods never send one twice; a notice that fails after that is lost, which
   * is better than a double.
   */
  private async deliver(now: Date): Promise<number> {
    const unsent = await this.prisma.pLEventCalendarNotice.findMany({
      where: {
        sentAt: null,
        skippedAt: null,
        createdAt: { gte: new Date(now.getTime() - DAY_MS) },
      },
      orderBy: [{ createdAt: 'asc' }, { position: 'asc' }],
      select: { uid: true, memberUid: true, changeUid: true, createdAt: true, dedupeKey: true },
    });
    const settled = now.getTime() - OTHER_SCAN_CLAIMS_MS;
    const waiting = unsent.filter(
      ({ createdAt, dedupeKey }) =>
        !isWeeklyKey(dedupeKey) && (createdAt.getTime() === now.getTime() || createdAt.getTime() <= settled)
    );
    if (!waiting.length) return 0;
    const changeUids = [...new Set(waiting.flatMap((row) => (row.changeUid ? [row.changeUid] : [])))];
    const changes = await this.prisma.pLEventCalendarChange.findMany({ where: { uid: { in: changeUids } } });
    const changeByUid = new Map(changes.map((row) => [row.uid, row as unknown as CalendarNoticeChange]));

    // This scan's own claims carry its time and were checked in it.
    const left = waiting.filter((row) => row.createdAt.getTime() !== now.getTime());
    const { outdated, held } = await this.recheck(left, changeByUid, now);
    if (outdated.size) {
      await this.prisma.pLEventCalendarNotice.updateMany({
        where: { uid: { in: [...outdated] }, sentAt: null },
        data: { skippedAt: now },
      });
    }

    let sent = 0;
    for (const { uid, memberUid, changeUid, dedupeKey } of waiting) {
      if (outdated.has(uid) || held.has(uid)) continue;
      const change = changeUid ? changeByUid.get(changeUid) : null;
      if (change === undefined) continue;
      const taken = await this.prisma.pLEventCalendarNotice.updateMany({
        where: { uid, sentAt: null, skippedAt: null },
        data: { sentAt: now },
      });
      if (!taken.count) continue;
      try {
        await this.pushNotifications.create(
          change
            ? calendarChangeNotice(memberUid, change)
            : isWeeklyKey(dedupeKey)
            ? calendarWeeklyNotice(memberUid)
            : calendarSummaryNotice(memberUid)
        );
        sent += 1;
      } catch (error) {
        this.logger.error(`Calendar notice ${uid} was not sent: ${error instanceof Error ? error.message : error}`);
      }
    }
    return sent;
  }

  /**
   * Monday summaries for later changes (LAB-3794). Runs on every scan: a member whose Monday window is open gets one
   * notice for held items written before that week's send. A missed 08:00 still sends later that Monday.
   */
  private async deliverWeekly(now: Date): Promise<number> {
    const open = await this.prisma.pLEventCalendarWeeklyItem.findMany({
      where: { closedAt: null },
      select: { uid: true, memberUid: true, changeUid: true, createdAt: true },
    });
    if (!open.length) return 0;
    const zones = await this.memberZones(this.prisma, [...new Set(open.map((row) => row.memberUid))]);
    const dueByMember = new Map<string, typeof open>();
    for (const row of open) {
      const zone = zones.get(row.memberUid) ?? CALENDAR_EMAIL_FALLBACK_ZONE;
      const window = weeklyWindow(zone, now);
      if (!window.open || row.createdAt >= thisWeeklySend(zone, now)) continue;
      const list = dueByMember.get(row.memberUid) ?? [];
      list.push(row);
      dueByMember.set(row.memberUid, list);
    }
    if (!dueByMember.size) return 0;

    let sent = 0;
    for (const [memberUid, due] of dueByMember) {
      const zone = zones.get(memberUid) ?? CALENDAR_EMAIL_FALLBACK_ZONE;
      const { key } = weeklyWindow(zone, now);
      const already = await this.prisma.pLEventCalendarNotice.findFirst({
        where: { memberUid, dedupeKey: key },
        select: { uid: true, sentAt: true, skippedAt: true },
      });
      if (already?.sentAt || already?.skippedAt) {
        await this.closeWeeklyItems(
          due.map((row) => row.uid),
          now
        );
        continue;
      }
      const { tell, close } = await this.recheckWeekly(memberUid, due, now);
      if (close.length) await this.closeWeeklyItems(close, now);
      if (!tell.length) continue;
      if (!already) {
        await this.prisma.pLEventCalendarNotice.createMany({
          data: [{ memberUid, dedupeKey: key, position: 0, createdAt: now }],
          skipDuplicates: true,
        });
      }
      const claim = await this.prisma.pLEventCalendarNotice.findFirst({
        where: { memberUid, dedupeKey: key },
        select: { uid: true },
      });
      if (!claim) continue;
      const taken = await this.prisma.pLEventCalendarNotice.updateMany({
        where: { uid: claim.uid, sentAt: null, skippedAt: null },
        data: { sentAt: now },
      });
      if (!taken.count) continue;
      try {
        await this.pushNotifications.create(calendarWeeklyNotice(memberUid));
        sent += 1;
      } catch (error) {
        this.logger.error(
          `Calendar weekly notice ${claim.uid} was not sent: ${error instanceof Error ? error.message : error}`
        );
      }
      await this.closeWeeklyItems(tell, now);
    }
    return sent;
  }

  private async closeWeeklyItems(uids: string[], now: Date): Promise<void> {
    if (!uids.length) return;
    await this.prisma.pLEventCalendarWeeklyItem.updateMany({
      where: { uid: { in: uids }, closedAt: null },
      data: { closedAt: now },
    });
  }

  /** Held items still worth a Monday summary, those that are over, and those that wait (event in review). */
  private async recheckWeekly(
    memberUid: string,
    due: { uid: string; changeUid: string }[],
    now: Date
  ): Promise<{ tell: string[]; close: string[]; hold: string[] }> {
    const changes = await this.prisma.pLEventCalendarChange.findMany({
      where: { uid: { in: due.map((row) => row.changeUid) } },
    });
    const changeByUid = new Map(changes.map((row) => [row.uid, row as unknown as CalendarNoticeChange]));
    const eventUids = [...new Set(changes.map((row) => row.eventUid))];
    const [events, hidden] = await Promise.all([
      this.prisma.pLEvent.findMany({
        where: { ...VISIBLE_PL_EVENT_WHERE, uid: { in: eventUids } },
        select: CALENDAR_SCAN_EVENT_SELECT,
      }),
      // pl-event-visibility: only which events are in review or a draft again.
      this.prisma.pLEvent.findMany({
        where: {
          uid: { in: eventUids },
          isDeleted: false,
          status: { in: [PLEventStatus.PENDING, PLEventStatus.DRAFT] },
        },
        select: { uid: true },
      }),
    ]);
    const visible = new Map(events.map((event) => [event.uid, snapshotOf(event as CalendarScanEvent)]));
    const hiddenUids = new Set(hidden.map((event) => event.uid));
    const present = due.flatMap((row) => {
      const change = changeByUid.get(row.changeUid);
      return change ? [{ row, change }] : [];
    });
    const current = await this.withoutCopies(
      this.prisma,
      present
        .map(({ change }) => change)
        .filter((change) => visible.has(change.eventUid) === (change.kind !== PLEventCalendarChangeKind.REMOVED)),
      now
    );
    const currentUids = new Set(current.map((change) => change.uid));
    const recipients = await calendarChangeRecipients(
      this.prisma,
      current.map((change) => ({
        ...change,
        changedAt: now,
        ownMemberUids: visible.get(change.eventUid)?.ownMemberUids ?? [],
      }))
    );
    const recipientsOf = new Map(current.map((change, index) => [change.uid, recipients[index]]));
    const tell: string[] = [];
    const close: string[] = [];
    const hold: string[] = [];
    for (const { row, change } of present) {
      if (change.kind !== PLEventCalendarChangeKind.REMOVED && hiddenUids.has(change.eventUid)) {
        hold.push(row.uid);
      } else if (currentUids.has(change.uid) && recipientsOf.get(change.uid)?.has(memberUid)) {
        tell.push(row.uid);
      } else {
        close.push(row.uid);
      }
    }
    for (const row of due) {
      if (!changeByUid.has(row.changeUid)) close.push(row.uid);
    }
    return { tell, close, hold };
  }

  private async memberZones(db: Tx | PrismaService, uids: string[]): Promise<Map<string, string>> {
    if (!uids.length) return new Map();
    const rows = await db.member.findMany({
      where: { uid: { in: uids } },
      select: { uid: true, location: { select: { country: true, latitude: true, longitude: true } } },
    });
    return new Map(rows.map((row) => [row.uid, memberEmailZone(row.location as MemberPlace)]));
  }

  /**
   * The claims left by a stopped pod that must not be sent now. `outdated` are over: too old, the member would not be
   * told any more (unfollowed, turned their calendar off, hidden, deleted, Rejected, a host now), the event is gone, or
   * a removed one is back or has a copy on the page. `held` wait for the next scan: the event is in review or a draft again, and it will not be
   * new when it is approved, so skipping would lose it.
   */
  private async recheck(
    claims: { uid: string; memberUid: string; changeUid: string | null; createdAt: Date }[],
    changeByUid: Map<string, CalendarNoticeChange>,
    now: Date
  ): Promise<{ outdated: Set<string>; held: Set<string> }> {
    const oldest = new Date(now.getTime() - CALENDAR_SCAN_MAX_GAP_MS);
    const outdated = new Set(claims.filter((row) => row.createdAt < oldest).map((row) => row.uid));
    const held = new Set<string>();
    const left = claims.filter((row) => !outdated.has(row.uid));
    if (!left.length) return { outdated, held };
    const changes = [...new Set(left.map((row) => row.changeUid))].flatMap((uid) => {
      const change = uid && changeByUid.get(uid);
      return change ? [change] : [];
    });
    const eventUids = changes.map((change) => change.eventUid);
    const [events, hidden] = await Promise.all([
      this.prisma.pLEvent.findMany({
        where: { ...VISIBLE_PL_EVENT_WHERE, uid: { in: eventUids } },
        select: CALENDAR_SCAN_EVENT_SELECT,
      }),
      // pl-event-visibility: only which events are in review or a draft again.
      this.prisma.pLEvent.findMany({
        where: {
          uid: { in: eventUids },
          isDeleted: false,
          status: { in: [PLEventStatus.PENDING, PLEventStatus.DRAFT] },
        },
        select: { uid: true },
      }),
    ]);
    const visible = new Map(events.map((event) => [event.uid, snapshotOf(event as CalendarScanEvent)]));
    const hiddenUids = new Set(hidden.map((event) => event.uid));
    // An event that was removed is off the page in review too, so that notice is still true.
    const waiting = new Set(
      changes
        .filter((change) => change.kind !== PLEventCalendarChangeKind.REMOVED && hiddenUids.has(change.eventUid))
        .map((change) => change.uid)
    );
    const current = await this.withoutCopies(
      this.prisma,
      changes.filter((change) => visible.has(change.eventUid) === (change.kind !== PLEventCalendarChangeKind.REMOVED)),
      now
    );
    const recipients = await calendarChangeRecipients(
      this.prisma,
      // Who subscribed in time was settled in the claim; `now` asks who is subscribed still.
      current.map((change) => ({
        ...change,
        changedAt: now,
        ownMemberUids: visible.get(change.eventUid)?.ownMemberUids ?? [],
      }))
    );
    const recipientsOf = new Map(current.map((change, index) => [change.uid, recipients[index]]));
    const summaries = left.filter((row) => !row.changeUid).map((row) => row.memberUid);
    const summarized = await membersWithCalendars(this.prisma, summaries);
    const holds = ({ memberUid, changeUid }: { memberUid: string; changeUid: string | null }) =>
      changeUid ? !!recipientsOf.get(changeUid)?.has(memberUid) : summarized.has(memberUid);
    for (const row of left) {
      if (row.changeUid && waiting.has(row.changeUid)) held.add(row.uid);
      else if (!holds(row)) outdated.add(row.uid);
    }
    return { outdated, held };
  }

  /** Once a day. Notices go with their change; the summaries have none. */
  private async prune(tx: Tx, now: Date): Promise<void> {
    const before = new Date(now.getTime() - KEEP_MS);
    await tx.pLEventCalendarSnapshot.deleteMany({ where: { endsAt: { lt: before } } });
    await tx.pLEventCalendarNotice.deleteMany({ where: { createdAt: { lt: before } } });
    await tx.pLEventCalendarWeeklyItem.deleteMany({ where: { createdAt: { lt: before } } });
    await tx.pLEventCalendarChange.deleteMany({ where: { detectedAt: { lt: before } } });
  }
}

/**
 * The `copyKey`s of events a page shows, not over, that may be a copy of one of `removed`: a removal that leaves one
 * says nothing, in a notice or in the email (LAB-3751).
 */
export async function shownCopyKeys(
  db: Pick<Tx, 'pLEvent'>,
  removed: CalendarEventState[],
  now: Date
): Promise<Set<string>> {
  if (!removed.length) return new Set();
  const near = removed.map(({ startDate }) => {
    const start = new Date(startDate).getTime();
    return { startDate: { gte: new Date(start - SAME_DAY_MS), lte: new Date(start + SAME_DAY_MS) } };
  });
  const events = await db.pLEvent.findMany({
    where: { ...VISIBLE_PL_EVENT_WHERE, OR: near },
    select: CALENDAR_SCAN_EVENT_SELECT,
  });
  const shown = events.map((event) => snapshotOf(event as CalendarScanEvent)).filter((row) => row.endsAt >= now);
  return new Set(shown.map(({ state }) => copyKey(state)));
}
