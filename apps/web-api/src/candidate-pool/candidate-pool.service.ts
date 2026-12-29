import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CANDIDATES_ANNOUNCEMENT_UI_FLAG,
  CandidateAiSummary,
  CandidatePoolAccessResponse,
  CandidatePoolAnnouncementResponse,
  CandidatePoolItem,
  CandidatePoolLeadTeam,
  CandidatePoolResponse,
} from 'libs/contracts/src/schema/candidate-pool';
import {
  candidateSummaryScope,
  isInCandidateSummaryScope,
} from '../candidate-ai-summaries/candidate-ai-summaries.constants';
import { readsCvText, SummaryMember, summaryMemberSelect } from '../candidate-ai-summaries/summary-input';
import {
  letOthersRun,
  shownSummary,
  ShownSummaryRow,
  shownSummarySelect,
} from '../candidate-ai-summaries/summary-read';
import { CANDIDATES_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import { AccessControlV2Service } from '../access-control-v2/services/access-control-v2.service';
import { LabosAgentAccessService } from '../labos-agent/labos-agent-access.service';
import { toWireJobSearchStatus } from '../members/job-search-status';
import { MembersService } from '../members/members.service';
import { PrismaService } from '../shared/prisma.service';
import { AwsService } from '../utils/aws/aws.service';
import { defaultMemberServicesFrom } from '../utils/email/member-services-from';
import { candidateAgentScope, isInCandidateAgentScope } from './candidate-agent.constants';
import { announcedMemberWhere, candidatesPageRoleWhere } from './candidates-launch-audience';
import { CandidatesLaunchAudienceService } from './candidates-launch-audience.service';
import { renderPoolReachOutEmail } from './candidate-pool-reach-out-email';
import { isCandidatesLaunchModalEnabled } from './candidates-launch-modal.constants';
import {
  buildSearchText,
  candidateHaystack,
  completenessScore,
  dedupeSkillTitles,
  eligibleAspirantWhere,
  formatPoolLocation,
  sortPoolItems,
  stripToText,
  yearsOfWork,
} from './candidate-pool.logic';
import { openRolesWhere } from './open-roles-where';

const POOL_FORBIDDEN = 'You cannot open the candidate pool';

type Viewer = {
  uid: string;
  email: string | null;
  name: string | null;
  role: string | null;
  isDirectoryAdmin: boolean;
};

type PageRole = { teamLead: boolean; team: { uid: string; name: string } };

type AspirantRow = Omit<SummaryMember, 'cvImport'> & {
  aboutYou: string | null;
  role: string | null;
  currentCompany: string | null;
  createdAt: Date;
  jobSearchStatus: Parameters<typeof toWireJobSearchStatus>[0];
  customSkills: string[];
  image: { url: string } | null;
  location: { city: string | null; country: string } | null;
  skills: Array<{ title: string }>;
  cvImport: (NonNullable<SummaryMember['cvImport']> & { originalFilename: string }) | null;
};

/** A person of the pool, with what the LabOS agent may build its input from (LAB-3783). */
export type AgentCandidate = SummaryMember & {
  role: string | null;
  customSkills: string[];
  skills: Array<{ title: string }>;
};

type AspirantRowWithSummary = AspirantRow & { aiSummary: ShownSummaryRow | null };

type CvAnswers = Map<string, { madeOf: string; answer: boolean }>;

@Injectable()
export class CandidatePoolService {
  private readonly logger = new Logger(CandidatePoolService.name);
  /**
   * `agentReadsCv` per candidate of the last list, with what it was made of. Redacting takes a pattern for each name: for
   * 500 candidates over a second, each time the server has been idle (LAB-3783).
   */
  private cvAnswers: CvAnswers = new Map();

  constructor(
    private readonly prisma: PrismaService,
    private readonly membersService: MembersService,
    private readonly awsService: AwsService,
    private readonly launchAudience: CandidatesLaunchAudienceService,
    private readonly agentAccess: LabosAgentAccessService,
    private readonly accessControl: AccessControlV2Service
  ) {}

  async access(userEmail: string | undefined): Promise<CandidatePoolAccessResponse> {
    const viewer = await this.findViewer(userEmail);
    if (!viewer) return { canAccess: false, leadTeams: [] };
    const roles = await this.pageRoles(viewer.uid);
    return {
      canAccess: await this.canOpenPool(viewer, roles.length > 0),
      leadTeams: await this.withOpenRoles(roles),
    };
  }

  /**
   * The Candidates launch modal (LAB-3729): the switch is on (`CANDIDATES_LAUNCH_MODAL_ENABLED`), the member is in the
   * launch audience and has not closed it yet. While the switch is off nothing is read from the database.
   */
  async announcement(userEmail: string | undefined): Promise<CandidatePoolAnnouncementResponse> {
    if (!isCandidatesLaunchModalEnabled()) return { show: false };
    const viewer = await this.findViewer(userEmail);
    if (!viewer) return { show: false };
    const row = await this.prisma.member.findUnique({ where: { uid: viewer.uid }, select: { uiFlags: true } });
    if (!row) return { show: false };
    const flags = (row.uiFlags as Record<string, unknown> | null) ?? {};
    if (flags[CANDIDATES_ANNOUNCEMENT_UI_FLAG] === true) return { show: false };
    return { show: await this.launchAudience.includes(viewer.uid) };
  }

  async list(userEmail: string | undefined): Promise<CandidatePoolResponse> {
    const viewer = await this.requireViewer(userEmail);
    const leadTeams = await this.leadTeams(viewer.uid);
    if (!(await this.canOpenPool(viewer, leadTeams.length > 0))) {
      throw new ForbiddenException(POOL_FORBIDDEN);
    }
    const items = await this.poolItems();
    // No access read while the switch lets nobody's data out.
    const hasAgent = candidateAgentScope().length > 0 && (await this.agentAccess.isEnabled(viewer.uid));
    const candidates = items.map((item) => ({
      ...item,
      agentAvailable: hasAgent && isInCandidateAgentScope(item.uid),
    }));
    return { candidates: sortPoolItems(candidates), leadTeams };
  }

  /**
   * The person the caller may ask the LabOS agent about (LAB-3783), or null for every reason they may not: the switch, a
   * caller who cannot open the page, a person who is not in the pool. The agent calls it on each message.
   *
   * The caller first, then the list of the switch: the other way round, the time of the 404 tells a caller who cannot
   * open the page which uids are on the list.
   */
  async candidateForAgent(userEmail: string | undefined, memberUid: string): Promise<AgentCandidate | null> {
    const viewer = await this.findViewer(userEmail);
    if (!viewer) return null;
    if (!(await this.viewerCanOpenPool(viewer))) return null;
    if (!isInCandidateAgentScope(memberUid)) return null;
    return this.prisma.member.findFirst({
      where: { uid: memberUid, ...eligibleAspirantWhere() },
      select: { ...summaryMemberSelect, role: true, customSkills: true, skills: { select: { title: true } } },
    });
  }

  /**
   * What the page's role filter looks in, one text per candidate on the page now (LAB-3725): the launch email uses it to
   * leave out a filter that would show nobody. One query, no summaries.
   */
  async searchTexts(): Promise<string[]> {
    const rows = await this.prisma.member.findMany({ where: eligibleAspirantWhere(), select: aspirantSelect });
    return rows.map((row) => candidateHaystack(toItem(row as AspirantRow, null, false)));
  }

  private async poolItems(): Promise<CandidatePoolItem[]> {
    // Nobody is in scope when the flag is off or the member list is empty.
    if (candidateSummaryScope().length === 0) {
      const rows = await this.prisma.member.findMany({ where: eligibleAspirantWhere(), select: aspirantSelect });
      return this.toItems(rows as unknown as AspirantRow[], () => null);
    }
    const rows = await this.prisma.member.findMany({
      where: eligibleAspirantWhere(),
      select: aspirantWithSummarySelect,
    });
    return this.toItems(rows as unknown as AspirantRowWithSummary[], (row, now) => this.summaryOf(row, now));
  }

  private async toItems<Row extends AspirantRow>(
    rows: Row[],
    summaryOf: (row: Row, now: Date) => CandidateAiSummary | null
  ): Promise<CandidatePoolItem[]> {
    const now = new Date();
    const items: CandidatePoolItem[] = [];
    const answers: CvAnswers = new Map();
    for (const [index, row] of rows.entries()) {
      await letOthersRun(index);
      items.push(toItem(row, summaryOf(row, now), this.agentReadsCv(row, now, answers)));
    }
    this.cvAnswers = answers;
    return items;
  }

  /**
   * Null for a member who is not on the list, also when a summary is stored. One broken row must not close the page:
   * that candidate has no summary then.
   */
  private summaryOf(row: AspirantRowWithSummary, now: Date): CandidateAiSummary | null {
    if (!isInCandidateSummaryScope(row.uid)) return null;
    try {
      return shownSummary(row, row.aiSummary, now);
    } catch (error) {
      this.logger.error(`candidate summary of ${row.uid} cannot be read: ${(error as Error)?.name ?? 'unknown error'}`);
      return null;
    }
  }

  /**
   * Whether the agent's input for this candidate has text of the CV after the redaction, so the page never says
   * "read the CV" of an empty one. False for a broken row, which must not close the page.
   */
  private agentReadsCv(row: AspirantRow, now: Date, answers: CvAnswers): boolean {
    if (!row.cvImport) return false;
    try {
      const madeOf = cvAnswerKey(row);
      const known = this.cvAnswers.get(row.uid);
      const answer = known?.madeOf === madeOf ? known.answer : readsCvText(row, now);
      answers.set(row.uid, { madeOf, answer });
      return answer;
    } catch (error) {
      this.logger.error(`CV of ${row.uid} cannot be read: ${(error as Error)?.name ?? 'unknown error'}`);
      return false;
    }
  }

  async reachOut(userEmail: string | undefined, memberUid: string, message: string): Promise<{ sent: true }> {
    const viewer = await this.requireViewer(userEmail);
    const leadTeams = await this.leadTeams(viewer.uid);
    if (!(await this.canOpenPool(viewer, leadTeams.length > 0))) {
      throw new ForbiddenException(POOL_FORBIDDEN);
    }
    const candidate = await this.prisma.member.findFirst({
      where: { uid: memberUid, ...eligibleAspirantWhere() },
      select: { uid: true, email: true, name: true },
    });
    if (!candidate) {
      throw new NotFoundException('This candidate is not in the pool');
    }
    if (!candidate.email) {
      throw new BadRequestException('This candidate has no email address');
    }

    const email = renderPoolReachOutEmail({
      candidateName: candidate.name,
      senderName: viewer.name ?? '',
      senderRole: viewer.role,
      senderTeam: leadTeams[0]?.name ?? null,
      senderEmail: viewer.email ?? '',
      senderUid: viewer.uid,
      message,
    });
    const from = defaultMemberServicesFrom();
    const replyTo = viewer.email ?? undefined;
    if (!this.awsService.isEmailServiceEnabled()) {
      this.logger.log(
        `candidate pool reach-out preview (email disabled) to ${candidate.uid} subject "${email.subject}"`
      );
      return { sent: true };
    }
    try {
      await this.awsService.sendHtmlEmail({
        from,
        to: [candidate.email],
        subject: email.subject,
        html: email.html,
        text: email.text,
        replyTo,
      });
    } catch (error) {
      this.logger.error(
        `candidate pool reach-out to ${candidate.uid} failed: ${error instanceof Error ? error.message : String(error)}`
      );
      throw new InternalServerErrorException('The message could not be sent');
    }
    return { sent: true };
  }

  /**
   * Whoever may open the page through a lead role or `candidates.view` may open a pool Job Aspirant's CV.
   * Directory admins are already allowed by the CV service before this runs.
   */
  async canViewAspirantCv(viewerUid: string, memberUid: string): Promise<boolean> {
    const leadTeams = await this.leadTeams(viewerUid);
    if (leadTeams.length === 0 && !(await this.permissionOpensPool(viewerUid))) return false;
    const aspirant = await this.prisma.member.findFirst({
      where: { uid: memberUid, ...eligibleAspirantWhere() },
      select: { uid: true },
    });
    return Boolean(aspirant);
  }

  private async requireViewer(userEmail: string | undefined): Promise<Viewer> {
    const viewer = await this.findViewer(userEmail);
    if (!viewer) throw new ForbiddenException(POOL_FORBIDDEN);
    return viewer;
  }

  private async findViewer(userEmail: string | undefined): Promise<Viewer | null> {
    if (!userEmail) return null;
    const member = await this.membersService.findMemberByEmail(userEmail);
    if (!member) return null;
    return {
      uid: member.uid,
      email: member.email ?? null,
      name: member.name ?? null,
      role: member.role ?? null,
      isDirectoryAdmin: member.isDirectoryAdmin === true,
    };
  }

  private async canOpenPool(viewer: Viewer, hasLeadRole: boolean): Promise<boolean> {
    if (viewer.isDirectoryAdmin || hasLeadRole) return true;
    return this.permissionOpensPool(viewer.uid);
  }

  private async viewerCanOpenPool(viewer: Viewer): Promise<boolean> {
    if (viewer.isDirectoryAdmin) return true;
    return this.canOpenPool(viewer, (await this.pageRoles(viewer.uid)).length > 0);
  }

  private async permissionOpensPool(memberUid: string): Promise<boolean> {
    try {
      const { allowed } = await this.accessControl.hasPermission(memberUid, CANDIDATES_PERMISSIONS.VIEW);
      if (!allowed) return false;
    } catch {
      return false;
    }
    const member = await this.prisma.member.findFirst({
      where: { uid: memberUid, ...announcedMemberWhere() },
      select: { uid: true },
    });
    return Boolean(member);
  }

  /** The roles that open the page to this member. A team they lead comes first: the reach-out email names the first one. */
  private pageRoles(memberUid: string): Promise<PageRole[]> {
    return this.prisma.teamMemberRole.findMany({
      where: candidatesPageRoleWhere(memberUid, new Date()),
      select: { teamLead: true, team: { select: { uid: true, name: true } } },
      orderBy: { teamLead: 'desc' },
    });
  }

  /**
   * The teams of those roles: the ones they lead.
   * The field keeps the name `leadTeams` for the deployed frontend.
   */
  private async leadTeams(memberUid: string): Promise<CandidatePoolLeadTeam[]> {
    return this.withOpenRoles(await this.pageRoles(memberUid));
  }

  private async withOpenRoles(roles: PageRole[]): Promise<CandidatePoolLeadTeam[]> {
    const teams = new Map<string, string>();
    for (const role of roles) {
      if (role.team) teams.set(role.team.uid, role.team.name);
    }
    if (teams.size === 0) return [];
    const openings = await this.prisma.jobOpening.findMany({
      where: openRolesWhere([...teams.keys()]),
      select: { uid: true, roleTitle: true, teamUid: true },
      orderBy: { publishedAt: 'desc' },
    });
    return [...teams.entries()].map(([uid, name]) => ({
      uid,
      name,
      openRoles: openings
        .filter((opening) => opening.teamUid === uid)
        .map((opening) => ({ uid: opening.uid, title: opening.roleTitle })),
    }));
  }
}

/** The row's own fields and everything the input of the summary and the agent is made of (LAB-3740, LAB-3783). */
const aspirantSelect: Prisma.MemberSelect = {
  ...summaryMemberSelect,
  aboutYou: true,
  role: true,
  currentCompany: true,
  createdAt: true,
  jobSearchStatus: true,
  customSkills: true,
  image: { select: { url: true } },
  location: { select: { city: true, country: true } },
  skills: { select: { title: true } },
  cvImport: { select: { ...summaryMemberSelect.cvImport.select, originalFilename: true } },
};

const aspirantWithSummarySelect = {
  ...aspirantSelect,
  aiSummary: { select: shownSummarySelect },
};

/** Everything `agentReadsCv` depends on. `updatedAt` changes with each write of the CV and its parse. */
function cvAnswerKey(row: AspirantRow): string {
  const { cvImport: cv } = row;
  return JSON.stringify([
    cv && [cv.status, cv.updatedAt, cv.uploadedAt],
    row.name,
    row.linkedinHandler,
    row.githubHandler,
    row.twitterHandler,
    row.telegramHandler,
    row.discordHandler,
    row.blueskyHandler,
  ]);
}

function toItem(row: AspirantRow, aiSummary: CandidateAiSummary | null, agentReadsCv: boolean): CandidatePoolItem {
  const skills = dedupeSkillTitles([...row.skills.map((skill) => skill.title), ...row.customSkills]);
  const hasCv = Boolean(row.cvImport?.uploadedAt);
  const place = formatPoolLocation(row.location);
  const wireStatus = toWireJobSearchStatus(row.jobSearchStatus);
  const status = wireStatus === 'not-looking' ? null : wireStatus;
  return {
    uid: row.uid,
    name: row.name,
    imageUrl: row.image?.url ?? null,
    title: row.role?.trim() || null,
    company: row.currentCompany?.trim() || null,
    location: place.location,
    country: place.country,
    jobSearchStatus: status,
    skills,
    years: yearsOfWork(row.experiences),
    joinedAt: row.createdAt.toISOString(),
    hasCv,
    cvFileName: hasCv ? row.cvImport?.originalFilename ?? null : null,
    completenessScore: completenessScore({
      bio: row.bio,
      skillCount: skills.length,
      experienceCount: row.experiences.length,
      hasCv,
      linkedinHandler: row.linkedinHandler,
      githubHandler: row.githubHandler,
      hasLocation: Boolean(place.location),
      title: row.role,
    }),
    searchText: buildSearchText([
      row.bio,
      row.aboutYou,
      row.role,
      row.currentCompany,
      ...skills,
      ...row.experiences.flatMap((entry) => [entry.title, entry.company, stripToText(entry.description)]),
      ...cvBits(row.cvImport?.payload),
    ]),
    // Not in `searchText`: a search must find what the person wrote.
    aiSummary,
    agentAvailable: false,
    agentReadsCv,
  };
}

function cvBits(payload: Prisma.JsonValue | null | undefined): string[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const record = payload as Record<string, unknown>;
  const skills = Array.isArray(record.skills)
    ? record.skills.filter((skill): skill is string => typeof skill === 'string')
    : [];
  const experiences = Array.isArray(record.experiences) ? record.experiences : [];
  const fromJobs = experiences.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const job = entry as Record<string, unknown>;
    return [job.title, job.company, job.description].filter((value): value is string => typeof value === 'string');
  });
  const role = typeof record.role === 'string' ? record.role : '';
  return [role, ...skills, ...fromJobs];
}
