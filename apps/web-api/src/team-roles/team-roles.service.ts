import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { directoryAdminMemberWhere } from '../members/member-directory-admin-where';
import { PrismaService } from '../shared/prisma.service';
import { approvedMemberWhere, isLiveRequest, requestSelect } from '../team-admin-requests/live-request';
import { TeamAdminRequestEmailsService } from '../team-admin-requests/team-admin-request-emails.service';
import {
  LEAD_MARKS,
  opensTeamRight,
  TEAM_ROLE_ROW_SELECT,
  TeamRight,
  TeamRoleMarks,
  TeamStanding,
  teamStanding,
} from './team-rights';

/**
 * One row of a save. `Upsert` updates the member's row, or adds it when they are not on the team. Someone whose role has
 * ended is not on the team: an add gives their old row a role again.
 */
const RoleChangeSchema = z.object({
  action: z.enum(['Add', 'Update', 'Upsert', 'Delete']),
  memberUid: z.string().min(1),
  role: z.string().nullish(),
  roleTags: z.array(z.string()).optional(),
  mainTeam: z.boolean().optional(),
  investmentTeam: z.boolean().optional(),
  teamLead: z.boolean().optional(),
  teamAdmin: z.boolean().optional(),
});

export type RoleChange = z.infer<typeof RoleChangeSchema>;

type Marks = { teamLead?: boolean; teamAdmin?: boolean };
type RoleFields = Marks & { endDate?: null } & Pick<RoleChange, 'role' | 'roleTags' | 'mainTeam' | 'investmentTeam'>;

/** Role writes that passed the check. Only `planRoleChanges` makes one. */
export type RolePlan = {
  teamUid: string;
  actorUid?: string;
  adds: (RoleFields & { memberUid: string })[];
  updates: { memberUid: string; data: RoleFields }[];
  removals: string[];
};

type Actor = { uid?: string; isDirectoryAdmin?: boolean };
type PlanInput = { tx: Prisma.TransactionClient; teamUid: string; actor: Actor; changes: unknown[] };
type MakeTeamAdminInput = { tx: Prisma.TransactionClient; teamUid: string; memberUid: string; actorUid: string };

/** Someone of the team who reviews the requests for Team Admin. */
export type TeamReviewer = { uid: string; name: string; role: 'lead' | 'admin' };

export type MakeTeamAdminResult = 'made-admin' | 'already-admin' | 'already-lead';

export const ROLE_CHANGE_REFUSED = 'Only a team lead or a directory admin can change roles';
export const NOT_APPROVED = 'Only an approved team admin can make a member a team admin, and only an approved member';
export const MEMBERS_CHANGED = "The team's members have changed. Reload the page and try again.";

/**
 * LAB-3814: who holds which role on a team, and who may change it. Every write of a lead or admin mark by a person of
 * the team goes through here, so the web form, the MCP tool and the requests of LAB-3815 share one rule.
 */
@Injectable()
export class TeamRolesService {
  constructor(private readonly prisma: PrismaService, private readonly requestEmails: TeamAdminRequestEmailsService) {}

  async standingOf(
    teamUid: string,
    memberUid: string,
    db: Prisma.TransactionClient = this.prisma
  ): Promise<TeamStanding | null> {
    return teamStanding(
      await db.teamMemberRole.findUnique({
        where: { memberUid_teamUid: { memberUid, teamUid } },
        select: TEAM_ROLE_ROW_SELECT,
      })
    );
  }

  /** Whether the member's role on the team opens the right. Being a directory admin is the caller's question. */
  async hasTeamRight(teamUid: string, memberUid: string, right: TeamRight): Promise<boolean> {
    return opensTeamRight(await this.standingOf(teamUid, memberUid), right);
  }

