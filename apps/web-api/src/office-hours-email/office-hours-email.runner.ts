import { Injectable, Logger } from '@nestjs/common';
import type {
  OfficeHoursEmailRunResponse,
  OfficeHoursRunMemberStatus,
} from 'libs/contracts/src/schema/office-hours-email';
import {
  ActivationEmailService,
  activationPreviewStopUrl,
  activationStopUrl,
  renderActivationEmail,
  type ActivationEmailInput,
  type ActivationEmailResult,
} from '../activation-emails/activation-email.service';
import { OFFICE_HOURS_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import { AccessControlV2Service } from '../access-control-v2/services/access-control-v2.service';
import { hasActivationEmailTokenSecret } from '../activation-emails/activation-email-token.util';
import { isActivationEmailDryRun } from '../activation-emails/activation-emails.constants';
import { isBlankProfileText } from '../member-viewers/member-viewers.logic';
import { MemberViewersService } from '../member-viewers/member-viewers.service';
import { directoryAdminMemberWhere } from '../members/member-directory-admin-where';
import { PrismaService } from '../shared/prisma.service';
import { currentTeamLeadRoleWhere, LIVE_TEAM_WHERE } from '../team-viewers/team-lead-where';
import { UID_CHUNK } from '../team-viewers/team-viewers.constants';
import { parseTeamUidList } from '../team-viewers/team-viewers.logic';
import { AwsService } from '../utils/aws/aws.service';
import { f4Email } from './office-hours-email';
import { F4_MIN_VIEWERS } from './office-hours-email.constants';

export type F4RunOptions = {
  /** Only these members (the service route). Unset: every member, or `ACTIVATION_F4_MEMBER_UIDS` when set (the cron). */
  memberUids?: string[];
  /** Send and record nothing; return each member's rendered email (QA). */
  renderOnly?: boolean;
};

type RunMember = OfficeHoursEmailRunResponse['members'][number];
type Recipient = NonNullable<RunMember['recipient']>;

type Candidate = {
  uid: string;
  name: string;
  deletedAt: Date | null;
  accessLevel: string | null;
  officeHours: string | null;
  memberApproval: { state: string } | null;
  /** Only current lead roles on live teams. */
  teamMemberRoles: { teamUid: string }[];
};

/**
 * F4 "Set up Office Hours" (LAB-3596): every current team lead (the F1 rule) with no Office Hours, who can set them up,
 * and whose profile at least `F4_MIN_VIEWERS` different signed-in members viewed in the M1 window gets one email per
 * run. Sends go through `ActivationEmailService.send` (LAB-3506): the 7-day gap after any activation email, no F4
 * within 30 UTC dates of the last one (`F4_REPEAT_DAYS`) and the opt-out. `profilePrompt: false`, so a recent profile
 * update does not block it (as F1); `notSeenSince: null`, so members who came back still get it (as M1).
 */
@Injectable()
export class OfficeHoursEmailRunner {
  private readonly logger = new Logger(OfficeHoursEmailRunner.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly memberViewers: MemberViewersService,
    private readonly activationEmails: ActivationEmailService,
    private readonly awsService: AwsService,
    private readonly accessControl: AccessControlV2Service
  ) {}

  async run(options: F4RunOptions = {}, now = new Date()): Promise<OfficeHoursEmailRunResponse> {
    const requested = options.memberUids ? [...new Set(options.memberUids)] : null;
    const scope = requested ?? parseTeamUidList(process.env.ACTIVATION_F4_MEMBER_UIDS);

    // One row per profile and viewer, so a member who came back on several days counts once.
    const viewerCounts = new Map<string, number>();
    for (const row of await this.memberViewers.viewerRows(scope, now)) {
      viewerCounts.set(row.profileUid, (viewerCounts.get(row.profileUid) ?? 0) + 1);
    }
    const enoughViewers = (uid: string) => (viewerCounts.get(uid) ?? 0) >= F4_MIN_VIEWERS;
    const candidates = requested ?? [...viewerCounts.keys()].filter(enoughViewers);
    const members = await this.candidates(candidates, now);

    const report: RunMember[] = [];
    const excluded: Record<string, number> = {};
    const tally: Record<string, number> = {};
    for (const uid of candidates) {
      const member = members.get(uid);
      const viewerCount = viewerCounts.get(uid) ?? 0;
      const status = await this.status(member, enoughViewers(uid));
      if (status !== 'ran') excluded[status] = (excluded[status] ?? 0) + 1;
      const entry: RunMember = {
        memberUid: uid,
        memberName: member?.name ?? null,
        status,
        viewerCount,
        recipient: null,
      };
      report.push(entry);
      // A rendered preview also shows a member who would not get F4 (`status` says why); a send never does.
      if (!member || status === 'unknown-member' || (!options.renderOnly && status !== 'ran')) continue;

      const input = this.input(member, viewerCount);
      if (options.renderOnly) {
        const rendered = renderActivationEmail(input, await this.renderStopUrl(member.uid, now));
        entry.email = {
          subject: rendered.subject,
          preheader: input.preheader,
          html: rendered.html,
          text: rendered.text,
        };
        entry.recipient = { status: 'rendered' };
        continue;
      }
      const recipient = await this.sendOne(input);
      entry.recipient = recipient;
      const key = recipient.reason ? `${recipient.status}:${recipient.reason}` : recipient.status;
      tally[key] = (tally[key] ?? 0) + 1;
    }

    if (options.renderOnly) return { mode: 'render', members: report };
    this.logger.log(
      `F4 run: ${candidates.length} members checked, ${report.filter((m) => m.status === 'ran').length} eligible; ` +
        `excluded: ${counts(excluded) || 'none'}; ${counts(tally) || 'nothing sent'}`
    );
    return { mode: this.mode(), members: report };
  }

  /** Why a member is or is not a recipient: the first failing check, in this order. */
  private async status(member: Candidate | undefined, enoughViewers: boolean): Promise<OfficeHoursRunMemberStatus> {
    if (!member || member.deletedAt) return 'unknown-member';
    if (member.accessLevel === 'Rejected' || member.memberApproval?.state === 'REJECTED') return 'rejected';
    if (!member.teamMemberRoles.length) return 'not-team-lead';
    if (!isBlankProfileText(member.officeHours)) return 'has-office-hours';
    if (!enoughViewers) return 'too-few-viewers';
    if (!(await this.canSetUpOfficeHours(member.uid))) return 'no-office-hours-access';
    return 'ran';
  }

  /**
   * Whether the member's own profile lets them set up Office Hours: the frontend shows that section to an owner with
   * the effective `oh.supply.write` permission, and to directory admins. Without it the email's only action would fail.
   * A failed lookup is a no (logged), so the member gets no email this week.
   */
  private async canSetUpOfficeHours(memberUid: string): Promise<boolean> {
    try {
      const { allowed } = await this.accessControl.hasPermission(memberUid, OFFICE_HOURS_PERMISSIONS.SUPPLY_WRITE);
      if (allowed) return true;
      const admin = await this.prisma.member.findFirst({
        where: { uid: memberUid, ...directoryAdminMemberWhere() },
        select: { uid: true },
      });
      return admin !== null;
    } catch (error) {
      this.logger.warn(
        `F4 access check for member ${memberUid} failed: ${error instanceof Error ? error.message : String(error)}`
      );
      return false;
    }
  }

  private async sendOne(input: ActivationEmailInput): Promise<Recipient> {
    let result: ActivationEmailResult;
    try {
      result = await this.activationEmails.send(input);
    } catch (error) {
      this.logger.error(
        `F4 to member ${input.memberUid} failed: ${error instanceof Error ? error.message : String(error)}`
      );
      return { status: 'failed', reason: 'error' };
    }
    return result.status === 'skipped' ? { status: 'skipped', reason: result.reason } : { status: result.status };
  }

  private input(member: Candidate, viewerCount: number): ActivationEmailInput {
    const email = f4Email({ member: { uid: member.uid, name: member.name }, viewerCount });
    return {
      memberUid: member.uid,
      kind: 'office-hours',
      notSeenSince: null,
      profilePrompt: false,
      subject: email.subject,
      preheader: email.preheader,
      html: () => email.html,
      text: () => email.text,
      trackProperties: { viewerCount },
    };
  }

  /** The candidates with what `status` needs, by uid. */
  private async candidates(memberUids: string[], now: Date): Promise<Map<string, Candidate>> {
    const byUid = new Map<string, Candidate>();
    for (let i = 0; i < memberUids.length; i += UID_CHUNK) {
      const rows = await this.prisma.member.findMany({
        where: { uid: { in: memberUids.slice(i, i + UID_CHUNK) } },
        select: {
          uid: true,
          name: true,
          deletedAt: true,
          accessLevel: true,
          officeHours: true,
          memberApproval: { select: { state: true } },
          teamMemberRoles: {
            where: { ...currentTeamLeadRoleWhere(now), team: LIVE_TEAM_WHERE },
            select: { teamUid: true },
          },
        },
      });
      for (const row of rows) byUid.set(row.uid, row);
    }
    return byUid;
  }

  /**
   * The Unsubscribe link of a rendered email: a real stop token for the member it would go to, so QA can follow it.
   * Without a token secret the link carries the placeholder `preview`.
   */
  private async renderStopUrl(memberUid: string, now: Date): Promise<string> {
    if (!hasActivationEmailTokenSecret()) return activationPreviewStopUrl();
    const member = await this.prisma.member.findUnique({ where: { uid: memberUid }, select: { email: true } });
    return activationStopUrl(memberUid, member?.email ?? null, now.getTime());
  }

  private mode(): OfficeHoursEmailRunResponse['mode'] {
    if (isActivationEmailDryRun(process.env.ACTIVATION_EMAIL_DRY_RUN)) return 'dry-run';
    return this.awsService.isEmailServiceEnabled() ? 'send' : 'preview';
  }
}

/** `{ cap: 2, sent: 5 }` as `cap=2, sent=5`. */
function counts(tally: Record<string, number>): string {
  return Object.entries(tally)
    .map(([key, count]) => `${key}=${count}`)
    .join(', ');
}
