import { Injectable, Logger } from '@nestjs/common';
import type {
  ViewedMemberEmailRunResponse,
  ViewedMemberRunStatus,
} from 'libs/contracts/src/schema/viewed-member-email';
import { OFFICE_HOURS_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import { AccessControlV2Service } from '../access-control-v2/services/access-control-v2.service';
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
import { M1_APPROVED_STATES } from '../member-viewers/member-viewers.constants';
import { isBlankProfileText } from '../member-viewers/member-viewers.logic';
import { directoryVisibleMemberWhere } from '../members/member-visibility';
import { PrismaService } from '../shared/prisma.service';
import { UID_CHUNK } from '../team-viewers/team-viewers.constants';
import { parseTeamUidList } from '../team-viewers/team-viewers.logic';
import { AwsService } from '../utils/aws/aws.service';
import { t3Email } from './viewed-member-email';
import { ViewedMemberEmailService, type ViewedMemberRow } from './viewed-member-email.service';

export type T3RunOptions = {
  /** Only these viewers (the service route). Unset: every viewer, or `ACTIVATION_T3_MEMBER_UIDS` when set (the cron). */
  memberUids?: string[];
  /** Send and record nothing; return each rendered email (QA). */
  renderOnly?: boolean;
};

type RunMember = ViewedMemberEmailRunResponse['members'][number];
type Recipient = NonNullable<RunMember['recipient']>;

type Viewer = {
  uid: string;
  name: string;
  deletedAt: Date | null;
  accessLevel: string | null;
  memberApproval: { state: string } | null;
};

type ViewedMember = {
  uid: string;
  name: string;
  officeHours: string | null;
  image: { url: string } | null;
  location: { city: string | null; country: string } | null;
};

/** One entry of the run: a viewer with one view, or a requested viewer with none. */
type Pair = { viewerUid: string; view: ViewedMemberRow | null };

/**
 * T3 "Viewed a member" (LAB-3626): an approved member who opened another member from a team page 30 to 36 UTC dates
 * ago, and since then neither opened that member again nor asked for their Office Hours, gets one email about them. Only
 * when the viewed member has Office Hours and the viewer can book them: the email is "Book office hours". One email
 * per viewer and run, about the eligible member they viewed last. The viewed member is never told: no copy, no
 * notification. Sends go through `ActivationEmailService.send` (LAB-3506): the 7-day gap after any activation email,
 * once per viewer and viewed member ever, and the opt-out. `profilePrompt: false` and `notSeenSince: null`: a recent
 * profile update or visit to LabOS does not block it.
 */
@Injectable()
export class ViewedMemberEmailRunner {
  private readonly logger = new Logger(ViewedMemberEmailRunner.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly views: ViewedMemberEmailService,
    private readonly activationEmails: ActivationEmailService,
    private readonly awsService: AwsService,
    private readonly accessControl: AccessControlV2Service
  ) {}

  async run(options: T3RunOptions = {}, now = new Date()): Promise<ViewedMemberEmailRunResponse> {
    const requested = options.memberUids ? [...new Set(options.memberUids)] : null;
    const scope = requested ?? parseTeamUidList(process.env.ACTIVATION_T3_MEMBER_UIDS);

    const pairs = this.pairs(await this.views.viewRows(scope, now), requested);
    const viewers = await this.viewers([...new Set(pairs.map((pair) => pair.viewerUid))]);
    const viewed = await this.viewedMembers([
      ...new Set(pairs.flatMap((pair) => (pair.view ? [pair.view.viewedMemberUid] : []))),
    ]);

    const report: RunMember[] = [];
    const excluded: Record<string, number> = {};
    const tally: Record<string, number> = {};
    const picked = new Set<string>();
    // One permission lookup per viewer and run, only for a viewer who gets that far.
    const bookable = new Map<string, Promise<boolean>>();
    const canBook = (viewerUid: string): Promise<boolean> => {
      let allowed = bookable.get(viewerUid);
      if (!allowed) {
        allowed = this.canBookOfficeHours(viewerUid);
        bookable.set(viewerUid, allowed);
      }
      return allowed;
    };
    for (const { viewerUid, view } of pairs) {
      const viewer = viewers.get(viewerUid);
      const member = view ? viewed.get(view.viewedMemberUid) : undefined;
      const status = await this.status(viewer, view, member, picked.has(viewerUid), () => canBook(viewerUid));
      if (status === 'ran') picked.add(viewerUid);
      else excluded[status] = (excluded[status] ?? 0) + 1;

      const entry: RunMember = {
        memberUid: viewerUid,
        memberName: viewer?.name ?? null,
        status,
        view: view && {
          memberUid: view.viewedMemberUid,
          memberName: member?.name ?? null,
          teamUid: view.teamUid,
          teamName: view.teamName,
          day: view.day,
        },
        action: null,
        recipient: null,
      };
      report.push(entry);
      // A rendered preview also shows a pair that would not get T3 (`status` says why); a send never does.
      if (!viewer || viewer.deletedAt || !view || !member || (!options.renderOnly && status !== 'ran')) continue;
      // There is no T3 without bookable Office Hours, so there is nothing to preview either.
      if (isBlankProfileText(member.officeHours) || !(await canBook(viewerUid))) continue;

      entry.action = 'book-office-hours';
      const input = this.input(viewer, view, member);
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
      `T3 run: ${pairs.length} views checked, ${picked.size} eligible; ` +
        `excluded: ${counts(excluded) || 'none'}; ${counts(tally) || 'nothing sent'}`
    );
    return { mode: this.mode(), members: report };
  }

  /**
   * The views by viewer, latest first (`run` takes the first eligible one), plus an empty pair for a requested viewer
   * with none.
   */
  private pairs(rows: ViewedMemberRow[], requested: string[] | null): Pair[] {
    const byViewer = new Map<string, ViewedMemberRow[]>((requested ?? []).map((uid) => [uid, []]));
    for (const row of rows) byViewer.set(row.memberUid, [...(byViewer.get(row.memberUid) ?? []), row]);
    return [...byViewer].flatMap(([viewerUid, views]): Pair[] => {
      if (!views.length) return [{ viewerUid, view: null }];
      const latestFirst = (a: ViewedMemberRow, b: ViewedMemberRow) =>
        b.lastViewedAt.getTime() - a.lastViewedAt.getTime() || a.viewedMemberUid.localeCompare(b.viewedMemberUid);
      return [...views].sort(latestFirst).map((view) => ({ viewerUid, view }));
    });
  }

  /** Why a viewer does or does not get T3 about this member: the first failing check, in this order. */
  private async status(
    viewer: Viewer | undefined,
    view: ViewedMemberRow | null,
    member: ViewedMember | undefined,
    alreadyPicked: boolean,
    canBook: () => Promise<boolean>
  ): Promise<ViewedMemberRunStatus> {
    if (!viewer || viewer.deletedAt) return 'unknown-member';
    if (viewer.accessLevel === 'Rejected' || viewer.memberApproval?.state === 'REJECTED') return 'rejected';
    if (!viewer.memberApproval || !M1_APPROVED_STATES.includes(viewer.memberApproval.state)) return 'not-approved';
    if (!view) return 'no-view';
    if (!member) return 'viewed-member-hidden';
    if (view.sameTeam) return 'same-team';
    if (view.viewedAgain) return 'viewed-again';
    if (view.requestedOfficeHours) return 'requested-office-hours';
    if (view.requestedIntro) return 'requested-intro';
    if (view.alreadySent) return 'already-sent';
    if (isBlankProfileText(member.officeHours)) return 'no-office-hours';
    if (!(await canBook())) return 'cannot-book';
    if (alreadyPicked) return 'not-picked';
    return 'ran';
  }

  /**
   * Whether the viewer can book from a profile: the frontend shows "Schedule Meeting" only with the effective
   * `oh.demand.read` permission. Without it the viewer gets no T3. A failed lookup is a no (logged).
   */
  private async canBookOfficeHours(viewerUid: string): Promise<boolean> {
    try {
      return (await this.accessControl.hasPermission(viewerUid, OFFICE_HOURS_PERMISSIONS.DEMAND_READ)).allowed;
    } catch (error) {
      this.logger.warn(
        `T3 access check for member ${viewerUid} failed, counted as cannot-book: ${
          error instanceof Error ? error.message : String(error)
        }`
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
        `T3 to member ${input.memberUid} failed: ${error instanceof Error ? error.message : String(error)}`
      );
      return { status: 'failed', reason: 'error' };
    }
    return result.status === 'skipped' ? { status: 'skipped', reason: result.reason } : { status: result.status };
  }

  private input(viewer: Viewer, view: ViewedMemberRow, member: ViewedMember): ActivationEmailInput {
    const email = t3Email({
      viewer: { name: viewer.name },
      viewed: {
        uid: member.uid,
        name: member.name,
        imageUrl: member.image?.url ?? null,
        role: view.teamRole,
        location: [member.location?.city, member.location?.country].filter(Boolean).join(', ') || null,
      },
      teamName: view.teamName,
    });
    return {
      memberUid: viewer.uid,
      kind: 'viewed-member',
      aboutMemberUid: member.uid,
      notSeenSince: null,
      profilePrompt: false,
      subject: email.subject,
      preheader: email.preheader,
      html: () => email.html,
      text: () => email.text,
      trackProperties: { viewedMemberUid: member.uid, action: 'book-office-hours' },
    };
  }

  private async viewers(uids: string[]): Promise<Map<string, Viewer>> {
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
        },
      });
      for (const row of rows) byUid.set(row.uid, row);
    }
    return byUid;
  }

  /** The viewed members the email may name and link to: live, not rejected (either model) and shown in the directory. */
  private async viewedMembers(uids: string[]): Promise<Map<string, ViewedMember>> {
    const byUid = new Map<string, ViewedMember>();
    for (let i = 0; i < uids.length; i += UID_CHUNK) {
      const rows = await this.prisma.member.findMany({
        where: { uid: { in: uids.slice(i, i + UID_CHUNK) }, deletedAt: null, AND: [directoryVisibleMemberWhere()] },
        select: {
          uid: true,
          name: true,
          accessLevel: true,
          officeHours: true,
          image: { select: { url: true } },
          location: { select: { city: true, country: true } },
        },
      });
      for (const row of rows) if (row.accessLevel !== 'Rejected') byUid.set(row.uid, row);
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

  private mode(): ViewedMemberEmailRunResponse['mode'] {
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
