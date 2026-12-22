import { Injectable, Logger } from '@nestjs/common';
import { PLEventCalendarChangeKind, PLEventStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { chunk } from 'lodash';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { PrismaService } from '../shared/prisma.service';
import {
  CALENDAR_SCAN_EVENT_SELECT,
  CalendarChange,
  CalendarScanEvent,
  CalendarSnapshot,
  decideCalendarChange,
  jsonOrNone,
  shownState,
  snapshotOf,
} from './pl-event-calendar-changes';
import { calendarChangeNotice, CalendarNoticeChange, calendarSummaryNotice } from './pl-event-calendar-notice';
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

  constructor(private readonly prisma: PrismaService, private readonly pushNotifications: PushNotificationsService) {}

  async scan(now: Date = new Date()): Promise<CalendarScanResult> {
    const found = await this.prisma.$transaction((tx) => this.record(tx, now), { maxWait: 10_000, timeout: 50_000 });
    if (found.outcome === 'locked') return { ...found, sent: 0 };
    const sent = await this.deliver(now);
    if (found.changes || found.outcome === 'refilled') {
      this.logger.log(`Calendar scan ${found.outcome}: ${found.changes} changes, ${sent} notices sent`);
    }
    return { ...found, sent };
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
      // pl-event-visibility: a deleted or rejected event is a cancelled one; `decideCalendarChange` reads the status.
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
    const changes = decisions.flatMap(({ change }) => (change ? [change] : []));
    if (changes.length) await this.claim(tx, changes, now);
    return { outcome: 'scanned', read: events.length, changes: changes.length };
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

  /** Stores the changes and one claim per notice, soonest event first, within each member's cap for the UTC day. */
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

    const recipients = await calendarChangeRecipients(tx, soonest);
    const members = [...new Set(recipients.flatMap((uids) => [...uids]))];
    if (!members.length) return;
    const today = now.toISOString().slice(0, 10);
    const claimedToday = await tx.pLEventCalendarNotice.findMany({
      where: {
        memberUid: { in: members },
        createdAt: { gte: new Date(`${today}T00:00:00.000Z`) },
        changeUid: { not: null },
      },
      select: { memberUid: true },
    });
    const used = new Map<string, number>();
    claimedToday.forEach(({ memberUid }) => used.set(memberUid, (used.get(memberUid) ?? 0) + 1));

    const claims: Prisma.PLEventCalendarNoticeCreateManyInput[] = [];
    const overCap = new Set<string>();
    stored.forEach(({ uid }, position) => {
      for (const memberUid of recipients[position]) {
        const count = used.get(memberUid) ?? 0;
        if (count >= CALENDAR_NOTICES_PER_DAY) {
          overCap.add(memberUid);
          continue;
        }
        used.set(memberUid, count + 1);
        claims.push({ memberUid, dedupeKey: `change:${uid}`, changeUid: uid, position, createdAt: now });
      }
    });
    for (const memberUid of overCap) {
      claims.push({ memberUid, dedupeKey: `summary:${today}`, position: stored.length, createdAt: now });
    }
    for (const data of chunk(claims, WRITE_CHUNK)) {
      // ON CONFLICT DO NOTHING: the day's summary is there already for a member who is over the cap again.
      await tx.pLEventCalendarNotice.createMany({ data, skipDuplicates: true });
    }
  }

  /**
   * Sends the claims not sent yet: this scan's, and those a stopped pod left, unless they are not true any more.
   * `sentAt` is set first and only once, so two pods never send one twice; a notice that fails after that is lost, which
   * is better than a double.
   */
  private async deliver(now: Date): Promise<number> {
    const waiting = await this.prisma.pLEventCalendarNotice.findMany({
      where: {
        sentAt: null,
        skippedAt: null,
        createdAt: { gte: new Date(now.getTime() - CALENDAR_SCAN_MAX_GAP_MS) },
      },
      orderBy: [{ createdAt: 'asc' }, { position: 'asc' }],
      select: { uid: true, memberUid: true, changeUid: true, createdAt: true },
    });
    if (!waiting.length) return 0;
    const changeUids = [...new Set(waiting.flatMap((row) => (row.changeUid ? [row.changeUid] : [])))];
    const changes = await this.prisma.pLEventCalendarChange.findMany({ where: { uid: { in: changeUids } } });
    const changeByUid = new Map(changes.map((row) => [row.uid, row as unknown as CalendarNoticeChange]));

    // This scan's own claims carry its time and were checked in it.
    const left = waiting.filter((row) => row.createdAt.getTime() !== now.getTime());
    const outdated = await this.outdated(left, changeByUid, now);
    if (outdated.size) {
      await this.prisma.pLEventCalendarNotice.updateMany({
        where: { uid: { in: [...outdated] }, sentAt: null },
        data: { skippedAt: now },
      });
    }

    let sent = 0;
    for (const { uid, memberUid, changeUid } of waiting) {
      if (outdated.has(uid)) continue;
      const change = changeUid ? changeByUid.get(changeUid) : null;
      if (change === undefined) continue;
      const taken = await this.prisma.pLEventCalendarNotice.updateMany({
        where: { uid, sentAt: null, skippedAt: null },
        data: { sentAt: now },
      });
      if (!taken.count) continue;
      try {
        await this.pushNotifications.create(
          change ? calendarChangeNotice(memberUid, change) : calendarSummaryNotice(memberUid)
        );
        sent += 1;
      } catch (error) {
        this.logger.error(`Calendar notice ${uid} was not sent: ${error instanceof Error ? error.message : error}`);
      }
    }
    return sent;
  }

  /**
   * The claims left by a stopped pod that must not be sent now: the member would not be told any more (unfollowed,
   * turned their calendar off, hidden, deleted, Rejected, a host now), the event is not visible any more, or a cancelled
   * one is back.
   */
  private async outdated(
    left: { uid: string; memberUid: string; changeUid: string | null }[],
    changeByUid: Map<string, CalendarNoticeChange>,
    now: Date
  ): Promise<Set<string>> {
    if (!left.length) return new Set();
    const changes = [...new Set(left.map((row) => row.changeUid))].flatMap((uid) => {
      const change = uid && changeByUid.get(uid);
      return change ? [change] : [];
    });
    const events = await this.prisma.pLEvent.findMany({
      where: { ...VISIBLE_PL_EVENT_WHERE, uid: { in: changes.map((change) => change.eventUid) } },
      select: CALENDAR_SCAN_EVENT_SELECT,
    });
    const visible = new Map(events.map((event) => [event.uid, snapshotOf(event as CalendarScanEvent)]));
    const current = changes.filter(
      (change) => visible.has(change.eventUid) === (change.kind !== PLEventCalendarChangeKind.CANCELLED)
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
    return new Set(left.filter((row) => !holds(row)).map((row) => row.uid));
  }

  /** Once a day. Notices go with their change; the summaries have none. */
  private async prune(tx: Tx, now: Date): Promise<void> {
    const before = new Date(now.getTime() - KEEP_MS);
    await tx.pLEventCalendarSnapshot.deleteMany({ where: { endsAt: { lt: before } } });
    await tx.pLEventCalendarNotice.deleteMany({ where: { createdAt: { lt: before } } });
    await tx.pLEventCalendarChange.deleteMany({ where: { detectedAt: { lt: before } } });
  }
}
