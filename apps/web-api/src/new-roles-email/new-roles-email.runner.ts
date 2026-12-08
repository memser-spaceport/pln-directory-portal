import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { JobsListQueryParams } from 'libs/contracts/src/schema/job-opening';
import type { NewRolesEmailRunResponse, NewRolesRunMemberStatus } from 'libs/contracts/src/schema/new-roles-email';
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
import { DAY_MS, isActivationEmailDryRun } from '../activation-emails/activation-emails.constants';
import { JobOpeningsQueryService } from '../job-openings/job-openings-query.service';
import { PrismaService } from '../shared/prisma.service';
import { AwsService } from '../utils/aws/aws.service';
import { isNewRole, j3Email, type J3Role } from './new-roles-email';
import { J3_INACTIVE_DAYS, J3_MAX_CARDS, J3_MEMBER_BATCH, J3_SIGNAL_DAYS } from './new-roles-email.constants';
import {
  applyLocationFilter,
  matchNewRoles,
  signalCategories,
  signalLocationFilter,
  newSince,
  topRoleCategories,
  type J3CandidateRole,
  type J3Signal,
} from './new-roles-email.logic';

export type J3RunOptions = {
  /** Only these members (the service route). Unset: the cron's selection. */
  memberUids?: string[];
  /** Send and record nothing; return each member's rendered email (QA). */
  renderOnly?: boolean;
};

type RunMember = NewRolesEmailRunResponse['members'][number];
type Recipient = NonNullable<RunMember['recipient']>;
type LocationFilterReport = NonNullable<RunMember['locationFilter']>;

const SIGNAL_ROLE = {
  select: { uid: true, roleTitle: true, roleCategory: true, department: true, seniority: true, location: true },
} as const;

function memberSelect(signalSince: Date, now: Date) {
  const currentRole: Prisma.TeamMemberRoleWhereInput = { OR: [{ endDate: null }, { endDate: { gt: now } }] };
  const signal = { where: { createdAt: { gte: signalSince } }, select: { createdAt: true, jobOpening: SIGNAL_ROLE } };
  return {
    uid: true,
    name: true,
    deletedAt: true,
    accessLevel: true,
    memberApproval: { select: { state: true } },
    activity: { select: { lastSeenAt: true } },
    policyAssignmentsV2: { where: { policy: { code: JOB_ASPIRANT_POLICY_CODE } }, select: { uid: true } },
    jobAlerts: { where: { deletedAt: null }, select: { uid: true }, take: 1 },
    savedJobOpenings: signal,
    jobOpeningInterests: signal,
    // Every application: the older ones are no signal, but the member has applied to those roles.
    jobApplications: { select: { createdAt: true, jobOpening: SIGNAL_ROLE } },
    teamMemberRoles: { where: currentRole, select: { teamUid: true } },
  };
}

type LoadedMember = Prisma.MemberGetPayload<{ select: ReturnType<typeof memberSelect> }>;

type Evaluated = {
  member: LoadedMember;
  status: NewRolesRunMemberStatus;
  signals: J3Signal[];
  topics: string[];
  roles: J3Role[];
  /** The member's location filter (LAB-3535) and how many matches it kept. */
  locationFilter: LocationFilterReport;
};

/**
 * J3 "New roles for you" (LAB-3505): Job Aspirants not seen for 30 days, with a saved role, marked interest or
 * application in the last 90 days and no live job alert, get one email about the new roles like those, through
 * `ActivationEmailService.send` (LAB-3506 send rules; LAB-3566: the 7-day gap after any activation email and no J3
 * within 30 UTC dates of the last one, `J3_REPEAT_DAYS`). No email without a new matching role.
 */
@Injectable()
export class NewRolesEmailRunner {
  private readonly logger = new Logger(NewRolesEmailRunner.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobOpeningsQuery: JobOpeningsQueryService,
    private readonly activationEmails: ActivationEmailService,
    private readonly awsService: AwsService
  ) {}

