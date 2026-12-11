import { NotFoundException } from '@nestjs/common';
import { JobOpeningStatus } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { HIDDEN_JOB_OPENING_STATUSES } from './job-openings-query.service';

export type ResolvedJobOpening = {
  uid: string;
  roleTitle: string;
  sourceLink: string | null;
  status: JobOpeningStatus;
  teamUid: string | null;
  team: {
    uid: string;
    name: string;
    jobReferEmail: string | null;
    jobReferCcEmails: string[];
    hasInactiveLeadEmails: boolean;
  };
};

export function parseJobReferCcEmails(emails: string[] | null | undefined): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of emails ?? []) {
    const email = raw.trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    result.push(email);
  }
  return result;
}

export async function resolveVisibleJobOpening(prisma: PrismaService, jobUid: string): Promise<ResolvedJobOpening> {
  const jobOpening = await prisma.jobOpening.findUnique({
    where: { uid: jobUid },
    select: {
      uid: true,
      roleTitle: true,
      sourceLink: true,
      status: true,
      inactiveAt: true,
      teamUid: true,
      team: {
        select: { uid: true, name: true, jobReferEmail: true, jobReferCcEmails: true, hasInactiveLeadEmails: true },
      },
    },
  });
  if (
    !jobOpening ||
    !jobOpening.team ||
    jobOpening.inactiveAt ||
    HIDDEN_JOB_OPENING_STATUSES.includes(jobOpening.status)
  ) {
    throw new NotFoundException('Job opening not found');
  }
  const { inactiveAt: _inactiveAt, ...visible } = jobOpening;
  return { ...visible, team: jobOpening.team };
}
