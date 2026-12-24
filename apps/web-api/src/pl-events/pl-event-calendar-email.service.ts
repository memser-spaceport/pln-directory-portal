import { Injectable, Logger } from '@nestjs/common';
import { PLEventCalendarChangeKind, PLEventStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { chunk } from 'lodash';
import type { CalendarEmailPreviewResponse } from 'libs/contracts/src/schema/calendar-email-preview';
import type { CalendarEmailFrequency } from 'libs/contracts/src/schema/calendar-update-emails';
import * as tokens from '../activation-emails/activation-email-token.util';
import {
  CalendarEmailStopScope,
  hasActivationEmailTokenSecret,
} from '../activation-emails/activation-email-token.util';
import { errorText } from '../activation-emails/activation-email.service';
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
  samePlaceWords,
  updatedEventEmail,
  weeklyEmail,
} from './pl-event-calendar-email';
import {
  CalendarEmailNotSentError,
  CalendarEmailSendStatus,
  PLEventCalendarEmailSender,
} from './pl-event-calendar-email-sender';
import {
  hourKey,
  localDayStart,
  memberEmailZone,
  MemberPlace,
  nextWeeklySend,
  thisWeeklySend,
  weeklyWindow,
} from './pl-event-calendar-email-timing';
import {
  CALENDAR_EMAIL_GAP_KEEP_MS,
  CALENDAR_EMAIL_ITEM_MAX_AGE_MS,
  CALENDAR_EMAIL_MAX_GAP_MS,
  CALENDAR_INSTANT_EMAILS_PER_DAY,
  calendarEmailMode,
  calendarEmailSubscribedFrom,
} from './pl-event-calendar-notifications.constants';
import * as recipients from './pl-event-calendar-recipients';
import { CalendarKey, calendarKeyId } from './pl-event-calendar-recipients';
import { CALENDARS_LINK } from './pl-event-calendar-notice';
import { CALENDAR_SCAN_MAX_GAP_MS, shownCopyKeys } from './pl-event-calendar-scan.service';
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
  /** SES refused it before taking it (also when its FAILED write failed); the items go with the next email. */
  failed: number;
  /** SES may have it: kept as CLAIMED, never sent again. */
  unconfirmed: number;
  /**
   * An error on one email (a database error, a template error): logged, and the run goes on with the next one. Before
   * SES was called the email is released (its row deleted, its items open again); after, its row stays CLAIMED.
   */
  errors: number;
};

