import { initContract } from '@ts-rest/core';
import {
  MemberCrawlIndexResponseSchema,
  MemberDetailQueryParams,
  MemberQueryParams,
  PreferenceSchema,
  ResponseMemberDetailSchema,
  ResponseMemberWithRelationsSchema,
  SimpleMemberSchema,
  MembersByIdsRequestSchema,
  MemberFilterQueryParams,
  AutocompleteQueryParams,
  AutocompleteResponse,
  MembersForNodebbSchema,
  MembersForNodebbRequestSchema,
  UpdateMemberInvestorSettingRequestSchema,
  MemberInvestorSettingResponseSchema,
  UiFlagsSchema,
  UiFlagsPatchSchema,
  ProfileSuggestionsResponseSchema,
} from '../schema';
import { getAPIVersionAsPath } from '../utils/versioned-path';

const contract = initContract();
import { z } from 'zod';

const RoleUpdateBody = z.object({
  role: z.string().min(1),
});

export const apiMembers = contract.router({
  getMembers: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members`,
    query: MemberQueryParams,
    responses: {
      200: ResponseMemberWithRelationsSchema.array(),
    },
    summary: 'Get all members',
  },
  getMembersByIds: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/members/by-ids`,
    body: MembersByIdsRequestSchema,
    responses: {
      200: SimpleMemberSchema.array(),
    },
    summary: 'Get members by list of IDs',
  },
  getMemberRoles: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members/roles`,
    query: MemberQueryParams,
    responses: {
      200: contract.response<unknown>(),
    },
    summary: 'Get member roles',
  },
  getMemberFilters: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members/filters`,
    query: MemberQueryParams,
    responses: {
      200: contract.response<unknown>(),
    },
    summary: 'Get member filter values',
  },
  getMemberCrawlIndex: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members/crawl-index`,
    responses: {
      200: MemberCrawlIndexResponseSchema,
    },
    summary: 'Flat uid/updatedAt list of member profiles to index, for sitemaps',
  },
  getMember: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members/:uid`,
    query: MemberDetailQueryParams,
    responses: {
      200: ResponseMemberDetailSchema,
    },
    summary: 'Get a member',
  },
  getMemberSuggestions: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members/:uid/suggestions`,
    responses: {
      200: ProfileSuggestionsResponseSchema,
    },
    summary: 'Up to 3 public member profiles similar to this one, the same for every visitor',
  },
  modifyMemberPreference: {
    method: 'PATCH',
    path: `${getAPIVersionAsPath('1')}/member/:uid/preferences`,
    body: contract.body<unknown>(),
    responses: {
      200: contract.response<unknown>(),
    },
    summary: 'Update member preference',
  },
  updateMember: {
    method: 'PATCH',
    path: `${getAPIVersionAsPath('1')}/members/:uid`,
    body: contract.body<unknown>(),
    responses: {
      200: contract.response<unknown>(),
    },
    summary: 'Update member',
  },
  updateRole: {
    method: 'PATCH',
    path: `${getAPIVersionAsPath('1')}/members/:uid/self-role`,
    body: RoleUpdateBody,
    responses: {
      200: ResponseMemberWithRelationsSchema,
      400: z.object({ message: z.string() }),
      403: z.object({ message: z.string() }),
      404: z.object({ message: z.string() }),
    },
    pathParams: z.object({ uid: z.string() }),
    summary: 'Allow member to set their  role',
  },
  getMemberPreferences: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members/:uid/preferences`,
    responses: {
      200: PreferenceSchema,
    },
    summary: 'Get member Preferences',
  },
  /*
   * One-time UI callout dismissals.
   *
   * A separate surface from `preferences` on purpose. `modifyMemberPreference`
   * replaces its Json column wholesale (issue #3406), so anything stored there
   * is erased by the next partial write from the contact or privacy forms —
   * and `preferences` is exposed in member listings via `select=preferences`,
   * which these flags should not be.
   *
   * Note the plural `members` segment: the preferences pair above is
   * inconsistent (`PATCH /member/...` vs `GET /members/...`). Do not copy it.
   */
  getMemberUiFlags: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members/:uid/ui-flags`,
    responses: {
      200: UiFlagsSchema,
    },
    summary: 'Get member one-time UI callout flags',
  },
  setMemberUiFlags: {
    method: 'PATCH',
    path: `${getAPIVersionAsPath('1')}/members/:uid/ui-flags`,
    body: UiFlagsPatchSchema,
    responses: {
      200: UiFlagsSchema,
      400: z.object({ message: z.string() }),
    },
    pathParams: z.object({ uid: z.string() }),
    summary: 'Set member one-time UI callout flags (merged, never replaced)',
  },
  modifyMember: {
    method: 'PUT',
    path: `${getAPIVersionAsPath('1')}/member/:uid`,
    body: contract.body<unknown>(),
    responses: {
      200: contract.response<unknown>(),
    },
    summary: 'Modify a member',
  },
  sendOtpForEmailChange: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/members/:uid/email/otp`,
    body: contract.body<unknown>(),
    responses: {
      200: contract.response<unknown>(),
    },
    summary: 'Request for email change',
  },
  updateMemberEmail: {
    method: 'PATCH',
    path: `${getAPIVersionAsPath('1')}/members/:uid/email`,
    body: contract.body<unknown>(),
    responses: {
      200: contract.response<unknown>(),
    },
    summary: 'Request for email change',
  },
  getMemberGitHubProjects: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members/:uid/git-projects`,
    responses: {
      200: contract.response<unknown>(),
    },
    summary: 'Get member Projects',
  },
  getMemberByExternalId: {
    method: 'GET',
    path: '/members/external/:externalId',
    responses: {
      200: ResponseMemberWithRelationsSchema,
      404: z.object({ message: z.string() }),
    },
    pathParams: z.object({
      externalId: z.string(),
    }),
    query: MemberDetailQueryParams.optional(),
  } as const,
  searchMembers: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members-search`,
    query: MemberFilterQueryParams,
    responses: {
      200: z.object({
        members: ResponseMemberWithRelationsSchema.array(),
        total: z.number(),
        page: z.number(),
        hasMore: z.boolean(),
      }),
    },
    summary: 'Search members with advanced filters',
  },
  searchMembersStats: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members-search/stats`,
    query: MemberFilterQueryParams,
    responses: {
      200: z.object({
        members: z.number(),
        teams: z.number(),
        officeHoursHeld: z.number(),
        projects: z.number(),
      }),
    },
    summary: 'Counts for the member set /members-search lists with the same filters',
  },
  searchMembersResearchFocusAreas: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members-search/research-focus-areas`,
    query: MemberFilterQueryParams,
    responses: {
      200: z.object({
        items: z.array(z.object({ title: z.string(), count: z.number() })),
      }),
    },
    summary: 'Researchers per Research team focus area, for the members /members-search lists with the same filters',
  },
  autocompleteTopics: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members/autocomplete/topics`,
    query: AutocompleteQueryParams,
    responses: {
      200: AutocompleteResponse,
    },
    summary: 'Autocomplete topics for member search',
  },
  autocompleteRoles: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members/autocomplete/roles`,
    query: AutocompleteQueryParams,
    responses: {
      200: AutocompleteResponse,
    },
    summary: 'Autocomplete roles for member search',
  },
  autocompleteInvestorTypes: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members/autocomplete/investor-types`,
    query: AutocompleteQueryParams,
    responses: {
      200: contract.response<unknown>(),
    },
    summary: 'Autocomplete investor types for member search',
  },
  getMembersBulk: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/members-bulk`,
    body: MembersForNodebbRequestSchema,
    responses: {
      200: MembersForNodebbSchema.array(),
    },
    summary: 'Get members in bulk by UIDs or external IDs',
  },
  createOrUpdateInvestorProfile: {
    method: 'PUT',
    path: `${getAPIVersionAsPath('1')}/members/:uid/investor-profile`,
    body: contract.body<unknown>(),
    responses: {
      200: contract.response<unknown>(),
    },
  },
  getInvestorProfile: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members/:uid/investor-profile`,
    responses: {
      200: contract.response<unknown>(),
    },
  },
  updateMemberInvestorSetting: {
    method: 'PUT',
    path: `${getAPIVersionAsPath('1')}/members/:uid/investor-settings`,
    body: UpdateMemberInvestorSettingRequestSchema,
    responses: {
      200: MemberInvestorSettingResponseSchema,
      400: z.object({ message: z.string() }),
      403: z.object({ message: z.string() }),
      404: z.object({ message: z.string() }),
    },
    summary: 'Update member investor setting',
  },
  getMemberInvestorSetting: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/members/:uid/investor-settings`,
    responses: {
      200: MemberInvestorSettingResponseSchema,
      403: z.object({ message: z.string() }),
      404: z.object({ message: z.string() }),
    },
    summary: 'Get member investor setting',
  },
  deleteMemberImage: {
    method: 'DELETE',
    path: `${getAPIVersionAsPath('1')}/members/:uid/image`,
    body: contract.body<unknown>(),
    responses: {
      200: contract.response<unknown>(),
      403: z.object({ message: z.string() }),
      404: z.object({ message: z.string() }),
    },
    summary: 'Delete member profile image',
  },
});