  /**
   * Who reviews the requests for Team Admin: the leads and the Team Admins who are on the team now, approved and not
   * deleted. Leads first, then by name.
   */
  async currentReviewers(teamUid: string, db: Prisma.TransactionClient = this.prisma): Promise<TeamReviewer[]> {
    const rows = await db.teamMemberRole.findMany({
      where: { teamUid, OR: [{ teamLead: true }, { teamAdmin: true }], member: approvedMemberWhere() },
      select: { memberUid: true, ...TEAM_ROLE_ROW_SELECT, member: { select: { name: true } } },
      orderBy: [{ teamLead: 'desc' }, { member: { name: 'asc' } }],
    });
    return rows.flatMap((row) => {
      const role = teamStanding(row);
      if (role !== 'lead' && role !== 'admin') return [];
      return opensTeamRight(role, 'makeTeamAdmin') ? [{ uid: row.memberUid, name: row.member.name, role }] : [];
    });
  }

  /** Whether the member may make an ordinary member a Team Admin: by their role on the team, or as a directory admin. */
  private async mayMakeTeamAdmin(
    teamUid: string,
    actorUid: string,
    db: Prisma.TransactionClient = this.prisma
  ): Promise<boolean> {
    if (opensTeamRight(await this.standingOf(teamUid, actorUid, db), 'makeTeamAdmin')) return true;
    return (await db.member.count({ where: { uid: actorUid, ...directoryAdminMemberWhere() } })) > 0;
  }

  /**
   * Role changes of one team wait for each other, so a check reads the marks the previous save left. This is the lock an
   * update of the team row takes. It lets inserts that only point at the team go on.
   */
  async lockTeam(tx: Prisma.TransactionClient, teamUid: string): Promise<void> {
    await tx.$queryRaw`SELECT "uid" FROM "Team" WHERE "uid" = ${teamUid} FOR NO KEY UPDATE`;
  }

  /**
   * Checks every row of a save against the stored marks and gives back the writes. It throws before the first of them:
   * 400 for a malformed row, 403 for a row the actor may not write, 409 for an edit of someone who left, an add of
   * someone who is on the team, or a Team Admin who gives the role to someone who has it. Removing someone who is gone passes. Who may change roles may add someone whose role
   * has ended, or give them a mark, which clears the end date (LAB-3818).
   */
  async planRoleChanges({ tx, teamUid, actor, changes: sent }: PlanInput): Promise<RolePlan> {
    const changes = sent.map(parseChange);
    const memberUids = changes.map((change) => change.memberUid);
    if (new Set(memberUids).size !== memberUids.length) {
      throw new BadRequestException('A member can be sent only once in teamMemberRoles');
    }
    await this.lockTeam(tx, teamUid);
    const rows = await tx.teamMemberRole.findMany({
      where: { teamUid, memberUid: { in: actor.uid ? [...memberUids, actor.uid] : memberUids } },
      select: { memberUid: true, ...TEAM_ROLE_ROW_SELECT },
    });
    const stored = new Map<string, TeamRoleMarks>(rows.map((row) => [row.memberUid, row]));
    const standing = teamStanding(actor.uid ? stored.get(actor.uid) : null);

    const changesRoles = !!actor.isDirectoryAdmin || opensTeamRight(standing, 'changeRoles');
    if (!changesRoles) {
      if (!opensTeamRight(standing, 'manageMembers')) {
        throw new ForbiddenException('Requestor does not have permission to update this team');
      }
      const makesAdmins = opensTeamRight(standing, 'makeTeamAdmin');
      /** Someone else gave the member this role after the page was opened. */
      const isGiven = ({ action, memberUid, teamAdmin }: RoleChange) =>
        action !== 'Delete' &&
        !!teamAdmin &&
        memberUid !== actor.uid &&
        teamStanding(stored.get(memberUid)) === 'admin';
      const rest = changes.filter((change) => !isGiven(change));
      if (rest.some((change) => touchesRole(change, stored.get(change.memberUid), makesAdmins))) {
        throw new ForbiddenException(ROLE_CHANGE_REFUSED);
      }
      if (rest.length < changes.length) throw new ConflictException(MEMBERS_CHANGED);
      await this.requireApproved(tx, actor.uid, changes);
    }

    /** An add of someone whose role has ended, or an edit that gives them a mark: it would count for nothing. */
    const isReturn = ({ action, memberUid, teamLead, teamAdmin }: RoleChange) =>
      (action === 'Add' || action === 'Upsert' || (action === 'Update' && !!(teamLead || teamAdmin))) &&
      stored.has(memberUid) &&
      !teamStanding(stored.get(memberUid));
    const isStale = (change: RoleChange) => {
      if (isReturn(change)) return !changesRoles;
      const isStored = stored.has(change.memberUid);
      return (change.action === 'Update' && !isStored) || (change.action === 'Add' && isStored);
    };
    if (changes.some(isStale)) throw new ConflictException(MEMBERS_CHANGED);

    const plan: RolePlan = { teamUid, actorUid: actor.uid, adds: [], updates: [], removals: [] };
    for (const change of changes) {
      const { action, memberUid } = change;
      if (action === 'Delete') plan.removals.push(memberUid);
      else if (isReturn(change)) {
        // The old marks do not come back by themselves.
        const marks = { teamLead: !!change.teamLead, teamAdmin: !!change.teamAdmin };
        plan.updates.push({ memberUid, data: { ...fieldsOf(change), ...marks, endDate: null } });
      } else if (action === 'Add' || (action === 'Upsert' && !stored.has(memberUid))) {
        plan.adds.push({ memberUid, ...fieldsOf(change), roleTags: change.roleTags ?? [] });
      } else plan.updates.push({ memberUid, data: fieldsOf(change) });
    }
    return plan;
  }

