import { Injectable, Logger } from '@nestjs/common';
import { PLEventCalendarChangeKind, PLEventStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import { chunk } from 'lodash';
import * as os from 'os';
import * as path from 'path';
import { errorText, maybeSent } from '../activation-emails/activation-email.service';
import {
  hasActivationEmailTokenSecret,
  issueCalendarUpdateEmailStopToken,
} from '../activation-emails/activation-email-token.util';
import { PrismaService } from '../shared/prisma.service';
import { AwsService } from '../utils/aws/aws.service';
import { DEFAULT_MEMBER_SERVICES_EMAIL, defaultMemberServicesFrom } from '../utils/email/member-services-from';
import { maskEmail } from '../utils/mask-email';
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
import { calendarEmailLinks, calendarUpdateEmail, CalendarEmailEntry } from './pl-event-calendar-email';
import {
  CALENDAR_EMAIL_ITEM_MAX_AGE_MS,
  CALENDAR_EMAIL_SEND_ATTEMPTS,
  calendarEmailMode,
  calendarEmailSubscribedFrom,
} from './pl-event-calendar-notifications.constants';
import { calendarChangeRecipients } from './pl-event-calendar-recipients';
import { shownCopyKeys } from './pl-event-calendar-scan.service';
import { VISIBLE_PL_EVENT_WHERE } from './pl-event-visibility';

type Db = Prisma.TransactionClient;

const LOCK_KEY = 'pl-event-calendar-email';
const WRITE_CHUNK = 1000;

export type CalendarEmailRunResult = {
  /** off: switched off. locked: another pod is running it. dry-run: logged only. ran: claimed and sent. */
  outcome: 'off' | 'locked' | 'dry-run' | 'ran';
  /** The members who get (or in a dry run would get) an email, in the order they are sent. */
  members: string[];
  sent: number;
  /** `IS_EMAIL_ENABLED` off: a local preview file each. */
  previews: number;
  /** SES refused it before taking it; the items go with the next email. */
  failed: number;
  /** SES may have it: kept as CLAIMED, never sent again. */
  unconfirmed: number;
};

/** One member's email as planned: its events and the items it closes. */
type PlannedEmail = {
  memberUid: string;
  email: string;
  name: string | null;
  entries: CalendarEmailEntry[];
  itemUids: string[];
};

type Plan = { emails: PlannedEmail[]; close: string[] };

type Item = {
  uid: string;
  memberUid: string;
  eventUid: string;
  createdAt: Date;
  change: { kind: PLEventCalendarChangeKind; before: unknown; detectedAt: Date };
};

const utcDay = (now: Date) => now.toISOString().slice(0, 10);

/**
 * The daily email about events in a member's calendars (LAB-3751), at most one per member and UTC day.
 *
 * The scan writes an item per member and change (`PLEventCalendarEmailItem`). A run groups a member's open items by
 * event and compares what the member last knew (the `before` of the first one) with the event now: new, a new date,
 * time or place, or removed, in the in-app notices' words; added and removed again, or changed back, is nothing, and
 * an event that is over is dropped. Who still gets it is asked again with the same recipient rule.
 *
 * At most once: in one transaction under an advisory lock, the day row is claimed (`createMany` with
 * `skipDuplicates`: ON CONFLICT DO NOTHING) and the items are closed on it; SES is called after the commit. A row left
 * CLAIMED (a crash, or SES may have it) counts as sent. Only an error that SES surely did not take is retried, and
 * after the last try the row is FAILED and its items open again for the next day's email.
 *
 * A dry run reads only: no lock, no day row, no closed item, no `emailSendingStartedAt`.
 */
@Injectable()
export class PLEventCalendarEmailService {
  private readonly logger = new Logger(PLEventCalendarEmailService.name);

  constructor(private readonly prisma: PrismaService, private readonly aws: AwsService) {}

  async run(now: Date = new Date()): Promise<CalendarEmailRunResult> {
    const result: CalendarEmailRunResult = { outcome: 'off', members: [], sent: 0, previews: 0, failed: 0, unconfirmed: 0 };
    const mode = calendarEmailMode();
    if (mode === 'off') return result;
    if (mode === 'dry-run') return this.dryRun(now);

    const sending = this.aws.isEmailServiceEnabled();
    if (!hasActivationEmailTokenSecret()) {
      throw new Error('ACTIVATION_EMAIL_TOKEN_SECRET is not set; calendar update email aborted');
    }
    if (sending && !apiBase()) {
      throw new Error('WEB_API_BASE_URL is not set; calendar update email aborted (no List-Unsubscribe URL)');
    }

    const claimed = await this.prisma.$transaction((tx) => this.claim(tx, now), { maxWait: 10_000, timeout: 60_000 });
    if (!claimed) return { ...result, outcome: 'locked' };
    result.outcome = 'ran';
    result.members = claimed.map((email) => email.memberUid);
    for (const email of claimed) {
      const status = await this.deliver(email, now, sending);
      if (status === 'SENT') result.sent += 1;
      else if (status === 'PREVIEW') result.previews += 1;
      else if (status === 'FAILED') result.failed += 1;
      else result.unconfirmed += 1;
    }
    this.logger.log(
      `Calendar update emails: ${claimed.length} claimed, ${result.sent} sent, ${result.previews} previews, ` +
        `${result.failed} failed, ${result.unconfirmed} unconfirmed`
    );
    return result;
  }

  /** Who would get what now; writes nothing. Counts and member uids only in the log. */
  private async dryRun(now: Date): Promise<CalendarEmailRunResult> {
    const state = await this.prisma.pLEventCalendarEmailState.findUnique({ where: { id: 1 } });
    const plan = await this.plan(this.prisma, now, state?.emailSendingStartedAt ?? null);
    const already = await this.prisma.pLEventCalendarEmail.findMany({
      where: { day: utcDay(now), memberUid: { in: plan.emails.map((email) => email.memberUid) } },
      select: { memberUid: true },
    });
    const done = new Set(already.map((row) => row.memberUid));
    const emails = plan.emails.filter((email) => !done.has(email.memberUid));
    this.logger.log(
      `DRY RUN calendar update emails: ${emails.length} would be sent` +
        (emails.length ? `: ${emails.map((email) => `${email.memberUid} (${email.entries.length})`).join(', ')}` : '')
    );
    return { outcome: 'dry-run', members: emails.map((email) => email.memberUid), sent: 0, previews: 0, failed: 0, unconfirmed: 0 };
  }

  /** The claim transaction. Null when another run holds the lock. */
  private async claim(tx: Db, now: Date): Promise<(PlannedEmail & { rowUid: string })[] | null> {
    const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(hashtext(${LOCK_KEY})) AS "locked"`;
    if (!lock?.locked) return null;

    const state = await tx.pLEventCalendarEmailState.findUnique({ where: { id: 1 } });
    const startedAt = state?.emailSendingStartedAt ?? now;
    await tx.pLEventCalendarEmailState.upsert({
      where: { id: 1 },
      create: { id: 1, emailSendingStartedAt: startedAt, lastRunAt: now },
      update: { emailSendingStartedAt: startedAt, lastRunAt: now },
    });
    // Too old to send: nobody gets a backlog.
    await tx.pLEventCalendarEmailItem.updateMany({
      where: { closedAt: null, createdAt: { lt: windowStart(startedAt, now) } },
      data: { closedAt: now },
    });

    const plan = await this.plan(tx, now, startedAt);
    const day = utcDay(now);
    const claimed: (PlannedEmail & { rowUid: string })[] = [];
    for (const email of plan.emails) {
      const rowUid = randomUUID();
      // ON CONFLICT DO NOTHING: a member who had today's email keeps these items for tomorrow's.
      const { count } = await tx.pLEventCalendarEmail.createMany({
        data: [
          {
            uid: rowUid,
            memberUid: email.memberUid,
            day,
            status: 'CLAIMED',
            events: email.entries.length,
            createdAt: now,
          },
        ],
        skipDuplicates: true,
      });
      if (!count) continue;
      claimed.push({ ...email, rowUid });
      for (const uids of chunk(email.itemUids, WRITE_CHUNK)) {
        await tx.pLEventCalendarEmailItem.updateMany({
          where: { uid: { in: uids }, closedAt: null },
          data: { emailUid: rowUid, closedAt: now },
        });
      }
    }
    for (const uids of chunk(plan.close, WRITE_CHUNK)) {
      await tx.pLEventCalendarEmailItem.updateMany({ where: { uid: { in: uids }, closedAt: null }, data: { closedAt: now } });
    }
    return claimed;
  }

  /**
   * What each member's email would say now. `close`: items with nothing left to tell (changed back, over, removed with
   * a copy shown, the member no longer subscribed or not to be mailed). Items of an event in review or a draft again
   * are in neither list and wait: it is not new when approved again.
   */
  private async plan(db: Db, now: Date, startedAt: Date | null): Promise<Plan> {
    const items: Item[] = await db.pLEventCalendarEmailItem.findMany({
      where: { closedAt: null, createdAt: { gte: windowStart(startedAt, now) } },
      select: {
        uid: true,
        memberUid: true,
        eventUid: true,
        createdAt: true,
        change: { select: { kind: true, before: true, detectedAt: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { uid: 'asc' }],
    });
    if (!items.length) return { emails: [], close: [] };

    const eventUids = [...new Set(items.map((item) => item.eventUid))];
    const [shown, inReview] = await Promise.all([
      db.pLEvent.findMany({
        where: { ...VISIBLE_PL_EVENT_WHERE, uid: { in: eventUids } },
        select: CALENDAR_SCAN_EVENT_SELECT,
      }),
      // pl-event-visibility: only which events are in review or a draft again, to keep their items waiting.
      db.pLEvent.findMany({
        where: { uid: { in: eventUids }, isDeleted: false, status: { in: [PLEventStatus.PENDING, PLEventStatus.DRAFT] } },
        select: { uid: true },
      }),
    ]);
    const current = new Map(shown.map((event) => [event.uid, snapshotOf(event as CalendarScanEvent)]));
    const waiting = new Set(inReview.map((event) => event.uid));

    // Per member and event: the items, the first first.
    const groups = new Map<string, { memberUid: string; eventUid: string; items: Item[] }>();
    for (const item of [...items].sort(firstKnown)) {
      const key = `${item.memberUid} ${item.eventUid}`;
      const group = groups.get(key) ?? { memberUid: item.memberUid, eventUid: item.eventUid, items: [] };
      group.items.push(item);
      groups.set(key, group);
    }

    const told = [...groups.values()].flatMap((group) => {
      if (waiting.has(group.eventUid) && !current.has(group.eventUid)) return [];
      const before = (group.items[0].change.before ?? null) as CalendarEventState | null;
      return [{ ...group, entry: finalEntry(group.eventUid, before, current.get(group.eventUid) ?? null, now) }];
    });

    // A removal is nothing when a copy of the event is on the page.
    const copies = await shownCopyKeys(
      db,
      told.flatMap(({ entry }) => (entry?.kind === PLEventCalendarChangeKind.REMOVED && entry.before ? [entry.before] : [])),
      now
    );
    const told2 = told.map((group) =>
      group.entry?.kind === PLEventCalendarChangeKind.REMOVED && group.entry.before && copies.has(copyKey(group.entry.before))
        ? { ...group, entry: null }
        : group
    );

    // Still subscribed, by the same rule as when the item was written; and still a member to tell.
    const withEntry = told2.filter((group) => group.entry);
    const recipients = await calendarChangeRecipients(
      db,
      withEntry.map(({ entry, eventUid }) => ({
        before: entry!.before,
        after: entry!.after,
        changedAt: now,
        ownMemberUids: current.get(eventUid)?.ownMemberUids ?? [],
      })),
      { subscribedFrom: calendarEmailSubscribedFrom(startedAt, now) }
    );
    const stillTold = new Set(withEntry.filter((group, index) => recipients[index].has(group.memberUid)));
    const mailable = await this.mailable(db, [...new Set([...stillTold].map((group) => group.memberUid))]);

    const byMember = new Map<string, { entries: CalendarEmailEntry[]; itemUids: string[] }>();
    for (const group of told2) {
      const member = byMember.get(group.memberUid) ?? { entries: [], itemUids: [] };
      member.itemUids.push(...group.items.map((item) => item.uid));
      if (group.entry && stillTold.has(group)) member.entries.push(group.entry);
      byMember.set(group.memberUid, member);
    }
    const emails: PlannedEmail[] = [];
    const close: string[] = [];
    for (const [memberUid, { entries, itemUids }] of byMember) {
      const member = mailable.get(memberUid);
      // Nothing left to tell, or not to be mailed: the items close, so turning the email on later sends no backlog.
      if (!member || !entries.length) close.push(...itemUids);
      else emails.push({ memberUid, ...member, entries: entries.sort(soonestFirst), itemUids });
    }
    return { emails: emails.sort((a, b) => (a.memberUid < b.memberUid ? -1 : 1)), close };
  }

  /** Members to mail, with their address: an email, not deleted, not a service account, the preference on. */
  private async mailable(db: Db, uids: string[]): Promise<Map<string, { email: string; name: string | null }>> {
    if (!uids.length) return new Map();
    const members = await db.member.findMany({
      where: { uid: { in: uids } },
      select: {
        uid: true,
        name: true,
        email: true,
        hasInactiveEmail: true,
        isServiceAccount: true,
        deletedAt: true,
        notificationSetting: { select: { calendarUpdateEmailsEnabled: true } },
      },
    });
    return new Map(
      members
        .filter(
          (member) =>
            !!member.email &&
            !member.hasInactiveEmail &&
            !member.deletedAt &&
            !member.isServiceAccount &&
            member.notificationSetting?.calendarUpdateEmailsEnabled !== false
        )
        .map((member) => [member.uid, { email: member.email as string, name: member.name }])
    );
  }

  /** Renders and sends one claimed email, then records how it went. */
  private async deliver(
    planned: PlannedEmail & { rowUid: string },
    now: Date,
    sending: boolean
  ): Promise<'SENT' | 'PREVIEW' | 'FAILED' | 'CLAIMED'> {
    const token = issueCalendarUpdateEmailStopToken(planned.memberUid, planned.email, now.getTime());
    const content = calendarUpdateEmail({
      memberName: planned.name,
      entries: planned.entries,
      stopUrl: calendarEmailLinks().stop(token),
    });
    if (!sending) {
      this.preview(content.html, planned);
      await this.record(planned.rowUid, { status: 'PREVIEW', sentAt: now });
      return 'PREVIEW';
    }
    let lastError: unknown;
    for (let attempt = 1; attempt <= CALENDAR_EMAIL_SEND_ATTEMPTS; attempt += 1) {
      try {
        const answer = await this.aws.sendHtmlEmail({
          from: defaultMemberServicesFrom(DEFAULT_MEMBER_SERVICES_EMAIL),
          to: [planned.email],
          subject: content.subject,
          html: content.html,
          text: content.text,
          // The SDK must not repeat a call SES may have taken: only the loop below retries, and only when it did not.
          maxRetries: 0,
          headers: {
            'List-Unsubscribe': `<${apiBase()}/v1/calendar-update-emails/stop?token=${encodeURIComponent(token)}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        });
        await this.record(planned.rowUid, { status: 'SENT', sentAt: new Date(), sesMessageId: answer?.MessageId ?? null });
        return 'SENT';
      } catch (error) {
        lastError = error;
        if (maybeSent(error)) {
          this.logger.error(
            `Calendar update email to member ${planned.memberUid}: SES may have it (${errorText(error)}); kept as claimed`
          );
          await this.record(planned.rowUid, { error: errorText(error) });
          return 'CLAIMED';
        }
        if (attempt < CALENDAR_EMAIL_SEND_ATTEMPTS) await this.pause(attempt * 1000);
      }
    }
    this.logger.error(`Calendar update email to member ${planned.memberUid} failed: ${errorText(lastError)}`);
    await this.prisma.$transaction(async (tx) => {
      await tx.pLEventCalendarEmail.updateMany({
        where: { uid: planned.rowUid },
        data: { status: 'FAILED', error: errorText(lastError) },
      });
      await tx.pLEventCalendarEmailItem.updateMany({
        where: { emailUid: planned.rowUid },
        data: { emailUid: null, closedAt: null },
      });
    });
    return 'FAILED';
  }

  private async record(rowUid: string, data: Prisma.PLEventCalendarEmailUpdateManyMutationInput): Promise<void> {
    try {
      await this.prisma.pLEventCalendarEmail.updateMany({ where: { uid: rowUid }, data });
    } catch (error) {
      // The email went (or not) all the same; a CLAIMED row is never sent again.
      this.logger.error(`Calendar update email row ${rowUid} not updated: ${errorText(error)}`);
    }
  }

  /** Waits between two tries; a method so a spec can skip the wait. */
  protected pause(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private preview(html: string, planned: PlannedEmail): void {
    try {
      const file = path.join(os.tmpdir(), `calendar-update-email-${planned.memberUid}-${Date.now()}.html`);
      fs.writeFileSync(file, html, 'utf-8');
      this.logger.log(
        `Calendar update email preview (IS_EMAIL_ENABLED is not true) to ${maskEmail(planned.email)}: file://${file}`
      );
    } catch (error) {
      this.logger.error(`Failed to write calendar update email preview: ${errorText(error)}`);
    }
  }
}

/** The oldest item a run still sends: not from before the first real run, and not older than the item age limit. */
function windowStart(startedAt: Date | null, now: Date): Date {
  const oldest = new Date(now.getTime() - CALENDAR_EMAIL_ITEM_MAX_AGE_MS);
  return startedAt && startedAt > oldest ? startedAt : oldest;
}

/** The first change a member heard of first: by when the scan found it. */
function firstKnown(a: Item, b: Item): number {
  return (
    a.change.detectedAt.getTime() - b.change.detectedAt.getTime() ||
    a.createdAt.getTime() - b.createdAt.getTime() ||
    (a.uid < b.uid ? -1 : 1)
  );
}

/** The soonest event first, then by name, as the in-app notices. */
function soonestFirst(a: CalendarEmailEntry, b: CalendarEmailEntry): number {
  const [x, y] = [(a.after ?? a.before)!, (b.after ?? b.before)!];
  return x.startDate.localeCompare(y.startDate) || x.name.localeCompare(y.name) || (a.eventUid < b.eventUid ? -1 : 1);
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

function apiBase(): string {
  return (process.env.WEB_API_BASE_URL || '').replace(/\/+$/, '');
}
