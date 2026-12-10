import { Prisma } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { teamImpactOrder } from './team-impact-order';

interface Input<T extends { uid: string }> {
  prisma: Pick<PrismaService, 'team' | '$queryRaw'>;
  where: Prisma.TeamWhereInput;
  skip: number;
  take: number;
  loadTeams: (uids: string[]) => Promise<T[]>;
}

/** The page of `where`'s teams in impact order, and how many teams `where` matches. */
export async function teamImpactPage<T extends { uid: string }>(input: Input<T>): Promise<[T[], number]> {
  const { prisma, where, skip, take, loadTeams } = input;
  const matching = await prisma.team.findMany({ where, select: { uid: true } });
  const uids = matching.map((team) => team.uid);
  const pageUids = await teamImpactOrder({ prisma, uids, skip, take, now: new Date() });
  const teams = await loadTeams(pageUids);
  const byUid = new Map(teams.map((team) => [team.uid, team]));
  const ordered = pageUids.map((uid) => byUid.get(uid)).filter((team): team is T => Boolean(team));
  return [ordered, uids.length];
}
