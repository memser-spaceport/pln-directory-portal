import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, ProjectActivityProposal, ProjectStatus, TeamStatus } from '@prisma/client';
import pLimit from 'p-limit';
import { LISTED_PROJECT_WHERE } from '../projects/listed-project-where';
import { PrismaService } from '../shared/prisma.service';
import { CacheService } from '../utils/cache/cache.service';
import { ListProjectActivityQuery, ProjectActivityDecision, ProjectActivityView } from './dto/project-activity.dto';
import { readGithubActivity } from './github-activity';
import { isProjectAutoCloseEnabled, projectAutoCloseMinScore } from './project-activity-config';
import { RECENT_DAYS, assessProject, canAutoClose, needsReview } from './project-activity-rules';
import { findWebsite, parseGithubLinks } from './project-links';
import { checkWebsite } from './website-check';
import { DAY_IN_MS } from '../constants/time';
import { SYSTEM_REVIEWER } from '../team-closure-review/team-closure-config';

export const PROJECT_ACTIVITY_LOCK_KEY = 'project-activity';
export const CLAIM_LEASE_MS = 60 * 60 * 1000;
/** A scheduled run leaves out projects checked this recently: another API instance has just done them. */
export const FRESH_CHECK_MS = 60 * 60 * 1000;
export const CHECK_CONCURRENCY = 5;
const RUN_IN_PROGRESS = 'A project activity run is already in progress';

export type ProjectActivityRunResult = {
  checked: number;
  active: number;
  inactive: number;
  unclassified: number;
  /** Lookups that failed; these projects keep their earlier assessment. */
  failed: number;
  /** Projects this run closed by the score. */
  autoClosed: number;
};

const CLAIMED_SELECT = Prisma.validator<Prisma.ProjectSelect>()({
  uid: true,
  projectLinks: true,
  createdAt: true,
  maintainingTeam: { select: { name: true, status: true } },
  activityAssessment: { select: { websiteFailures: true, websiteFailedAt: true } },
});
type ClaimedProject = Prisma.ProjectGetPayload<{ select: typeof CLAIMED_SELECT }>;

const LIST_SELECT = Prisma.validator<Prisma.ProjectSelect>()({
  uid: true,
  name: true,
  status: true,
  logo: { select: { url: true } },
  maintainingTeam: { select: { uid: true, name: true, status: true } },
  activityAssessment: {
    select: {
      proposal: true,
      score: true,
      reasons: true,
      evidence: true,
      checkedAt: true,
      lastError: true,
      decidedStatus: true,
      decidedOnProposal: true,
      decidedAt: true,
      decidedByEmail: true,
      decisionNote: true,
    },
  },
});
type ListedProject = Prisma.ProjectGetPayload<{ select: typeof LIST_SELECT }>;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const proposalOf = (project: ListedProject) =>
  project.activityAssessment?.proposal ?? ProjectActivityProposal.UNCLASSIFIED;
const isAutoDecided = (project: ListedProject) => project.activityAssessment?.decidedByEmail === SYSTEM_REVIEWER;

const VIEW_FILTERS: Record<ProjectActivityView, (project: ListedProject, now: Date) => boolean> = {
  needs_review: (project, now) =>
    needsReview(
      {
        status: project.status,
        proposal: proposalOf(project),
        decidedOnProposal: project.activityAssessment?.decidedOnProposal ?? null,
        decidedAt: project.activityAssessment?.decidedAt ?? null,
      },
      now
    ),
  active: ({ status }) => status === ProjectStatus.ACTIVE,
  inactive: ({ status }) => status === ProjectStatus.INACTIVE,
  unclassified: (project) => proposalOf(project) === ProjectActivityProposal.UNCLASSIFIED,
  all: () => true,
};

