const APP_CONSTANTS = {
  AUTO_APPROVED_LABEL: 'AUTOAPPROVED',
  APPROVED_LABEL: 'Approved',
  PENDING_LABEL: 'PENDING',
  PENDING_FLAG: 'Pending',
  UNVERIFIED_LABEL: 'UNVERIFIED',
  UNVERIFIED_FLAG: 'Unverified',
  VERIFIED_FLAG: 'Verified',
  REJECTED_LABEL: 'Rejected',
  APPROVED_FLAG: 'APPROVED',
  REJECTED_FLAG: 'REJECTED',
  CLOSED_FLAG: 'CLOSED',
  MEMBER_LABEL: 'Members',
  RECOMMENDATIONS_LABEL: 'Recommendations',
  TEAMS_LABEL: 'Teams',
  NO_DATA_AVAILABLE_LABEL: 'No data available',
  VIEW_CLOSED_REQUEST_LABEL: 'View closed requests',
  EXIT_CLOSED_REQUEST_LABEL: 'Exit closed requests',
  VIEW_RECOMMENDATIONS_LABEL: 'View recommendations',
  BACK_OFFICE_LABEL: 'Back Office',
  SLASH: '/',
  LOADING_CONTENT: 'Loading...',
  V1: '/v1/',
};

export const TABLE_SORT_ICONS = {
  DEFAULT: '/assets/icons/group.svg',
  ASCENDING: '/assets/icons/sort-asc-blue.svg',
  DESCENDING: '/assets/icons/sort-desc-blue.svg',
};

export const TABLE_SORT_VALUES = {
  DEFAULT: 'DEFAULT',
  ASCENDING: 'ASCENDING',
  DESCENDING: 'DESCENDING',
};

export const ENROLLMENT_TYPE = {
  MEMBER: 'MEMBER',
  TEAM: 'TEAM',
};

export const ROUTE_CONSTANTS = {
  PENDING_LIST: APP_CONSTANTS.SLASH + 'pending-list',
  CLOSED_LIST: APP_CONSTANTS.SLASH + 'closed-list',
  TEAM_VIEW: APP_CONSTANTS.SLASH + 'team-view',
  MEMBER_VIEW: APP_CONSTANTS.SLASH + 'member-view',
  RECOMMENDATIONS_RUNS: APP_CONSTANTS.SLASH + 'recommendations/runs',
  RECOMMENDATIONS_HISTORY: APP_CONSTANTS.SLASH + 'recommendations/history',
  RECOMMENDATIONS_MEMBERS: APP_CONSTANTS.SLASH + 'recommendations/members',
  INTERNAL_SERVER_ERROR: APP_CONSTANTS.SLASH + 'internal-server-error',
};

export const API_ROUTE = {
  PARTICIPANTS_REQUEST: APP_CONSTANTS.V1 + 'admin/participants-request',
  TEAMS: APP_CONSTANTS.V1 + 'teams',
  SKILLS: APP_CONSTANTS.V1 + 'skills',
  IMAGES: APP_CONSTANTS.V1 + 'images',
  MEMBERSHIP: APP_CONSTANTS.V1 + 'membership-sources',
  FUNDING_STAGE: APP_CONSTANTS.V1 + 'funding-stages',
  INDUSTRIES: APP_CONSTANTS.V1 + 'industry-tags',
  TECHNOLOGIES: APP_CONSTANTS.V1 + 'technologies',
  MEMBERS: APP_CONSTANTS.V1 + 'members',
  ADMIN_APPROVAL: APP_CONSTANTS.V1 + 'admin/members',
  ADMIN_RECOMMENDATIONS: APP_CONSTANTS.V1 + 'admin/recommendations',
  ADMIN_MEMBERS: `${APP_CONSTANTS.V1}admin/members`,
  ADMIN_DEMO_DAYS: `${APP_CONSTANTS.V1}admin/demo-days`,
  ADMIN_TEAM_PITCHES: `${APP_CONSTANTS.V1}admin/team-pitches`,
  ADMIN_SPV_SPOTLIGHTS: `${APP_CONSTANTS.V1}admin/spv-spotlights`,
  ANALYTICS_TRACK: '/analytics/track',
  TEAMS_SEARCH: `${APP_CONSTANTS.V1}teams-search`,
  ADMIN_DEMO_DAY_SUBSCRIBERS: `${APP_CONSTANTS.V1}admin/demo-days/subscribers`,
  ADMIN_IRL_GATHERING_PUSH_CONFIG: `${APP_CONSTANTS.V1}admin/irl-gathering-push-config`,
  ADMIN_IRL_GATHERING_PUSH_CONFIG_ACTIVE: `${APP_CONSTANTS.V1}admin/irl-gathering-push-config/active`,
  ADMIN_IRL_GATHERING_PUSH_NOTIFICATIONS: `${APP_CONSTANTS.V1}admin/irl-gathering-push-notifications`,
  ADMIN_IRL_GATHERING_PUSH_NOTIFICATIONS_LOCATIONS: `${APP_CONSTANTS.V1}admin/irl-gathering-push-notifications/locations`,
  ADMIN_IRL_GATHERING_PUSH_NOTIFICATIONS_TRIGGER: `${APP_CONSTANTS.V1}admin/irl-gathering-push-notifications/trigger`,
  ADMIN_DEALS: `${APP_CONSTANTS.V1}admin/deals`,
  ADMIN_SUBMITTED_DEALS: `${APP_CONSTANTS.V1}admin/deals/submissions`,
  ADMIN_REPORTED_ISSUES: `${APP_CONSTANTS.V1}admin/deals/issues`,
  ADMIN_DEALS_COUNTS: `${APP_CONSTANTS.V1}admin/deals/counts`,
  ADMIN_DEALS_WHITELIST: `${APP_CONSTANTS.V1}admin/deals/whitelist`,
  ADMIN_DEAL_REQUESTS: `${APP_CONSTANTS.V1}admin/deal-requests`,
  ADMIN_ARTICLE_REQUESTS: `${APP_CONSTANTS.V1}admin/article-requests`,
  ADMIN_RBAC_MEMBERS: `${APP_CONSTANTS.V1}admin/rbac/members`,
  ADMIN_RBAC_ROLES: `${APP_CONSTANTS.V1}admin/rbac/roles`,
  ADMIN_RBAC_PERMISSIONS: `${APP_CONSTANTS.V1}admin/rbac/permissions`,
  ADMIN_AI_APP_RESOURCES: `${APP_CONSTANTS.V1}admin/ai-app-resources`,
  ADMIN_AI_APP_AUDIENCE: `${APP_CONSTANTS.V1}admin/ai-app-audience`,
  ADMIN_ACCESS_CONTROL_V2_PERMISSIONS: '/v2/admin/access-control-v2/permissions',
  ADMIN_IMAGES: `${APP_CONSTANTS.V1}admin/images`,
  ADMIN_LABOS_DIGEST: `${APP_CONSTANTS.V1}admin/labos-digest`,
};

