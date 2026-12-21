import { NotFoundException } from '@nestjs/common';
import { ADMIN_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import { z } from 'zod';
import { presentAdminOnlyMemberFieldsForViewer } from '../members/member-visibility';
import { MembersService } from '../members/members.service';
import { TeamsService } from '../teams/teams.service';
import { ProjectsService } from '../projects/projects.service';
import { PLEventsService } from '../pl-events/pl-events.service';
import {
  canViewJobSearchStatus,
  compactEventRow,
  compactMemberRow,
  compactProjectRow,
  compactTeamRow,
  formatMemberForViewer,
  formatProjectForViewer,
  formatTeamForViewer,
} from './mcp-directory-viewer';
import { McpToolDef } from './mcp-tools';
import { contactViewerFromPermissions } from '../members/member-contact-visibility';

/** Writes the same daily view rows as a page open. Omitted in tests that do not record views. */
export type DirectoryViewRecorder = {
  recordViews(userEmail: string | undefined, uids: string[]): Promise<void>;
};

/**
 * Records the lookup after it succeeds. A failed write, or no recorder, leaves the tool result unchanged.
 */
async function recordLookup(
  recorder: DirectoryViewRecorder | undefined,
  email: string | null | undefined,
  uids: Array<string | null | undefined>
): Promise<void> {
  const present = uids.filter((uid): uid is string => typeof uid === 'string' && uid.length > 0);
  if (!recorder || present.length === 0) return;
  try {
    await recorder.recordViews(email ?? undefined, present);
  } catch {
    // The member still gets the lookup.
  }
}

function rowUid(row: unknown): string | undefined {
  if (!row || typeof row !== 'object') return undefined;
  const uid = (row as { uid?: unknown }).uid;
  return typeof uid === 'string' ? uid : undefined;
}

const DIRECTORY_SEARCH_LIMIT_MAX = 50;
const DIRECTORY_SEARCH_LIMIT_DEFAULT = 20;

function clampLimit(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return DIRECTORY_SEARCH_LIMIT_DEFAULT;
  return Math.min(Math.max(Math.trunc(num), 1), DIRECTORY_SEARCH_LIMIT_MAX);
}

function stringArg(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

const searchInputSchema = {
  q: z.string().min(1).describe('Search text'),
  limit: z.number().int().min(1).max(DIRECTORY_SEARCH_LIMIT_MAX).optional().describe('Max rows (default 20, max 50)'),
};

const getByUidInputSchema = (description: string) => ({
  uid: z.string().min(1).describe(description),
});

export function directoryTools(
  members: MembersService,
  teams: TeamsService,
  projects: ProjectsService,
  events: PLEventsService,
  memberViews?: DirectoryViewRecorder,
  teamViews?: DirectoryViewRecorder
): McpToolDef[] {
  return [
    {
      name: 'search_members',
      description:
        'Search Directory members by name (also matches team name). Returns compact rows only (uid, name, image, mainTeam, location). Then call get_member with a uid for the full profile.',
      visibility: 'always',
      inputSchema: searchInputSchema,
      execute: async (ctx, args = {}) => {
        const limit = clampLimit(args.limit);
        const result = await members.searchMembers({ search: stringArg(args.q), limit });
        const found = result.members ?? [];
        await recordLookup(memberViews, ctx.email, found.map(rowUid));
        return {
          results: found.map((member) => compactMemberRow(member as Record<string, unknown>)),
          limit,
        };
      },
    },
    {
      name: 'get_member',
      description:
        'Fetch one Directory member by uid with the full profile, same as the Directory member page for the connected member: contact details the member hides, or that the connected member may not see, are null. Search first with search_members to get a uid.',
      visibility: 'always',
      inputSchema: getByUidInputSchema('Member uid from search_members'),
      execute: async (ctx, args = {}) => {
        const uid = stringArg(args.uid) ?? '';
        const member = await members.findOne(uid, {});
        if (
          member.isServiceAccount &&
          ctx.memberUid !== member.uid &&
          !ctx.permissions.has(ADMIN_PERMISSIONS.DIRECTORY_FULL)
        ) {
          throw new NotFoundException('Member not found');
        }
        const canSeeJobSearchStatus = await canViewJobSearchStatus(members, ctx, member.uid);
        const canSeeAdminFields =
          canSeeJobSearchStatus ||
          ctx.memberUid === member.uid ||
          ctx.permissions.has(ADMIN_PERMISSIONS.DIRECTORY_FULL);
        const visible = presentAdminOnlyMemberFieldsForViewer(
          member as unknown as Record<string, unknown>,
          canSeeAdminFields
        );
        if (!visible) throw new NotFoundException('Member not found');
        await recordLookup(memberViews, ctx.email, [member.uid]);
        return formatMemberForViewer(
          visible,
          canSeeJobSearchStatus,
          contactViewerFromPermissions(ctx.memberUid, ctx.permissions)
        );
      },
    },
    {
      name: 'search_teams',
      description:
        'Search Directory teams by name. Returns compact rows only (uid, name, image, shortDescription). Then call get_team with a uid for the full team page.',
      visibility: 'always',
      inputSchema: searchInputSchema,
      execute: async (ctx, args = {}) => {
        const limit = clampLimit(args.limit);
        const result = await teams.searchTeams({ searchBy: stringArg(args.q), limit });
        const found = result.teams ?? [];
        await recordLookup(teamViews, ctx.email, found.map(rowUid));
        return {
          results: found.map((team) => compactTeamRow(team as Record<string, unknown>)),
          limit,
        };
      },
    },
    {
      name: 'get_team',
      description:
        'Fetch one Directory team by uid with the full team page. Restricted teams are only visible to their own members or Directory admins. Search first with search_teams to get a uid.',
      visibility: 'always',
      inputSchema: getByUidInputSchema('Team uid from search_teams'),
      execute: async (ctx, args = {}) => {
        const uid = stringArg(args.uid) ?? '';
        const team = await teams.findTeamByUid(uid, ctx.email ?? undefined);
        await recordLookup(teamViews, ctx.email, [rowUid(team)]);
        return formatTeamForViewer(team as unknown as Record<string, unknown>);
      },
    },
    {
      name: 'search_projects',
      description:
        'Search Directory projects by name. Returns compact rows only (uid, name, image, tagline). Then call get_project with a uid for the full project page.',
      visibility: 'always',
      inputSchema: searchInputSchema,
      execute: async (_ctx, args = {}) => {
        const limit = clampLimit(args.limit);
        const result = await projects.searchProjects({ search: stringArg(args.q), limit });
        return {
          results: (result.projects ?? []).map((project) => compactProjectRow(project as Record<string, unknown>)),
          limit,
        };
      },
    },
    {
      name: 'get_project',
      description:
        'Fetch one Directory project by uid with the full project page. Search first with search_projects to get a uid.',
      visibility: 'always',
      inputSchema: getByUidInputSchema('Project uid from search_projects'),
      execute: async (_ctx, args = {}) => {
        const uid = stringArg(args.uid) ?? '';
        const project = await projects.getProjectByUid(uid);
        if (!project || (project as Record<string, unknown>).isDeleted) {
          throw new NotFoundException(`Project not found with uid: ${uid}.`);
        }
        return formatProjectForViewer(project as unknown as Record<string, unknown>);
      },
    },
    {
      name: 'search_events',
      description:
        'Search Directory IRL events by name, description, or location. Returns compact rows only (uid, name, image, slugURL, startDate, endDate, location). Then call get_event with a uid for the full event page.',
      visibility: 'always',
      inputSchema: searchInputSchema,
      execute: async (_ctx, args = {}) => {
        const limit = clampLimit(args.limit);
        const result = await events.searchPLEvents({ search: stringArg(args.q), limit });
        return {
          results: (result.events ?? []).map((event) => compactEventRow(event as Record<string, unknown>)),
          limit,
        };
      },
    },
    {
      name: 'get_event',
      description:
        'Fetch one Directory IRL event by uid with the full event page, including guests. Search first with search_events to get a uid. ' +
        'format is IN_PERSON, VIRTUAL or HYBRID; type is the older attendance type (INVITE_ONLY, VIRTUAL or IN_PERSON) and ' +
        'is IN_PERSON for a hybrid event.',
      visibility: 'always',
      inputSchema: getByUidInputSchema('Event uid from search_events'),
      execute: async (_ctx, args = {}) => {
        const uid = stringArg(args.uid) ?? '';
        const event = await events.getPLEventForViewer(uid, { isUserLoggedIn: true });
        return event as unknown as Record<string, unknown>;
      },
    },
  ];
}
