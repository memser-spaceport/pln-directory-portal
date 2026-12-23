import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { FollowEntityType, PLEventCalendarEmailFrequency, Prisma } from '@prisma/client';
import type {
  CalendarEmailFrequency,
  CalendarEmailSettingsCalendar,
  CalendarUpdateEmailsSettingsResponse,
  UpdateCalendarUpdateEmailsSettings,
} from 'libs/contracts/src/schema/calendar-update-emails';
import { PL_EVENT_CALENDAR_FOCUS_CODES, uniqueFilterValues } from 'libs/contracts/src/schema/pl-event-calendar';
import type { CalendarEmailStopScope } from '../activation-emails/activation-email-token.util';
import { PrismaService } from '../shared/prisma.service';
import { CalendarKey, calendarKeyId } from './pl-event-calendar-recipients';
import { CALENDAR_FOLLOW_TYPES, SHARED_VISIBILITIES } from './pl-event-calendars.service';
import { EVENT_FOCUS_AREA_NAMES } from './pl-event-focus-areas';

type Db = Prisma.TransactionClient | PrismaService;

/** No setting row: weekly, the design's default. */
export const DEFAULT_CALENDAR_EMAIL_FREQUENCY: CalendarEmailFrequency = 'WEEKLY';

export type CalendarLinkAction = 'read' | 'stop' | 'resume';

export type CalendarLinkResult = {
  email: string | null;
  scope: 'calendar' | 'all';
  calendarName: string | null;
  calendarUpdateEmailsEnabled: boolean;
  frequency: CalendarEmailFrequency | null;
};

/** The name a calendar email shows for one calendar: the focus area's, the city, or the calendar's own name. */
export function calendarKeyName(
  key: Pick<CalendarKey, 'kind' | 'value'>,
  calendarNames: Map<string, string>
): string | null {
  if (key.kind === 'FOCUS_AREA') return EVENT_FOCUS_AREA_NAMES[key.value] ?? null;
  if (key.kind === 'CITY') return key.value;
  return calendarNames.get(key.value) ?? null;
}

/** Each member's frequency per calendar (`calendarKeyId`); a calendar without a row is weekly. */
export async function calendarEmailFrequencies(
  db: Db,
  memberUids: string[]
): Promise<Map<string, Map<string, CalendarEmailFrequency>>> {
  const rows = memberUids.length
    ? await db.pLEventCalendarEmailSetting.findMany({
        where: { memberUid: { in: memberUids } },
        select: { memberUid: true, calendarKind: true, calendarValue: true, frequency: true },
      })
    : [];
  const byMember = new Map<string, Map<string, CalendarEmailFrequency>>();
  for (const row of rows) {
    const map = byMember.get(row.memberUid) ?? new Map<string, CalendarEmailFrequency>();
    map.set(calendarKeyId({ kind: row.calendarKind as CalendarKey['kind'], value: row.calendarValue }), row.frequency);
    byMember.set(row.memberUid, map);
  }
  return byMember;
}

/**
 * The calendar emails' settings (LAB-3751): the member-wide switch on `NotificationSetting` (the footer "Unsubscribe";
 * no row means on, reads never create a row) and a frequency per calendar (`PLEventCalendarEmailSetting`, no row
 * means weekly). Prisma-only, so the settings routes and the public links use it without the events module.
 *
 * The calendars are the ones the member can open now, as "Your calendars" lists them: their own while its notices are
 * on (`ownerNotified`), then followed focus areas, cities and shared calendars. A follow of a calendar made private
 * again is not listed and sends nothing.
 */
@Injectable()
export class CalendarUpdateEmailPreferenceService {
  constructor(private readonly prisma: PrismaService) {}

  async isEnabled(memberUid: string, db: Db = this.prisma): Promise<boolean> {
    const setting = await db.notificationSetting.findUnique({
      where: { memberUid },
      select: { calendarUpdateEmailsEnabled: true },
    });
    return setting?.calendarUpdateEmailsEnabled ?? true;
  }