export const TOKEN = 'plnetwork@1';

export const FILTER_API_ROUTES = {
  FOCUS_AREA: '/v1/focus-areas',
};

export const ABOUT_PLN_LINK =
  'https://protocol.ai/blog/transcription-pl-vision-driving-a-breakthroughs-in-computing-to-push-humanity-forward/';

export default APP_CONSTANTS;

export const WEB_UI_BASE_URL = process.env.WEB_UI_BASE_URL || 'https://directory.plnetwork.io';

/**
 * Member roles enum for the application.
 * - DIRECTORY_ADMIN: Full system administration (super role)
 * - DEMO_DAY_ADMIN: Can manage Demo Days they are assigned to
 */
export enum MemberRole {
  DIRECTORY_ADMIN = 'DIRECTORYADMIN',
  DEMO_DAY_ADMIN = 'DEMO_DAY_ADMIN',
}

export const INVESTOR_PROFILE_CONSTANTS = {
  STAGES: [
    { label: 'Pre-seed', value: 'pre-seed' },
    { label: 'Seed', value: 'seed' },
    { label: 'Series A', value: 'series-a' },
    { label: 'Series B', value: 'series-b' },
    { label: 'Series C', value: 'series-c' },
    { label: 'Series D and later', value: 'series-d-and-later' },
  ],
  FUND_TYPES: [
    { label: "I don't invest in VC Funds", value: 'do-not-invest' },
    { label: 'Early stage', value: 'early-stage' },
    { label: 'Late stage', value: 'late-stage' },
    { label: 'Fund-of-funds', value: 'fund-of-funds' },
  ],
  INVESTOR_TYPES: [
    { label: 'I angel invest', value: 'ANGEL' },
    { label: 'I invest through fund(s)', value: 'FUND' },
    { label: 'I angel invest + invest through fund(s)', value: 'ANGEL_AND_FUND' },
  ],
};

export const ADMIN_PERMISSIONS = {
  DIRECTORY_FULL: 'directory.admin.full',
  TOOLS_ACCESS: 'admin.tools.access',
} as const;

/** Must match JOB_ASPIRANT_POLICY_CODE in apps/web-api/src/access-control-v2/access-control-v2.constants.ts */
export const JOB_ASPIRANT_POLICY_CODE = 'job_aspirant';

/** Must match NEURO_ATLAS_READER_POLICY_CODE in apps/web-api/src/access-control-v2/access-control-v2.constants.ts */
export const NEURO_ATLAS_READER_POLICY_CODE = 'neuro_atlas_reader';

export const AI_APPS_PERMISSIONS = {
  RESOURCES_MANAGE: 'ai_apps.resources.manage',
} as const;

export const TEAM_PITCH_PERMISSIONS = {
  ADMIN: 'team_pitch.admin',
} as const;

export const DEMODAY_PERMISSIONS = {
  ADMIN_ALL: 'demoday.admin.all',
  ADMIN_PROTOCOL_LABS: 'demoday.admin.protocol_labs',
  ADMIN_FOUNDERS_FORGE: 'demoday.admin.founders_forge',
  ADMIN_CRECIMIENTO: 'demoday.admin.crecimiento',
  ADMIN_FOUNDER_SCHOOL: 'demoday.admin.founder_school',
  ADMIN_CRECIMIENTO_FOUNDER_SCHOOL: 'demoday.admin.crecimiento_founder_school',
  STATS_READ: 'demoday.stats.read',
  REPORT_LINK_READ: 'demoday.report_link.read',
} as const;

export const MEMBER_PERMISSIONS = {
  CONTACTS_READ: 'member.contacts.read',
} as const;

export const TEAM_PERMISSIONS = {
  MEMBERSHIP_SOURCE_READ: 'team.membership_source.read',
  /** @deprecated use team.membership_source.read */
  MEMBERSHIP_SOURCE_READ_LEGACY: 'membership.source.read',
} as const;
