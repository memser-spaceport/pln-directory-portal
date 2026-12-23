import { FollowEntityType, PLEventCalendarVisibility, Prisma } from '@prisma/client';
import { CalendarFilters, followToFilters, matchesCalendar } from 'libs/contracts/src/pl-event-calendar-match';
import { directoryVisibleMemberWhere } from '../members/member-visibility';
import type { CalendarChange } from './pl-event-calendar-changes';

type Db = Prisma.TransactionClient;

type RecipientChange = Pick<CalendarChange, 'before' | 'after' | 'changedAt' | 'ownMemberUids'>;

/** One calendar that brought a change to a member: a followed focus area, city or shared calendar, or their own. */
export type CalendarKey = { kind: 'FOCUS_AREA' | 'CITY' | 'EVENT_CALENDAR'; value: string; own: boolean };

export const calendarKeyId = (key: Pick<CalendarKey, 'kind' | 'value'>) => `${key.kind}:${key.value}`;

const hasFilters = ({ focus, city, host, topic }: CalendarFilters) =>
  [focus, city, host, topic].some((values) => values.length > 0);

/**
 * Who hears about each change (LAB-3751), in the order of `changes`: the members who follow a matching focus area, city
 * or shared calendar, and the owners of matching calendars who have not turned theirs off. One set per change, so a
 * member with three matching calendars is in it once.
 *
 * A calendar matches on the event as it was or as it is, so the followers of the city it left hear of the move.
 * Never in it: the event's own people, members the directory does not show, deleted or Rejected ones, and anyone who
 * subscribed after the change was made (`changedAt`, not when the scan found it).
 *
 * `subscribedFrom` (the daily email, `calendarEmailSubscribedFrom`): also leaves out a follow made before it, and an
 * owner who turned notices on (or made the calendar) before it.
 */
export async function calendarChangeRecipients(
  db: Db,
  changes: RecipientChange[],
  options: { subscribedFrom?: Date } = {}
): Promise<Set<string>[]> {
  const matches = await calendarChangeMatches(db, changes, options);
  return matches.map((members) => new Set(members.keys()));
}

/**
 * `calendarChangeRecipients` with the calendars that brought each change to each member, for the calendar emails
 * (LAB-3751): the same rule, so the in-app notices and the emails never disagree on who hears of a change.
 */
export async function calendarChangeMatches(
  db: Db,
  changes: RecipientChange[],
  { subscribedFrom }: { subscribedFrom?: Date } = {}
): Promise<Map<string, CalendarKey[]>[]> {
  if (!changes.length) return [];
  const matches = (change: RecipientChange, filters: CalendarFilters) =>
    // Empty filters match every event: a calendar always has one value, so such a row is broken, not "everything".
    hasFilters(filters) &&
    [change.before, change.after].some((state) => !!state && matchesCalendar(state.facets, filters));

  const [calendars, targets] = await Promise.all([
    db.pLEventCalendar.findMany({
      select: {
        uid: true,
        ownerUid: true,
        ownerNotified: true,
        ownerNotifiedAt: true,
        createdAt: true,
        visibility: true,
        focus: true,
        city: true,
        host: true,
        topic: true,
      },
    }),
    // The distinct followed values, not every follow: the matcher picks the few whose followers are read.
    db.follow.groupBy({
      by: ['entityType', 'entityUid'],
      where: { entityType: { in: [FollowEntityType.FOCUS_AREA, FollowEntityType.CITY] } },
    }),
  ]);

  const followKey = (follow: { entityType: string; entityUid: string }) => `${follow.entityType}:${follow.entityUid}`;
  const perChange = changes.map((change) => {
    const matching = calendars.filter((calendar) => matches(change, calendar));
    // A calendar made private again keeps its follow rows, and they mean nothing until it is shared.
    const shared = matching.filter((calendar) => calendar.visibility !== PLEventCalendarVisibility.PRIVATE);
    return {
      change,
      owners: matching
        .filter(
          (calendar) =>
            calendar.ownerNotified &&
            calendar.createdAt <= change.changedAt &&
            (!subscribedFrom || (calendar.ownerNotifiedAt ?? calendar.createdAt) >= subscribedFrom)
        )
        .map((calendar) => ({ memberUid: calendar.ownerUid, key: ownKey(calendar.uid) })),
      followed: [
        ...targets.filter((target) => {
          const filters = followToFilters(target);
          return !!filters && matches(change, filters);
        }),
        ...shared.map((calendar) => ({ entityType: FollowEntityType.EVENT_CALENDAR, entityUid: calendar.uid })),
      ],
    };
  });

  const followed = new Map(perChange.flatMap((row) => row.followed.map((target) => [followKey(target), target])));
  const uidsOf = (entityType: FollowEntityType) =>
    [...followed.values()].filter((target) => target.entityType === entityType).map((target) => target.entityUid);
  const follows = followed.size
    ? await db.follow.findMany({
        where: {
          OR: [FollowEntityType.FOCUS_AREA, FollowEntityType.CITY, FollowEntityType.EVENT_CALENDAR].map(
            (entityType) => ({ entityType, entityUid: { in: uidsOf(entityType) } })
          ),
        },
        select: { memberUid: true, entityType: true, entityUid: true, createdAt: true },
      })
    : [];
  const ownerOf = new Map(calendars.map((calendar) => [calendar.uid, calendar.ownerUid]));
  const followers = new Map<
    string,
    { memberUid: string; entityType: FollowEntityType; entityUid: string; createdAt: Date }[]
  >();
  for (const follow of follows) {
    // An owner's choice is `ownerNotified`; a stray follow of their own calendar must not bring the notices back.
    if (follow.entityType === FollowEntityType.EVENT_CALENDAR && ownerOf.get(follow.entityUid) === follow.memberUid) {
      continue;
    }
    const others = followers.get(followKey(follow));
    if (others) others.push(follow);
    else followers.set(followKey(follow), [follow]);
  }

  const candidates = perChange.map(({ change, owners, followed }) => {
    const following = followed
      .flatMap((target) => followers.get(followKey(target)) ?? [])
      .filter(
        (follow) => follow.createdAt <= change.changedAt && (!subscribedFrom || follow.createdAt >= subscribedFrom)
      );
    const members = new Map<string, CalendarKey[]>();
    const add = (memberUid: string, key: CalendarKey) => {
      const keys = members.get(memberUid) ?? [];
      if (!keys.some((known) => calendarKeyId(known) === calendarKeyId(key))) keys.push(key);
      members.set(memberUid, keys);
    };
    owners.forEach(({ memberUid, key }) => add(memberUid, key));
    following.forEach((follow) =>
      add(follow.memberUid, { kind: follow.entityType as CalendarKey['kind'], value: follow.entityUid, own: false })
    );
    change.ownMemberUids.forEach((uid) => members.delete(uid));
    return members;
  });
  const allowed = await notifiable(db, [...new Set(candidates.flatMap((members) => [...members.keys()]))]);
  return candidates.map((members) => new Map([...members].filter(([uid]) => allowed.has(uid))));
}