  /** A Team Admin gives the role by hand under the rule of the requests: they and the member are approved. */
  private async requireApproved(tx: Prisma.TransactionClient, actorUid: string | undefined, changes: RoleChange[]) {
    const given = changes.filter(({ action, teamAdmin }) => action !== 'Delete' && teamAdmin);
    if (given.length === 0 || !actorUid) return;
    const uids = [actorUid, ...given.map(({ memberUid }) => memberUid)];
    const approved = await tx.member.count({ where: { uid: { in: uids }, ...approvedMemberWhere() } });
    if (approved < uids.length) throw new ForbiddenException(NOT_APPROVED);
  }

  /**
   * Writes the plan, and settles the open Team Admin requests of the members in it (LAB-3815). It returns the requests
   * that the plan approved: pass them to `announceApproved` after the commit.
   */
  async applyRoleChanges(tx: Prisma.TransactionClient, plan: RolePlan): Promise<string[]> {
    const { teamUid, adds, updates, removals } = plan;
    const changed = new Map<string, Marks>([
      ...adds.map((add): [string, Marks] => [add.memberUid, add]),
      ...updates.map(({ memberUid, data }): [string, Marks] => [memberUid, data]),
      ...removals.map((memberUid): [string, Marks] => [memberUid, {}]),
    ]);
    // Read before the writes: a request counts only while its member has no mark.
    const open = await tx.teamAdminRequest.findMany({
      where: { teamUid, status: 'OPEN', memberUid: { in: [...changed.keys()] } },
      select: requestSelect(teamUid),
    });
    for (const { memberUid, data } of updates) {
      // updateMany, not update: if the member left the team between the plan and
      // this write (they removed themselves from their own profile), the row is
      // gone and update would throw P2025 -> 500. A count of 0 means the page is
      // stale, so answer the same clean 409 the decision road gives.
      const { count } = await tx.teamMemberRole.updateMany({ where: { teamUid, memberUid }, data });
      if (count === 0) throw new ConflictException(MEMBERS_CHANGED);
    }
    if (adds.length > 0) {
      await tx.teamMemberRole.createMany({ data: adds.map((add) => ({ ...add, teamUid })) });
    }
    if (removals.length > 0) {
      await tx.teamMemberRole.deleteMany({ where: { teamUid, memberUid: { in: removals } } });
    }

    const approved: string[] = [];
    for (const request of open) {
      const { teamLead, teamAdmin } = changed.get(request.memberUid) ?? {};
      const isLive = isLiveRequest(request);
      if (isLive && !teamLead && !teamAdmin && !removals.includes(request.memberUid)) continue;
      const isApproved = isLive && !!teamAdmin;
      await tx.teamAdminRequest.update({
        where: { uid: request.uid },
        data: {
          status: isApproved ? 'APPROVED' : 'CLOSED',
          decidedAt: new Date(),
          ...(isApproved ? { decidedByUid: plan.actorUid } : {}),
        },
      });
      if (isApproved) approved.push(request.uid);
    }
    return approved;
  }