type Item = {
  uid: string;
  memberUid: string;
  eventUid: string;
  changeUid: string;
  createdAt: Date;
  instantEmailUid: string | null;
  instantHeldAt: Date | null;
  instantClosedAt: Date | null;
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
  /**
   * When a right-away email told some of the items: what changed after the last one, compared with what it told, and
   * the calendars that bring that (LAB-3751 review r2, B). Null: no right-away email told any of them.
   */
  sinceInstant: { entry: CalendarEmailEntry | null; keys: CalendarKey[] } | null;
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

/** Which members a plan is for: every member (`{}`, a run), or the ones a preview asks for. */
type MemberScope = { memberUid?: { in: string[] } };
const EVERYONE: MemberScope = {};

type Plan = { emails: Planned[]; close: { lane: Lane; uids: string[] }[]; hold: string[] };

const EMPTY_RESULT = (): CalendarEmailRunResult => ({
  outcome: 'off',
  emails: [],
  held: 0,
  sent: 0,
  previews: 0,
  failed: 0,
  unconfirmed: 0,
  errors: 0,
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
 * draft again waits. The weekly email takes the event as the last scan recorded it (`recorded`, LAB-3790). Who gets
 * it is asked again with the same rule (`calendarChangeMatches`), with the frequencies and names of now. An event in
 * two calendars is one email; the highest frequency of its calendars wins.
 *
 * At most once: the plan is made under an advisory lock (one pod at a time), then each email is claimed on its own
 * right before it is sent (`PLEventCalendarEmailSender.claim`, unique member + send key, with its items closed on it in
 * the same small transaction), so a crash or a deploy loses at most the email being sent. A row left CLAIMED (a crash,
 * or SES may have it) counts as sent: its items are never sent again. Only an error SES surely did not take is
 * retried; after the last try the row is FAILED, its key freed and its items open again. When that FAILED write
 * fails too, the run tries it once more after its other emails (LAB-3790). An error on one email does
 * not stop the others; before SES was called it releases that email.
 *
 * A dry run reads only: no lock, no claim, no closed or held item, no `emailSendingStartedAt`.
 */
@Injectable()
export class PLEventCalendarEmailService {
  private readonly logger = new Logger(PLEventCalendarEmailService.name);
  /** The mode this process last logged: the start line comes once, and again only if the mode changes. */
  private loggedMode: string | null = null;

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
      if (combined.close[0].uids.length) {
        this.logger.log(
          'info',
          `Calendar emails: ${combined.close[0].uids.length} held items had nothing left to tell`
        );
      }
      return {
        emails: [...combined.emails, ...weekly.emails],
        close: [...combined.close, ...weekly.close],
        hold: [],
      };
    });
  }

  /**
   * What the right-away and the hourly job would each send these members at `now`, rendered (LAB-3751, the preview
   * route on feature envs). The plans and the rendering of a real run, but it only reads: no lock, claim, closed or held
   * item, state or SES call, and the transaction is READ ONLY, so the database refuses a write a plan might gain later.
   *
   * Whatever the email switches say. Each job is planned on the items as they are now, as in a dry run: neither sees
   * what the other would send. The two clean-ups of `start` (the first real run, a long gap) are not applied: `now` can
   * be days ahead, and the runs in between would have kept `lastRunAt` fresh.
   */
  async preview(memberUids: string[], now: Date = new Date()): Promise<CalendarEmailPreviewResponse> {
    this.assertTokenSecret();
    const scope: MemberScope = { memberUid: { in: memberUids } };
    const { planned, held } = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const state = await tx.pLEventCalendarEmailState.findUnique({ where: { id: 1 } });
        const startedAt = state?.emailSendingStartedAt ?? null;
        const instant = await this.planInstant(tx, now, startedAt, scope);
        const combined = await this.planCombined(tx, now, startedAt, scope);
        const weekly = await this.planWeekly(tx, now, startedAt, scope);
        return {
          planned: await this.unclaimed(tx, [...instant.emails, ...combined.emails, ...weekly.emails]),
          held: instant.hold.length
            ? await tx.pLEventCalendarEmailItem.findMany({
                where: { uid: { in: instant.hold } },
                distinct: ['memberUid', 'eventUid'],
                select: { memberUid: true, eventUid: true },
              })
            : [],
        };
      },
      { maxWait: 10_000, timeout: 60_000 }
    );
    // The links are live, so their tokens are issued now and not at the asked time: they expire as in any email.
    const issuedAt = new Date();
    const emails = planned.map((email) => {
      const { subject, preheader, html, text } = this.render(email, issuedAt).content;
      return { memberUid: email.member.uid, kind: email.kind, sendKey: email.sendKey, subject, preheader, html, text };
    });
    this.logger.log(
      'info',
      `Calendar email preview for a service caller: ${memberUids.length} member uids, ${emails.length} emails`
    );
    return { emails, held };
  }

  private assertTokenSecret(): void {
    if (!hasActivationEmailTokenSecret()) {
      throw new Error('ACTIVATION_EMAIL_TOKEN_SECRET is not set; calendar emails aborted');
    }
  }

  private async run(
    now: Date,
    plan: (db: Db, startedAt: Date | null) => Promise<Plan>
  ): Promise<CalendarEmailRunResult> {
    const result = EMPTY_RESULT();
    const mode = calendarEmailMode();
    this.logMode(mode);
    if (mode === 'off') return result;
    this.assertTokenSecret();

    if (mode === 'dry-run') {
      const state = await this.prisma.pLEventCalendarEmailState.findUnique({ where: { id: 1 } });
      const planned = await plan(this.prisma, state?.emailSendingStartedAt ?? null);
      const fresh = await this.unclaimed(this.prisma, planned.emails);
      result.outcome = 'dry-run';
      result.emails = fresh.map(describe);
      result.held = planned.hold.length;
      this.logger.log(
        'info',
        `DRY RUN calendar emails: ${fresh.length} would be sent, ${planned.hold.length} items would be held` +
          (fresh.length ? `: ${result.emails.join(', ')}` : '')
      );
      return result;
    }

    this.sender.assertReady();
    const started = await this.prisma.$transaction(
      async (tx) => {
        const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(hashtext(${LOCK_KEY})) AS "locked"`;
        if (!lock?.locked) return null;
        const { startedAt, firstRunClosed } = await this.start(tx, now);
        const made = await plan(tx, startedAt);
        await this.closeAndHold(tx, now, made, result);
        return { emails: made.emails, firstRunClosed };
      },
      { maxWait: 10_000, timeout: 60_000 }
    );
    if (!started) return { ...result, outcome: 'locked' };
    // After the commit, so a rolled-back first run does not say it started.
    if (started.firstRunClosed !== null) {
      this.logger.log(
        'info',
        `Calendar emails: first real run, sending starts now, ${started.firstRunClosed} open items closed`
      );
    }
    const planned = started.emails;
    result.outcome = 'ran';
    let claimed = 0;
    const refused: { error: CalendarEmailNotSentError; lane: Lane }[] = [];
    for (const email of planned) {
      let rowUid: string | null = null;
      const progress = { sesCalled: false };
      try {
        rowUid = await this.prisma.$transaction((tx) => this.claimOne(tx, email, now));
        // Claimed before (another pod, or this week's email went): the items stay open for the next one.
        if (!rowUid) continue;
        claimed += 1;
        result.emails.push(describe(email));
        const status = await this.deliver({ ...email, rowUid }, now, progress);
        if (status === 'SENT') result.sent += 1;
        else if (status === 'PREVIEW') result.previews += 1;
        else if (status === 'FAILED') result.failed += 1;
        else result.unconfirmed += 1;
      } catch (error) {
        if (error instanceof CalendarEmailNotSentError) {
          // SES refused it, but the FAILED row was not written: tried once more after the other emails (LAB-3790).
          result.failed += 1;
          this.logger.error(`Calendar email ${describe(email)}: ${errorText(error)}`);
          refused.push({ error, lane: email.lane });
          continue;
        }
        result.errors += 1;
        this.logger.error(
          `Calendar email ${describe(email)} failed ${progress.sesCalled ? 'after' : 'before'} SES: ${errorText(error)}`
        );
        if (rowUid && !progress.sesCalled) await this.release(rowUid, email.lane);
      }
    }
    for (const { error, lane } of refused) {
      try {
        // The same FAILED write: it keeps the count of failed runs, and it does nothing to a row already FAILED.
        await this.sender.recordFailed(error.rowUid, error.sesError, this.reopen(lane));
      } catch (again) {
        // The row stays CLAIMED and counts as sent: lost, never doubled.
        this.logger.error(`Calendar email row ${error.rowUid} kept as claimed: ${errorText(again)}`);
      }
    }
    if (claimed || result.held || result.errors) {
      this.logger.log(
        'info',
        `Calendar emails: ${claimed} claimed (${result.emails.join(', ')}), ${result.held} items held, ` +
          `${result.sent} sent, ${result.previews} previews, ${result.failed} failed, ${result.unconfirmed} unconfirmed, ` +
          `${result.errors} errors`
      );
    }
    return result;
  }

  /** Counts only: no member uid or address (LAB-3751). */
  private logMode(mode: ReturnType<typeof calendarEmailMode>): void {
    const line =
      mode === 'off'
        ? 'off'
        : mode === 'dry-run'
        ? 'dry run (nothing is sent)'
        : this.sender.sending()
        ? 'on'
        : 'on, IS_EMAIL_ENABLED is not true: previews only, no SES';
    if (line === this.loggedMode) return;
    this.loggedMode = line;
    this.logger.log('info', `Calendar emails: mode ${line}`);
  }

  /**
   * Sets `emailSendingStartedAt` on the first real run and returns it, with the number of open items that run closed
   * (null on every later run).
   */
  private async start(tx: Db, now: Date): Promise<{ startedAt: Date; firstRunClosed: number | null }> {
    const state = await tx.pLEventCalendarEmailState.findUnique({ where: { id: 1 } });
    const startedAt = state?.emailSendingStartedAt ?? now;
    await tx.pLEventCalendarEmailState.upsert({
      where: { id: 1 },
      create: { id: 1, emailSendingStartedAt: startedAt, lastRunAt: now },
      update: { emailSendingStartedAt: startedAt, lastRunAt: now },
    });
    const closeBefore = async (cutoff: Date) => {
      await tx.pLEventCalendarEmailItem.updateMany({
        where: { instantClosedAt: null, createdAt: { lt: cutoff } },
        data: { instantClosedAt: now },
      });
      await tx.pLEventCalendarEmailItem.updateMany({
        where: { weeklyClosedAt: null, createdAt: { lt: cutoff } },
        data: { weeklyClosedAt: now },
      });
    };
    let firstRunClosed: number | null = null;
    if (!state?.emailSendingStartedAt) {
      // The first real run: what the scan wrote before it (a dry run, or the rule let earlier subscribers in) is a
      // backlog, in both lanes. An item open in both lanes counts once.
      firstRunClosed = await tx.pLEventCalendarEmailItem.count({
        where: { createdAt: { lt: now }, OR: [{ instantClosedAt: null }, { weeklyClosedAt: null }] },
      });
      await closeBefore(now);
    } else if (state.lastRunAt && now.getTime() - state.lastRunAt.getTime() > CALENDAR_EMAIL_MAX_GAP_MS) {
      // Off, in a dry run or down for days: what was open then, or written meanwhile, is a backlog too. The newest
      // items, written since the scan saw the email on again, still go.
      await closeBefore(new Date(now.getTime() - CALENDAR_EMAIL_GAP_KEEP_MS));
      this.logger.log(
        'info',
        `Calendar emails: first real run since ${state.lastRunAt.toISOString()}; older items closed`
      );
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
    return { startedAt, firstRunClosed };
  }

  /** In the plan's transaction: closes what has nothing to tell and holds what is past the day's cap. */
  private async closeAndHold(tx: Db, now: Date, plan: Plan, result: CalendarEmailRunResult): Promise<void> {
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
  }

  /**
   * Right before sending: claims one email and closes its items on it, in one small transaction. Null when the key was
   * claimed before, or when another run closed or held any item of it since the plan: then the claim is undone and the
   * next run plans again, so no item goes twice and a right-away email never takes an item that another run held for
   * the combined email (LAB-3751 review r2, A).
   */
  private async claimOne(tx: Db, email: Planned, now: Date): Promise<string | null> {
    const rowUid = await this.sender.claim(tx, {
      uid: randomUUID(),
      memberUid: email.member.uid,
      sendKey: email.sendKey,
      events: email.events,
      now,
    });
    if (!rowUid) return null;
    const open =
      email.kind === 'instant'
        ? { instantClosedAt: null, instantHeldAt: null }
        : email.lane === 'instant'
        ? { instantClosedAt: null }
        : { weeklyClosedAt: null };
    const data =
      email.lane === 'instant'
        ? { instantEmailUid: rowUid, instantClosedAt: now }
        : { weeklyEmailUid: rowUid, weeklyClosedAt: now };
    let closed = 0;
    for (const uids of chunk(email.itemUids, WRITE_CHUNK)) {
      closed += (await tx.pLEventCalendarEmailItem.updateMany({ where: { uid: { in: uids }, ...open }, data })).count;
    }
    if (closed < email.itemUids.length) {
      for (const uids of chunk(email.itemUids, WRITE_CHUNK)) {
        await tx.pLEventCalendarEmailItem.updateMany({
          where:
            email.lane === 'instant'
              ? { uid: { in: uids }, instantEmailUid: rowUid }
              : { uid: { in: uids }, weeklyEmailUid: rowUid },
          data:
            email.lane === 'instant'
              ? { instantEmailUid: null, instantClosedAt: null }
              : { weeklyEmailUid: null, weeklyClosedAt: null },
        });
      }
      await tx.pLEventCalendarEmail.deleteMany({ where: { uid: rowUid } });
      return null;
    }
    return rowUid;
  }

  /**
   * An email that failed before SES was called: its row goes, so the key is free, and its items open again. Only a row
   * still CLAIMED (LAB-3790).
   */
  private async release(rowUid: string, lane: Lane): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const row = await tx.pLEventCalendarEmail.findUnique({ where: { uid: rowUid }, select: { status: true } });
        if (row?.status !== 'CLAIMED') return;
        // The items first: the delete sets their email uid to null (onDelete: SetNull).
        await tx.pLEventCalendarEmailItem.updateMany({
          where: lane === 'instant' ? { instantEmailUid: rowUid } : { weeklyEmailUid: rowUid },
          data:
            lane === 'instant'
              ? { instantEmailUid: null, instantClosedAt: null }
              : { weeklyEmailUid: null, weeklyClosedAt: null },
        });
        await tx.pLEventCalendarEmail.deleteMany({ where: { uid: rowUid, status: 'CLAIMED' } });
      });
    } catch (error) {
      // The row stays CLAIMED and counts as sent: lost, never doubled.
      this.logger.error(`Calendar email row ${rowUid} not released: ${errorText(error)}`);
    }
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

  private async planInstant(db: Db, now: Date, startedAt: Date | null, scope: MemberScope = EVERYONE): Promise<Plan> {
    const groups = await this.groups(db, now, startedAt, {
      ...scope,
      instantClosedAt: null,
      instantHeldAt: null,
      createdAt: { gte: new Date(now.getTime() - CALENDAR_EMAIL_ITEM_MAX_AGE_MS) },
    });
    if (!groups.length) return { emails: [], close: [], hold: [] };
    const { members, frequencies, extras, names } = await this.context(db, groups, now);

    const plan: Plan = { emails: [], close: [{ lane: 'instant', uids: [] }], hold: [] };
    const due = new Map<string, { group: Group }[]>();
    for (const group of groups) {
      const member = members.get(group.memberUid);
      const rule = member && group.entry ? instantRule(group, member, frequencies, now) : null;
      if (!member || !group.entry || !rule) {
        plan.close[0].uids.push(...group.items.map((item) => item.uid));
        continue;
      }
      const list = due.get(member.uid) ?? [];
      list.push({ group });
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
      list.forEach(({ group }, index) => {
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
              ? newEventEmail({ event: event.email, now, links: emailLinks })
              : updatedEventEmail({ event: toUpdate(event.email, entry), now, links: emailLinks });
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
  private async planCombined(db: Db, now: Date, startedAt: Date | null, scope: MemberScope = EVERYONE): Promise<Plan> {
    const groups = await this.groups(db, now, startedAt, {
      ...scope,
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
      const onKeys = group.keys.filter((key) => frequencyOf(freqs, key) !== 'OFF');
      // Nothing left to tell (changed back, over, unsubscribed): closed, and counted in the log.
      if (!member || !group.entry || !onKeys.length) {
        plan.close[0].uids.push(...group.items.map((item) => item.uid));
        continue;
      }
      // A calendar set to off since the hold is not named.
      byMember.set(group.memberUid, [...(byMember.get(group.memberUid) ?? []), { ...group, keys: onKeys }]);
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
            calendars: events.flatMap(({ event }) => event.email.calendars),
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

  private async planWeekly(db: Db, now: Date, startedAt: Date | null, scope: MemberScope = EVERYONE): Promise<Plan> {
    const plan: Plan = { emails: [], close: [{ lane: 'weekly', uids: [] }], hold: [] };
    const waiting = await db.pLEventCalendarEmailItem.findMany({
      where: { ...scope, weeklyClosedAt: null },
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
    // This Monday's email is for the events with an item written before this Monday 08:00 in the member's zone; an
    // event with later items only waits for next Monday, so a quiet week does not give an S3 at any hour of Monday.
    const sendOf = new Map<string, number>();
    for (const [uid, zone] of zones) {
      if (weeklyWindow(zone, now).open) sendOf.set(uid, thisWeeklySend(zone, now).getTime());
    }
    const recordedAt = (await db.pLEventCalendarScanState.findUnique({ where: { id: 1 } }))?.lastScanAt;
    if (!sendOf.size || !recordedAt) return plan;

    // An email sent late on Monday tells each event as the last scan recorded it, so it takes the items of that scan
    // and the ones before it, also from after 08:00: else next Monday would tell the same change again (LAB-3790).
    // After a longer gap the next scan refills the record with no change, so the email tells the event as it is now.
    const fresh = now.getTime() - recordedAt.getTime() <= CALENDAR_SCAN_MAX_GAP_MS;
    const groups = (
      await this.groups(
        db,
        now,
        startedAt,
        {
          weeklyClosedAt: null,
          memberUid: { in: [...sendOf.keys()] },
          createdAt: { lte: recordedAt < now ? recordedAt : now },
        },
        fresh ? recordedAt : null
      )
    ).filter((group) => group.items.some((item) => item.createdAt.getTime() < sendOf.get(group.memberUid)!));
    const { members, frequencies, extras, names } = await this.context(db, groups, now);
    const byMember = new Map<string, Group[]>();
    for (const group of groups) {
      const freqs = frequencies.get(group.memberUid);
      const weeklyKeys = group.keys.filter((key) => frequencyOf(freqs, key) === 'WEEKLY');
      // An "As it happens" calendar's event, or the part of it, that no right-away email told (it waited for Monday
      // before the member switched back, or it is too old to go right away): Monday tells it, compared with what the
      // last right-away email told, or nobody would. Items held for the combined email go there.
      const heldOpen = group.items.some((item) => item.instantHeldAt && !item.instantClosedAt);
      const untold = group.sinceInstant ?? { entry: group.entry, keys: group.keys };
      const told = weeklyKeys.length
        ? { entry: group.entry, keys: weeklyKeys }
        : heldOpen
        ? null
        : { entry: untold.entry, keys: untold.keys.filter((key) => frequencyOf(freqs, key) === 'INSTANT') };
      if (!members.has(group.memberUid) || !told?.entry || !told.keys.length) {
        plan.close[0].uids.push(...group.items.map((item) => item.uid));
        continue;
      }
      byMember.set(group.memberUid, [
        ...(byMember.get(group.memberUid) ?? []),
        { ...group, entry: told.entry, keys: told.keys },
      ]);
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
            calendars: events.flatMap(({ event }) => event.email.calendars),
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
    where: Prisma.PLEventCalendarEmailItemWhereInput,
    recordedAt: Date | null = null
  ): Promise<Group[]> {
    const items: Item[] = await db.pLEventCalendarEmailItem.findMany({
      where,
      select: {
        uid: true,
        memberUid: true,
        eventUid: true,
        changeUid: true,
        createdAt: true,
        instantEmailUid: true,
        instantHeldAt: true,
        instantClosedAt: true,
        change: { select: { kind: true, before: true, changedAt: true, detectedAt: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { uid: 'asc' }],
    });
    if (!items.length) return [];
    const neverTold = await this.neverTold(db, items);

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
    const { shownAs, unsettled } = recordedAt
      ? await this.recorded(db, eventUids, current, recordedAt, now)
      : { shownAs: current, unsettled: new Set<string>() };

    const byKey = new Map<string, Group>();
    for (const item of [...items].sort(firstKnown)) {
      if ((waiting.has(item.eventUid) && !current.has(item.eventUid)) || unsettled.has(item.eventUid)) continue;
      const key = `${item.memberUid} ${item.eventUid}`;
      const group = byKey.get(key) ?? {
        memberUid: item.memberUid,
        eventUid: item.eventUid,
        items: [],
        entry: null,
        keys: [],
        sinceInstant: null,
      };
      group.items.push(item);
      byKey.set(key, group);
    }
    const groups = [...byKey.values()].map((group) => ({
      ...group,
      sinceInstant: sinceInstant(group, shownAs.get(group.eventUid) ?? null, now),
      entry: finalEntry(
        group.eventUid,
        // What the member last knew: nothing, when the event was new to them and no email told it yet.
        neverTold.has(`${group.memberUid} ${group.eventUid}`)
          ? null
          : ((group.items[0].change.before ?? null) as CalendarEventState | null),
        shownAs.get(group.eventUid) ?? null,
        now
      ),
    }));

    // A removal is nothing when a copy of the event is on the page.
    const removedCopy = (entry: CalendarEmailEntry | null) =>
      entry?.kind === PLEventCalendarChangeKind.REMOVED && entry.before ? [entry.before] : [];
    const copies = await shownCopyKeys(
      db,
      groups.flatMap(({ entry, sinceInstant }) => [...removedCopy(entry), ...removedCopy(sinceInstant?.entry ?? null)]),
      now
    );
    const hasCopy = (entry: CalendarEmailEntry | null) =>
      removedCopy(entry).some((before) => copies.has(copyKey(before)));
    for (const group of groups) {
      if (hasCopy(group.entry)) group.entry = null;
      if (group.sinceInstant && hasCopy(group.sinceInstant.entry)) group.sinceInstant.entry = null;
    }

    // Who still hears of it, by the same rule as when the item was written, and through which calendars now. Each
    // distinct change is matched once (members x events changes would build members x members maps, LAB-3751 review),
    // and each member is looked up in its result.
    type Told = { group: Group; entry: CalendarEmailEntry; set: (keys: CalendarKey[]) => void };
    const told: Told[] = groups.flatMap((group) => {
      const since = group.sinceInstant;
      return [
        ...(group.entry
          ? [
              {
                group,
                entry: group.entry,
                set: (keys: CalendarKey[]) => {
                  group.keys = keys;
                  if (!keys.length) group.entry = null;
                },
              },
            ]
          : []),
        ...(since?.entry
          ? [
              {
                group,
                entry: since.entry,
                set: (keys: CalendarKey[]) => {
                  since.keys = keys;
                  if (!keys.length) since.entry = null;
                },
              },
            ]
          : []),
      ];
    });
    const distinct = new Map<string, number>();
    const changes: Parameters<typeof recipients.calendarChangeMatches>[1] = [];
    const indexOf = told.map(({ group: { eventUid, items }, entry }) => {
      // As of the member's latest change: a subscription made after it, before the send, does not bring it.
      const changedAt = new Date(Math.max(...items.map((item) => item.change.changedAt.getTime())));
      const key = `${eventUid} ${changedAt.getTime()} ${JSON.stringify(entry.before)} ${JSON.stringify(entry.after)}`;
      let index = distinct.get(key);
      if (index === undefined) {
        index = changes.length;
        distinct.set(key, index);
        changes.push({
          before: entry.before,
          after: entry.after,
          changedAt,
          ownMemberUids: shownAs.get(eventUid)?.ownMemberUids ?? [],
        });
      }
      return index;
    });
    const matches = await recipients.calendarChangeMatches(db, changes, {
      subscribedFrom: calendarEmailSubscribedFrom(startedAt, now),
    });
    told.forEach(({ group, set }, position) => set(matches[indexOf[position]].get(group.memberUid) ?? []));
    return groups;
  }

  /**
   * The weekly email tells each event as the scan recorded it (`PLEventCalendarSnapshot`) up to `recordedAt`, the last
   * scan read before the items, not as it is now (LAB-3790). Each change in that state then has its item in the email,
   * and a change the scan records later is told next Monday, so no change goes twice. Unsettled: the scan recorded a
   * change after `recordedAt` (the snapshot may hold it, its item is not in the email), or the event is shown now and
   * not in the record, or the reverse. Such an event waits for the next email.
   */
  private async recorded(
    db: Db,
    eventUids: string[],
    current: Map<string, CalendarSnapshot>,
    recordedAt: Date,
    now: Date
  ): Promise<{ shownAs: Map<string, CalendarSnapshot>; unsettled: Set<string> }> {
    // In this order: a scan that commits between the two reads is seen by the second one.
    const rows = await db.pLEventCalendarSnapshot.findMany({ where: { eventUid: { in: eventUids } } });
    const later = await db.pLEventCalendarChange.findMany({
      where: { eventUid: { in: eventUids }, detectedAt: { gt: recordedAt } },
      select: { eventUid: true },
    });
    const shownAs = new Map(rows.map((row) => [row.eventUid, row as unknown as CalendarSnapshot]));
    const unsettled = new Set(later.map((row) => row.eventUid));
    for (const uid of eventUids) {
      const record = shownAs.get(uid);
      if (record && record.endsAt < now) continue;
      if (!!record !== current.has(uid)) unsettled.add(uid);
    }
    return { shownAs, unsettled };
  }

  /**
   * The members and events of `items` that were new to the member (an item of the NEW change) and that no email told
   * yet, in either lane: such an event is told as new, with what it is now, not as changed (LAB-3751 review).
   */
  private async neverTold(db: Db, items: Item[]): Promise<Set<string>> {
    const rows = await db.pLEventCalendarEmailItem.findMany({
      where: {
        memberUid: { in: [...new Set(items.map((item) => item.memberUid))] },
        eventUid: { in: [...new Set(items.map((item) => item.eventUid))] },
      },
      select: {
        memberUid: true,
        eventUid: true,
        instantEmailUid: true,
        weeklyEmailUid: true,
        change: { select: { kind: true } },
      },
    });
    const isNew = new Set<string>();
    const told = new Set<string>();
    for (const row of rows) {
      const key = `${row.memberUid} ${row.eventUid}`;
      if (row.change.kind === PLEventCalendarChangeKind.NEW) isNew.add(key);
      if (row.instantEmailUid || row.weeklyEmailUid) told.add(key);
    }
    return new Set([...isNew].filter((key) => !told.has(key)));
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
            zone: memberEmailZone(row.location as MemberPlace),
          },
        ])
    );
  }

  private async memberZones(db: Db, uids: string[], now: Date): Promise<Map<string, string>> {
    const rows = await db.member.findMany({
      where: { uid: { in: uids } },
      select: { uid: true, location: { select: { country: true, latitude: true, longitude: true } } },
    });
    return new Map(rows.map((row) => [row.uid, memberEmailZone(row.location as MemberPlace)]));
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

  /** One planned email with its own signed links: the one rendering, for the real send and the preview. */
  private render(planned: Planned, issuedAt: Date): { token: string; content: CalendarEmailContent } {
    const token = (scope: CalendarEmailStopScope) =>
      tokens.issueCalendarEmailStopToken(planned.member.uid, planned.member.email, scope, issuedAt.getTime());
    const all = token('all');
    return {
      token: all,
      content: planned.content({
        stopAll: stopUrl(all),
        stopCalendar: (key) => stopUrl(token({ kind: key.kind, value: key.value })),
      }),
    };
  }

  /**
   * Renders one claimed email with its own links and hands it to the sender. `progress.sesCalled` turns true when the
   * sender is called: an error before it means SES never saw the email.
   */
  private async deliver(
    planned: Planned & { rowUid: string },
    now: Date,
    progress: { sesCalled: boolean }
  ): Promise<CalendarEmailSendStatus> {
    const { token, content } = this.render(planned, now);
    const lane = planned.lane;
    progress.sesCalled = true;
    return this.sender.send(
      planned.rowUid,
      { memberUid: planned.member.uid, to: planned.member.email, token, ...content },
      this.reopen(lane)
    );
  }

  /** In the FAILED row's transaction: the items of that email open again in its lane. */
  private reopen(lane: Lane): (tx: Db, rowUid: string) => Promise<void> {
    return (tx, rowUid) =>
      tx.pLEventCalendarEmailItem
        .updateMany({
          where: lane === 'instant' ? { instantEmailUid: rowUid } : { weeklyEmailUid: rowUid },
          data:
            lane === 'instant'
              ? { instantEmailUid: null, instantClosedAt: null }
              : { weeklyEmailUid: null, weeklyClosedAt: null },
        })
        .then(() => undefined);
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
    // A place that reads the same in an email ("1 Market St" → "1 Market St, San Francisco") is nothing to tell.
    const fields = changedFields(before, now.state).filter(
      (field) => field !== 'place' || !samePlaceWords(before, now.state)
    );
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
  // Every calendar, also the ones the reader may not see named: they count in "and N other calendars" (LAB-3752).
  const calendars: CalendarEmailCalendar[] = ranked.map((key) => ({
    name: calendarKeyName(key, names),
    own: key.own,
    id: calendarKeyId(key),
  }));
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

/**
 * What changed after the last item a right-away email told, compared with the state that email told (the `before` of
 * the next item); null entry when nothing came after it. Null when no right-away email told any item of the group.
 */
function sinceInstant(group: Group, current: CalendarSnapshot | null, now: Date): Group['sinceInstant'] {
  let last = -1;
  group.items.forEach((item, index) => {
    if (item.instantEmailUid) last = index;
  });
  if (last < 0) return null;
  const next = group.items[last + 1];
  if (!next) return { entry: null, keys: [] };
  return {
    entry: finalEntry(group.eventUid, (next.change.before ?? null) as CalendarEventState | null, current, now),
    keys: [],
  };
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

const withUtm = (path: string) => `${webUiBase()}${path}${path.includes('?') ? '&' : '?'}${CALENDAR_EMAIL_UTM}`;
/** "See your calendars": the same page as the in-app notices' link. */
const calendarsUrl = () => withUtm(CALENDARS_LINK);
/** "Change frequency": the event calendars block of email settings. */
const changeFrequencyUrl = () => `${withUtm('/settings/email')}#event-calendars`;
const stopUrl = (token: string) => withUtm(`/settings/email/calendar-updates/stop?token=${encodeURIComponent(token)}`);

const describe = (email: Pick<Planned, 'kind' | 'member' | 'events'>) =>
  `${email.kind} ${email.member.uid} ${email.events}`;