const ownKey = (uid: string): CalendarKey => ({ kind: 'EVENT_CALENDAR', value: uid, own: true });

/** Those of `uids` the directory shows: not deleted, not Rejected. */
async function notifiable(db: Db, uids: string[]): Promise<Set<string>> {
  if (!uids.length) return new Set();
  const members = await db.member.findMany({
    where: {
      uid: { in: uids },
      deletedAt: null,
      AND: [directoryVisibleMemberWhere(), { OR: [{ accessLevel: null }, { accessLevel: { not: 'Rejected' } }] }],
    },
    select: { uid: true },
  });
  return new Set(members.map((member) => member.uid));
}

/** Those of `uids` who may be told and still have a calendar that tells them something: for a summary sent late. */
export async function membersWithCalendars(db: Db, uids: string[]): Promise<Set<string>> {
  const allowed = await notifiable(db, uids);
  if (!allowed.size) return allowed;
  const memberUid = { in: [...allowed] };
  const [owned, follows] = await Promise.all([
    db.pLEventCalendar.findMany({
      where: { ownerUid: memberUid, ownerNotified: true },
      select: { ownerUid: true },
    }),
    db.follow.findMany({
      where: {
        memberUid,
        entityType: { in: [FollowEntityType.FOCUS_AREA, FollowEntityType.CITY, FollowEntityType.EVENT_CALENDAR] },
      },
      select: { memberUid: true, entityType: true, entityUid: true },
    }),
  ]);
  const calendarUids = follows.flatMap((row) =>
    row.entityType === FollowEntityType.EVENT_CALENDAR ? [row.entityUid] : []
  );
  const shared = await db.pLEventCalendar.findMany({
    where: { uid: { in: calendarUids }, visibility: { not: PLEventCalendarVisibility.PRIVATE } },
    select: { uid: true, ownerUid: true },
  });
  const ownerOf = new Map(shared.map((calendar) => [calendar.uid, calendar.ownerUid]));
  const following = follows.filter((row) => {
    if (row.entityType !== FollowEntityType.EVENT_CALENDAR) return true;
    const ownerUid = ownerOf.get(row.entityUid);
    return !!ownerUid && ownerUid !== row.memberUid;
  });
  return new Set([...owned.map((row) => row.ownerUid), ...following.map((row) => row.memberUid)]);
}
