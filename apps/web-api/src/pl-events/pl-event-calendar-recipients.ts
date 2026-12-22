import { FollowEntityType, PLEventCalendarVisibility, Prisma } from '@prisma/client';
import { CalendarFilters, followToFilters, matchesCalendar } from 'libs/contracts/src/pl-event-calendar-match';
import { directoryVisibleMemberWhere } from '../members/member-visibility';
import type { CalendarChange } from './pl-event-calendar-changes';

type Db = Prisma.TransactionClient;

const hasFilters = ({ focus, city, host, topic }: CalendarFilters) =>
  [focus, city, host, topic].some((values) => values.length > 0);

/**
 * Who hears about each change (LAB-3751), in the order of `changes`: the members who follow a matching focus area, city
 * or shared calendar, and the owners of matching calendars who have not turned theirs off. One set per change, so a
 * member with three matching calendars is in it once.
 *
 * A calendar matches on the event as it was or as it is, so the followers of the city it left hear of the move.
 * Never in it: the event's own people, members the directory does not show, deleted or Rejected ones, and anyone who
 * subscribed after `detectedAt`.
 */
export async function calendarChangeRecipients(
  db: Db,
  changes: CalendarChange[],
  detectedAt: Date
): Promise<Set<string>[]> {
  const matches = (change: CalendarChange, filters: CalendarFilters) =>
    // Empty filters match every event: a calendar always has one value, so such a row is broken, not "everything".
    hasFilters(filters) &&
    [change.before, change.after].some((state) => !!state && matchesCalendar(state.facets, filters));

  const [calendars, targets] = await Promise.all([
    db.pLEventCalendar.findMany({
      where: { createdAt: { lte: detectedAt } },
      select: {
        uid: true,
        ownerUid: true,
        ownerNotified: true,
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
      owners: matching.filter((calendar) => calendar.ownerNotified).map((calendar) => calendar.ownerUid),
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
          createdAt: { lte: detectedAt },
          OR: [FollowEntityType.FOCUS_AREA, FollowEntityType.CITY, FollowEntityType.EVENT_CALENDAR].map(
            (entityType) => ({ entityType, entityUid: { in: uidsOf(entityType) } })
          ),
        },
        select: { memberUid: true, entityType: true, entityUid: true },
      })
    : [];
  const ownerOf = new Map(calendars.map((calendar) => [calendar.uid, calendar.ownerUid]));
  const followers = new Map<string, string[]>();
  for (const follow of follows) {
    // An owner's choice is `ownerNotified`; a stray follow of their own calendar must not bring the notices back.
    if (follow.entityType === FollowEntityType.EVENT_CALENDAR && ownerOf.get(follow.entityUid) === follow.memberUid) {
      continue;
    }
    followers.set(followKey(follow), [...(followers.get(followKey(follow)) ?? []), follow.memberUid]);
  }

  const candidates = perChange.map(({ change, owners, followed }) => {
    const members = new Set([...owners, ...followed.flatMap((target) => followers.get(followKey(target)) ?? [])]);
    change.ownMemberUids.forEach((uid) => members.delete(uid));
    return members;
  });
  const all = [...new Set(candidates.flatMap((members) => [...members]))];
  if (!all.length) return candidates;
  const allowed = await db.member.findMany({
    where: {
      uid: { in: all },
      deletedAt: null,
      AND: [directoryVisibleMemberWhere(), { OR: [{ accessLevel: null }, { accessLevel: { not: 'Rejected' } }] }],
    },
    select: { uid: true },
  });
  const allowedUids = new Set(allowed.map((member) => member.uid));
  return candidates.map((members) => new Set([...members].filter((uid) => allowedUids.has(uid))));
}
