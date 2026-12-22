import { PrismaClient } from '@prisma/client';

/**
 * Free "the team is alive" signals read from the directory DB (LAB-3567, design D4 step 1).
 * Any one of them settles a team with a low score, so no website or AI call is made for it.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export type AliveSignalKind = 'news' | 'job' | 'profileEdit' | 'eventGuest' | 'affinityContact';

/** How recent each signal must be to count. */
export const ALIVE_SIGNAL_WINDOW_DAYS: Readonly<Record<AliveSignalKind, number>> = Object.freeze({
  news: 180,
  job: 60,
  profileEdit: 180,
  eventGuest: 365,
  affinityContact: 180,
});

/** The score a team with an alive signal gets. */
export const ALIVE_SIGNAL_SCORE = 5;

export type AliveSignal = { kind: AliveSignalKind; at: Date };

type Db = Pick<PrismaClient, 'teamNewsItem' | 'jobOpening' | 'teamActivity' | 'pLEventGuest' | 'affinityCompany'>;

/**
 * The newest alive signal per team, for the teams that have one. One query per signal type. `windowDays`,
 * when given, replaces every per-kind window (the dead-website rule looks back 365 days for any kind).
 */
export async function findAliveSignals(
  db: Db,
  teamUids: string[],
  now = new Date(),
  windowDays?: number
): Promise<Map<string, AliveSignal>> {
  const cutoff = (kind: AliveSignalKind) =>
    new Date(now.getTime() - (windowDays ?? ALIVE_SIGNAL_WINDOW_DAYS[kind]) * DAY_MS);
  const result = new Map<string, AliveSignal>();
  if (teamUids.length === 0) return result;

  const keep = (teamUid: string | null, kind: AliveSignalKind, at: Date | null) => {
    if (!teamUid || !at) return;
    const current = result.get(teamUid);
    if (!current || at > current.at) result.set(teamUid, { kind, at });
  };

  const [news, jobs, edits, guests, affinity] = await Promise.all([
    db.teamNewsItem.groupBy({
      by: ['teamUid'],
      where: { teamUid: { in: teamUids }, eventDate: { gte: cutoff('news'), lte: now } },
      _max: { eventDate: true },
    }),
    db.jobOpening.groupBy({
      by: ['teamUid'],
      where: { teamUid: { in: teamUids }, lastSeenLive: { gte: cutoff('job') } },
      _max: { lastSeenLive: true },
    }),
    db.teamActivity.findMany({
      where: { teamUid: { in: teamUids }, profileUpdatedAt: { gte: cutoff('profileEdit') } },
      select: { teamUid: true, profileUpdatedAt: true },
    }),
    db.pLEventGuest.groupBy({
      by: ['teamUid'],
      where: { teamUid: { in: teamUids }, createdAt: { gte: cutoff('eventGuest') } },
      _max: { createdAt: true },
    }),
    db.affinityCompany.findMany({
      where: { teamUid: { in: teamUids }, lastContactAt: { gte: cutoff('affinityContact') } },
      select: { teamUid: true, lastContactAt: true },
    }),
  ]);

  for (const row of news) keep(row.teamUid, 'news', row._max.eventDate);
  for (const row of jobs) keep(row.teamUid, 'job', row._max.lastSeenLive);
  for (const row of edits) keep(row.teamUid, 'profileEdit', row.profileUpdatedAt);
  for (const row of guests) keep(row.teamUid, 'eventGuest', row._max.createdAt);
  for (const row of affinity) keep(row.teamUid, 'affinityContact', row.lastContactAt);
  return result;
}
