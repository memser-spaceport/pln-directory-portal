import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { JobOpeningManagedBy, JobOpeningStatus, JobOpeningSubmissionStatus, Prisma } from '@prisma/client';
import {
  CreateJobSubmission,
  JobSubmissionFields,
  JobSubmissionListItem,
  JobSubmissionListQuery,
  JobSubmissionViewStatus,
  PatchJobSubmission,
  ROLE_APPLY_URL_MAX,
  ROLE_DESCRIPTION_MAX,
  withHttpProtocol,
} from 'libs/contracts/src/schema/job-opening-submission';
import { JOB_ASPIRANT_POLICY_CODE } from '../access-control-v2/access-control-v2.constants';
import { directoryAdminMemberWhere } from '../members/member-directory-admin-where';
import { PrismaService } from '../shared/prisma.service';
import { opensTeamRight, TEAM_ROLE_ROW_SELECT, teamStanding } from '../team-roles/team-rights';
import { sanitizeJobDescriptionHtml } from './job-description-html.util';
import { isVisibleStatus } from './job-opening-visibility';
import { HIDDEN_JOB_OPENING_STATUSES } from './job-openings-query.service';
import { JobSubmissionTelegramAlert } from './job-submission-telegram-alert';

const submissionInclude = {
  team: { select: { uid: true, name: true } },
  jobOpening: {
    select: {
      uid: true,
      status: true,
      inactiveAt: true,
      restoredAt: true,
      managedBy: true,
      roleTitle: true,
      roleCategory: true,
      seniority: true,
      workMode: true,
      location: true,
      descriptionHtml: true,
      sourceLink: true,
      updatedAt: true,
    },
  },
} as const;

type SubmissionRow = Prisma.JobOpeningSubmissionGetPayload<{ include: typeof submissionInclude }>;

const managedJobSelect = {
  uid: true,
  teamUid: true,
  status: true,
  inactiveAt: true,
  restoredAt: true,
  managedBy: true,
  roleTitle: true,
  roleCategory: true,
  seniority: true,
  workMode: true,
  location: true,
  descriptionHtml: true,
  sourceLink: true,
  updatedAt: true,
  team: { select: { uid: true, name: true } },
} as const;

type ManagedJob = Prisma.JobOpeningGetPayload<{ select: typeof managedJobSelect }>;

type Membership = { teamUid: string; teamName: string; managesJobs: boolean; mainTeam: boolean };

type Actor = {
  uid: string;
  isAdmin: boolean;
  isJobAspirant: boolean;
  approved: boolean;
  memberships: Membership[];
};

type Listed = { updatedAt: Date; item: JobSubmissionListItem };

type ListFilter = Pick<JobSubmissionListQuery, 'status' | 'teamUid'>;

/** LAB-3603 R4: the submission table stores "" for a field the person did not give. The API sends null. */
const givenOrNull = (value: string | null | undefined): string | null => (value ? value : null);

const plainText = (html: string): string =>
  html
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .trim();

const currentMembershipWhere = (now: Date): Prisma.TeamMemberRoleWhereInput => ({
  OR: [{ endDate: null }, { endDate: { gte: now } }],
});

const managesJobs = (actor: Actor, teamUid: string): boolean =>
  actor.memberships.some((row) => row.teamUid === teamUid && row.managesJobs);

const canManageTeam = (actor: Actor, teamUid: string): boolean => actor.isAdmin || managesJobs(actor, teamUid);

@Injectable()
export class JobOpeningSubmissionsService {
  constructor(private readonly prisma: PrismaService, private readonly alert: JobSubmissionTelegramAlert) {}

  async listTeams(email: string | undefined) {
    const actor = await this.requireActor(email);
    const primary = actor.memberships.find((row) => row.mainTeam);
    return {
      teams: actor.memberships.map((row) => ({ uid: row.teamUid, name: row.teamName })),
      // LAB-3603 R2: only a team the caller can submit for. The same check as create.
      primaryTeamUid: primary && this.canSubmit(actor, primary.teamUid) ? primary.teamUid : null,
    };
  }

