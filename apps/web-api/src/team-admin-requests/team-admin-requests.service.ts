import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  MyTeamAdminRequest,
  TeamAdminRequestDecision,
  TeamAdminRequestList,
  TeamAdminRequestRefusal,
  TeamAdminRequestView,
} from 'libs/contracts/src/schema/team-admin-request';
import { directoryAdminMemberWhere } from '../members/member-directory-admin-where';
import { PrismaService } from '../shared/prisma.service';
import { teamStanding } from '../team-roles/team-rights';
import { TeamRolesService } from '../team-roles/team-roles.service';
import { joinedAtOnTeam } from './joined-at';
import {
  applicantSelect,
  isApprovedMember,
  isLiveRequest,
  RequestRow,
  requestSelect,
  statusOf,
  toRequestView,
} from './live-request';
import { TeamAdminRequestEmailsService } from './team-admin-request-emails.service';

type Db = Prisma.TransactionClient;
type Actor = { uid: string; isDirectoryAdmin: boolean };
type AskState = Pick<MyTeamAdminRequest, 'reason' | 'nextRequestAt' | 'request'>;

const DAY_MS = 24 * 60 * 60 * 1000;
/** After a decline, or a request that was closed: the wait before the next one for the same team. */
export const TEAM_ADMIN_REQUEST_WAIT_MS = DAY_MS;
/** New requests per member in 24 hours, over all teams: anyone can join any team, and each request sends emails. */
export const TEAM_ADMIN_REQUESTS_PER_DAY = 5;
/** Postgres: a row that `NOWAIT` asked for is locked. Together the tries last longer than a transaction may (5 seconds). */
const LOCK_NOT_AVAILABLE = '55P03';
const LOCK_ATTEMPTS = 60;
const LOCK_RETRY_MS = 100;

const REFUSALS: Record<TeamAdminRequestRefusal, { status: HttpStatus; message: string }> = {
  NOT_ON_TEAM: { status: HttpStatus.FORBIDDEN, message: 'Only a current member of this team can ask for edit access' },
  NOT_APPROVED: { status: HttpStatus.FORBIDDEN, message: 'Only an approved member can ask for edit access' },
  ALREADY_EDITS: { status: HttpStatus.CONFLICT, message: 'You can already edit this team' },
  ALREADY_ASKED: { status: HttpStatus.CONFLICT, message: 'You already asked for edit access' },
  TOO_SOON: { status: HttpStatus.TOO_MANY_REQUESTS, message: 'You asked recently. Try again later' },
};

/**
 * Requests for the Team Admin role (LAB-3815). The leads of the team review; Directory Admins only while the team has no
 * current lead. Every write takes the team lock of `TeamRolesService` first, as the role changes do.
 */
