import { Injectable, Logger } from '@nestjs/common';
import type {
  MemberViewersEmailRunResponse,
  MemberViewersRunMemberStatus,
} from 'libs/contracts/src/schema/member-viewers';
import { JOB_ASPIRANT_POLICY_CODE } from '../access-control-v2/access-control-v2.constants';
import {
  ActivationEmailService,
  activationPreviewStopUrl,
  activationStopUrl,
  renderActivationEmail,
  type ActivationEmailInput,
  type ActivationEmailResult,
} from '../activation-emails/activation-email.service';
import { hasActivationEmailTokenSecret } from '../activation-emails/activation-email-token.util';
import { isActivationEmailDryRun } from '../activation-emails/activation-emails.constants';
import { LabosAgentAccessService } from '../labos-agent/labos-agent-access.service';
import { PrismaService } from '../shared/prisma.service';
import { UID_CHUNK } from '../team-viewers/team-viewers.constants';
import { parseTeamUidList } from '../team-viewers/team-viewers.logic';
import { AwsService } from '../utils/aws/aws.service';
import { m1Email } from './member-viewers-email';
import { isMemberViewersPageEnabled, M1_APPROVED_STATES } from './member-viewers.constants';
import { meetsM1Minimum } from './member-viewers.logic';
import { MemberViewersService, type MemberViewersSummary } from './member-viewers.service';

export type M1RunOptions = {
  /** Only these members (the service route). Unset: every member, or `ACTIVATION_M1_MEMBER_UIDS` when set (the cron). */
  memberUids?: string[];
  /** Send and record nothing; return each member's rendered email (QA). */
  renderOnly?: boolean;
};

type RunMember = MemberViewersEmailRunResponse['members'][number];
type Recipient = NonNullable<RunMember['recipient']>;

type Candidate = {
  uid: string;
  name: string;
  deletedAt: Date | null;
  accessLevel: string | null;
  memberApproval: { state: string } | null;
  policyAssignmentsV2: { uid: string }[];
};

/**
 * M1 "Who viewed your profile" (LAB-3547): every approved member (approval `APPROVED` or `VERIFIED`, LAB-3565) whose
 * profile has `M1_MIN_VIEWERS` or more distinct viewers in the window (`MEMBER_VIEWERS_WINDOW_DAYS`) gets one email per
 * run, except deleted, rejected (access level or approval) and Job Aspirant members. The secondary link opens the
 * LabOS agent only for a member with agent access, else the own profile (LAB-3565 R3, R4). Sends go through
 * `ActivationEmailService.send` (LAB-3506): the 7-day gap after any activation email, no M1 within 30 UTC dates of
 * the last one (`M1_REPEAT_DAYS`, LAB-3566) and the opt-out; `profilePrompt` adds the 90-day pause after the
 * member's own profile update; `notSeenSince: null`, so members who came back still get it (R2).
 */
@Injectable()
export class MemberViewersEmailRunner {
  private readonly logger = new Logger(MemberViewersEmailRunner.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly memberViewers: MemberViewersService,
    private readonly activationEmails: ActivationEmailService,
    private readonly awsService: AwsService,
    private readonly agentAccess: LabosAgentAccessService
  ) {}

  async run(options: M1RunOptions = {}, now = new Date()): Promise<MemberViewersEmailRunResponse> {
    const requested = options.memberUids ? [...new Set(options.memberUids)] : null;
    const scope = requested ?? parseTeamUidList(process.env.ACTIVATION_M1_MEMBER_UIDS);
    const pageEnabled = isMemberViewersPageEnabled();
    if (!options.renderOnly && !pageEnabled) {
      this.logger.warn('M1 sends nothing: MEMBER_VIEWERS_PAGE_ENABLED is not true, so "See who viewed you" would 404');
    }

    const signedInCounts = new Map<string, number>();
    for (const row of await this.memberViewers.viewerRows(scope, now)) {
      signedInCounts.set(row.profileUid, (signedInCounts.get(row.profileUid) ?? 0) + 1);
    }
    // Visitors who were not signed in count too (LAB-3555): toward the minimum and in the email's count.
    const outsideCounts = new Map<string, number>();
    for (const row of await this.memberViewers.outsideRows(scope, now)) {
      outsideCounts.set(row.profileUid, row.count);
    }
    const eligible = (uid: string) => meetsM1Minimum(signedInCounts.get(uid) ?? 0, outsideCounts.get(uid) ?? 0);
    const profiles = new Set([...signedInCounts.keys(), ...outsideCounts.keys()]);
    const candidates = requested ?? [...profiles].filter(eligible);
    const members = await this.candidates(candidates);

    const report: RunMember[] = [];
    const tally: Record<string, number> = {};
    for (const uid of candidates) {
      const member = members.get(uid);
      const viewerCount = (signedInCounts.get(uid) ?? 0) + (outsideCounts.get(uid) ?? 0);
      const status = this.status(member, eligible(uid), pageEnabled);
      const entry: RunMember = {
        memberUid: uid,
        memberName: member?.name ?? null,
        status,
        viewerCount,
        outsideNetworkCount: outsideCounts.get(uid) ?? 0,
        investorCount: 0,
        roleMix: [],
        roleMixLabel: '',
        missing: [],
      };
      report.push(entry);
      // A rendered preview also shows a member who would not get M1 (`status` says why); a send never does.
      if (!member || status === 'unknown-member' || (!options.renderOnly && status !== 'ran')) continue;

      const summary = await this.memberViewers.summary({ uid: member.uid, name: member.name }, now);
      Object.assign(entry, {
        viewerCount: summary.total,
        outsideNetworkCount: summary.outsideNetwork.count,
        investorCount: summary.investorCount,
        roleMix: summary.roleMix,
        roleMixLabel: summary.roleMixLabel,
        missing: summary.missing,
      });
      const input = this.input(summary, await this.hasAgentAccess(member.uid));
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
      entry.recipient = await this.sendOne(input);
      const key = entry.recipient.reason
        ? `${entry.recipient.status}:${entry.recipient.reason}`
        : entry.recipient.status;
      tally[key] = (tally[key] ?? 0) + 1;
    }

    if (options.renderOnly) return { mode: 'render', members: report };
    this.logger.log(
      `M1 run: ${candidates.length} members checked, ${report.filter((m) => m.status === 'ran').length} eligible; ${
        Object.entries(tally)
          .map(([key, count]) => `${key}=${count}`)
          .join(', ') || 'nothing sent'
      }`
    );
    return { mode: this.mode(), members: report };
  }