  async list(email: string | undefined, page: number, limit: number, filter: ListFilter = {}) {
    const actor = await this.requireActor(email);
    // Managed job rows are never IN_REVIEW, so an IN_REVIEW filter reads only submissions.
    const managed = filter.status === 'IN_REVIEW' ? [] : await this.managedJobRows(actor, filter.teamUid);
    // LAB-3603 R7, R8, R12: filter before the page and the total. Row access does not change.
    const rows = [...(await this.submissionRows(actor, filter)), ...managed].filter(
      (row) =>
        (!filter.status || row.item.status === filter.status) &&
        (!filter.teamUid || row.item.teamUid === filter.teamUid)
    );
    rows.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.item.uid.localeCompare(b.item.uid));
    const start = (page - 1) * limit;
    return { page, limit, total: rows.length, items: rows.slice(start, start + limit).map((row) => row.item) };
  }

  /**
   * LAB-3615: the create checks without a write, for the LabOS agent card. The same refusals as `create`; returns the
   * team's name.
   */
  async checkCanSubmit(email: string | undefined, teamUid: string): Promise<{ uid: string; name: string }> {
    const actor = await this.requireActor(email);
    this.assertCanSubmit(actor, teamUid);
    const team = await this.prisma.team.findUnique({ where: { uid: teamUid }, select: { uid: true, name: true } });
    if (!team) {
      throw new NotFoundException('Team not found');
    }
    return team;
  }

  /**
   * LAB-3697: the identical submission this member already has in review, if any. The MCP tool answers a retried call
   * with it instead of a second submission and a second Telegram alert. The same role in another location is not one.
   */
  async findSameInReview(email: string | undefined, body: CreateJobSubmission): Promise<JobSubmissionListItem | null> {
    const actor = await this.requireActor(email);
    const descriptionHtml = sanitizeJobDescriptionHtml(body.descriptionHtml);
    if (!descriptionHtml) return null;
    const rows = await this.prisma.jobOpeningSubmission.findMany({
      where: {
        teamUid: body.teamUid,
        authorMemberUid: actor.uid,
        status: JobOpeningSubmissionStatus.OPEN,
        descriptionHtml,
        seniority: body.seniority ?? '',
        workMode: body.workMode ?? '',
        sourceLink: body.applyUrl || null,
      },
      orderBy: { createdAt: 'asc' },
      include: submissionInclude,
    });
    const key = (value: string) => value.trim().toLowerCase();
    const same = rows.find(
      (row) =>
        key(row.roleTitle) === key(body.roleTitle) &&
        key(row.roleCategory) === key(body.roleCategory) &&
        row.location.map(key).join('|') === (body.location ?? []).map(key).join('|')
    );
    return same ? this.toSubmissionItem(same, actor) : null;
  }

  async create(email: string | undefined, body: CreateJobSubmission): Promise<JobSubmissionListItem> {
    const actor = await this.requireActor(email);
    this.assertCanSubmit(actor, body.teamUid);
    const team = await this.prisma.team.findUnique({
      where: { uid: body.teamUid },
      select: { uid: true, name: true },
    });
    if (!team) {
      throw new NotFoundException('Team not found');
    }
    const descriptionHtml = this.descriptionOrThrow(body.descriptionHtml);
    const sourceLink = this.postingLinkOrThrow(body.applyUrl);
    const created = await this.prisma.jobOpeningSubmission.create({
      data: {
        teamUid: team.uid,
        authorMemberUid: actor.uid,
        roleTitle: body.roleTitle,
        roleCategory: body.roleCategory,
        seniority: body.seniority ?? '',
        workMode: body.workMode ?? '',
        location: body.location ?? [],
        descriptionHtml,
        sourceLink,
        status: JobOpeningSubmissionStatus.OPEN,
      },
      include: submissionInclude,
    });
    // LAB-3603 R10: do not wait for Telegram. The alert never fails the submission.
    void this.alert.notifyNewSubmission({ teamUid: team.uid, teamName: team.name, title: created.roleTitle });
    return this.toSubmissionItem(created, actor);
  }

  async patch(email: string | undefined, uid: string, body: PatchJobSubmission): Promise<JobSubmissionListItem> {
    if ('status' in body) {
      return this.decide(email, uid, body.status);
    }
    return this.edit(email, uid, body);
  }

  async setInactive(email: string | undefined, uid: string, inactive: boolean): Promise<JobSubmissionListItem> {
    const actor = await this.requireActor(email);
    const job = await this.prisma.jobOpening.findUnique({ where: { uid }, select: managedJobSelect });
    if (!job?.teamUid || !job.team) {
      throw new NotFoundException('Job opening not found');
    }
    if (job.managedBy === JobOpeningManagedBy.INTEGRATION) {
      throw new ForbiddenException('An integration role cannot be hidden');
    }
    if (!canManageTeam(actor, job.teamUid)) {
      throw new ForbiddenException('Only a team lead, a team admin or a Directory Admin can change this role');
    }
    const now = new Date();
    const data: Prisma.JobOpeningUpdateInput = {};
    if (inactive) {
      if (!job.inactiveAt) data.inactiveAt = now;
    } else if (job.inactiveAt) {
      data.inactiveAt = null;
      if (isVisibleStatus(job.status)) {
        data.publishedAt = now;
        data.restoredAt = null;
      } else {
        data.restoredAt = now;
      }
    }
    const next =
      Object.keys(data).length === 0
        ? job
        : await this.prisma.jobOpening.update({ where: { uid }, data, select: managedJobSelect });
    const submission = await this.prisma.jobOpeningSubmission.findUnique({
      where: { jobOpeningUid: uid },
      include: submissionInclude,
    });
    if (submission) {
      return this.toSubmissionItem({ ...submission, jobOpening: next }, actor);
    }
    return this.toManagedItem(next, actor);
  }

  private async decide(
    email: string | undefined,
    uid: string,
    status: 'APPROVED' | 'REJECTED' | 'OPEN'
  ): Promise<JobSubmissionListItem> {
    const actor = await this.requireActor(email);
    if (status !== 'OPEN' && !actor.isAdmin) {
      throw new ForbiddenException('Only a Directory Admin can review a role');
    }
    const existing = await this.prisma.jobOpeningSubmission.findUnique({ where: { uid }, include: submissionInclude });
    if (!existing) {
      throw new NotFoundException('Submission not found');
    }
    if (status === 'OPEN') {
      return this.reopen(actor, existing);
    }
    if (existing.status === status && (status === 'REJECTED' || existing.jobOpeningUid)) {
      return this.toSubmissionItem(existing, actor);
    }
    const reviewingRejected = existing.status === JobOpeningSubmissionStatus.REJECTED && status === 'APPROVED';
    if (existing.status !== JobOpeningSubmissionStatus.OPEN && !reviewingRejected) {
      throw new ConflictException('Submission is already reviewed');
    }
    let reviewed: SubmissionRow;
    try {
      reviewed = await this.prisma.$transaction(async (tx) => {
        const now = new Date();
        let jobOpeningUid = existing.jobOpeningUid;
        if (status === 'APPROVED') {
          const job = await tx.jobOpening.create({
            data: {
              managedBy: JobOpeningManagedBy.MANUAL,
              status: JobOpeningStatus.CONFIRMED,
              publishedAt: now,
              sourceLink: existing.sourceLink ?? null,
              companyName: existing.team.name,
              signalType: 'manual',
              roleTitle: existing.roleTitle,
              roleCategory: existing.roleCategory,
              seniority: givenOrNull(existing.seniority),
              workMode: givenOrNull(existing.workMode),
              location: existing.location,
              descriptionHtml: existing.descriptionHtml,
              detectionDate: now,
              postedDate: now,
              sourceType: 'manual',
              detectionMethod: 'form',
              canonicalKey: `manual:${existing.uid}`,
              dedupKey: `manual:${existing.uid}`,
              teamUid: existing.teamUid,
            },
            select: { uid: true },
          });
          jobOpeningUid = job.uid;
        }
        return tx.jobOpeningSubmission.update({
          where: { uid },
          data: {
            status,
            jobOpeningUid,
            reviewedByMemberUid: actor.uid,
            reviewedAt: now,
          },
          include: submissionInclude,
        });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const again = await this.prisma.jobOpeningSubmission.findUnique({ where: { uid }, include: submissionInclude });
        if (again?.jobOpeningUid) return this.toSubmissionItem(again, actor);
      }
      throw error;
    }
    return this.toSubmissionItem(reviewed, actor);
  }

  private async reopen(actor: Actor, existing: SubmissionRow): Promise<JobSubmissionListItem> {
    if (!this.canResubmit(actor, existing.teamUid)) {
      throw new ForbiddenException('You cannot send this role back to review');
    }
    if (existing.status === JobOpeningSubmissionStatus.OPEN) {
      return this.toSubmissionItem(existing, actor);
    }
    if (existing.status !== JobOpeningSubmissionStatus.REJECTED) {
      throw new ConflictException('Submission is already reviewed');
    }
    const updated = await this.prisma.jobOpeningSubmission.update({
      where: { uid: existing.uid },
      data: { status: JobOpeningSubmissionStatus.OPEN, reviewedByMemberUid: null, reviewedAt: null },
      include: submissionInclude,
    });
    return this.toSubmissionItem(updated, actor);
  }

  private canResubmit(actor: Actor, teamUid: string): boolean {
    if (actor.isAdmin || managesJobs(actor, teamUid)) return true;
    if (!actor.approved || actor.isJobAspirant) return false;
    return actor.memberships.some((row) => row.teamUid === teamUid);
  }

  private async edit(
    email: string | undefined,
    uid: string,
    body: JobSubmissionFields
  ): Promise<JobSubmissionListItem> {
    const actor = await this.requireActor(email);
    const existing = await this.prisma.jobOpeningSubmission.findUnique({ where: { uid }, include: submissionInclude });
    if (!existing) {
      throw new NotFoundException('Submission not found');
    }
    if (!canManageTeam(actor, existing.teamUid)) {
      throw new ForbiddenException('Only a team lead, a team admin or a Directory Admin can edit this role');
    }
    const descriptionHtml = this.descriptionOrThrow(body.descriptionHtml);
    const sourceLink = body.applyUrl === undefined ? existing.sourceLink : this.postingLinkOrThrow(body.applyUrl);
    const fields = {
      roleTitle: body.roleTitle,
      roleCategory: body.roleCategory,
      location: body.location ?? [],
      descriptionHtml,
      sourceLink,
    };
    const seniority = body.seniority ?? null;
    const workMode = body.workMode ?? null;
    const updated = await this.prisma.$transaction(async (tx) => {
      if (existing.jobOpeningUid) {
        await tx.jobOpening.update({
          where: { uid: existing.jobOpeningUid },
          data: { ...fields, seniority, workMode },
        });
      }
      return tx.jobOpeningSubmission.update({
        where: { uid },
        data: { ...fields, seniority: seniority ?? '', workMode: workMode ?? '' },
        include: submissionInclude,
      });
    });
    return this.toSubmissionItem(updated, actor);
  }

  private canSubmit(actor: Actor, teamUid: string): boolean {
    if (actor.isAdmin) return true;
    return actor.approved && !actor.isJobAspirant && actor.memberships.some((row) => row.teamUid === teamUid);
  }

  private assertCanSubmit(actor: Actor, teamUid: string) {
    if (actor.isAdmin) return;
    if (!actor.approved) {
      throw new ForbiddenException('Member is not approved');
    }
    if (actor.isJobAspirant) {
      throw new ForbiddenException('Job aspirant cannot submit a role');
    }
    if (!actor.memberships.some((row) => row.teamUid === teamUid)) {
      throw new ForbiddenException('Not a member of this team');
    }
  }

  private postingLinkOrThrow(value: string | null | undefined): string | null {
    const withProtocol = withHttpProtocol(value ?? '');
    if (!withProtocol) return null;
    if (withProtocol.length > ROLE_APPLY_URL_MAX) {
      throw new UnprocessableEntityException('Link is too long');
    }
    let url: URL;
    try {
      url = new URL(withProtocol);
    } catch {
      throw new UnprocessableEntityException('Enter an http or https link');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new UnprocessableEntityException('Enter an http or https link');
    }
    return withProtocol;
  }

  private descriptionOrThrow(html: string): string {
    const clean = sanitizeJobDescriptionHtml(html);
    const plain = plainText(clean ?? '');
    if (!plain) {
      throw new UnprocessableEntityException('Description is required');
    }
    if (plain.length > ROLE_DESCRIPTION_MAX) {
      throw new UnprocessableEntityException('Description is too long');
    }
    return clean as string;
  }

  private async submissionRows(actor: Actor, { status, teamUid }: ListFilter = {}): Promise<Listed[]> {
    if (!actor.isAdmin && !actor.approved) return [];
    const memberTeamUids = actor.memberships.map((row) => row.teamUid);
    // A team filter only narrows the caller's own teams. It never adds a team.
    const teamUids = teamUid ? memberTeamUids.filter((uid) => uid === teamUid) : memberTeamUids;
    if (!actor.isAdmin && teamUids.length === 0) return [];
    const where: Prisma.JobOpeningSubmissionWhereInput = actor.isAdmin
      ? teamUid
        ? { teamUid }
        : {}
      : { teamUid: { in: teamUids } };
    // Filter IN_REVIEW in the query, so a board-wide list does not read old rows. The rows match submissionStatus.
    if (status === 'IN_REVIEW') {
      where.OR = [
        { status: JobOpeningSubmissionStatus.OPEN },
        { status: JobOpeningSubmissionStatus.APPROVED, jobOpeningUid: null },
      ];
    }
    const submissions = await this.prisma.jobOpeningSubmission.findMany({
      where,
      include: submissionInclude,
      orderBy: { updatedAt: 'desc' },
    });
    return submissions
      .map((row) => ({ updatedAt: row.updatedAt, item: this.toSubmissionItem(row, actor) }))
      .filter((row) => row.item.status !== 'CLOSED' || canManageTeam(actor, row.item.teamUid));
  }

  private async managedJobRows(actor: Actor, teamUid?: string): Promise<Listed[]> {
    const managedTeamUids = actor.memberships
      .filter((row) => row.managesJobs && (!teamUid || row.teamUid === teamUid))
      .map((row) => row.teamUid);
    if (!actor.isAdmin && managedTeamUids.length === 0) return [];
    const jobs = await this.prisma.jobOpening.findMany({
      where: {
        teamUid: actor.isAdmin ? (teamUid ? teamUid : { not: null }) : { in: managedTeamUids },
        AND: [
          {
            OR: [
              { managedBy: null },
              { managedBy: JobOpeningManagedBy.ENRICHMENT },
              { managedBy: JobOpeningManagedBy.MANUAL },
            ],
          },
          {
            OR: [
              { inactiveAt: { not: null } },
              { restoredAt: { not: null }, status: { in: HIDDEN_JOB_OPENING_STATUSES } },
            ],
          },
        ],
      },
      select: managedJobSelect,
    });
    const linked = new Set(
      (
        await this.prisma.jobOpeningSubmission.findMany({
          where: { jobOpeningUid: { in: jobs.map((job) => job.uid) } },
          select: { jobOpeningUid: true },
        })
      )
        .map((row) => row.jobOpeningUid)
        .filter((uid): uid is string => Boolean(uid))
    );
    return jobs
      .filter((job) => job.team && !linked.has(job.uid))
      .map((job) => ({ updatedAt: job.updatedAt, item: this.toManagedItem(job, actor) }));
  }

  private toSubmissionItem(row: SubmissionRow, actor: Actor): JobSubmissionListItem {
    const job = row.jobOpening;
    const status = this.submissionStatus(row);
    const manage = canManageTeam(actor, row.teamUid);
    return {
      uid: row.uid,
      submissionUid: row.uid,
      jobOpeningUid: job?.uid ?? row.jobOpeningUid,
      teamUid: row.teamUid,
      teamName: row.team.name,
      title: job?.roleTitle ?? row.roleTitle,
      status,
      roleCategory: job?.roleCategory ?? row.roleCategory,
      seniority: job ? job.seniority : givenOrNull(row.seniority),
      workMode: job ? job.workMode : givenOrNull(row.workMode),
      location: job?.location ?? row.location,
      descriptionHtml: job?.descriptionHtml ?? row.descriptionHtml,
      applyUrl: job?.sourceLink ?? row.sourceLink ?? null,
      isManual: true,
      canEdit: manage,
      canDecide: actor.isAdmin && status === 'IN_REVIEW',
      canApprove: actor.isAdmin && (status === 'IN_REVIEW' || status === 'REJECTED'),
      canResubmit: status === 'REJECTED' && this.canResubmit(actor, row.teamUid),
      canSetInactive: manage && (status === 'LIVE' || status === 'INACTIVE'),
    };
  }

  private toManagedItem(job: ManagedJob, actor: Actor): JobSubmissionListItem {
    const status: JobSubmissionViewStatus = isVisibleStatus(job.status)
      ? job.inactiveAt
        ? 'INACTIVE'
        : 'LIVE'
      : 'CLOSED';
    const manage = Boolean(job.teamUid && canManageTeam(actor, job.teamUid));
    return {
      uid: job.uid,
      submissionUid: null,
      jobOpeningUid: job.uid,
      teamUid: job.teamUid as string,
      teamName: job.team?.name ?? '',
      title: job.roleTitle,
      status,
      roleCategory: job.roleCategory,
      seniority: job.seniority,
      workMode: job.workMode,
      location: job.location,
      descriptionHtml: job.descriptionHtml,
      applyUrl: job.sourceLink ?? null,
      isManual: job.managedBy === JobOpeningManagedBy.MANUAL,
      canEdit: false,
      canDecide: false,
      canApprove: false,
      canResubmit: false,
      canSetInactive: manage && (status === 'LIVE' || status === 'INACTIVE'),
    };
  }

  private submissionStatus(row: SubmissionRow): JobSubmissionViewStatus {
    if (row.status === JobOpeningSubmissionStatus.OPEN) return 'IN_REVIEW';
    if (row.status === JobOpeningSubmissionStatus.REJECTED) return 'REJECTED';
    const job = row.jobOpening;
    if (!job) return 'IN_REVIEW';
    if (!isVisibleStatus(job.status)) return 'CLOSED';
    if (job.inactiveAt) return 'INACTIVE';
    return 'LIVE';
  }

  private async requireActor(email: string | undefined): Promise<Actor> {
    if (!email) {
      throw new UnauthorizedException();
    }
    const now = new Date();
    const member = await this.prisma.member.findUnique({
      where: { email },
      select: {
        uid: true,
        deletedAt: true,
        memberApproval: { select: { state: true } },
        policyAssignmentsV2: {
          where: { policy: { code: JOB_ASPIRANT_POLICY_CODE } },
          select: { uid: true },
          take: 1,
        },
        teamMemberRoles: {
          where: currentMembershipWhere(now),
          select: { teamUid: true, mainTeam: true, team: { select: { name: true } }, ...TEAM_ROLE_ROW_SELECT },
        },
      },
    });
    if (!member || member.deletedAt) {
      throw new UnauthorizedException();
    }
    const adminCount = await this.prisma.member.count({
      where: { uid: member.uid, ...directoryAdminMemberWhere() },
    });
    return {
      uid: member.uid,
      isAdmin: adminCount > 0,
      isJobAspirant: member.policyAssignmentsV2.length > 0,
      approved: member.memberApproval?.state === 'APPROVED',
      memberships: member.teamMemberRoles.map((row) => ({
        teamUid: row.teamUid,
        teamName: row.team.name,
        managesJobs: opensTeamRight(teamStanding(row, now), 'manageJobs'),
        mainTeam: row.mainTeam,
      })),
    };
  }
}