@Injectable()
export class TeamAdminRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly teamRoles: TeamRolesService,
    private readonly emails: TeamAdminRequestEmailsService
  ) {}

  async mine(teamUid: string, email: string): Promise<MyTeamAdminRequest> {
    await this.requireTeam(teamUid);
    const actor = await this.actorOf(email);
    const [state, leadUids] = await Promise.all([
      this.askState(this.prisma, teamUid, actor),
      this.teamRoles.currentLeadUids(teamUid),
    ]);
    const reviewers = await this.prisma.member.findMany({
      where: { uid: { in: leadUids } },
      select: { uid: true, name: true },
      orderBy: { name: 'asc' },
    });
    return {
      canRequest: state.reason === null,
      reviewedBy: leadUids.length > 0 ? 'TEAM_LEADS' : 'DIRECTORY_ADMINS',
      // Not for someone who is not on the team: they may not be allowed to open it.
      reviewers: state.reason === 'NOT_ON_TEAM' ? [] : reviewers,
      ...state,
    };
  }

  async ask(teamUid: string, email: string): Promise<MyTeamAdminRequest> {
    await this.requireTeam(teamUid);
    const actor = await this.actorOf(email);
    const requestUid = await this.whenFree((tx) => this.store(tx, teamUid, actor));
    const leadUids = await this.teamRoles.currentLeadUids(teamUid);
    const reviewerUids = leadUids.length > 0 ? leadUids : await this.directoryAdminUids();
    void this.emails.asked(requestUid, reviewerUids, leadUids.length === 0);
    return this.mine(teamUid, email);
  }

  /** The open requests, oldest first. */
  async list(teamUid: string, email: string): Promise<TeamAdminRequestList> {
    await this.requireTeam(teamUid);
    await this.requireReviewer(this.prisma, teamUid, await this.actorOf(email));
    const rows = await this.prisma.teamAdminRequest.findMany({
      where: { teamUid, status: 'OPEN' },
      select: requestSelect(teamUid),
      orderBy: { createdAt: 'asc' },
    });
    const open = rows.filter((row) => isLiveRequest(row));
    const joinedAt = await joinedAtOnTeam(
      this.prisma,
      teamUid,
      open.map((row) => row.memberUid)
    );
    const items = open.map((row) => toRequestView(row, joinedAt.get(row.memberUid)));
    return { total: items.length, items };
  }

  /** One request in any status, so an old email link can say who decided it. */
  async one(teamUid: string, requestUid: string, email: string): Promise<TeamAdminRequestView> {
    await this.requireTeam(teamUid);
    await this.requireReviewer(this.prisma, teamUid, await this.actorOf(email));
    return this.view(this.prisma, teamUid, await this.request(this.prisma, teamUid, requestUid));
  }

  /** The first decision counts. Approving gives the role in the same transaction. */
  async decide(input: {
    teamUid: string;
    requestUid: string;
    email: string;
    decision: TeamAdminRequestDecision;
  }): Promise<TeamAdminRequestView> {
    const { teamUid, requestUid, decision } = input;
    await this.requireTeam(teamUid);
    const actor = await this.actorOf(input.email);
    const view = await this.whenFree(async (tx) => {
      await this.teamRoles.lockTeam(tx, teamUid);
      await this.requireReviewer(tx, teamUid, actor);
      const { memberUid } = await this.request(tx, teamUid, requestUid);
      // A member leaves, or loses approval, without the team lock. The trigger that closes the request waits for its row,
      // so there is no lock on the approval here. NOWAIT: see `whenFree`.
      await tx.$queryRaw`SELECT "id" FROM "TeamMemberRole"
        WHERE "memberUid" = ${memberUid} AND "teamUid" = ${teamUid} FOR UPDATE NOWAIT`;
      await tx.$queryRaw`SELECT "uid" FROM "TeamAdminRequest" WHERE "uid" = ${requestUid} FOR UPDATE`;
      const row = await this.request(tx, teamUid, requestUid);
      const status = statusOf(row);
      if (status === 'CLOSED') {
        throw new ConflictException({
          message: 'This request is closed: the member is no longer an approved member of the team without a role',
          reason: 'REQUEST_CLOSED',
        });
      }
      if (status !== 'OPEN') {
        throw new ConflictException({ message: 'This request is already decided', reason: 'ALREADY_DECIDED' });
      }
      if (decision === 'approve') {
        await this.teamRoles.makeTeamAdmin({ tx, teamUid, memberUid, actorUid: actor.uid });
      }
      await tx.teamAdminRequest.update({
        where: { uid: requestUid },
        data: {
          status: decision === 'approve' ? 'APPROVED' : 'DECLINED',
          decidedByUid: actor.uid,
          decidedAt: new Date(),
        },
      });
      return this.view(tx, teamUid, await this.request(tx, teamUid, requestUid));
    });
    void this.emails.answered(requestUid);
    return view;
  }

  private async askState(db: Db, teamUid: string, actor: Actor): Promise<AskState> {
    const now = new Date();
    const [member, latest, recent] = await Promise.all([
      db.member.findUnique({ where: { uid: actor.uid }, select: applicantSelect(teamUid) }),
      db.teamAdminRequest.findFirst({
        where: { teamUid, memberUid: actor.uid },
        select: requestSelect(teamUid),
        orderBy: { createdAt: 'desc' },
      }),
      db.teamAdminRequest.findMany({
        where: { memberUid: actor.uid, createdAt: { gt: new Date(now.getTime() - DAY_MS) } },
        select: { createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: TEAM_ADMIN_REQUESTS_PER_DAY,
      }),
    ]);
    const status = latest && statusOf(latest);
    const waits = [
      status === 'DECLINED' && latest?.decidedAt ? latest.decidedAt.getTime() + TEAM_ADMIN_REQUEST_WAIT_MS : 0,
      // When a member left is not stored, so a closed request counts from the time they asked.
      status === 'CLOSED' && latest ? latest.createdAt.getTime() + TEAM_ADMIN_REQUEST_WAIT_MS : 0,
      recent.length === TEAM_ADMIN_REQUESTS_PER_DAY ? recent[recent.length - 1].createdAt.getTime() + DAY_MS : 0,
    ];
    const next = Math.max(...waits);
    const standing = teamStanding(member?.teamMemberRoles[0], now);

    let reason: TeamAdminRequestRefusal | null = null;
    if (actor.isDirectoryAdmin || standing === 'lead' || standing === 'admin') reason = 'ALREADY_EDITS';
    else if (!member || standing === null) reason = 'NOT_ON_TEAM';
    else if (!isApprovedMember(member)) reason = 'NOT_APPROVED';
    else if (status === 'OPEN') reason = 'ALREADY_ASKED';
    else if (next > now.getTime()) reason = 'TOO_SOON';
    return {
      reason,
      nextRequestAt: reason === 'TOO_SOON' ? new Date(next).toISOString() : null,
      request:
        latest && status
          ? {
              uid: latest.uid,
              status,
              createdAt: latest.createdAt.toISOString(),
              decidedAt: latest.decidedAt?.toISOString() ?? null,
            }
          : null,
    };
  }

  private async store(tx: Db, teamUid: string, actor: Actor): Promise<string> {
    await this.teamRoles.lockTeam(tx, teamUid);
    // The limit over all teams: requests of one member wait for each other.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`team-admin-request:${actor.uid}`}))::text`;
    // A member leaves, or loses approval, without the team lock. After this both are as they are until the commit, and
    // the triggers that close a request run after it and see it. NOWAIT: see `whenFree`.
    await tx.$queryRaw`SELECT "id" FROM "TeamMemberRole"
      WHERE "memberUid" = ${actor.uid} AND "teamUid" = ${teamUid} FOR UPDATE NOWAIT`;
    await tx.$queryRaw`SELECT "uid" FROM "MemberApproval" WHERE "memberUid" = ${actor.uid} FOR UPDATE NOWAIT`;
    const { reason } = await this.askState(tx, teamUid, actor);
    if (reason) throw new HttpException({ message: REFUSALS[reason].message, reason }, REFUSALS[reason].status);
    const { uid } = await tx.teamAdminRequest.create({
      data: { teamUid, memberUid: actor.uid },
      select: { uid: true },
    });
    return uid;
  }

  /**
   * Runs `work` again while another save holds a row that it locks with NOWAIT. A back office save and the sign-in of a
   * demo day guest lock the role or the approval and then the team, so waiting here, with the team locked, would stop
   * both.
   */
  private async whenFree<T>(work: (tx: Db) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction(work);
      } catch (error) {
        const busy = error instanceof Prisma.PrismaClientKnownRequestError && error.meta?.code === LOCK_NOT_AVAILABLE;
        if (!busy) throw error;
        if (attempt === LOCK_ATTEMPTS) throw new ServiceUnavailableException('Try again in a moment');
        await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
      }
    }
  }

  private async view(db: Db, teamUid: string, row: RequestRow): Promise<TeamAdminRequestView> {
    return toRequestView(row, (await joinedAtOnTeam(db, teamUid, [row.memberUid])).get(row.memberUid));
  }

  private async request(db: Db, teamUid: string, requestUid: string) {
    const row = await db.teamAdminRequest.findFirst({
      where: { uid: requestUid, teamUid },
      select: requestSelect(teamUid),
    });
    if (!row) throw new NotFoundException('Request not found');
    return row;
  }

  private async requireTeam(teamUid: string): Promise<void> {
    const team = await this.prisma.team.findUnique({ where: { uid: teamUid }, select: { status: true } });
    if (!team || team.status === 'INACTIVE') throw new NotFoundException(`Team not found with uid ${teamUid}.`);
  }

  private async requireReviewer(db: Db, teamUid: string, actor: Actor): Promise<void> {
    const leadUids = await this.teamRoles.currentLeadUids(teamUid, db);
    if (leadUids.length > 0 ? !leadUids.includes(actor.uid) : !actor.isDirectoryAdmin) {
      throw new ForbiddenException('You cannot review requests of this team');
    }
  }

  private async actorOf(email: string): Promise<Actor> {
    const member = await this.prisma.member.findFirst({
      where: { email: email.trim().toLowerCase(), deletedAt: null },
      select: { uid: true },
    });
    if (!member) throw new ForbiddenException('Member not found');
    const admins = await this.prisma.member.count({ where: { uid: member.uid, ...directoryAdminMemberWhere() } });
    return { uid: member.uid, isDirectoryAdmin: admins > 0 };
  }

  /** The emails service leaves out a deleted member, whoever they are. */
  private async directoryAdminUids(): Promise<string[]> {
    const admins = await this.prisma.member.findMany({
      where: { isServiceAccount: false, ...directoryAdminMemberWhere() },
      select: { uid: true },
    });
    return admins.map((admin) => admin.uid);
  }
}