  /**
   * Why a member is or is not a recipient, in this order: unknown, rejected, Job Aspirant, not approved, too few
   * viewers, page off.
   */
  private status(
    member: Candidate | undefined,
    enoughViewers: boolean,
    pageEnabled: boolean
  ): MemberViewersRunMemberStatus {
    if (!member || member.deletedAt) return 'unknown-member';
    if (member.accessLevel === 'Rejected' || member.memberApproval?.state === 'REJECTED') return 'rejected';
    if (member.policyAssignmentsV2.length) return 'job-aspirant';
    // PENDING, or no approval row at all (LAB-3565 R1).
    if (!member.memberApproval || !M1_APPROVED_STATES.includes(member.memberApproval.state)) return 'not-approved';
    if (!enoughViewers) return 'too-few-viewers';
    if (!pageEnabled) return 'page-off';
    return 'ran';
  }

  private async sendOne(input: ActivationEmailInput): Promise<Recipient> {
    let result: ActivationEmailResult;
    try {
      result = await this.activationEmails.send(input);
    } catch (error) {
      this.logger.error(
        `M1 to member ${input.memberUid} failed: ${error instanceof Error ? error.message : String(error)}`
      );
      return { status: 'failed', reason: 'error' };
    }
    return result.status === 'skipped' ? { status: 'skipped', reason: result.reason } : { status: result.status };
  }

  /**
   * The LabOS agent rule (`LabosAgentAccessService.isEnabled`, the `labos_agent.use` permission or the
   * `labos_agent_pilot` policy on production). A failed check means no access: the email gets the profile link, and the
   * send goes on (LAB-3565).
   */
  private async hasAgentAccess(memberUid: string): Promise<boolean> {
    try {
      return await this.agentAccess.isEnabled(memberUid);
    } catch (error) {
      this.logger.warn(
        `M1 agent access check for member ${memberUid} failed, using the profile link: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return false;
    }
  }

  private input(summary: MemberViewersSummary, agentAccess: boolean): ActivationEmailInput {
    const email = m1Email({
      member: summary.member,
      viewerCount: summary.total,
      outsideNetworkCount: summary.outsideNetwork.count,
      roleMixLabel: summary.roleMixLabel,
      missing: summary.missing,
      agentAccess,
    });
    return {
      memberUid: summary.member.uid,
      kind: 'member-viewers',
      // Members who came back to LabOS still get M1 (R2).
      notSeenSince: null,
      // No M1 for 90 days after the member's own profile update (R2, `MemberActivity.profileUpdatedAt`).
      profilePrompt: true,
      subject: email.subject,
      preheader: email.preheader,
      html: () => email.html,
      text: () => email.text,
      trackProperties: {
        viewerCount: summary.total,
        outsideNetworkCount: summary.outsideNetwork.count,
        investorCount: summary.investorCount,
        missing: summary.missing,
      },
    };
  }

  /** The candidates with what `status` needs, by uid. */
  private async candidates(memberUids: string[]): Promise<Map<string, Candidate>> {
    const byUid = new Map<string, Candidate>();
    for (let i = 0; i < memberUids.length; i += UID_CHUNK) {
      const rows = await this.prisma.member.findMany({
        where: { uid: { in: memberUids.slice(i, i + UID_CHUNK) } },
        select: {
          uid: true,
          name: true,
          deletedAt: true,
          accessLevel: true,
          memberApproval: { select: { state: true } },
          policyAssignmentsV2: { where: { policy: { code: JOB_ASPIRANT_POLICY_CODE } }, select: { uid: true } },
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

  private mode(): MemberViewersEmailRunResponse['mode'] {
    if (isActivationEmailDryRun(process.env.ACTIVATION_EMAIL_DRY_RUN)) return 'dry-run';
    return this.awsService.isEmailServiceEnabled() ? 'send' : 'preview';
  }
}
