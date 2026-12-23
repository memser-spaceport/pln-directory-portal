import { BadRequestException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { FollowEntityType, PLEventCalendarVisibility, Prisma } from '@prisma/client';
import {
  PL_EVENT_CALENDAR_FOCUS_CODES,
  PL_EVENT_CALENDARS_PER_MEMBER_MAX,
  PL_EVENT_CITY_FOLLOWS_PER_MEMBER_MAX,
  PLEventCalendarCreateBody,
  PLEventCalendarFollowBody,
  PLEventCalendarPatchBody,
  ResponseDeletePLEventCalendar,
  ResponseMyPLEventCalendars,
  ResponsePLEventCalendar,
  ResponsePLEventCalendarFollow,
  ResponsePLEventFacets,
  uniqueFilterValues,
} from 'libs/contracts/src/schema/pl-event-calendar';
import { directoryVisibleMemberWhere } from '../members/member-visibility';
import { PrismaService } from '../shared/prisma.service';
import { eventFacets, EVENT_FACETS_SELECT } from './pl-event-facets';
import { VISIBLE_PL_EVENT_WHERE } from './pl-event-visibility';

/** The signed-in member reading, or null signed out. */
export type CalendarViewer = { uid: string } | null;

/** The Follow entity types this feature writes. Team follows stay in `FollowsService`. */
export const CALENDAR_FOLLOW_TYPES: FollowEntityType[] = [
  FollowEntityType.FOCUS_AREA,
  FollowEntityType.CITY,
  FollowEntityType.EVENT_CALENDAR,
];

/** Calendars another member can see and follow. */
export const SHARED_VISIBILITIES: PLEventCalendarVisibility[] = [
  PLEventCalendarVisibility.MEMBERS,
  PLEventCalendarVisibility.LINK,
];

const CALENDAR_SELECT = {
  uid: true,
  ownerUid: true,
  name: true,
  description: true,
  focus: true,
  city: true,
  host: true,
  topic: true,
  visibility: true,
  ownerNotified: true,
  createdAt: true,
  updatedAt: true,
  owner: { select: { uid: true, name: true, image: { select: { url: true } } } },
};

type CalendarRow = Prisma.PLEventCalendarGetPayload<{ select: typeof CALENDAR_SELECT }>;

/**
 * A calendar's uid is the only secret of a LINK calendar, so it is 16 random bytes (128 bits) in base64url: 22
 * URL-safe characters. Prisma's `cuid()` default is mostly a timestamp and a counter, so the service always sets it.
 */
export function newCalendarUid(): string {
  return randomBytes(16).toString('base64url');
}

type Tx = Prisma.TransactionClient;

/** One answer for "no such calendar" and "not yours to see": it names nothing. */
const notFound = () => new NotFoundException('Calendar not found');

/**
 * Who may read a calendar (LAB-3664): its owner always; PRIVATE no one else (404, as if it did not exist); MEMBERS any
 * signed-in member (401 signed out); LINK anyone.
 */
export function assertCanReadCalendar(
  calendar: { ownerUid: string; visibility: PLEventCalendarVisibility },
  viewer: CalendarViewer
): void {
  if (viewer && viewer.uid === calendar.ownerUid) return;
  if (calendar.visibility === PLEventCalendarVisibility.PRIVATE) throw notFound();
  if (calendar.visibility === PLEventCalendarVisibility.MEMBERS && !viewer) {
    throw new UnauthorizedException('Sign in to see this calendar');
  }
}

/**
 * Custom event calendars and the follows of focus areas, cities and shared calendars (LAB-3664). It stores and
 * guards the filters: the frontend runs the All Events filter over them for counts and dates, and
 * `PLEventCalendarScanService` matches them for notices (LAB-3751).
 */
@Injectable()
export class PLEventCalendarsService {
  constructor(private readonly prisma: PrismaService) {}

  /** The cities and hosts a calendar can filter by, from every visible event whatever its date (LAB-3712). */
  async facets(): Promise<ResponsePLEventFacets> {
    const events = await this.prisma.pLEvent.findMany({
      where: { ...VISIBLE_PL_EVENT_WHERE },
      select: EVENT_FACETS_SELECT,
    });
    return eventFacets(events);
  }

  /** The "Your calendars" lists. A followed calendar that is private again, or gone, is left out. */
  async listMine(memberUid: string): Promise<ResponseMyPLEventCalendars> {
    const [created, follows] = await Promise.all([
      this.prisma.pLEventCalendar.findMany({
        where: { ownerUid: memberUid },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: CALENDAR_SELECT,
      }),
      this.prisma.follow.findMany({
        where: { memberUid, entityType: { in: CALENDAR_FOLLOW_TYPES } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { entityType: true, entityUid: true },
      }),
    ]);

    const followedFocus = new Set(
      follows.filter((f) => f.entityType === FollowEntityType.FOCUS_AREA).map((f) => f.entityUid)
    );
    const calendarUids = follows
      .filter((f) => f.entityType === FollowEntityType.EVENT_CALENDAR)
      .map((f) => f.entityUid);
    const sharedRows = calendarUids.length
      ? await this.prisma.pLEventCalendar.findMany({
          where: { uid: { in: calendarUids }, visibility: { in: SHARED_VISIBILITIES }, ownerUid: { not: memberUid } },
          select: CALENDAR_SELECT,
        })
      : [];
    const sharedByUid = new Map(sharedRows.map((row) => [row.uid, row]));
    const shared = calendarUids.map((uid) => sharedByUid.get(uid)).filter((row): row is CalendarRow => !!row);

    const visibleOwners = await this.visibleOwnerUids([...created, ...shared]);
    const viewer = { uid: memberUid };
    return {
      created: created.map((row) => this.toCalendar(row, viewer, false, visibleOwners)),
      followed: {
        focusAreas: PL_EVENT_CALENDAR_FOCUS_CODES.filter((code) => followedFocus.has(code)),
        // One per city ignoring case, even if two spellings were stored by a race.
        cities: uniqueFilterValues(
          follows.filter((f) => f.entityType === FollowEntityType.CITY).map((f) => f.entityUid)
        ),
        calendars: shared.map((row) => this.toCalendar(row, viewer, true, visibleOwners)),
      },
    };
  }

  /** At most `PL_EVENT_CALENDARS_PER_MEMBER_MAX` per member, counted under a lock on the member's row. */
  async create(memberUid: string, body: PLEventCalendarCreateBody): Promise<ResponsePLEventCalendar> {
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "uid" FROM "Member" WHERE "uid" = ${memberUid} FOR UPDATE`;
      const owned = await tx.pLEventCalendar.count({ where: { ownerUid: memberUid } });
      if (owned >= PL_EVENT_CALENDARS_PER_MEMBER_MAX) {
        throw new BadRequestException(`You can have at most ${PL_EVENT_CALENDARS_PER_MEMBER_MAX} calendars`);
      }
      return tx.pLEventCalendar.create({
        data: {
          uid: newCalendarUid(),
          ownerUid: memberUid,
          name: body.name,
          description: body.description,
          ...body.filters,
          visibility: body.visibility,
        },
        select: CALENDAR_SELECT,
      });
    });
    return this.present(row, { uid: memberUid }, false);
  }

  async read(uid: string, viewer: CalendarViewer): Promise<ResponsePLEventCalendar> {
    const row = await this.prisma.pLEventCalendar.findUnique({ where: { uid }, select: CALENDAR_SELECT });
    if (!row) throw notFound();
    assertCanReadCalendar(row, viewer);
    const followed =
      !!viewer && viewer.uid !== row.ownerUid
        ? !!(await this.prisma.follow.findFirst({
            where: { memberUid: viewer.uid, entityType: FollowEntityType.EVENT_CALENDAR, entityUid: uid },
            select: { uid: true },
          }))
        : false;
    return this.present(row, viewer, followed);
  }

  /** The owner's edit. Anyone else gets 404, so the uid of a private calendar is not confirmed. */
  async update(uid: string, memberUid: string, body: PLEventCalendarPatchBody): Promise<ResponsePLEventCalendar> {
    await this.findOwned(uid, memberUid);
    const row = await this.prisma.pLEventCalendar.update({
      where: { uid },
      data: {
        name: body.name,
        description: body.description,
        ...(body.filters ?? {}),
        visibility: body.visibility,
      },
      select: CALENDAR_SELECT,
    });
    return this.present(row, { uid: memberUid }, false);
  }

  /** Deletes the calendar and every follow of it in one transaction. 404 for anyone but its owner. */
  async remove(uid: string, memberUid: string): Promise<ResponseDeletePLEventCalendar> {
    await this.findOwned(uid, memberUid);
    await this.prisma.$transaction(async (tx) => {
      await tx.follow.deleteMany({ where: { entityType: FollowEntityType.EVENT_CALENDAR, entityUid: uid } });
      await tx.pLEventCalendarEmailSetting.deleteMany({
        where: { calendarKind: FollowEntityType.EVENT_CALENDAR, calendarValue: uid },
      });
      await tx.pLEventCalendar.deleteMany({ where: { uid, ownerUid: memberUid } });
    });
    return { uid, deleted: true };
  }

  /**
   * Idempotent. A city is one follow whatever its case; the first spelling is kept and returned; at most
   * `PL_EVENT_CITY_FOLLOWS_PER_MEMBER_MAX` cities per member. A calendar must be the member's own or another member's
   * MEMBERS or LINK calendar, else 404. Your own is followed from the start (LAB-3751), and has no follow row.
   *
   * The row is written with `createMany({ skipDuplicates })` (`ON CONFLICT DO NOTHING`), so two parallel follows of
   * one key both answer `following: true`: Prisma 4.4's `upsert` reads, then inserts, and the second insert fails.
   */
  async follow(memberUid: string, target: PLEventCalendarFollowBody): Promise<ResponsePLEventCalendarFollow> {
    if (target.type === 'EVENT_CALENDAR') {
      const calendar = await this.prisma.pLEventCalendar.findUnique({
        where: { uid: target.value },
        select: { ownerUid: true, visibility: true },
      });
      if (calendar?.ownerUid === memberUid) {
        await this.setOwnerNotified(target.value, memberUid, true);
        return { following: true, type: target.type, value: target.value };
      }
      // Private and unknown give one answer.
      if (!calendar || calendar.visibility === PLEventCalendarVisibility.PRIVATE) throw notFound();
    }
    if (target.type === 'CITY') {
      const value = await this.prisma.$transaction((tx) => this.followCity(tx, memberUid, target.value));
      return { following: true, type: target.type, value };
    }
    await this.insertFollow(this.prisma, memberUid, FollowEntityType[target.type], target.value);
    return { following: true, type: target.type, value: target.value };
  }

  /**
   * Under a lock on the member's row, as the calendar cap: the city cap and the one-row-per-city rule are checked
   * against the member's committed follows. Answers the stored spelling.
   */
  private async followCity(tx: Tx, memberUid: string, city: string): Promise<string> {
    await tx.$queryRaw`SELECT "uid" FROM "Member" WHERE "uid" = ${memberUid} FOR UPDATE`;
    const followed = await this.cityFollows(tx, memberUid);
    const key = city.toLowerCase();
    const existing = followed.find((stored) => stored.toLowerCase() === key);
    if (existing !== undefined) return existing;
    if (followed.length >= PL_EVENT_CITY_FOLLOWS_PER_MEMBER_MAX) {
      throw new BadRequestException(`You can follow at most ${PL_EVENT_CITY_FOLLOWS_PER_MEMBER_MAX} cities`);
    }
    await this.insertFollow(tx, memberUid, FollowEntityType.CITY, city);
    // The earliest spelling is the one shown, should two spellings ever be stored.
    return (await this.cityFollows(tx, memberUid)).find((stored) => stored.toLowerCase() === key) ?? city;
  }

  /** Inserts the follow unless it exists: `ON CONFLICT DO NOTHING`, never a unique-key error. */
  private async insertFollow(db: Tx, memberUid: string, entityType: FollowEntityType, entityUid: string) {
    await db.follow.createMany({ data: [{ memberUid, entityType, entityUid }], skipDuplicates: true });
  }

  /**
   * Whether the owner gets notices about their own calendar (LAB-3751). Raw SQL, as Prisma would set `updatedAt`, which
   * everyone who opens the calendar reads. Does nothing to another member's calendar. Turning it on (from off) stores
   * when, for the email's cut-off (`calendarEmailSubscribedFrom`); a repeat keeps the first time.
   */
  private async setOwnerNotified(uid: string, ownerUid: string, notified: boolean): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "PLEventCalendar"
      SET "ownerNotifiedAt" = CASE
          WHEN ${notified}::boolean AND NOT "ownerNotified"
          THEN (${new Date().toISOString()}::timestamptz AT TIME ZONE 'UTC')
          ELSE "ownerNotifiedAt"
        END,
        "ownerNotified" = ${notified}
      WHERE "uid" = ${uid} AND "ownerUid" = ${ownerUid}`;
  }

  /**
   * Idempotent, and it never answers 404: any uid gets the same answer, so it confirms nothing. The calendar's email
   * frequency goes with the follow (LAB-3751): subscribing again starts at weekly, as the pages promise; the same for
   * the owner's own calendar.
   */
  async unfollow(memberUid: string, target: PLEventCalendarFollowBody): Promise<ResponsePLEventCalendarFollow> {
    if (target.type === 'EVENT_CALENDAR') await this.setOwnerNotified(target.value, memberUid, false);
    const entityType = FollowEntityType[target.type];
    const key = target.value.toLowerCase();
    const values =
      target.type === 'CITY'
        ? (await this.cityFollows(this.prisma, memberUid)).filter((stored) => stored.toLowerCase() === key)
        : [target.value];
    if (values.length) {
      await this.prisma.$transaction(async (tx) => {
        await tx.follow.deleteMany({ where: { memberUid, entityType, entityUid: { in: values } } });
        await tx.pLEventCalendarEmailSetting.deleteMany({
          where: { memberUid, calendarKind: entityType, calendarValue: { in: values } },
        });
      });
    }
    return { following: false, type: target.type, value: values[0] ?? target.value };
  }

  /** The member's followed cities as stored, earliest first. */
  private async cityFollows(db: Tx, memberUid: string): Promise<string[]> {
    const rows = await db.follow.findMany({
      where: { memberUid, entityType: FollowEntityType.CITY },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { entityUid: true },
    });
    return rows.map((row) => row.entityUid);
  }

  private async findOwned(uid: string, memberUid: string): Promise<void> {
    const row = await this.prisma.pLEventCalendar.findUnique({ where: { uid }, select: { ownerUid: true } });
    if (!row || row.ownerUid !== memberUid) throw notFound();
  }

  private async present(row: CalendarRow, viewer: CalendarViewer, followed: boolean): Promise<ResponsePLEventCalendar> {
    return this.toCalendar(row, viewer, followed, await this.visibleOwnerUids([row]));
  }

  /** The owners the directory shows, the rule the event contributors list uses. One query per response. */
  private async visibleOwnerUids(rows: CalendarRow[]): Promise<Set<string>> {
    const uids = [...new Set(rows.map((row) => row.ownerUid))];
    if (!uids.length) return new Set();
    const members = await this.prisma.member.findMany({
      where: { uid: { in: uids }, deletedAt: null, AND: [directoryVisibleMemberWhere()] },
      select: { uid: true },
    });
    return new Set(members.map((member) => member.uid));
  }

  private toCalendar(
    row: CalendarRow,
    viewer: CalendarViewer,
    followed: boolean,
    visibleOwners: Set<string>
  ): ResponsePLEventCalendar {
    const isOwner = !!viewer && viewer.uid === row.ownerUid;
    return {
      uid: row.uid,
      name: row.name,
      description: row.description,
      filters: { focus: row.focus, city: row.city, host: row.host, topic: row.topic },
      visibility: row.visibility,
      owner: visibleOwners.has(row.ownerUid)
        ? { uid: row.owner.uid, name: row.owner.name, image: row.owner.image?.url ?? null }
        : null,
      isOwner,
      // Callers pass true only for a viewer's follow of another member's calendar. An owner reads their own choice.
      isFollowed: isOwner ? row.ownerNotified : followed,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
