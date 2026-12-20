import { Injectable, Logger } from '@nestjs/common';
import type { ViewedTeamEmailRunResponse, ViewedTeamRunStatus } from 'libs/contracts/src/schema/viewed-team-email';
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
import { PL_INFRA_POLICY_ASSIGNMENT_WHERE, portfolioTeamRoleWhere } from '../intro-requests/intro-requester-where';
import { M1_APPROVED_STATES } from '../member-viewers/member-viewers.constants';
import { PrismaService } from '../shared/prisma.service';
import { UID_CHUNK } from '../team-viewers/team-viewers.constants';
import { parseTeamUidList } from '../team-viewers/team-viewers.logic';
import { AwsService } from '../utils/aws/aws.service';
import { t2Email } from './viewed-team-email';
import { ViewedTeamEmailService, type ViewedTeamRow } from './viewed-team-email.service';

export type T2RunOptions = {
  /** Only these viewers (the service route). Unset: every viewer, or `ACTIVATION_T2_MEMBER_UIDS` when set (the cron). */
  memberUids?: string[];
  /** Send and record nothing; return each rendered email (QA). */
  renderOnly?: boolean;
};

type RunMember = ViewedTeamEmailRunResponse['members'][number];
type Recipient = NonNullable<RunMember['recipient']>;

type Viewer = {
  uid: string;
  name: string;
  deletedAt: Date | null;
  accessLevel: string | null;
  memberApproval: { state: string } | null;
  /** Current roles on PL Portfolio teams (the intro sender rule). */
  teamMemberRoles: { teamUid: string }[];
  /** PL Infra policy assignments. */
  policyAssignmentsV2: { uid: string }[];
};

type Team = { uid: string; name: string; shortDescription: string | null; logo: { url: string } | null };

/** One entry of the run: a viewer with one team, or a requested viewer with none. */
type Pair = { viewerUid: string; view: ViewedTeamRow | null };

/**
 * T2 "Viewed a team" (LAB-3625): an approved member who opened the same live, public team's page on 2 or more UTC dates
 * in the 30 before the run, not in the last 7, never asked for an intro to it and is not on it, gets one email that
 * offers an intro. Only members the team page shows "Request an intro" to (a current role on a PL Portfolio team; PL
 * Infra members get no T2). One email per viewer and run, about the team with the most view days, then the latest
 * view. Sends go through `ActivationEmailService.send` (LAB-3506): the 7-day gap after any activation email, once per
 * viewer and team ever, and the opt-out. `profilePrompt: false` and `notSeenSince: null`.
 */
@Injectable()
export class ViewedTeamEmailRunner {
  private readonly logger = new Logger(ViewedTeamEmailRunner.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly views: ViewedTeamEmailService,
    private readonly activationEmails: ActivationEmailService,
    private readonly awsService: AwsService
  ) {}

