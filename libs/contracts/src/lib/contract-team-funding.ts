import { initContract } from '@ts-rest/core';
import {
  TeamFundingResponseSchema,
  TeamInvestmentsQueryParams,
  TeamInvestmentsResponseSchema,
} from '../schema/team-funding';
import { getAPIVersionAsPath } from '../utils/versioned-path';

const contract = initContract();

export const apiTeamFunding = contract.router({
  getTeamFunding: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/teams/:uid/funding`,
    responses: {
      200: TeamFundingResponseSchema,
    },
    summary: 'Public fundraising rounds for a team, with derived open and recent flags',
  },
  getTeamInvestments: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/teams/:uid/investments`,
    query: TeamInvestmentsQueryParams,
    responses: {
      200: TeamInvestmentsResponseSchema,
    },
    summary: 'Public investments made by a fund team',
  },
});