  /** Emails the members whose requests were approved by a role given by hand. Not awaited, and it never throws. */
  announceApproved(requestUids: string[]): void {
    for (const uid of requestUids) void this.requestEmails.answered(uid);
  }

  /**
   * Makes a current member a Team Admin, in the caller's transaction: 403 when the actor may not do that, 409 when
   * the member is not on the team any more. A lead stays a lead.
   */
  async makeTeamAdmin({ tx, teamUid, memberUid, actorUid }: MakeTeamAdminInput): Promise<MakeTeamAdminResult> {
    await this.lockTeam(tx, teamUid);
    if (!(await this.mayMakeTeamAdmin(teamUid, actorUid, tx))) {
      throw new ForbiddenException(ROLE_CHANGE_REFUSED);
    }
    const standing = await this.standingOf(teamUid, memberUid, tx);
    if (standing === null) throw new ConflictException('The member is not on this team any more');
    if (standing === 'lead') return 'already-lead';
    if (standing === 'admin') return 'already-admin';
    await tx.teamMemberRole.update({
      where: { memberUid_teamUid: { memberUid, teamUid } },
      data: { teamAdmin: true },
    });
    return 'made-admin';
  }
}

/** A sent row without its empty fields: the forms send null for what they do not know. */
function parseChange(sent: unknown): RoleChange {
  const row = Object.fromEntries(
    Object.entries((sent ?? {}) as Record<string, unknown>).filter(([key, value]) => value !== null || key === 'role')
  );
  const parsed = RoleChangeSchema.safeParse(row);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new BadRequestException(`Invalid teamMemberRoles row: ${issue.path.join('.')} ${issue.message}`);
  }
  if (parsed.data.action !== 'Delete' && parsed.data.teamLead && parsed.data.teamAdmin) {
    throw new BadRequestException('A member can be a team lead or a team admin, not both');
  }
  return parsed.data;
}

/**
 * True when the row belongs to a lead or a Team Admin, or would make the member one. With `makesAdmins` an ordinary or a
 * new member may become a Team Admin.
 */
function touchesRole(change: RoleChange, stored: TeamRoleMarks | undefined, makesAdmins: boolean): boolean {
  if (stored?.teamLead || stored?.teamAdmin) return true;
  return change.action !== 'Delete' && !!(change.teamLead || (change.teamAdmin && !makesAdmins));
}

/** The marks to store. A mark the caller did not send stays, unless the other one replaces it. */
function marksOf({ teamLead, teamAdmin }: Marks): Marks {
  if (teamLead) return LEAD_MARKS;
  if (teamAdmin) return { teamLead: false, teamAdmin: true };
  return { teamLead, teamAdmin };
}

/** Only these fields of a row are ever written; anything else in the request is left out. */
function fieldsOf(change: RoleChange): RoleFields {
  const { role, roleTags, mainTeam, investmentTeam } = change;
  return { role, roleTags, mainTeam, investmentTeam, ...marksOf(change) };
}
