import { Prisma } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { memberImpactOrder } from './member-impact-order';

interface Input<T extends { uid: string }> {
  prisma: Pick<PrismaService, 'member' | '$queryRaw'>;
  where: Prisma.MemberWhereInput;
  skip: number;
  take: number;
  loadMembers: (uids: string[]) => Promise<T[]>;
}

/** The page of `where`'s members in impact order, and how many members `where` matches. */
export async function memberImpactPage<T extends { uid: string }>(input: Input<T>): Promise<[T[], number]> {
  const { prisma, where, skip, take, loadMembers } = input;
  const matching = await prisma.member.findMany({ where, select: { uid: true } });
  const uids = matching.map((member) => member.uid);
  const pageUids = await memberImpactOrder({ prisma, uids, skip, take, now: new Date() });
  const members = await loadMembers(pageUids);
  const byUid = new Map(members.map((member) => [member.uid, member]));
  const ordered = pageUids.map((uid) => byUid.get(uid)).filter((member): member is T => Boolean(member));
  return [ordered, uids.length];
}