  async run(options: J3RunOptions = {}, now = new Date()): Promise<NewRolesEmailRunResponse> {
    const notSeenSince = new Date(now.getTime() - J3_INACTIVE_DAYS * DAY_MS);
    const signalSince = new Date(now.getTime() - J3_SIGNAL_DAYS * DAY_MS);
    const requested = options.memberUids ? [...new Set(options.memberUids)] : null;

    let candidates: J3CandidateRole[] | null = null;
    // Every new role of every member is newer than its newest signal, so one read of the roles published in the
    // signal window serves the whole run.
    const candidateRoles = async () =>
      (candidates ??= await this.jobOpeningsQuery.findNewMatchesSince(JobsListQueryParams.parse({}), signalSince));

    const report: RunMember[] = [];
    const toSend: Array<{ entry: RunMember; input: ActivationEmailInput }> = [];

    const handle = async (members: LoadedMember[]) => {
      for (const member of members) {
        const evaluated = await this.evaluate(member, notSeenSince, signalSince, candidateRoles);
        const entry = this.entry(evaluated, now);
        // QA and the LAB-3535 metrics: how often the location filter applies and how many matches it keeps.
        if (options.renderOnly) entry.locationFilter = evaluated.locationFilter;
        report.push(entry);
        if (!evaluated.roles.length) continue;
        const input = this.input(evaluated, notSeenSince, now);
        if (options.renderOnly) {
          // A preview shows the email whenever there is a role to show; `status` says whether a send would go out.
          const rendered = renderActivationEmail(input, await this.renderStopUrl(member.uid, now));
          entry.email = {
            subject: rendered.subject,
            preheader: input.preheader,
            html: rendered.html,
            text: rendered.text,
          };
          entry.recipient = { status: 'rendered' };
        } else if (evaluated.status === 'ran') {
          toSend.push({ entry, input });
        }
      }
    };

    if (requested) {
      const rows = await this.prisma.member.findMany({
        where: { uid: { in: requested } },
        select: memberSelect(signalSince, now),
      });
      const byUid = new Map(rows.map((row) => [row.uid, row]));
      for (const uid of requested) {
        const member = byUid.get(uid);
        if (member) await handle([member]);
        else report.push(unknownMember(uid));
      }
    } else {
      let cursor: string | undefined;
      do {
        const batch = await this.prisma.member.findMany({
          // `uid > cursor` rather than a Prisma cursor: a cursor row that left the selection (or the table) between
          // two batches would make `skip: 1` drop the next member or end the run.
          where: cursor
            ? { AND: [selectionWhere(notSeenSince, signalSince), { uid: { gt: cursor } }] }
            : selectionWhere(notSeenSince, signalSince),
          select: memberSelect(signalSince, now),
          orderBy: { uid: 'asc' },
          take: J3_MEMBER_BATCH,
        });
        await handle(batch);
        cursor = batch.length === J3_MEMBER_BATCH ? batch[batch.length - 1].uid : undefined;
      } while (cursor);
    }

    if (options.renderOnly) return { mode: 'render', members: report };

    const tally: Record<string, number> = {};
    for (const { entry, input } of toSend) {
      const recipient = await this.sendOne(input);
      entry.recipient = recipient;
      const key = recipient.reason ? `${recipient.status}:${recipient.reason}` : recipient.status;
      tally[key] = (tally[key] ?? 0) + 1;
    }
    this.logger.log(
      `J3 run: ${report.length} members checked, ${toSend.length} with new roles; ${
        Object.entries(tally)
          .map(([key, count]) => `${key}=${count}`)
          .join(', ') || 'nothing sent'
      }`
    );
    return { mode: this.mode(), members: report };
  }

  /** The member's J3 status (the first failing check) and, whatever the status, the matching new roles. */
  private async evaluate(
    member: LoadedMember,
    notSeenSince: Date,
    signalSince: Date,
    candidateRoles: () => Promise<J3CandidateRole[]>
  ): Promise<Evaluated> {
    const signals: J3Signal[] = [
      ...member.savedJobOpenings,
      ...member.jobOpeningInterests,
      ...member.jobApplications.filter((application) => application.createdAt.getTime() >= signalSince.getTime()),
    ].map((row) => ({ role: row.jobOpening, at: row.createdAt }));
    const topics = topRoleCategories(signals);
    const lastSeenAt = member.activity?.lastSeenAt ?? null;

    // The last visit: a signal is made on a visit, so it counts as one too (`lastSeenAt` is collected only since
    // LAB-3506, and a member with a save from last week has not stopped coming back).
    const since = newSince(lastSeenAt, signals);
    const lastVisit = since ?? lastSeenAt;
    const allMatched = since
      ? matchNewRoles({
          signals,
          candidates: await candidateRoles(),
          since,
          appliedRoleUids: new Set(member.jobApplications.map((application) => application.jobOpening.uid)),
          ownTeamUids: new Set(member.teamMemberRoles.map((role) => role.teamUid)),
        })
      : [];
    // One clear location of the signal roles keeps only the matches there, remote ones and ones with no location.
    const filter = signalLocationFilter(signals);
    const matched = applyLocationFilter(allMatched, filter);
    const roles: J3Role[] = matched.flatMap((role) =>
      role.team && role.publishedAt
        ? [
            {
              uid: role.uid,
              roleTitle: role.roleTitle,
              roleCategory: role.roleCategory,
              location: role.location,
              publishedAt: role.publishedAt,
              team: { name: role.team.name, logoUrl: role.team.logo?.url ?? null },
            },
          ]
        : []
    );

    const status: NewRolesRunMemberStatus = member.deletedAt
      ? 'unknown-member'
      : member.accessLevel === 'Rejected' || member.memberApproval?.state === 'REJECTED'
      ? 'rejected'
      : !member.policyAssignmentsV2.length
      ? 'not-job-aspirant'
      : member.jobAlerts.length
      ? 'has-job-alert'
      : lastVisit && lastVisit.getTime() >= notSeenSince.getTime()
      ? 'seen-recently'
      : !signals.length
      ? 'no-signals'
      : !roles.length
      ? 'no-new-roles'
      : 'ran';
    const locationFilter: LocationFilterReport = {
      ...filter,
      matchesBefore: member.deletedAt ? 0 : allMatched.length,
      matchesAfter: member.deletedAt ? 0 : roles.length,
    };
    return { member, status, signals, topics, roles: member.deletedAt ? [] : roles, locationFilter };
  }