  /** The member's calendars with their frequency, in "Your calendars" order. */
  async calendars(memberUid: string, db: Db = this.prisma): Promise<CalendarEmailSettingsCalendar[]> {
    const [own, follows, frequencies] = await Promise.all([
      db.pLEventCalendar.findMany({
        where: { ownerUid: memberUid, ownerNotified: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { uid: true, name: true },
      }),
      db.follow.findMany({
        where: { memberUid, entityType: { in: CALENDAR_FOLLOW_TYPES } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { entityType: true, entityUid: true },
      }),
      calendarEmailFrequencies(db, [memberUid]),
    ]);
    const followedUids = follows.flatMap((f) =>
      f.entityType === FollowEntityType.EVENT_CALENDAR ? [f.entityUid] : []
    );
    const shared = followedUids.length
      ? await db.pLEventCalendar.findMany({
          where: { uid: { in: followedUids }, visibility: { in: SHARED_VISIBILITIES }, ownerUid: { not: memberUid } },
          select: { uid: true, name: true },
        })
      : [];
    const sharedByUid = new Map(shared.map((row) => [row.uid, row]));
    const focus = new Set(follows.filter((f) => f.entityType === FollowEntityType.FOCUS_AREA).map((f) => f.entityUid));
    const cities = uniqueFilterValues(
      follows.filter((f) => f.entityType === FollowEntityType.CITY).map((f) => f.entityUid)
    );

    const mine = frequencies.get(memberUid) ?? new Map<string, CalendarEmailFrequency>();
    const row = (kind: CalendarKey['kind'], value: string, name: string | null, own: boolean) => ({
      kind,
      value,
      name,
      own,
      frequency: mine.get(calendarKeyId({ kind, value })) ?? DEFAULT_CALENDAR_EMAIL_FREQUENCY,
    });
    return [
      ...own.map((calendar) => row('EVENT_CALENDAR', calendar.uid, calendar.name, true)),
      ...PL_EVENT_CALENDAR_FOCUS_CODES.filter((code) => focus.has(code)).map((code) =>
        row('FOCUS_AREA', code, EVENT_FOCUS_AREA_NAMES[code] ?? code, false)
      ),
      ...cities.map((city) => row('CITY', city, city, false)),
      ...followedUids.flatMap((uid) => {
        const calendar = sharedByUid.get(uid);
        return calendar ? [row('EVENT_CALENDAR', calendar.uid, calendar.name, false)] : [];
      }),
    ];
  }

  /** The settings as the signed-in GET route returns them; 404 for an unknown member. Never creates a row. */
  async get(memberUid: string, db: Db = this.prisma): Promise<CalendarUpdateEmailsSettingsResponse> {
    await this.findMember(memberUid, db);
    const [calendarUpdateEmailsEnabled, calendars] = await Promise.all([
      this.isEnabled(memberUid, db),
      this.calendars(memberUid, db),
    ]);
    return { memberUid, calendarUpdateEmailsEnabled, calendars };
  }

  /**
   * The PUT: `all` first (every listed calendar; unless OFF it also turns the emails back on), then single calendars,
   * then an explicit `calendarUpdateEmailsEnabled`. A calendar not in the list is a 400 and nothing is written.
   */
  async update(
    memberUid: string,
    body: UpdateCalendarUpdateEmailsSettings
  ): Promise<CalendarUpdateEmailsSettingsResponse> {
    return this.prisma.$transaction(async (tx) => {
      await this.findMember(memberUid, tx);
      const listed = await this.calendars(memberUid, tx);
      const known = new Set(listed.map((calendar) => calendarKeyId(calendar)));
      const unknown = (body.calendars ?? []).find((calendar) => !known.has(calendarKeyId(calendar)));
      if (unknown) throw new BadRequestException(`Not one of your calendars: ${unknown.kind} ${unknown.value}`);

      const changes = new Map<
        string,
        { kind: CalendarKey['kind']; value: string; frequency: CalendarEmailFrequency }
      >();
      if (body.all)
        listed.forEach((calendar) => changes.set(calendarKeyId(calendar), { ...calendar, frequency: body.all! }));
      (body.calendars ?? []).forEach((calendar) => changes.set(calendarKeyId(calendar), calendar));
      for (const change of changes.values()) await this.setFrequency(tx, memberUid, change, change.frequency, null);

      const enabled = body.calendarUpdateEmailsEnabled ?? (body.all && body.all !== 'OFF' ? true : undefined);
      if (enabled !== undefined) await this.setEnabled(tx, memberUid, enabled);
      return this.get(memberUid, tx);
    });
  }

  /**
   * A signed link (`read`, `stop`, `resume`). `all`: the member-wide switch. A calendar: its frequency; a stop keeps
   * what it turned off and the resume puts that back (weekly when nothing was kept). A calendar made private that the
   * member still follows works the same, unnamed (name null). A calendar the member no longer has (unfollowed, or their
   * own with notices off) changes nothing: name and frequency null.
   * 404 for an unknown member. A repeat succeeds.
   */
  async fromLink(
    memberUid: string,
    scope: CalendarEmailStopScope,
    action: CalendarLinkAction
  ): Promise<CalendarLinkResult> {
    return this.prisma.$transaction(async (tx) => {
      const member = await this.findMember(memberUid, tx);
      if (scope === 'all') {
        if (action !== 'read') await this.setEnabled(tx, memberUid, action === 'resume');
        return {
          email: member.email,
          scope: 'all',
          calendarName: null,
          calendarUpdateEmailsEnabled: await this.isEnabled(memberUid, tx),
          frequency: null,
        };
      }
      const listed = (await this.calendars(memberUid, tx)).find((row) => calendarKeyId(row) === calendarKeyId(scope));
      const setting = await tx.pLEventCalendarEmailSetting.findUnique({
        where: {
          memberUid_calendarKind_calendarValue: { memberUid, calendarKind: scope.kind, calendarValue: scope.value },
        },
        select: { frequency: true, frequencyBeforeStop: true },
      });
      // A calendar made private that the member still follows is not listed, and the email no longer names it, but
      // the stop in an older email still works: it is stored, unnamed, so the calendar stays off if it is shared again.
      // An own calendar has no Follow row: with its notices off it is not listed and nothing is stored.
      const stillFollowed =
        !listed &&
        (await tx.follow.count({
          where: { memberUid, entityType: scope.kind as FollowEntityType, entityUid: scope.value },
        })) > 0;
      const calendar: { name: string | null; frequency: CalendarEmailFrequency } | null =
        listed ??
        (stillFollowed ? { name: null, frequency: setting?.frequency ?? DEFAULT_CALENDAR_EMAIL_FREQUENCY } : null);
      let frequency: CalendarEmailFrequency | null = calendar?.frequency ?? null;
      if (calendar && action !== 'read') {
        if (action === 'stop' && calendar.frequency !== 'OFF') {
          frequency = await this.setFrequency(tx, memberUid, scope, 'OFF', calendar.frequency);
        } else if (action === 'resume' && calendar.frequency === 'OFF') {
          frequency = await this.setFrequency(
            tx,
            memberUid,
            scope,
            setting?.frequencyBeforeStop ?? DEFAULT_CALENDAR_EMAIL_FREQUENCY,
            null
          );
        }
      }
      return {
        email: member.email,
        scope: 'calendar',
        calendarName: calendar?.name ?? null,
        calendarUpdateEmailsEnabled: await this.isEnabled(memberUid, tx),
        frequency,
      };
    });
  }

  private async setFrequency(
    tx: Prisma.TransactionClient,
    memberUid: string,
    key: Pick<CalendarKey, 'kind' | 'value'>,
    frequency: CalendarEmailFrequency,
    frequencyBeforeStop: CalendarEmailFrequency | null
  ): Promise<CalendarEmailFrequency> {
    const data = {
      frequency: frequency as PLEventCalendarEmailFrequency,
      frequencyBeforeStop: frequencyBeforeStop as PLEventCalendarEmailFrequency | null,
    };
    const row = await tx.pLEventCalendarEmailSetting.upsert({
      where: { memberUid_calendarKind_calendarValue: { memberUid, calendarKind: key.kind, calendarValue: key.value } },
      update: data,
      create: { memberUid, calendarKind: key.kind, calendarValue: key.value, ...data },
      select: { frequency: true },
    });
    return row.frequency;
  }

  private async setEnabled(tx: Prisma.TransactionClient, memberUid: string, enabled: boolean): Promise<void> {
    await tx.notificationSetting.upsert({
      where: { memberUid },
      update: { calendarUpdateEmailsEnabled: enabled },
      create: { memberUid, calendarUpdateEmailsEnabled: enabled },
      select: { calendarUpdateEmailsEnabled: true },
    });
  }

  private async findMember(memberUid: string, db: Db): Promise<{ uid: string; email: string | null }> {
    const member = await db.member.findUnique({ where: { uid: memberUid }, select: { uid: true, email: true } });
    if (!member) throw new NotFoundException(`Member with uid '${memberUid}' not found`);
    return member;
  }
}
