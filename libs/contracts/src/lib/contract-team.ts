import { initContract } from '@ts-rest/core';
import { z } from 'zod';
import {
  ResponseTeamWithRelationsSchema,
  TeamCrawlIndexResponseSchema,
  TeamDetailQueryParams,
  TeamQueryParams,
  TeamFilterQueryParams,
} from '../schema/team';
import { ProfileSuggestionsResponseSchema } from '../schema/profile-suggestions';
import { getAPIVersionAsPath } from '../utils/versioned-path';

const contract = initContract();

export const apiTeam = contract.router({
  teamFilters: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/teams/filters`,
    query: TeamQueryParams,
    responses: {
      200: contract.response<any>(),
    },
    summary: 'filter teams',
  },
  getTeamCrawlIndex: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/teams/crawl-index`,
    responses: {
      200: TeamCrawlIndexResponseSchema,
    },
    summary: 'Flat uid/updatedAt list of publicly visible teams for sitemaps',
  },
  getTeams: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/teams`,
    query: TeamQueryParams,
    responses: {
      200: ResponseTeamWithRelationsSchema.array(),
    },
    summary: 'Get all teams',
  },
  getTeam: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/teams/:uid`,
    query: TeamDetailQueryParams,
    responses: {
      200: ResponseTeamWithRelationsSchema,
    },
    summary: 'Get a team',
  },
  getTeamSuggestions: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/teams/:uid/suggestions`,
    responses: {
      200: ProfileSuggestionsResponseSchema,
    },
    summary: 'Up to 3 public team profiles similar to this one, the same for every visitor',
  },
  modifyTeam: {
    method: 'PUT',
    path: `${getAPIVersionAsPath('1')}/teams/:uid`,
    body: contract.body<any>(),
    responses: {
      200: contract.response<any>(),
    },
    summary: 'Modify a team',
  },
  deleteTeam: {
    method: 'DELETE',
    path: `${getAPIVersionAsPath('1')}/teams/:uid`,
    body: contract.body<any>(),
    responses: {
      200: contract.response<any>(),
    },
    summary: 'Soft delete a team by marking it as L0',
  },
  searchTeams: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/teams-search`,
    query: TeamFilterQueryParams,
    responses: {
      200: z.object({
        teams: ResponseTeamWithRelationsSchema.array(),
        total: z.number(),
        followingTotal: z.number().int().min(0),
        page: z.number(),
        hasMore: z.boolean(),
      }),
    },
    summary: 'Search teams with advanced filters',
  },
  searchTeamsStats: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/teams-search/stats`,
    query: TeamFilterQueryParams,
    responses: {
      200: z.object({
        teams: z.number(),
        members: z.number(),
        projects: z.number(),
        postsThisMonth: z.number(),
      }),
    },
    summary: 'Counts for the team set /teams-search lists with the same filters',
  },
});
