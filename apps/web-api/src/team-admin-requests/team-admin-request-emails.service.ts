import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../shared/prisma.service';
import { AwsService } from '../utils/aws/aws.service';
import { defaultMemberServicesFrom } from '../utils/email/member-services-from';
import { joinedAtOnTeam } from './joined-at';
import {
  AskedEmailInput,
  renderAnsweredEmail,
  renderAskedEmail,
  RenderedEmail,
  ReviewerRole,
} from './team-admin-request-email';

/** Off unless `true`, in any letter case and spacing: SSM may hold `True`. `IS_EMAIL_ENABLED` still applies. */
export function areTeamAdminRequestEmailsEnabled(): boolean {
  return process.env.TEAM_ADMIN_REQUEST_EMAILS_ENABLED?.trim().toLowerCase() === 'true';
}

/** A reviewer to mail, and why they are one. */
export type RequestMailTo = { uid: string; role: ReviewerRole };

const ADDRESS_SELECT = { uid: true, name: true, email: true, hasInactiveEmail: true, deletedAt: true } as const;
type Recipient = { uid: string; name: string; email: string | null; hasInactiveEmail: boolean; deletedAt: Date | null };

/**
 * The emails of the Team Admin requests (LAB-3815). Call it after the commit and do not await it in a request: it never
 * throws, and a failed email changes nothing.
 */
@Injectable()
export class TeamAdminRequestEmailsService {
  private readonly logger = new Logger(TeamAdminRequestEmailsService.name);

  constructor(private readonly prisma: PrismaService, private readonly aws: AwsService) {}

  /** One email to each reviewer, so nobody sees the other addresses. */
  async asked(requestUid: string, reviewers: RequestMailTo[]): Promise<void> {
    await this.guarded(requestUid, async () => {
      const request = await this.prisma.teamAdminRequest.findUnique({
        where: { uid: requestUid },
        select: {
          teamUid: true,
          team: { select: { uid: true, name: true } },
          member: {
            select: {
              uid: true,
              name: true,
              image: { select: { url: true } },
              teamMemberRoles: { select: { teamUid: true, role: true } },
            },
          },
        },
      });
      if (!request) return;
      const role = request.member.teamMemberRoles.find((item) => item.teamUid === request.teamUid);
      const joinedAt = await joinedAtOnTeam(this.prisma, request.teamUid, [request.member.uid]);
      const input: Omit<AskedEmailInput, 'to' | 'reviewer'> = {
        requestUid,
        team: request.team,
        member: {
          uid: request.member.uid,
          name: request.member.name,
          imageUrl: request.member.image?.url ?? null,
          role: role?.role ?? null,
          joinedAt: joinedAt.get(request.member.uid) ?? null,
        },
      };
      const roles = new Map(reviewers.map(({ uid, role }) => [uid, role]));
      const people = await this.prisma.member.findMany({
        where: { uid: { in: [...roles.keys()] } },
        select: ADDRESS_SELECT,
      });
      for (const to of people) {
        const reviewer = roles.get(to.uid);
        if (reviewer) await this.send(requestUid, to, renderAskedEmail({ ...input, to, reviewer }));
      }
    });
  }

  /** The answer, to the member who asked. */
  async answered(requestUid: string): Promise<void> {
    await this.guarded(requestUid, async () => {
      const request = await this.prisma.teamAdminRequest.findUnique({
        where: { uid: requestUid },
        select: {
          status: true,
          team: { select: { uid: true, name: true } },
          member: { select: ADDRESS_SELECT },
          decidedBy: { select: { name: true } },
        },
      });
      if (!request || (request.status !== 'APPROVED' && request.status !== 'DECLINED')) return;
      const email = renderAnsweredEmail({
        approved: request.status === 'APPROVED',
        team: request.team,
        to: request.member,
        reviewerName: request.decidedBy?.name ?? null,
      });
      await this.send(requestUid, request.member, email);
    });
  }

  private async guarded(requestUid: string, run: () => Promise<void>): Promise<void> {
    if (!areTeamAdminRequestEmailsEnabled()) return;
    try {
      await run();
    } catch (error) {
      this.logger.error(`Team admin request ${requestUid}: email not prepared (${errorName(error)})`);
    }
  }

  private async send(requestUid: string, to: Recipient, email: RenderedEmail): Promise<void> {
    if (!to.email || to.hasInactiveEmail || to.deletedAt) return;
    try {
      await this.aws.sendHtmlEmail({ from: defaultMemberServicesFrom(), to: [to.email], ...email });
    } catch (error) {
      this.logger.error(`Team admin request ${requestUid}: email to member ${to.uid} failed (${errorName(error)})`);
    }
  }
}

/** The code or the name only: the message of an SES error can hold the address. */
function errorName(error: unknown): string {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  return String(code ?? name ?? 'unknown error');
}
