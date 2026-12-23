import { Injectable, Logger } from '@nestjs/common';
import { PLEventCalendarChangeKind, PLEventStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { chunk } from 'lodash';
import type { CalendarEmailFrequency } from 'libs/contracts/src/schema/calendar-update-emails';
import {
  CalendarEmailStopScope,
  hasActivationEmailTokenSecret,
  issueCalendarEmailStopToken,
} from '../activation-emails/activation-email-token.util';
import { webUiBase } from '../job-openings/job-openings-url';
import { PrismaService } from '../shared/prisma.service';
import {
  calendarEmailFrequencies,
  calendarKeyName,
  DEFAULT_CALENDAR_EMAIL_FREQUENCY,
} from './calendar-update-email-preference.service';
import {
  CALENDAR_SCAN_EVENT_SELECT,
  CalendarEventState,
  CalendarScanEvent,
  CalendarSnapshot,
  changedFields,
  copyKey,
  endOf,
  snapshotOf,
} from './pl-event-calendar-changes';
import {
  CALENDAR_EMAIL_UTM,
  CalendarEmailCalendar,
  CalendarEmailContent,
  CalendarEmailEvent,
  CalendarEmailUpdate,
  combinedEmail,
  emailSafeBanner,
  newEventEmail,
  updatedEventEmail,
  weeklyEmail,
} from './pl-event-calendar-email';
import { CalendarEmailSendStatus, PLEventCalendarEmailSender } from './pl-event-calendar-email-sender';
import {
  hourKey,
  localDayStart,
  memberEmailZone,
  MemberPlace,
  nextWeeklySend,
  weeklyWindow,
} from './pl-event-calendar-email-timing';
import {
  CALENDAR_EMAIL_ITEM_MAX_AGE_MS,
  CALENDAR_INSTANT_EMAILS_PER_DAY,
  calendarEmailMode,
  calendarEmailSubscribedFrom,
} from './pl-event-calendar-notifications.constants';
import { CalendarKey, calendarChangeMatches, calendarKeyId } from './pl-event-calendar-recipients';
import { CALENDARS_LINK } from './pl-event-calendar-notice';
import { shownCopyKeys } from './pl-event-calendar-scan.service';
import { VISIBLE_PL_EVENT_WHERE } from './pl-event-visibility';

type Db = Prisma.TransactionClient;
type Lane = 'instant' | 'weekly';

const LOCK_KEY = 'pl-event-calendar-email';
const WRITE_CHUNK = 1000;

/** What one member hears about one event: what they last knew next to the event now. */
export type CalendarEmailEntry = {
  eventUid: string;
  kind: PLEventCalendarChangeKind;
  fields: ReturnType<typeof changedFields>;
  before: CalendarEventState | null;
  after: CalendarEventState | null;
};

export type CalendarEmailRunResult = {
  /** off: switched off. locked: another pod is running it. dry-run: logged only. ran: claimed and sent. */
  outcome: 'off' | 'locked' | 'dry-run' | 'ran';
  /** One line per email (sent, or in a dry run to be sent): `<kind> <memberUid> <events>`, in the order sent. */
  emails: string[];
  /** Right-away items held past the day's cap, for the next combined email. */
  held: number;
  sent: number;
  /** `IS_EMAIL_ENABLED` off: a local preview file each. */
  previews: number;
  /** SES refused it before taking it; the items go with the next email. */
  failed: number;
  /** SES may have it: kept as CLAIMED, never sent again. */
  unconfirmed: number;
};

type Item = {
  uid: string;
  memberUid: string;
  eventUid: string;
  changeUid: string;
  createdAt: Date;
  change: { kind: PLEventCalendarChangeKind; before: unknown; changedAt: Date; detectedAt: Date };
};

type Member = { uid: string; email: string; name: string | null; zone: string };

/** One member and event, with what to tell and the calendars that bring it now. Null entry: nothing to tell. */
type Group = {
  memberUid: string;
  eventUid: string;
  items: Item[];
  entry: CalendarEmailEntry | null;
  keys: CalendarKey[];
};

/** The facts of an event that an email shows beyond the change: host and banner. */
type EventExtras = { hostedBy: string | null; banner: string | null };

type Planned = {
  kind: 'instant' | 'combined' | 'weekly';
  member: Member;
  sendKey: string;
  lane: Lane;
  itemUids: string[];
  content: (links: { stopAll: string; stopCalendar: (key: CalendarKey) => string }) => CalendarEmailContent;
  /** The calendar its "Unsubscribe from X" stops (right-away emails). */
  stopKey: CalendarKey | null;
  events: number;
};

type Plan = { emails: Planned[]; close: { lane: Lane; uids: string[] }[]; hold: string[] };

const EMPTY_RESULT = (): CalendarEmailRunResult => ({
  outcome: 'off',
  emails: [],
  held: 0,
  sent: 0,
  previews: 0,
  failed: 0,
  unconfirmed: 0,
});

/**
 * The calendar emails (LAB-3751, Figma 13642:1002). The scan writes an item per member and change
 * (`PLEventCalendarEmailItem`) with the in-app notices' recipient rule; each item has two lanes.
 *
 * Right away (`runInstant`, every minute): S1 for a new event, S2 for a new date, time or place or a removal, one
 * email per event. It goes when a calendar that brings it is "As it happens", or when one is weekly and the event (S2:
 * its old or new start) is before the member's next weekly send (`nextWeeklySend`, Monday 08:00 their time). After
 * `CALENDAR_INSTANT_EMAILS_PER_DAY` such emails in the member's day the rest are held, and the next hourly run sends
 * them as ONE combined email in the weekly layout (`combined:<hour>`); a held item is never dropped silently.
 *
 * Weekly (`runHourly`): from Monday 08:00 to the end of that Monday in the member's zone, one S3 per ISO week
 * (`weekly:<week>`) with everything since the last one from weekly calendars, right-away ones included once more.
 *
 * Every email compares what the member last knew in that lane (the `before` of its first open item) with the event
 * now: added and removed again, or changed back, is nothing, an event that is over is dropped, an event in review or a
 * draft again waits. Who gets it is asked again with the same rule (`calendarChangeMatches`), with the frequencies and
 * names of now. An event in two calendars is one email; the highest frequency of its calendars wins.
 *
 * At most once: in one transaction under an advisory lock each email is claimed (`PLEventCalendarEmailSender.claim`,
 * unique member + send key) and its items are closed on it; SES is called after the commit. A row left CLAIMED (a
 * crash, or SES may have it) counts as sent: its items are never sent again. Only an error SES surely did not take is
 * retried; after the last try the row is FAILED, its key freed and its items open again.
 *
 * A dry run reads only: no lock, no claim, no closed or held item, no `emailSendingStartedAt`.
 */
@Injectable()
export class PLEventCalendarEmailService {
  private readonly logger = new Logger(PLEventCalendarEmailService.name);

  constructor(private readonly prisma: PrismaService, private readonly sender: PLEventCalendarEmailSender) {}

  /** S1 and S2, right away; the ones past the day's cap are held for the combined email. */
  runInstant(now: Date = new Date()): Promise<CalendarEmailRunResult> {
    return this.run(now, (db, startedAt) => this.planInstant(db, now, startedAt));
  }

  /** The combined email of held items, and S3 for the members whose Monday-morning window is open. */
  runHourly(now: Date = new Date()): Promise<CalendarEmailRunResult> {
    return this.run(now, async (db, startedAt) => {
      const combined = await this.planCombined(db, now, startedAt);
      const weekly = await this.planWeekly(db, now, startedAt);
      return {
        emails: [...combined.emails, ...weekly.emails],
        close: [...combined.close, ...weekly.close],
        hold: [],
      };
    });
  }

  private async run(
    now: Date,
    plan: (db: Db, startedAt: Date | null) => Promise<Plan>
  ): Promise<CalendarEmailRunResult> {
    const result = EMPTY_RESULT();
    const mode = calendarEmailMode();
    if (mode === 'off') return result;
    if (!hasActivationEmailTokenSecret()) {
      throw new Error('ACTIVATION_EMAIL_TOKEN_SECRET is not set; calendar emails aborted');
    }

    if (mode === 'dry-run') {
      const state = await this.prisma.pLEventCalendarEmailState.findUnique({ where: { id: 1 } });
      const planned = await plan(this.prisma, state?.emailSendingStartedAt ?? null);
      const fresh = await this.unclaimed(this.prisma, planned.emails);
      result.outcome = 'dry-run';
      result.emails = fresh.map(describe);
      result.held = planned.hold.length;
      this.logger.log(
        `DRY RUN calendar emails: ${fresh.length} would be sent, ${planned.hold.length} items would be held` +
          (fresh.length ? `: ${result.emails.join(', ')}` : '')
      );
      return result;
    }

    this.sender.assertReady();
    const claimed = await this.prisma.$transaction(
      async (tx) => {
        const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(hashtext(${LOCK_KEY})) AS "locked"`;
        if (!lock?.locked) return null;
        const startedAt = await this.start(tx, now);
        return this.claim(tx, now, await plan(tx, startedAt), result);
      },
      { maxWait: 10_000, timeout: 60_000 }
    );
    if (!claimed) return { ...result, outcome: 'locked' };
    result.outcome = 'ran';
    for (const email of claimed) {
      const status = await this.deliver(email, now);
      if (status === 'SENT') result.sent += 1;
      else if (status === 'PREVIEW') result.previews += 1;
      else if (status === 'FAILED') result.failed += 1;
      else result.unconfirmed += 1;
    }
    if (claimed.length || result.held) {
      this.logger.log(
        `Calendar emails: ${claimed.length} claimed (${result.emails.join(', ')}), ${result.held} items held, ` +
          `${result.sent} sent, ${result.previews} previews, ${result.failed} failed, ${result.unconfirmed} unconfirmed`
      );
    }
    return result;
  }

  /** Sets `emailSendingStartedAt` on the first real run and returns it. */
  private async start(tx: Db, now: Date): Promise<Date> {
    const state = await tx.pLEventCalendarEmailState.findUnique({ where: { id: 1 } });
    const startedAt = state?.emailSendingStartedAt ?? now;
    await tx.pLEventCalendarEmailState.upsert({
      where: { id: 1 },
      create: { id: 1, emailSendingStartedAt: startedAt, lastRunAt: now },
      update: { emailSendingStartedAt: startedAt, lastRunAt: now },
    });
    if (!state?.emailSendingStartedAt) {
      // The first real run: what the scan wrote before it (a dry run, or the rule let earlier subscribers in) is a
      // backlog, in both lanes.
      await tx.pLEventCalendarEmailItem.updateMany({
        where: { instantClosedAt: null, createdAt: { lt: now } },
        data: { instantClosedAt: now },
      });
      await tx.pLEventCalendarEmailItem.updateMany({
        where: { weeklyClosedAt: null, createdAt: { lt: now } },
        data: { weeklyClosedAt: now },
      });
    }
    // Too old for "right away": nobody gets a backlog after an outage or while the email was off.
    await tx.pLEventCalendarEmailItem.updateMany({
      where: {
        instantClosedAt: null,
        instantHeldAt: null,
        createdAt: { lt: new Date(now.getTime() - CALENDAR_EMAIL_ITEM_MAX_AGE_MS) },
      },
      data: { instantClosedAt: now },
    });
    return startedAt;
  }

  /** Claims each planned email and closes its items on it; holds and closes the rest. */
  private async claim(
    tx: Db,
    now: Date,
    plan: Plan,
    result: CalendarEmailRunResult
  ): Promise<(Planned & { rowUid: string })[]> {
    const claimed: (Planned & { rowUid: string })[] = [];
    for (const email of plan.emails) {
      const rowUid = await this.sender.claim(tx, {
        uid: randomUUID(),
        memberUid: email.member.uid,
        sendKey: email.sendKey,
        events: email.events,
        now,
      });
      // Claimed before (another run, or this week's email went): the items stay open for the next one.
      if (!rowUid) continue;
      claimed.push({ ...email, rowUid });
      result.emails.push(describe(email));
      const data =
        email.lane === 'instant'
          ? { instantEmailUid: rowUid, instantClosedAt: now }
          : { weeklyEmailUid: rowUid, weeklyClosedAt: now };
      for (const uids of chunk(email.itemUids, WRITE_CHUNK)) {
        await tx.pLEventCalendarEmailItem.updateMany({ where: { uid: { in: uids } }, data });
      }
    }
    for (const { lane, uids } of plan.close) {
      for (const part of chunk(uids, WRITE_CHUNK)) {
        await tx.pLEventCalendarEmailItem.updateMany({
          where: { uid: { in: part }, ...(lane === 'instant' ? { instantClosedAt: null } : { weeklyClosedAt: null }) },
          data: lane === 'instant' ? { instantClosedAt: now } : { weeklyClosedAt: now },
        });
      }
    }
    for (const uids of chunk(plan.hold, WRITE_CHUNK)) {
      await tx.pLEventCalendarEmailItem.updateMany({
        where: { uid: { in: uids }, instantClosedAt: null, instantHeldAt: null },
        data: { instantHeldAt: now },
      });
    }
    result.held = plan.hold.length;
    return claimed;
  }

  /** The planned emails whose key nobody claimed yet: what a dry run reports. */
  private async unclaimed(db: Db, emails: Planned[]): Promise<Planned[]> {
    if (!emails.length) return [];
    const rows = await db.pLEventCalendarEmail.findMany({
      where: { OR: emails.map((email) => ({ memberUid: email.member.uid, sendKey: email.sendKey })) },
      select: { memberUid: true, sendKey: true },
    });
    const taken = new Set(rows.map((row) => `${row.memberUid} ${row.sendKey}`));
    return emails.filter((email) => !taken.has(`${email.member.uid} ${email.sendKey}`));
  }

  // -------------------------------------------------------------------------------------------------------------
  // Right away

  private async planInstant(db: Db, now: Date, startedAt: Date | null): Promise<Plan> {
    const groups = await this.groups(db, now, startedAt, {
      instantClosedAt: null,
      instantHeldAt: null,
      createdAt: { gte: new Date(now.getTime() - CALENDAR_EMAIL_ITEM_MAX_AGE_MS) },
    });
    if (!groups.length) return { emails: [], close: [], hold: [] };
    const { members, frequencies, extras, names } = await this.context(db, groups, now);

    const plan: Plan = { emails: [], close: [{ lane: 'instant', uids: [] }], hold: [] };
    const due = new Map<string, { group: Group; asItHappens: boolean }[]>();
    for (const group of groups) {
      const member = members.get(group.memberUid);
      const rule = member && group.entry ? instantRule(group, member, frequencies, now) : null;
      if (!member || !group.entry || !rule) {
        plan.close[0].uids.push(...group.items.map((item) => item.uid));
        continue;
      }
      const list = due.get(member.uid) ?? [];
      list.push({ group, asItHappens: rule === 'as-it-happens' });
      due.set(member.uid, list);
    }
    if (!due.size) return plan;

    const sentToday = await this.instantCountToday(
      db,
      [...due.keys()].map((uid) => members.get(uid)!),
      now
    );
    for (const [memberUid, list] of due) {
      const member = members.get(memberUid)!;
      const room = Math.max(0, CALENDAR_INSTANT_EMAILS_PER_DAY - (sentToday.get(memberUid) ?? 0));
      list.sort((a, b) => soonest(a.group.entry!, b.group.entry!));
      list.forEach(({ group, asItHappens }, index) => {
        if (index >= room) {
          plan.hold.push(...group.items.map((item) => item.uid));
          return;
        }
        const event = toEmailEvent(group, extras, names, frequencies.get(memberUid));
        const entry = group.entry!;
        plan.emails.push({
          kind: 'instant',
          member,
          lane: 'instant',
          sendKey: `instant:${group.eventUid}:${group.items[0].changeUid}`,
          itemUids: group.items.map((item) => item.uid),
          events: 1,
          stopKey: event.stopKey,
          content: (links) => {
            const emailLinks = {
              stopAll: links.stopAll,
              stopCalendar: event.stopKey ? links.stopCalendar(event.stopKey) : links.stopAll,
            };
            return entry.kind === PLEventCalendarChangeKind.NEW
              ? newEventEmail({ event: event.email, asItHappens, now, links: emailLinks })
              : updatedEventEmail({ event: toUpdate(event.email, entry), asItHappens, now, links: emailLinks });
          },
        });
      });
    }
    return plan;
  }

  /** Right-away emails already claimed in each member's own day (FAILED ones do not count). */
  private async instantCountToday(db: Db, members: Member[], now: Date): Promise<Map<string, number>> {
    const earliest = new Date(Math.min(...members.map((member) => localDayStart(member.zone, now).getTime())));
    const rows = await db.pLEventCalendarEmail.findMany({
      where: {
        memberUid: { in: members.map((member) => member.uid) },
        sendKey: { startsWith: 'instant:' },
        status: { not: 'FAILED' },
        createdAt: { gte: earliest },
      },
      select: { memberUid: true, createdAt: true },
    });
    const zones = new Map(members.map((member) => [member.uid, member.zone]));
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (row.createdAt < localDayStart(zones.get(row.memberUid)!, now)) continue;
      counts.set(row.memberUid, (counts.get(row.memberUid) ?? 0) + 1);
    }
    return counts;
  }

  /** Held items: one combined email per member at the hourly run, in the weekly layout. */
  private async planCombined(db: Db, now: Date, startedAt: Date | null): Promise<Plan> {
    const groups = await this.groups(db, now, startedAt, {
      instantClosedAt: null,
      instantHeldAt: { not: null },
    });
    const plan: Plan = { emails: [], close: [{ lane: 'instant', uids: [] }], hold: [] };
    if (!groups.length) return plan;
    const { members, frequencies, extras, names } = await this.context(db, groups, now);
    const byMember = new Map<string, Group[]>();
    for (const group of groups) {
      const member = members.get(group.memberUid);
      const freqs = frequencies.get(group.memberUid);
      const anyOn = group.keys.some((key) => frequencyOf(freqs, key) !== 'OFF');
      // Nothing left to tell (changed back, over, unsubscribed): closed, and counted in the log.
      if (!member || !group.entry || !anyOn) {
        plan.close[0].uids.push(...group.items.map((item) => item.uid));
        continue;
      }
      byMember.set(group.memberUid, [...(byMember.get(group.memberUid) ?? []), group]);
    }
    if (plan.close[0].uids.length) {
      this.logger.log(`Calendar emails: ${plan.close[0].uids.length} held items had nothing left to tell`);
    }
    for (const [memberUid, list] of byMember) {
      const member = members.get(memberUid)!;
      const events = list.map((group) => ({
        group,
        event: toEmailEvent(group, extras, names, frequencies.get(memberUid)),
      }));
      plan.emails.push({
        kind: 'combined',
        member,
        lane: 'instant',
        sendKey: `combined:${hourKey(now)}`,
        itemUids: list.flatMap((group) => group.items.map((item) => item.uid)),
        events: list.length,
        stopKey: null,
        content: (links) =>
          combinedEmail({
            ...splitEvents(events),
            calendars: uniqueCalendars(events.flatMap(({ event }) => event.email.calendars)),
            calendarsUrl: calendarsUrl(),
            changeFrequencyUrl: changeFrequencyUrl(),
            links: { stopAll: links.stopAll },
          }),
      });
    }
    return plan;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Weekly

  private async planWeekly(db: Db, now: Date, startedAt: Date | null): Promise<Plan> {
    const plan: Plan = { emails: [], close: [{ lane: 'weekly', uids: [] }], hold: [] };
    const waiting = await db.pLEventCalendarEmailItem.findMany({
      where: { weeklyClosedAt: null },
      distinct: ['memberUid'],
      select: { memberUid: true },
    });
    if (!waiting.length) return plan;
    // Only the members whose Monday-morning window is open now; the others keep their items for their Monday.
    const zones = await this.memberZones(
      db,
      waiting.map((row) => row.memberUid),
      now
    );
    const open = [...zones].filter(([, zone]) => weeklyWindow(zone, now).open).map(([uid]) => uid);
    if (!open.length) return plan;

    const groups = await this.groups(db, now, startedAt, { weeklyClosedAt: null, memberUid: { in: open } });
    const { members, frequencies, extras, names } = await this.context(db, groups, now);
    const byMember = new Map<string, Group[]>();
    for (const group of groups) {
      const freqs = frequencies.get(group.memberUid);
      const weeklyKeys = group.keys.filter((key) => frequencyOf(freqs, key) === 'WEEKLY');
      if (!members.has(group.memberUid) || !group.entry || !weeklyKeys.length) {
        plan.close[0].uids.push(...group.items.map((item) => item.uid));
        continue;
      }
      byMember.set(group.memberUid, [...(byMember.get(group.memberUid) ?? []), { ...group, keys: weeklyKeys }]);
    }
    for (const [memberUid, list] of byMember) {
      const member = members.get(memberUid)!;
      const events = list.map((group) => ({
        group,
        event: toEmailEvent(group, extras, names, frequencies.get(memberUid)),
      }));
      plan.emails.push({
        kind: 'weekly',
        member,
        lane: 'weekly',
        sendKey: weeklyWindow(member.zone, now).key,
        itemUids: list.flatMap((group) => group.items.map((item) => item.uid)),
        events: list.length,
        stopKey: null,
        content: (links) =>
          weeklyEmail({
            ...splitEvents(events),
            calendars: uniqueCalendars(events.flatMap(({ event }) => event.email.calendars)),
            calendarsUrl: calendarsUrl(),
            changeFrequencyUrl: changeFrequencyUrl(),
            links: { stopAll: links.stopAll },
          }),
      });
    }
    return plan;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Shared

  /**
   * The open items of one lane grouped per member and event, each with what to tell now and the calendars that bring
   * it now. Items of an event in review or a draft again are left out: they wait, it is not new when approved again.
   */
  private async groups(
    db: Db,
    now: Date,
    startedAt: Date | null,
    where: Prisma.PLEventCalendarEmailItemWhereInput
  ): Promise<Group[]> {
    const items: Item[] = await db.pLEventCalendarEmailItem.findMany({
      where,
      select: {
        uid: true,
        memberUid: true,
        eventUid: true,
        changeUid: true,
        createdAt: true,
        change: { select: { kind: true, before: true, changedAt: true, detectedAt: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { uid: 'asc' }],
    });
    if (!items.length) return [];

    const eventUids = [...new Set(items.map((item) => item.eventUid))];
    const [shown, inReview] = await Promise.all([
      db.pLEvent.findMany({
        where: { ...VISIBLE_PL_EVENT_WHERE, uid: { in: eventUids } },
        select: CALENDAR_SCAN_EVENT_SELECT,
      }),
      // pl-event-visibility: only which events are in review or a draft again, to keep their items waiting.
      db.pLEvent.findMany({
        where: {
          uid: { in: eventUids },
          isDeleted: false,
          status: { in: [PLEventStatus.PENDING, PLEventStatus.DRAFT] },
        },
        select: { uid: true },
      }),
    ]);
    const current = new Map(shown.map((event) => [event.uid, snapshotOf(event as CalendarScanEvent)]));
    const waiting = new Set(inReview.map((event) => event.uid));

    const byKey = new Map<string, Group>();
    for (const item of [...items].sort(firstKnown)) {
      if (waiting.has(item.eventUid) && !current.has(item.eventUid)) continue;
      const key = `${item.memberUid} ${item.eventUid}`;
      const group = byKey.get(key) ?? {
        memberUid: item.memberUid,
        eventUid: item.eventUid,
        items: [],
        entry: null,
        keys: [],
      };
      group.items.push(item);
      byKey.set(key, group);
    }
    const groups = [...byKey.values()].map((group) => ({
      ...group,
      entry: finalEntry(
        group.eventUid,
        (group.items[0].change.before ?? null) as CalendarEventState | null,
        current.get(group.eventUid) ?? null,
        now
      ),
    }));

    // A removal is nothing when a copy of the event is on the page.
    const copies = await shownCopyKeys(
      db,
      groups.flatMap(({ entry }) =>
        entry?.kind === PLEventCalendarChangeKind.REMOVED && entry.before ? [entry.before] : []
      ),
      now
    );
    for (const group of groups) {
      if (
        group.entry?.kind === PLEventCalendarChangeKind.REMOVED &&
        group.entry.before &&
        copies.has(copyKey(group.entry.before))
      ) {
        group.entry = null;
      }
    }

    // Who still hears of it, by the same rule as when the item was written, and through which calendars now.
    const told = groups.filter((group) => group.entry);
    const matches = await calendarChangeMatches(
      db,
      // As of the member's latest change: a subscription made after it, before the send, does not bring it.
      told.map(({ entry, eventUid, items }) => ({
        before: entry!.before,
        after: entry!.after,
        changedAt: new Date(Math.max(...items.map((item) => item.change.changedAt.getTime()))),
        ownMemberUids: current.get(eventUid)?.ownMemberUids ?? [],
      })),
      { subscribedFrom: calendarEmailSubscribedFrom(startedAt, now) }
    );
    told.forEach((group, index) => {
      group.keys = matches[index].get(group.memberUid) ?? [];
      if (!group.keys.length) group.entry = null;
    });
    return groups;
  }

  /** Members to mail (with zone), their frequencies, event extras and calendar names, for a set of groups. */
  private async context(db: Db, groups: Group[], now: Date) {
    const memberUids = [...new Set(groups.filter((group) => group.entry).map((group) => group.memberUid))];
    const [members, frequencies, extras, names] = await Promise.all([
      this.mailable(db, memberUids, now),
      calendarEmailFrequencies(db, memberUids),
      this.extras(db, [...new Set(groups.filter((group) => group.entry).map((group) => group.eventUid))]),
      this.calendarNames(
        db,
        groups.flatMap((group) => group.keys)
      ),
    ]);
    return { members, frequencies, extras, names };
  }

  /** Members to mail: an email, not deleted, not a service account, the calendar emails on; with their zone. */
  private async mailable(db: Db, uids: string[], now: Date): Promise<Map<string, Member>> {
    if (!uids.length) return new Map();
    const rows = await db.member.findMany({
      where: { uid: { in: uids } },
      select: {
        uid: true,
        name: true,
        email: true,
        hasInactiveEmail: true,
        isServiceAccount: true,
        deletedAt: true,
        location: { select: { country: true, latitude: true, longitude: true } },
        notificationSetting: { select: { calendarUpdateEmailsEnabled: true } },
      },
    });
    return new Map(
      rows
        .filter(
          (row) =>
            !!row.email &&
            !row.hasInactiveEmail &&
            !row.deletedAt &&
            !row.isServiceAccount &&
            row.notificationSetting?.calendarUpdateEmailsEnabled !== false
        )
        .map((row) => [
          row.uid,
          {
            uid: row.uid,
            email: row.email as string,
            name: row.name,
            zone: memberEmailZone(row.location as MemberPlace, now),
          },
        ])
    );
  }

  private async memberZones(db: Db, uids: string[], now: Date): Promise<Map<string, string>> {
    const rows = await db.member.findMany({
      where: { uid: { in: uids } },
      select: { uid: true, location: { select: { country: true, latitude: true, longitude: true } } },
    });
    return new Map(rows.map((row) => [row.uid, memberEmailZone(row.location as MemberPlace, now)]));
  }

  /** Host name and banner of each event, for a removed one too. */
  private async extras(db: Db, eventUids: string[]): Promise<Map<string, EventExtras>> {
    if (!eventUids.length) return new Map();
    // pl-event-visibility: also a removed event, whose host the member already saw; nothing else of it is read.
    const rows = await db.pLEvent.findMany({
      where: { uid: { in: eventUids } },
      select: { uid: true, hostName: true, banner: { select: { url: true } } },
    });
    return new Map(
      rows.map((row) => [row.uid, { hostedBy: row.hostName || null, banner: emailSafeBanner(row.banner?.url) }])
    );
  }

  /** The names of the calendars among `keys` (own and shared ones; focus areas and cities need no read). */
  private async calendarNames(db: Db, keys: CalendarKey[]): Promise<Map<string, string>> {
    const uids = [...new Set(keys.filter((key) => key.kind === 'EVENT_CALENDAR').map((key) => key.value))];
    if (!uids.length) return new Map();
    const rows = await db.pLEventCalendar.findMany({ where: { uid: { in: uids } }, select: { uid: true, name: true } });
    return new Map(rows.map((row) => [row.uid, row.name]));
  }

  /** Renders one claimed email with its own links and hands it to the sender. */
  private async deliver(planned: Planned & { rowUid: string }, now: Date): Promise<CalendarEmailSendStatus> {
    const token = (scope: CalendarEmailStopScope) =>
      issueCalendarEmailStopToken(planned.member.uid, planned.member.email, scope, now.getTime());
    const all = token('all');
    const content = planned.content({
      stopAll: stopUrl(all),
      stopCalendar: (key) => stopUrl(token({ kind: key.kind, value: key.value })),
    });
    const lane = planned.lane;
    return this.sender.send(
      planned.rowUid,
      { memberUid: planned.member.uid, to: planned.member.email, token: all, ...content },
      (tx, rowUid) =>
        tx.pLEventCalendarEmailItem
          .updateMany({
            where: lane === 'instant' ? { instantEmailUid: rowUid } : { weeklyEmailUid: rowUid },
            data:
              lane === 'instant'
                ? { instantEmailUid: null, instantClosedAt: null }
                : { weeklyEmailUid: null, weeklyClosedAt: null },
          })
          .then(() => undefined)
    );
  }
}

// -----------------------------------------------------------------------------------------------------------------
// Rules

const FREQUENCY_RANK: Record<CalendarEmailFrequency, number> = { OFF: 0, WEEKLY: 1, INSTANT: 2 };

const frequencyOf = (
  freqs: Map<string, CalendarEmailFrequency> | undefined,
  key: CalendarKey
): CalendarEmailFrequency => freqs?.get(calendarKeyId(key)) ?? DEFAULT_CALENDAR_EMAIL_FREQUENCY;

/**
 * Whether a group goes right away, and how: `as-it-happens` when one of its calendars is set to it (no "didn't wait"
 * line); `soon` when one is weekly and the event comes before the member's next weekly send; else null (it waits for
 * the weekly email, or no calendar wants it).
 */
export function instantRule(
  group: Pick<Group, 'entry' | 'keys' | 'memberUid'>,
  member: Pick<Member, 'zone'>,
  frequencies: Map<string, Map<string, CalendarEmailFrequency>>,
  now: Date
): 'as-it-happens' | 'soon' | null {
  const freqs = frequencies.get(group.memberUid);
  const best = Math.max(0, ...group.keys.map((key) => FREQUENCY_RANK[frequencyOf(freqs, key)]));
  if (best === FREQUENCY_RANK.INSTANT) return 'as-it-happens';
  if (
    best === FREQUENCY_RANK.WEEKLY &&
    group.entry &&
    beforeNextWeekly(group.entry, nextWeeklySend(member.zone, now))
  ) {
    return 'soon';
  }
  return null;
}

/** A new event that starts before the border; a change or removal whose old or new start is before it. */
export function beforeNextWeekly(entry: CalendarEmailEntry, border: Date): boolean {
  return [entry.before, entry.after].some((state) => !!state && new Date(state.startDate) < border);
}

/**
 * What the member hears about one event: what they last knew (`before`, null when it was new to them) next to the
 * event now (null when it is off the page). Null: nothing to tell.
 */
export function finalEntry(
  eventUid: string,
  before: CalendarEventState | null,
  now: CalendarSnapshot | null,
  at: Date
): CalendarEmailEntry | null {
  if (now) {
    if (now.endsAt < at) return null;
    if (!before) return { eventUid, kind: PLEventCalendarChangeKind.NEW, fields: [], before: null, after: now.state };
    const fields = changedFields(before, now.state);
    return fields.length
      ? { eventUid, kind: PLEventCalendarChangeKind.UPDATED, fields, before, after: now.state }
      : null;
  }
  if (!before || endOf(before) < at) return null;
  return { eventUid, kind: PLEventCalendarChangeKind.REMOVED, fields: [], before, after: null };
}

/** The first change a member heard of first: by when the scan found it. */
function firstKnown(a: Item, b: Item): number {
  return (
    a.change.detectedAt.getTime() - b.change.detectedAt.getTime() ||
    a.createdAt.getTime() - b.createdAt.getTime() ||
    (a.uid < b.uid ? -1 : 1)
  );
}

function soonest(a: CalendarEmailEntry, b: CalendarEmailEntry): number {
  const [x, y] = [(a.after ?? a.before)!, (b.after ?? b.before)!];
  return x.startDate.localeCompare(y.startDate) || x.name.localeCompare(y.name) || (a.eventUid < b.eventUid ? -1 : 1);
}

/** The group as the templates take it: names only for calendars the member may see named, nameable ones first. */
function toEmailEvent(
  group: Group,
  extras: Map<string, EventExtras>,
  names: Map<string, string>,
  freqs: Map<string, CalendarEmailFrequency> | undefined
): { email: CalendarEmailEvent; stopKey: CalendarKey | null } {
  const entry = group.entry!;
  const state = (entry.after ?? entry.before)!;
  const ranked = [...group.keys].sort(
    (a, b) =>
      FREQUENCY_RANK[frequencyOf(freqs, b)] - FREQUENCY_RANK[frequencyOf(freqs, a)] ||
      (a.own === b.own ? 0 : a.own ? -1 : 1)
  );
  const calendars: CalendarEmailCalendar[] = ranked.map((key) => ({ name: calendarKeyName(key, names), own: key.own }));
  const extra = extras.get(group.eventUid) ?? { hostedBy: null, banner: null };
  return {
    email: { uid: group.eventUid, state, hostedBy: extra.hostedBy, banner: extra.banner, calendars },
    // "Unsubscribe from X" stops the calendar the email names (the first nameable one), else the first one.
    stopKey: ranked.find((key) => calendarKeyName(key, names)) ?? ranked[0] ?? null,
  };
}

/** An UPDATED or REMOVED entry as S2 and S3 tell it: the change they name first is the date, then time, then place. */
function toUpdate(event: CalendarEmailEvent, entry: CalendarEmailEntry): CalendarEmailUpdate {
  const change: CalendarEmailUpdate['change'] =
    entry.kind === PLEventCalendarChangeKind.REMOVED
      ? 'REMOVED'
      : entry.fields.includes('date')
      ? 'DATE'
      : entry.fields.includes('time')
      ? 'TIME'
      : 'PLACE';
  return { ...event, state: entry.after ?? entry.before!, change, before: entry.before! };
}

function splitEvents(events: { group: Group; event: { email: CalendarEmailEvent } }[]) {
  return {
    added: events
      .filter(({ group }) => group.entry!.kind === PLEventCalendarChangeKind.NEW)
      .map(({ event }) => event.email),
    updated: events
      .filter(({ group }) => group.entry!.kind !== PLEventCalendarChangeKind.NEW)
      .map(({ group, event }) => toUpdate(event.email, group.entry!)),
  };
}

function uniqueCalendars(calendars: CalendarEmailCalendar[]): CalendarEmailCalendar[] {
  const seen = new Set<string>();
  return calendars.filter((calendar) => {
    const id = calendar.name ?? '';
    if (!calendar.name || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

const withUtm = (path: string) => `${webUiBase()}${path}${path.includes('?') ? '&' : '?'}${CALENDAR_EMAIL_UTM}`;
/** "See your calendars": the same page as the in-app notices' link. */
const calendarsUrl = () => withUtm(CALENDARS_LINK);
/** "Change frequency": the event calendars block of email settings. */
const changeFrequencyUrl = () => withUtm('/settings/email#event-calendars');
const stopUrl = (token: string) => withUtm(`/settings/email/calendar-updates/stop?token=${encodeURIComponent(token)}`);

const describe = (email: Pick<Planned, 'kind' | 'member' | 'events'>) =>
  `${email.kind} ${email.member.uid} ${email.events}`;