  private entry(evaluated: Evaluated, now: Date): RunMember {
    return {
      memberUid: evaluated.member.uid,
      memberName: evaluated.member.deletedAt ? null : evaluated.member.name,
      status: evaluated.status,
      signalCount: evaluated.signals.length,
      topics: evaluated.topics,
      roleCount: evaluated.roles.length,
      shownRoles: evaluated.roles.slice(0, J3_MAX_CARDS).map((role) => ({
        uid: role.uid,
        roleTitle: role.roleTitle,
        teamName: role.team.name,
        publishedAt: role.publishedAt.toISOString(),
        isNew: isNewRole(role.publishedAt, now),
      })),
      recipient: null,
    };
  }

  private input(evaluated: Evaluated, notSeenSince: Date, now: Date): ActivationEmailInput {
    const email = j3Email({
      memberUid: evaluated.member.uid,
      memberName: evaluated.member.name,
      topics: evaluated.topics,
      signalCategories: signalCategories(evaluated.signals),
      locations: evaluated.locationFilter.locations,
      roles: evaluated.roles,
      now,
    });
    return {
      memberUid: evaluated.member.uid,
      kind: 'new-roles',
      notSeenSince,
      profilePrompt: true,
      teamUid: null,
      subject: email.subject,
      preheader: email.preheader,
      html: () => email.html,
      text: () => email.text,
      trackProperties: {
        roleCount: evaluated.roles.length,
        shownCount: Math.min(evaluated.roles.length, J3_MAX_CARDS),
        locationFilterApplied: evaluated.locationFilter.applied,
      },
    };
  }

  private async sendOne(input: ActivationEmailInput): Promise<Recipient> {
    let result: ActivationEmailResult;
    try {
      result = await this.activationEmails.send(input);
    } catch (error) {
      this.logger.error(
        `J3 to member ${input.memberUid} failed: ${error instanceof Error ? error.message : String(error)}`
      );
      return { status: 'failed', reason: 'error' };
    }
    return result.status === 'skipped' ? { status: 'skipped', reason: result.reason } : { status: result.status };
  }

  /**
   * The Unsubscribe link of a rendered email: a real stop token for that member, so QA can follow it. Only the
   * service-secret caller sees it. Without an email or a token secret the link carries the placeholder `preview`.
   */
  private async renderStopUrl(memberUid: string, now: Date): Promise<string> {
    if (!hasActivationEmailTokenSecret()) return activationPreviewStopUrl();
    const member = await this.prisma.member.findUnique({ where: { uid: memberUid }, select: { email: true } });
    return member?.email ? activationStopUrl(memberUid, member.email, now.getTime()) : activationPreviewStopUrl();
  }

  private mode(): NewRolesEmailRunResponse['mode'] {
    if (isActivationEmailDryRun(process.env.ACTIVATION_EMAIL_DRY_RUN)) return 'dry-run';
    return this.awsService.isEmailServiceEnabled() ? 'send' : 'preview';
  }
}

/**
 * The cron's members, as far as SQL can tell: live Job Aspirants with an email, not rejected, not seen since
 * `notSeenSince` and with no signal since then, without a live job alert, with a signal since `signalSince`. `evaluate` checks the same again.
 */
export function selectionWhere(notSeenSince: Date, signalSince: Date): Prisma.MemberWhereInput {
  const recent = { some: { createdAt: { gte: signalSince } } };
  const noneSinceCutoff = { none: { createdAt: { gte: notSeenSince } } };
  return {
    deletedAt: null,
    email: { not: null },
    policyAssignmentsV2: { some: { policy: { code: JOB_ASPIRANT_POLICY_CODE } } },
    jobAlerts: { none: { deletedAt: null } },
    AND: [
      // `not` alone would drop members with no access level.
      { OR: [{ accessLevel: null }, { accessLevel: { not: 'Rejected' } }] },
      { NOT: { memberApproval: { state: 'REJECTED' } } },
      {
        OR: [
          { activity: { is: null } },
          { activity: { is: { lastSeenAt: null } } },
          { activity: { is: { lastSeenAt: { lt: notSeenSince } } } },
        ],
      },
      { OR: [{ savedJobOpenings: recent }, { jobOpeningInterests: recent }, { jobApplications: recent }] },
      // A signal is a visit: none since the cut-off either.
      { savedJobOpenings: noneSinceCutoff, jobOpeningInterests: noneSinceCutoff, jobApplications: noneSinceCutoff },
    ],
  };
}

function unknownMember(memberUid: string): RunMember {
  return {
    memberUid,
    memberName: null,
    status: 'unknown-member',
    signalCount: 0,
    topics: [],
    roleCount: 0,
    shownRoles: [],
    recipient: null,
  };
}