const toResponse = (project: ListedProject) => ({
  project: { uid: project.uid, name: project.name, status: project.status, logoUrl: project.logo?.url ?? null },
  team: project.maintainingTeam,
  proposal: proposalOf(project),
  score: project.activityAssessment?.score ?? null,
  reasons: project.activityAssessment?.reasons ?? [],
  evidence: project.activityAssessment?.evidence ?? null,
  checkedAt: project.activityAssessment?.checkedAt ?? null,
  lastError: project.activityAssessment?.lastError ?? null,
  decision: project.activityAssessment?.decidedAt
    ? {
        status: project.activityAssessment.decidedStatus,
        onProposal: project.activityAssessment.decidedOnProposal,
        at: project.activityAssessment.decidedAt,
        byEmail: project.activityAssessment.decidedByEmail,
        note: project.activityAssessment.decisionNote,
        automatic: isAutoDecided(project),
      }
    : null,
});

/**
 * Project activity (LAB-3709). A check reads each listed project's GitHub commits, website and maintainer team,
 * proposes a status and scores how likely the project is inactive. An admin's decision changes the project; so does a
 * high score, when automatic closing is on.
 */
@Injectable()
export class ProjectActivityService {
  private readonly logger = new Logger(ProjectActivityService.name);
  private running = false;

  constructor(private readonly prisma: PrismaService, private readonly cache: CacheService) {}

  /** Starts a run in the background and returns at once: a run can outlast the gateway's request timeout. */
  async startRun(): Promise<{ started: true }> {
    if (this.running) throw new ConflictException(RUN_IN_PROGRESS);
    this.running = true;
    let projects: ClaimedProject[];
    try {
      projects = await this.claim({ skipFresh: false });
      if (projects.length === 0 && (await this.prisma.project.count({ where: LISTED_PROJECT_WHERE })) > 0) {
        throw new ConflictException(RUN_IN_PROGRESS);
      }
    } catch (error) {
      this.running = false;
      throw error;
    }
    this.checkAll(projects)
      .catch((error) => this.logger.error(`Project activity run failed: ${messageOf(error)}`))
      .finally(() => {
        this.running = false;
      });
    return { started: true };
  }

  /** The scheduled run. */
  async run(): Promise<ProjectActivityRunResult> {
    if (this.running) throw new ConflictException(RUN_IN_PROGRESS);
    this.running = true;
    try {
      return await this.checkAll(await this.claim({ skipFresh: true }));
    } finally {
      this.running = false;
    }
  }

  async list(query: ListProjectActivityQuery) {
    const now = new Date();
    // The review rule stays in one place, in code: there are about a hundred projects.
    const projects = await this.prisma.project.findMany({
      where: {
        ...LISTED_PROJECT_WHERE,
        ...(query.q ? { name: { contains: query.q, mode: 'insensitive' } } : {}),
      },
      select: LIST_SELECT,
      orderBy: [{ name: 'asc' }, { uid: 'asc' }],
    });
    // Highest score first; projects without a score last. The sort keeps the name order within a score.
    const scoreOf = (project: ListedProject) => project.activityAssessment?.score ?? -1;
    projects.sort((a, b) => scoreOf(b) - scoreOf(a));
    const inView = (view: ProjectActivityView) => projects.filter((project) => VIEW_FILTERS[view](project, now));
    const counts = Object.fromEntries(
      Object.keys(VIEW_FILTERS).map((view) => [view, inView(view as ProjectActivityView).length])
    ) as Record<ProjectActivityView, number>;
    const start = (query.page - 1) * query.pageSize;
    return {
      items: inView(query.view)
        .slice(start, start + query.pageSize)
        .map(toResponse),
      total: counts[query.view],
      counts,
      autoClosed: projects.filter((project) => project.status === ProjectStatus.INACTIVE && isAutoDecided(project))
        .length,
      autoClose: { enabled: isProjectAutoCloseEnabled(), minScore: projectAutoCloseMinScore() },
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** Sets the project's status and records who decided, when, and on which proposal. */
  async decide(projectUid: string, decision: ProjectActivityDecision, adminMemberUid?: string) {
    const decidedByEmail = await this.adminEmail(adminMemberUid);
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Project" WHERE "uid" = ${projectUid} FOR UPDATE`;
      const project = await tx.project.findFirst({
        where: { uid: projectUid, isDeleted: false },
        select: { uid: true, status: true, activityAssessment: { select: { proposal: true } } },
      });
      if (!project) throw new NotFoundException(`Project not found with uid: ${projectUid}.`);
      const decided = {
        decidedStatus: decision.status,
        decidedOnProposal: project.activityAssessment?.proposal ?? ProjectActivityProposal.UNCLASSIFIED,
        decidedAt: new Date(),
        decidedByEmail,
        decisionNote: decision.note || null,
      };
      if (project.status !== decision.status) {
        await tx.project.update({ where: { uid: projectUid }, data: { status: decision.status } });
      }
      await tx.projectActivityAssessment.upsert({
        where: { projectUid },
        create: { projectUid, ...decided },
        update: decided,
      });
      return { projectUid, status: decision.status, previousStatus: project.status, ...decided };
    });
    this.logger.log(
      `Project status decided: project=${projectUid} from=${result.previousStatus} to=${result.status} proposal=${result.decidedOnProposal}`
    );
    await this.cache.reset({ service: 'projects' });
    return { projectUid, status: result.status };
  }

