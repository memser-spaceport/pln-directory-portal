import { Prisma } from '@prisma/client';
import type { HostLinksBackfillCounts } from 'libs/contracts/src/schema/pl-event-host-links-backfill';
import { VISIBLE_PL_EVENT_WHERE } from './pl-event-visibility';

/**
 * LAB-3681: the events the host-link backfill runs on: the ones whose named members are "going" (approved, not
 * deleted, with a gathering, as `syncNamedGuests` decides) and that have not ended. With `eventUids`, only those.
 */
export function hostLinksBackfillWhere(now: Date, eventUids?: string[]): Prisma.PLEventWhereInput {
  return {
    ...VISIBLE_PL_EVENT_WHERE,
    locationUid: { not: null },
    endDate: { gte: now },
    ...(eventUids ? { uid: { in: eventUids } } : {}),
  };
}

/** What the backfill compares before and after one event's sync: its links and its guest rows. */
export type HostLinkState = {
  links: Array<{ uid: string }>;
  guests: Array<{
    uid: string;
    associationUid: string | null;
    locationUid: string;
    isHost: boolean;
    isSpeaker: boolean;
    isSponsor: boolean;
  }>;
};

export const NO_HOST_LINK_CHANGES: HostLinksBackfillCounts = {
  linksAdded: 0,
  linksRemoved: 0,
  guestRowsAdded: 0,
  guestRowsRemoved: 0,
  guestRowsUpdated: 0,
};

/** The rows added, removed and (guest rows only) changed between two states of one event. */
export function hostLinkChanges(before: HostLinkState, after: HostLinkState): HostLinksBackfillCounts {
  const uids = (rows: Array<{ uid: string }>) => new Set(rows.map((row) => row.uid));
  const added = <T extends { uid: string }>(from: T[], to: T[]) => {
    const old = uids(from);
    return to.filter((row) => !old.has(row.uid)).length;
  };
  const guestBefore = new Map(before.guests.map((row) => [row.uid, row]));
  const guestRowsUpdated = after.guests.filter((row) => {
    const old = guestBefore.get(row.uid);
    return (
      !!old &&
      (old.associationUid !== row.associationUid ||
        old.locationUid !== row.locationUid ||
        old.isHost !== row.isHost ||
        old.isSpeaker !== row.isSpeaker ||
        old.isSponsor !== row.isSponsor)
    );
  }).length;
  return {
    linksAdded: added(before.links, after.links),
    linksRemoved: added(after.links, before.links),
    guestRowsAdded: added(before.guests, after.guests),
    guestRowsRemoved: added(after.guests, before.guests),
    guestRowsUpdated,
  };
}

export function hasHostLinkChanges(changes: HostLinksBackfillCounts): boolean {
  return Object.values(changes).some((count) => count > 0);
}