  async run(options: T2RunOptions = {}, now = new Date()): Promise<ViewedTeamEmailRunResponse> {
    const requested = options.memberUids ? [...new Set(options.memberUids)] : null;
    const scope = requested ?? parseTeamUidList(process.env.ACTIVATION_T2_MEMBER_UIDS);

    const pairs = this.pairs(await this.views.viewRows(scope, now), requested);
    const viewers = await this.viewers([...new Set(pairs.map((pair) => pair.viewerUid))], now);
    const teams = await this.teams([...new Set(pairs.flatMap((pair) => (pair.view ? [pair.view.teamUid] : [])))]);

    const report: RunMember[] = [];
    const excluded: Record<string, number> = {};
    const tally: Record<string, number> = {};
    const picked = new Set<string>();
    for (const { viewerUid, view } of pairs) {
      const viewer = viewers.get(viewerUid);
      const team = view ? teams.get(view.teamUid) : undefined;
      const status = this.status(viewer, view, picked.has(viewerUid));
      if (status === 'ran') picked.add(viewerUid);
      else excluded[status] = (excluded[status] ?? 0) + 1;

      const entry: RunMember = {
        memberUid: viewerUid,
        memberName: viewer?.name ?? null,
        status,
        view: view && {
          teamUid: view.teamUid,
          teamName: view.teamName,
          viewDays: view.viewDays,
          lastViewedAt: view.lastViewedAt.toISOString(),
        },
        recipient: null,
      };
      report.push(entry);
      // A rendered preview also shows a pair that would not get T2 (`status` says why); a send never does.
      if (!viewer || viewer.deletedAt || !view || (!options.renderOnly && status !== 'ran')) continue;

      const input = this.input(viewer, view, team);
      if (options.renderOnly) {
        const rendered = renderActivationEmail(input, await this.renderStopUrl(viewerUid, now));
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
      `T2 run: ${pairs.length} viewer-team pairs checked, ${picked.size} eligible; ` +
        `excluded: ${counts(excluded) || 'none'}; ${counts(tally) || 'nothing sent'}`
    );
    return { mode: this.mode(), members: report };
  }

  /**
   * The pairs by viewer, in the order `run` picks from: the most view days, then the latest view, then the team uid. A
   * requested viewer with no pair gets an empty one.
   */
  private pairs(rows: ViewedTeamRow[], requested: string[] | null): Pair[] {
    const byViewer = new Map<string, ViewedTeamRow[]>((requested ?? []).map((uid) => [uid, []]));
    for (const row of rows) byViewer.set(row.memberUid, [...(byViewer.get(row.memberUid) ?? []), row]);
    const first = (a: ViewedTeamRow, b: ViewedTeamRow) =>
      b.viewDays - a.viewDays ||
      b.lastViewedAt.getTime() - a.lastViewedAt.getTime() ||
      a.teamUid.localeCompare(b.teamUid);
    return [...byViewer].flatMap(([viewerUid, views]): Pair[] =>
      views.length ? [...views].sort(first).map((view) => ({ viewerUid, view })) : [{ viewerUid, view: null }]
    );
  }

  /** Why a viewer does or does not get T2 about this team: the first failing check, in this order. */
  private status(viewer: Viewer | undefined, view: ViewedTeamRow | null, alreadyPicked: boolean): ViewedTeamRunStatus {
    if (!viewer || viewer.deletedAt) return 'unknown-member';
    if (viewer.accessLevel === 'Rejected' || viewer.memberApproval?.state === 'REJECTED') return 'rejected';
    if (!viewer.memberApproval || !M1_APPROVED_STATES.includes(viewer.memberApproval.state)) return 'not-approved';
    if (viewer.policyAssignmentsV2.length) return 'pl-infra';
    if (!viewer.teamMemberRoles.length) return 'cannot-request-intro';
    if (!view) return 'no-view';
    if (view.teamMember) return 'team-member';
    if (view.requestedIntro) return 'requested-intro';
    if (view.viewedRecently) return 'viewed-recently';
    if (view.alreadySent) return 'already-sent';
    if (alreadyPicked) return 'not-picked';
    return 'ran';
  }

  private async sendOne(input: ActivationEmailInput): Promise<Recipient> {
    let result: ActivationEmailResult;
    try {
      result = await this.activationEmails.send(input);
    } catch (error) {
      this.logger.error(
        `T2 to member ${input.memberUid} failed: ${error instanceof Error ? error.message : String(error)}`
      );
      return { status: 'failed', reason: 'error' };
    }
    return result.status === 'skipped' ? { status: 'skipped', reason: result.reason } : { status: result.status };
  }

  /** The send input. `team` is the live team row; without one (deleted since the query) the query's name stands in. */
  private input(viewer: Viewer, view: ViewedTeamRow, team: Team | undefined): ActivationEmailInput {
    const email = t2Email({
      viewer: { name: viewer.name },
      team: {
        uid: view.teamUid,
        name: team?.name ?? view.teamName,
        logoUrl: team?.logo?.url ?? null,
        shortDescription: team?.shortDescription ?? null,
      },
    });
    return {
      memberUid: viewer.uid,
      kind: 'viewed-team',
      teamUid: view.teamUid,
      notSeenSince: null,
      profilePrompt: false,
      subject: email.subject,
      preheader: email.preheader,
      html: () => email.html,
      text: () => email.text,
      trackProperties: { viewDays: view.viewDays },
    };
  }

  private async viewers(uids: string[], now: Date): Promise<Map<string, Viewer>> {
    const byUid = new Map<string, Viewer>();
    for (let i = 0; i < uids.length; i += UID_CHUNK) {
      const rows = await this.prisma.member.findMany({
        where: { uid: { in: uids.slice(i, i + UID_CHUNK) } },
        select: {
          uid: true,
          name: true,
          deletedAt: true,
          accessLevel: true,
          memberApproval: { select: { state: true } },
          teamMemberRoles: { where: portfolioTeamRoleWhere(now), select: { teamUid: true } },
          policyAssignmentsV2: { where: PL_INFRA_POLICY_ASSIGNMENT_WHERE, select: { uid: true } },
        },
      });
      for (const row of rows) byUid.set(row.uid, row);
    }
    return byUid;
  }

  /** The card's logo and short description. */
  private async teams(uids: string[]): Promise<Map<string, Team>> {
    const byUid = new Map<string, Team>();
    for (let i = 0; i < uids.length; i += UID_CHUNK) {
      const rows = await this.prisma.team.findMany({
        where: { uid: { in: uids.slice(i, i + UID_CHUNK) } },
        select: { uid: true, name: true, shortDescription: true, logo: { select: { url: true } } },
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

  private mode(): ViewedTeamEmailRunResponse['mode'] {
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