  /**
   * Claims projects under a short advisory-locked transaction and sets a lease on each; the network work then runs
   * outside any transaction. Two instances never get the same project.
   */
  private async claim({ skipFresh }: { skipFresh: boolean }): Promise<ClaimedProject[]> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${PROJECT_ACTIVITY_LOCK_KEY}))::text`;
      const now = new Date();
      const freshSince = new Date(now.getTime() - FRESH_CHECK_MS);
      const projects = await tx.project.findMany({
        where: {
          ...LISTED_PROJECT_WHERE,
          NOT: [
            { activityAssessment: { is: { claimedAt: { gte: new Date(now.getTime() - CLAIM_LEASE_MS) } } } },
            ...(skipFresh ? [{ activityAssessment: { is: { checkedAt: { gte: freshSince } } } }] : []),
          ],
        },
        select: CLAIMED_SELECT,
      });
      const uids = projects.map(({ uid }) => uid);
      await tx.projectActivityAssessment.createMany({
        data: uids.map((projectUid) => ({ projectUid })),
        skipDuplicates: true,
      });
      await tx.projectActivityAssessment.updateMany({ where: { projectUid: { in: uids } }, data: { claimedAt: now } });
      return projects;
    });
  }

  private async checkAll(projects: ClaimedProject[]): Promise<ProjectActivityRunResult> {
    const result: ProjectActivityRunResult = {
      checked: 0,
      active: 0,
      inactive: 0,
      unclassified: 0,
      failed: 0,
      autoClosed: 0,
    };
    if (projects.some(({ projectLinks }) => parseGithubLinks(projectLinks).length > 0) && !process.env.GITHUB_API_KEY) {
      this.logger.warn('GITHUB_API_KEY is not set: GitHub allows only 60 requests an hour, so most lookups will fail');
    }
    const limit = pLimit(CHECK_CONCURRENCY);
    await Promise.all(
      projects.map((project) =>
        limit(async () => {
          try {
            const { proposal, autoClosed } = await this.check(project);
            result.checked++;
            if (autoClosed) result.autoClosed++;
            if (proposal === ProjectActivityProposal.ACTIVE) result.active++;
            else if (proposal === ProjectActivityProposal.INACTIVE) result.inactive++;
            else result.unclassified++;
          } catch (error) {
            result.failed++;
            this.logger.warn(`Project activity check failed: project=${project.uid} error="${messageOf(error)}"`);
            await this.prisma.projectActivityAssessment
              .update({
                where: { projectUid: project.uid },
                data: { lastError: messageOf(error).slice(0, 500), claimedAt: null },
              })
              .catch(() => undefined);
          }
        })
      )
    );
    if (result.autoClosed > 0) await this.cache.reset({ service: 'projects' });
    this.logger.log(`Project activity run: ${JSON.stringify(result)}`);
    return result;
  }

  /** Checks one project and stores the assessment. Throws, storing nothing, when GitHub gave no usable answer. */
  private async check(project: ClaimedProject): Promise<{ proposal: ProjectActivityProposal; autoClosed: boolean }> {
    const now = new Date();
    const { repos, error, ...github } = await readGithubActivity(parseGithubLinks(project.projectLinks));
    const recent =
      !!github.lastActivityAt && now.getTime() - github.lastActivityAt.getTime() <= RECENT_DAYS * DAY_IN_MS;
    // A commit this recent decides on its own; anything else could be wrong with a link unread.
    if (error && !recent) throw new Error(error);

    const { signal, failures, failedAt, ...website } = await checkWebsite(
      findWebsite(project.projectLinks),
      {
        failures: project.activityAssessment?.websiteFailures ?? 0,
        failedAt: project.activityAssessment?.websiteFailedAt ?? null,
      },
      now
    );
    const team = project.maintainingTeam;
    const { proposal, score, reasons } = assessProject(
      {
        github,
        website: signal,
        teamInactive: team?.status === TeamStatus.INACTIVE,
        teamName: team?.name ?? null,
        createdAt: project.createdAt,
      },
      now
    );
    const evidence = {
      github: { outcome: github.outcome, lastActivityAt: github.lastActivityAt?.toISOString() ?? null, repos },
      website: website.url ? { ...website, state: signal.state } : null,
      team,
      createdAt: project.createdAt.toISOString(),
    };
    await this.prisma.projectActivityAssessment.update({
      where: { projectUid: project.uid },
      data: {
        proposal,
        score,
        reasons,
        evidence,
        websiteFailures: failures,
        websiteFailedAt: failedAt,
        checkedAt: now,
        claimedAt: null,
        lastError: null,
      },
    });
    return { proposal, autoClosed: await this.autoClose(project.uid, now) };
  }

  /**
   * Closes the project when automatic closing is on and its stored score allows it. The status and the last decision
   * are read again under a row lock, because an admin may have decided while the check ran.
   */
  private async autoClose(projectUid: string, now: Date): Promise<boolean> {
    if (!isProjectAutoCloseEnabled()) return false;
    const minScore = projectAutoCloseMinScore();
    const score = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Project" WHERE "uid" = ${projectUid} FOR UPDATE`;
      const project = await tx.project.findFirst({
        where: { ...LISTED_PROJECT_WHERE, uid: projectUid },
        select: {
          status: true,
          activityAssessment: { select: { proposal: true, score: true, decidedStatus: true, decidedAt: true } },
        },
      });
      const assessment = project?.activityAssessment;
      if (!project || !assessment || assessment.score === null) return null;
      const candidate = { ...assessment, score: assessment.score, status: project.status };
      if (!canAutoClose(candidate, minScore, now)) return null;
      await tx.project.update({ where: { uid: projectUid }, data: { status: ProjectStatus.INACTIVE } });
      await tx.projectActivityAssessment.update({
        where: { projectUid },
        data: {
          decidedStatus: ProjectStatus.INACTIVE,
          decidedOnProposal: assessment.proposal,
          decidedAt: now,
          decidedByEmail: SYSTEM_REVIEWER,
          decisionNote: `Closed automatically: ${assessment.score}% inactive`,
        },
      });
      return assessment.score;
    });
    if (score === null) return false;
    this.logger.log(`Project closed automatically: project=${projectUid} score=${score}`);
    return true;
  }

  private async adminEmail(memberUid?: string): Promise<string> {
    if (!memberUid) return 'admin';
    const member = await this.prisma.member.findUnique({ where: { uid: memberUid }, select: { email: true } });
    return member?.email ?? memberUid;
  }
}
