import { initContract } from '@ts-rest/core';
import {
  CreateTeamAdminRequestBodySchema,
  MyTeamAdminRequestSchema,
  TeamAdminRequestDecisionBodySchema,
  TeamAdminRequestListSchema,
  TeamAdminRequestSchema,
} from '../schema/team-admin-request';
import { getAPIVersionAsPath } from '../utils/versioned-path';

const contract = initContract();

/** Requests for the Team Admin role (LAB-3815). */
export const apiTeamAdminRequests = contract.router({
  getMyTeamAdminRequest: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/teams/:uid/admin-requests/mine`,
    responses: { 200: MyTeamAdminRequestSchema },
    summary: 'Whether the member may ask for Team Admin, who reviews it, and their latest request',
  },
  createTeamAdminRequest: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/teams/:uid/admin-requests`,
    body: CreateTeamAdminRequestBodySchema,
    responses: { 201: MyTeamAdminRequestSchema },
    summary: 'Ask for Team Admin on a team the member is on',
  },
  getTeamAdminRequests: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/teams/:uid/admin-requests`,
    responses: { 200: TeamAdminRequestListSchema },
    summary: 'Open Team Admin requests of a team, for its reviewers',
  },
  getTeamAdminRequest: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/teams/:uid/admin-requests/:requestUid`,
    responses: { 200: TeamAdminRequestSchema },
    summary: 'One Team Admin request in any status, for the reviewers of the team',
  },
  decideTeamAdminRequest: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/teams/:uid/admin-requests/:requestUid/decision`,
    body: TeamAdminRequestDecisionBodySchema,
    responses: { 200: TeamAdminRequestSchema },
    summary: 'Approve or decline a Team Admin request. The first decision counts',
  },
});
