import { Prisma } from '@prisma/client';

/** The one gathering for an online event and for an event with no city. Attendance is stored on a gathering. */
export const ONLINE_GATHERING_NAME = 'Online';

type LocationStore = {
  pLEventLocation: {
    findFirst: (args: Prisma.PLEventLocationFindFirstArgs) => Promise<{ uid: string; timezone: string | null } | null>;
    create: (args: Prisma.PLEventLocationCreateArgs) => Promise<{ uid: string; timezone: string | null }>;
  };
};

export function isOnlineGatheringName(name: string | null | undefined): boolean {
  return (name ?? '').trim().toLowerCase() === ONLINE_GATHERING_NAME.toLowerCase();
}

/** The shared gathering, reused when it already exists. */
export async function ensureOnlineGathering(
  db: LocationStore
): Promise<{ uid: string; timezone: string | null }> {
  const existing = await db.pLEventLocation.findFirst({
    where: {
      location: { equals: ONLINE_GATHERING_NAME, mode: 'insensitive' },
      isDeleted: false,
    },
    orderBy: { createdAt: 'asc' },
    select: { uid: true, timezone: true },
  });
  if (existing) return existing;
  return db.pLEventLocation.create({
    data: { location: ONLINE_GATHERING_NAME },
    select: { uid: true, timezone: true },
  });
}
