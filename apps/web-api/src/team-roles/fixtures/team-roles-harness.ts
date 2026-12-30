import { PrismaClient } from '@prisma/client';
import { InMemoryPrisma } from '../../pl-events/fixtures/in-memory-prisma';
import { TeamAdminRequestEmailsService } from '../../team-admin-requests/team-admin-request-emails.service';
import { adminTeamUids, leadingTeamUids } from '../team-rights';
import { TeamRolesService } from '../team-roles.service';

/**
 * The databases the Team Admin specs run on (LAB-3814). In memory always. On a real Postgres when
 * `TEAM_ROLES_TEST_DATABASE_URL` names a migrated throwaway database: the tables below are EMPTIED before each test, so
 * it is refused unless it is on this machine and its name ends in `_test`.
 */
export type RolesDatabase = { name: string; open: () => { prisma: any; close: () => Promise<void> } };

export function testDatabaseUrl(value = process.env.TEAM_ROLES_TEST_DATABASE_URL): string | null {
  if (!value) return null;
  const { hostname, pathname } = new URL(value);
  if (!['127.0.0.1', 'localhost'].includes(hostname) || !pathname.endsWith('_test')) {
    throw new Error('TEAM_ROLES_TEST_DATABASE_URL must be a local database whose name ends in _test');
  }
  return value;
}

/** Run with `(testDatabaseUrl() ? describe : describe.skip).each(POSTGRES)`. */
export const POSTGRES: RolesDatabase[] = [
  {
    name: 'Postgres',
    open: () => {
      const prisma = new PrismaClient({ datasources: { db: { url: testDatabaseUrl() ?? '' } } });
      return { prisma, close: () => prisma.$disconnect() };
    },
  },
];

export const DATABASES: RolesDatabase[] = [
  { name: 'memory', open: () => ({ prisma: new InMemoryPrisma({}).client(), close: async () => undefined }) },
  ...(testDatabaseUrl() ? POSTGRES : []),
];

/** People whose role on `team-1` has ended: a Team Admin and a Team Lead. */
export const ENDED = ['ended', 'ended-lead'];

/** Everyone on `team-1`, a lead of `team-2`, and a directory admin on no team. */
export const PEOPLE = ['lead', 'lead2', 'admin', 'admin2', 'member', 'member2', ...ENDED, 'other-lead', 'new', 'staff'];

const ROLES = [
  { memberUid: 'lead', teamUid: 'team-1', teamLead: true, teamAdmin: false, endDate: null },
  { memberUid: 'lead2', teamUid: 'team-1', teamLead: true, teamAdmin: false, endDate: null },
  { memberUid: 'admin', teamUid: 'team-1', teamLead: false, teamAdmin: true, endDate: null },
  { memberUid: 'admin2', teamUid: 'team-1', teamLead: false, teamAdmin: true, endDate: null },
  { memberUid: 'member', teamUid: 'team-1', teamLead: false, teamAdmin: false, endDate: null },
  { memberUid: 'member2', teamUid: 'team-1', teamLead: false, teamAdmin: false, endDate: null },
  { memberUid: 'ended', teamUid: 'team-1', teamLead: false, teamAdmin: true, endDate: new Date('2026-01-01') },
  { memberUid: 'ended-lead', teamUid: 'team-1', teamLead: true, teamAdmin: false, endDate: new Date('2026-01-01') },
  { memberUid: 'other-lead', teamUid: 'team-2', teamLead: true, teamAdmin: false, endDate: null },
];

export const STORED_TEAM = {
  name: 'Acme',
  shortDescription: 'Old pitch',
  jobReferEmail: 'jobs@example.com',
  jobReferCcEmails: ['a@example.com', 'b@example.com'],
  status: 'ACTIVE' as const,
  tier: 2,
  priority: 3,
  plnFriend: false,
};

export async function seed(prisma: any): Promise<void> {
  if (prisma.$executeRawUnsafe) {
    await prisma.$executeRawUnsafe('TRUNCATE "TeamMemberRole", "Team", "Member", "MemberRole" CASCADE');
  } else {
    for (const table of ['teamAdminRequest', 'memberApproval', 'teamMemberRole', 'team', 'member'])
      await prisma[table].deleteMany();
  }
  await prisma.team.create({ data: { uid: 'team-1', ...STORED_TEAM } });
  await prisma.team.create({ data: { uid: 'team-2', name: 'Other' } });
  for (const uid of PEOPLE) {
    const directoryAdmin = uid === 'staff';
    await prisma.member.create({
      data: {
        uid,
        name: uid,
        email: `${uid}@example.com`,
        ...(prisma.$executeRawUnsafe
          ? directoryAdmin && { memberRoles: { create: { name: 'DIRECTORYADMIN' } } }
          : { memberPermissionsV2: directoryAdmin ? [{ permission: { code: 'directory.admin.full' } }] : [] }),
      },
    });
    await prisma.memberApproval.create({ data: { memberUid: uid, state: 'APPROVED' } });
  }
  for (const data of ROLES)
    await prisma.teamMemberRole.create({ data: { ...data, role: 'Engineer', mainTeam: false } });
}

/** The roles service with the real emails service; `sendHtmlEmail` records what would be sent. */
export function rolesService(prisma: any, sendHtmlEmail: (email: any) => unknown = () => null) {
  const emails = new TeamAdminRequestEmailsService(prisma, { sendHtmlEmail } as any);
  return { roles: new TeamRolesService(prisma, emails), emails };
}

/** `MembersService.findMemberByEmail`, as much of it as the team rights read. */
export async function findMemberByEmail(prisma: any, email: string) {
  const uid = email.split('@')[0];
  if (!PEOPLE.includes(uid)) return null;
  const rows = await prisma.teamMemberRole.findMany({ where: { memberUid: uid } });
  return {
    uid,
    email,
    isDirectoryAdmin: uid === 'staff',
    leadingTeams: leadingTeamUids(rows),
    adminTeams: adminTeamUids(rows),
    teamMemberRoles: rows,
  };
}

/** Who holds what on `team-1`: `{ lead: 'lead', member: 'member' }`. A role that has ended is left out. */
export async function rolesOf(prisma: any, teamUid = 'team-1'): Promise<Record<string, string>> {
  const rows = await prisma.teamMemberRole.findMany({ where: { teamUid } });
  return Object.fromEntries(
    rows
      .filter((row) => !row.endDate || row.endDate > new Date())
      .map((row) => [row.memberUid, row.teamLead ? 'lead' : row.teamAdmin ? 'admin' : 'member'])
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

export const STORED_ROLES = {
  admin: 'admin',
  admin2: 'admin',
  lead: 'lead',
  lead2: 'lead',
  member: 'member',
  member2: 'member',
};
