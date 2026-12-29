import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { directoryAdminMemberWhere } from '../members/member-directory-admin-where';
import { PrismaService } from '../shared/prisma.service';
import {
  LEAD_MARKS,
  opensTeamRight,
  TEAM_ROLE_ROW_SELECT,
  TeamRight,
  TeamRoleMarks,
  TeamStanding,
  teamStanding,
} from './team-rights';

/** One row of a save. `Upsert` updates the member's row, or adds it when they are not on the team. */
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
type RoleFields = Marks & Pick<RoleChange, 'role' | 'roleTags' | 'mainTeam' | 'investmentTeam'>;

/** Role writes that passed the check. Only `planRoleChanges` makes one. */
export type RolePlan = {
  teamUid: string;
  adds: (RoleFields & { memberUid: string })[];
  updates: { memberUid: string; data: RoleFields }[];
  removals: string[];
};

type Actor = { uid?: string; isDirectoryAdmin?: boolean };
type PlanInput = { tx: Prisma.TransactionClient; teamUid: string; actor: Actor; changes: unknown[] };
type MakeTeamAdminInput = { tx: Prisma.TransactionClient; teamUid: string; memberUid: string; actorUid: string };

export type MakeTeamAdminResult = 'made-admin' | 'already-admin' | 'already-lead';

export const ROLE_CHANGE_REFUSED = 'Only a team lead or a directory admin can change roles';
export const MEMBERS_CHANGED = "The team's members have changed. Reload the page and try again.";

/**
 * LAB-3814: who holds which role on a team, and who may change it. Every write of a lead or admin mark by a person of
 * the team goes through here, so the web form, the MCP tool and the requests of LAB-3815 share one rule.
 */
@Injectable()
export class TeamRolesService {
  constructor(private readonly prisma: PrismaService) {}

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

  /** The leads who are on the team now. */
  async currentLeadUids(teamUid: string): Promise<string[]> {
    const rows = await this.prisma.teamMemberRole.findMany({
      where: { teamUid, teamLead: true, OR: [{ endDate: null }, { endDate: { gt: new Date() } }] },
      select: { memberUid: true },
    });
    return rows.map((row) => row.memberUid);
  }

  /** Whether the member may give and take away roles on the team: a lead of it, or a directory admin. */
  async mayChangeRoles(
    teamUid: string,
    actorUid: string,
    db: Prisma.TransactionClient = this.prisma
  ): Promise<boolean> {
    if (opensTeamRight(await this.standingOf(teamUid, actorUid, db), 'changeRoles')) return true;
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
   * 400 for a malformed row, 403 for a row the actor may not write, 409 for an edit of someone who left or an add of
   * someone who is on the team. Removing someone who is gone passes.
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

    if (!actor.isDirectoryAdmin && !opensTeamRight(standing, 'changeRoles')) {
      if (!opensTeamRight(standing, 'manageMembers')) {
        throw new ForbiddenException('Requestor does not have permission to update this team');
      }
      if (changes.some((change) => touchesRole(change, stored.get(change.memberUid)))) {
        throw new ForbiddenException(ROLE_CHANGE_REFUSED);
      }
    }

    const isStale = ({ action, memberUid }: RoleChange) =>
      (action === 'Update' && !stored.has(memberUid)) || (action === 'Add' && stored.has(memberUid));
    if (changes.some(isStale)) throw new ConflictException(MEMBERS_CHANGED);

    const plan: RolePlan = { teamUid, adds: [], updates: [], removals: [] };
    for (const change of changes) {
      const { action, memberUid } = change;
      if (action === 'Delete') plan.removals.push(memberUid);
      else if (action === 'Add' || (action === 'Upsert' && !stored.has(memberUid))) {
        plan.adds.push({ memberUid, ...fieldsOf(change), roleTags: change.roleTags ?? [] });
      } else plan.updates.push({ memberUid, data: fieldsOf(change) });
    }
    return plan;
  }

  async applyRoleChanges(tx: Prisma.TransactionClient, plan: RolePlan): Promise<void> {
    const { teamUid, adds, updates, removals } = plan;
    for (const { memberUid, data } of updates) {
      await tx.teamMemberRole.update({ where: { memberUid_teamUid: { memberUid, teamUid } }, data });
    }
    if (adds.length > 0) {
      await tx.teamMemberRole.createMany({ data: adds.map((add) => ({ ...add, teamUid })) });
    }
    if (removals.length > 0) {
      await tx.teamMemberRole.deleteMany({ where: { teamUid, memberUid: { in: removals } } });
    }
  }

  /**
   * Makes a current member a Team Admin, in the caller's transaction: 403 when the actor may not change roles, 409 when
   * the member is not on the team any more. A lead stays a lead.
   */
  async makeTeamAdmin({ tx, teamUid, memberUid, actorUid }: MakeTeamAdminInput): Promise<MakeTeamAdminResult> {
    await this.lockTeam(tx, teamUid);
    if (!(await this.mayChangeRoles(teamUid, actorUid, tx))) {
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

/** True when the row belongs to a lead or a Team Admin, or would make the member one. */
function touchesRole(change: RoleChange, stored: TeamRoleMarks | undefined): boolean {
  if (stored?.teamLead || stored?.teamAdmin) return true;
  return change.action !== 'Delete' && !!(change.teamLead || change.teamAdmin);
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
