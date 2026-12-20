import { CorsOptionsDelegate } from '@nestjs/common/interfaces/external/cors-options.interface';
import { ADMIN_PERMISSIONS, DEMODAY_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import { AI_APPS_APP_DOMAIN, isReservedAppId } from '../ai-apps/ai-apps.constants';

export enum APP_ENV {
  DEV = 'development',
  STAGING = 'staging',
  PRODUCTION = 'production',
  UAT = 'uat',
}

const HTTP_LOCALHOST_ORIGIN = /^http:\/\/localhost(?::\d+)?$/;
const HTTPS_SPACEPORT_VERCEL_ORIGIN = /^https:\/\/(?:[a-z0-9-]+\.)*[a-z0-9-]+-protocol-labs-spaceport\.vercel\.app$/;
const HTTPS_FEATURE_PLNETWORK_ORIGIN = /^https:\/\/(?:[a-z0-9-]+\.)*[a-z0-9-]+-[a-z0-9-]+\.plnetwork\.io$/;

function httpsOrigin(host: string): string {
  return `https://${host}`;
}

function httpsDomain(domain: string): RegExp {
  const escaped = domain.replace(/\./g, '\\.');
  return new RegExp(`^https://(?:[a-z0-9-]+\\.)*${escaped}$`);
}

function httpsSubdomains(domain: string): RegExp {
  const escaped = domain.replace(/\./g, '\\.');
  return new RegExp(`^https://(?:[a-z0-9-]+\\.)+${escaped}$`);
}

export const ALLOWED_CORS_ORIGINS: Record<APP_ENV, Array<string | RegExp>> = {
  [APP_ENV.DEV]: [
    HTTP_LOCALHOST_ORIGIN,
    httpsOrigin('app.forestadmin.com'),
    HTTPS_SPACEPORT_VERCEL_ORIGIN,
    httpsOrigin('protocol-labs-network-lk82taf1j-protocol-labs-spaceport.vercel.app'),
    httpsOrigin('protocol-labs-network-web-admin.vercel.app'),
    httpsDomain('dev.plnetwork.io'),
    httpsOrigin('dev-admin.plnetwork.io'),
    httpsOrigin('uat.plnetwork.io'),
    httpsOrigin('uat-auth-admin.plnetwork.io'),
    httpsOrigin('uat-auth-app.plnetwork.io'),
    httpsOrigin('uat-analytics.plnetwork.io'),
    httpsOrigin('uat-admin.plnetwork.io'),
    httpsOrigin('staging.plnetwork.io'),
    httpsOrigin('dev-auth-admin.plnetwork.io'),
    httpsOrigin('dev-auth-app.plnetwork.io'),
    httpsOrigin('dev-analytics.plnetwork.io'),
    httpsOrigin('staging-admin.plnetwork.io'),
    httpsOrigin('protocol-ai-git-fix-home-page-polaris-01.vercel.app'),
    httpsOrigin('os.pl.xyz'),
    httpsSubdomains('os.pl.xyz'),
    // Feature/preview frontend deployments.
    // Required because feature frontends run on random Vercel preview hosts
    // while APIs run on feature backends such as directory-fe-pr-123.plnetwork.io.
    httpsSubdomains('vercel.app'),
    // Feature environments
    HTTPS_FEATURE_PLNETWORK_ORIGIN,
  ],
  [APP_ENV.STAGING]: [
    HTTPS_SPACEPORT_VERCEL_ORIGIN,
    httpsOrigin('app.forestadmin.com'),
    httpsOrigin('staging.plnetwork.io'),
    httpsOrigin('dev-auth-admin.plnetwork.io'),
    httpsOrigin('dev-auth-app.plnetwork.io'),
    httpsOrigin('dev-analytics.plnetwork.io'),
    httpsOrigin('staging-admin.plnetwork.io'),
  ],
  [APP_ENV.UAT]: [
    httpsOrigin('app.forestadmin.com'),
    httpsOrigin('uat.plnetwork.io'),
    httpsOrigin('uat-auth-admin.plnetwork.io'),
    httpsOrigin('uat-auth-app.plnetwork.io'),
    httpsOrigin('uat-analytics.plnetwork.io'),
    httpsOrigin('dev-analytics.plnetwork.io'),
    httpsOrigin('uat-admin.plnetwork.io'),
  ],
  [APP_ENV.PRODUCTION]: [
    httpsOrigin('www.plnetwork.io'),
    httpsOrigin('app.forestadmin.com'),
    httpsOrigin('admin.plnetwork.io'),
    // Exact origins only: credentialed CORS must not reach arbitrary subdomains.
    httpsOrigin('plnetwork.io'),
    httpsOrigin('directory.plnetwork.io'),
    httpsOrigin('events.plnetwork.io'),
    httpsOrigin('irl.plnetwork.io'),
    httpsOrigin('protosphere.plnetwork.io'),
    httpsOrigin('intelligence-reports.plnetwork.io'),
    httpsOrigin('protocol.ai'),
    httpsOrigin('www.protocol.ai'),
    httpsOrigin('directory.protocol.ai'),
    httpsOrigin('os.pl.xyz'),
    httpsOrigin('www.os.pl.xyz'),
    httpsOrigin('directory.os.pl.xyz'),
    httpsOrigin('irl.os.pl.xyz'),
    httpsOrigin('ats.os.pl.xyz'),
    httpsOrigin('admin.os.pl.xyz'),
  ],
};

const AI_APP_BROWSER_CORS_ROUTES: Record<string, readonly string[]> = {
  '/v1/ai-apps/track': ['POST'],
  '/v1/ai-apps/me': ['GET', 'HEAD'],
};

const VALID_DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

interface CorsRequestLike {
  method?: string;
  originalUrl?: string;
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
}

function isDeployedAiAppOrigin(origin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.port !== '' || parsed.origin !== origin) {
    return false;
  }
  const domain = (process.env.AI_APPS_APP_DOMAIN || AI_APPS_APP_DOMAIN).trim().toLowerCase();
  const suffix = `.${domain}`;
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname.endsWith(suffix)) {
    return false;
  }
  const label = hostname.slice(0, -suffix.length);
  return VALID_DNS_LABEL.test(label) && !isReservedAppId(label);
}

function matchAiAppBrowserCorsMethods(req: CorsRequestLike | undefined): readonly string[] | null {
  const raw = (req?.originalUrl || req?.url || '').split('?')[0];
  const normalized = raw.length > 1 && raw.endsWith('/') ? raw.slice(0, -1) : raw;
  const allowedMethods = AI_APP_BROWSER_CORS_ROUTES[normalized];
  if (!allowedMethods) {
    return null;
  }

  const method = (req?.method || '').toUpperCase();
  if (method === 'OPTIONS') {
    const rawRequested = req?.headers?.['access-control-request-method'];
    const requested = (Array.isArray(rawRequested) ? rawRequested[0] : rawRequested || '').trim().toUpperCase();
    return allowedMethods.includes(requested) ? allowedMethods : null;
  }
  return allowedMethods.includes(method) ? allowedMethods : null;
}

function matchesBaseOrigin(origin: string, list: Array<string | RegExp>): boolean {
  return list.some((entry) => (entry instanceof RegExp ? entry.test(origin) : entry === origin));
}

export function buildCorsOptions(environment: string | undefined = process.env.ENVIRONMENT) {
  return {
    origin: ALLOWED_CORS_ORIGINS[(environment || APP_ENV.DEV) as APP_ENV],
    credentials: true as const,
  };
}

export function buildHttpCorsOptionsDelegate(
  environment: string | undefined = process.env.ENVIRONMENT
): CorsOptionsDelegate<CorsRequestLike> {
  const baseOptions = buildCorsOptions(environment);
  const env = (environment || APP_ENV.DEV) as APP_ENV;
  if (env !== APP_ENV.PRODUCTION) {
    return (_req, cb) => cb(null as unknown as Error, baseOptions);
  }
  return (req, cb) => {
    const aiAppMethods = matchAiAppBrowserCorsMethods(req);
    if (!aiAppMethods) {
      cb(null as unknown as Error, baseOptions);
      return;
    }
    cb(null as unknown as Error, {
      origin: (requestOrigin, originCb) => {
        if (!requestOrigin) {
          originCb(null, false);
          return;
        }
        originCb(null, matchesBaseOrigin(requestOrigin, baseOptions.origin) || isDeployedAiAppOrigin(requestOrigin));
      },
      methods: [...aiAppMethods],
      credentials: true as const,
    });
  };
}

export const IS_DEV_ENVIRONMENT = process.env.ENVIRONMENT == APP_ENV.DEV;

/**
 * Checks if IRL notifications are enabled via environment variable.
 * Returns true unless explicitly set to 'false' (case-insensitive).
 * @returns {boolean} True if notifications are enabled, false otherwise
 */
export function isIRLNotificationsEnabled(): boolean {
  return String(process.env.IRL_NOTIFICATIONS_ENABLED).toLowerCase() !== 'false';
}

export const NOT_FOUND_GLOBAL_ERROR_RESPONSE = {
  statusCode: 404,
  error: 'Not Found',
};

export const NOT_FOUND_GLOBAL_RESPONSE_SCHEMA = {
  schema: {
    type: 'object',
    example: NOT_FOUND_GLOBAL_ERROR_RESPONSE,
  },
};

export const THUMBNAIL_SIZES = {
  LARGE: 1500,
  MEDIUM: 512,
  SMALL: 256,
  TINY: 78,
};

export const FILE_UPLOAD_SIZE_LIMIT = 1000000; // 1MB in bytes

export const IMAGE_UPLOAD_MAX_DIMENSION = 2000;

/**
 * Member roles enum for the application.
 * - DIRECTORY_ADMIN: Full system administration (super role)
 * - DEMO_DAY_ADMIN: Can manage Demo Days they are assigned to
 */
export enum MemberRole {
  DIRECTORY_ADMIN = 'DIRECTORYADMIN',
  DEMO_DAY_ADMIN = 'DEMO_DAY_ADMIN',
}

export const DIRECTORY_ADMIN_FULL_PERMISSION_CODE = ADMIN_PERMISSIONS.DIRECTORY_FULL;

/**
 * Type for member with roles, used in role checking utilities
 */
export type MemberWithRoles = {
  memberRoles?: Array<{ name: string }>;
  effectivePermissionCodes?: string[];
  effectivePermissions?: Array<string | { code?: string | null }>;
  permissions?: Array<string | { code?: string | null }>;
};

/**
 * Check if a member has a specific admin role
 */
export function hasAdminRole(member: MemberWithRoles, role: MemberRole): boolean {
  return Boolean(member?.memberRoles?.some((r) => r.name === role));
}

/**
 * Check if a member has any of the specified admin roles
 */
export function hasAnyAdminRole(member: MemberWithRoles, roles: MemberRole[]): boolean {
  const memberRoleNames = member?.memberRoles?.map((r) => r.name) ?? [];
  return roles.some((role) => memberRoleNames.includes(role));
}

export function memberHasPermissionCode(member: MemberWithRoles, permissionCode: string): boolean {
  const effectivePermissionCodes = member?.effectivePermissionCodes ?? [];
  const permissionLikeItems = [...(member?.effectivePermissions ?? []), ...(member?.permissions ?? [])];

  return (
    effectivePermissionCodes.includes(permissionCode) ||
    permissionLikeItems.some((permission) =>
      typeof permission === 'string' ? permission === permissionCode : permission?.code === permissionCode
    )
  );
}

/**
 * Check if a member is a directory admin (super role)
 */
export function isDirectoryAdmin(member: MemberWithRoles): boolean {
  return (
    hasAdminRole(member, MemberRole.DIRECTORY_ADMIN) ||
    memberHasPermissionCode(member, DIRECTORY_ADMIN_FULL_PERMISSION_CODE)
  );
}

/**
 * Check if a member has demo day admin role (at member level, not participant level)
 */
export function hasDemoDayAdminRole(member: MemberWithRoles): boolean {
  return hasAdminRole(member, MemberRole.DEMO_DAY_ADMIN);
}

export function hasAnyDemoDayAdminPermissionCode(member: MemberWithRoles): boolean {
  const permissionCodes = [
    ...(member?.effectivePermissionCodes ?? []),
    ...((member?.effectivePermissions ?? [])
      .map((p) => (typeof p === 'string' ? p : p?.code))
      .filter(Boolean) as string[]),
    ...((member?.permissions ?? []).map((p) => (typeof p === 'string' ? p : p?.code)).filter(Boolean) as string[]),
  ];

  return (
    permissionCodes.includes(ADMIN_PERMISSIONS.DIRECTORY_FULL) ||
    permissionCodes.includes(DEMODAY_PERMISSIONS.ADMIN_ALL) ||
    permissionCodes.some((code) => code.startsWith('demoday.admin.'))
  );
}

export const JOIN_NOW_SUBJECT = 'A request to be a part of network';

export const ONBOARDING_SUBJECT = 'Complete your profile on Protocol Lab’s LabOS';
export const MEMBER_APPROVED_SUBJECT = 'Your profile on Protocol Lab’s LabOS is approved';

export const ASK_QUESTION = 'Ask a Question';
export const FEEDBACK = 'Give Feedback';
export const SHARE_IDEA = 'Share an Idea';
export const SUPPORT = 'Get Support';

export const ASK_QUESTION_SUBJECT = 'A new query received';
export const FEEDBACK_SUBJECT = 'A new feedback received';
export const SHARE_IDEA_SUBJECT = 'A new idea received';
export const SUPPORT_SUBJECT = 'A new support request received';
export const S3 = 's3';

export const DEFAULT_MEMBER_ROLES = {
  Founder: {
    role: 'Founder',
    alias: 'Founder/Co-Founder',
    default: true,
  },
  CEO: {
    role: 'CEO',
    default: true,
  },
  CTO: {
    role: 'CTO',
    default: true,
  },
  COO: {
    role: 'COO',
    default: true,
  },
};

export const PROJECT = 'Project';
export const TEAM = 'Team';

export const InteractionFailureReasons: { [key: string]: string } = {
  'Link is broken': 'IFR0001',
  'I plan to schedule soon': 'IFR0002',
  'Preferred slot is not available': 'IFR0003',
  'Got rescheduled': 'IFR0005',
  'Got cancelled': 'IFR0006',
  "Member didn't show up": 'IFR0007',
  'I could not make it': 'IFR0008',
  'Call quality issues': 'IFR0009',
  "Meeting link didn't work": 'IFR00010',
};

/********* HUSKY CONSTANTS ********/

export const IGNORED_URLS_FOR_CONCEALID = [
  '/v1/pathfinder',
  '/v1/husky/chat/assistant',
  '/v1/husky/chat/feedback',
  '/v1/husky/chat/contextual',
  '/v1/husky/chat/analytical',
  '/v1/husky/chat/additional-info',
  '/husky/threads',
  '/mcp',
];

export const HUSKY_SOURCES = {
  TWITTER: 'twitter',
  WEB: 'web',
  ALL: 'all',
};

export const HUSKY_POSTGRRES_POOL_CONSTANTS = {
  max: 3, // maximum number of clients in the pool
  idleTimeoutMillis: 60000, // increased to 1 minute
  connectionTimeoutMillis: 10000, // increased to 10 seconds
  maxUses: 7500,
  keepAlive: true, // Enable keepalive
  keepAliveInitialDelayMillis: 10000, // Start keepalive after 10 seconds
  statement_timeout: 30000, // Statement timeout of 30 seconds
  query_timeout: 30000, // Query timeout of 30 seconds
  application_name: 'pln-directory-portal', // For better identification in pg_stat_activity
  maxRetries: 3, // Maximum number of retries
  retryDelay: 1000, // Delay between retries in milliseconds
};

export const HUSKY_POSTGRES_ERROR_CODES = {
  ECONNRESET: 'ECONNRESET',
  ETIMEDOUT: 'ETIMEDOUT',
  CONNECTION_ERROR: 'CONNECTION_ERROR',
  CONNECTION_TIMEOUT: 'CONNECTION_TIMEOUT',
  ADMIN_SHUTDOWN: '57P01',
  CRASH_SHUTDOWN: '57P02',
  CANNOT_CONNECT_NOW: '57P03',
  MESSAGE: 'Connection terminated',
  CONNECTION_TIMEOUT_MESSAGE: 'connection timeout',
};

/*
- Add a note like "I've shown the first 10 results". And request user to specifically prompt/ask questions or add context to narrow down to show more specific results."
   - If user just asks for next 10, then inform users to add context to narrow down to show more specific results.
   - In the case where the response does not need any details from context, then dont add, like the situation where asking the user to add context to narrow down to show more specific results.
*/
/********* HUSKY CONSTANTS END ********/

export const EMAIL_TEMPLATES: { [key: string]: string } = {
  EVENT_ADDED: 'EVENT_ADDED',
  HOST_SPEAKER_ADDED: 'HOST_SPEAKER_ADDED',
  IRL_UPDATES: 'IRL_UPDATE',
  BROKEN_OH_BOOKING_ATTEMPT: 'BROKEN_OH_BOOKING_ATTEMPT',
  BROKEN_OH_LINK_FIXED: 'BROKEN_OH_LINK_FIXED',
};

export const NOTIFICATION_CHANNEL: { [key: string]: string } = {
  EMAIL: 'EMAIL',
  TELEGRAM: 'TELEGRAM',
};

export const CREATE = 'CREATE';
export const UPDATE = 'UPDATE';
export const DELETE = 'DELETE';
export const UPSERT = 'UPSERT';

export const EventInvitationToMember = 'EventInvitationToMember';
export const EVENT_GUEST_PRESENCE_REQUEST_TEMPLATE_NAME = 'EventGuestPresenceRequest';

// Office hours notification entity/action constants
export const NOTIFICATION_ENTITY_TYPES = {
  OFFICE_HOURS: 'OFFICE_HOURS',
};

export const OFFICE_HOURS_ACTIONS = {
  BROKEN_LINK_ATTEMPT: 'BROKEN_LINK_ATTEMPT',
  BROKEN_LINK_FIXED: 'BROKEN_LINK_FIXED',
};

// Analytics Events
export const ANALYTICS_EVENTS = {
  AUTH: {
    USER_FIRST_LOGIN: 'auth_user_first_login',
    USER_LOGIN: 'auth_user_login',
  },
  MEMBER: {
    MEMBER_CREATE: 'member_create',
    MEMBER_UPDATE: 'member_update',
  },
  TEAM: {
    TEAM_CREATE: 'team_create',
    TEAM_UPDATE: 'team_update',
  },
  DEMO_DAY_EVENT: {
    // Frontend engagement events (from pln-directory-portal-v2)
    TEAM_CARD_VIEWED: 'demo-day-active-view-team-card-viewed',
    TEAM_CARD_CLICKED: 'demo-day-active-view-team-card-clicked', // TODO change it
    PITCH_DECK_VIEWED: 'demo-day-active-view-team-pitch-deck-viewed',
    PITCH_VIDEO_VIEWED: 'demo-day-active-view-team-pitch-video-viewed',
    LIKE_COMPANY_CLICKED: 'demo-day-active-view-like-company-clicked',
    CONNECT_COMPANY_CLICKED: 'demo-day-active-view-connect-company-clicked',
    INVEST_COMPANY_CLICKED: 'demo-day-active-view-invest-company-clicked',
    REFER_COMPANY_CLICKED: 'demo-day-active-view-refer-company-clicked',
    INTRO_COMPANY_CLICKED: 'demo-day-active-view-intro-company-clicked',
    INTRO_COMPANY_CONFIRM_CLICKED: 'demo-day-active-view-intro-company-confirm-clicked',
    // Landing page events
    LANDING_TEAM_CARD_CLICKED: 'demo-day-landing-team-card-clicked',
    LANDING_TEAM_WEBSITE_CLICKED: 'demo-day-landing-team-website-clicked',
  },
  MCP: {
    TOOL_INVOKED: 'mcp-tool-invoked',
    PL_INFRA_LIST_READ: 'mcp-pl-infra-list-read',
    MEMBER_PROOF_ISSUED: 'mcp-member-proof-issued',
    MEMBER_PROOF_REDEEMED: 'mcp-member-proof-redeemed',
    APP_SESSION_OPEN: 'mcp-app-session-open',
    AI_APP_CALLED: 'mcp-ai-app-called',
    APP_SESSION_REVOKED: 'mcp-app-session-revoked',
    REFRESH_TOKEN_REUSE: 'mcp-refresh-token-reuse',
    TOOL_REFUSED: 'mcp-tool-refused',
    SCOPE_LEVELS_UPDATED: 'mcp-scope-levels-updated',
    ADMIN_SCOPE_UPDATED: 'mcp-admin-scope-updated',
    LIMIT_OVERRIDE_CHANGED: 'mcp-limit-override-changed',
  },
  INVESTOR_DB: {
    MANUAL_FIELDS_PATCHED: 'investor-db-manual-fields-patched',
    MANUAL_FIELDS_PATCH_FAILED: 'investor-db-manual-fields-patch-failed',
    MANUAL_FIELDS_PATCH_UNAUTHORIZED: 'investor-db-manual-fields-patch-unauthorized',
  },
  AI_APPS: {
    RESOURCES_SAVED: 'ai_apps_resources_saved',
    RESOURCES_SAVE_REJECTED: 'ai_apps_resources_save_rejected',
  },
  HUSKY: {
    INVESTOR_TOOL_INVOKED: 'husky_investor_tool_invoked',
  },
  ACTIVATION_EMAILS: {
    /** A member turned activation emails off: stop link, List-Unsubscribe or email settings (LAB-3506). */
    STOPPED: 'activation-emails-stopped',
    /** A member turned activation emails back on (LAB-3506). */
    RESUMED: 'activation-emails-resumed',
    /** SES accepted an activation email (LAB-3504): kind, teamUid and the email's own properties. */
    SENT: 'activation-email-sent',
  },
  JOB_BOARD: {
    APPLICATION_RECORDED: 'job-application-recorded',
    INTEREST_RECORDED: 'job-interest-recorded',
    SAVE_RECORDED: 'job-save-recorded',
    TEAM_INTEREST_RECORDED: 'team-interest-recorded',
    INTEREST_PUSHED_TO_ATS: 'job-interest-pushed-to-ats',
    PUBLISHED_VIA_INTEGRATION: 'job-published-via-integration',
    CLOSED_VIA_INTEGRATION: 'job-closed-via-integration',
    CLAIMED: 'job-claimed',
    /** A real (not dry-run, not preview) weekly suggested-candidates email to one lead for one role (LAB-2853). */
    SUGGESTED_CANDIDATES_EMAIL_SENT: 'suggested-candidates-email-sent',
    /** A lead turned the suggested-candidates email off through the email's unsubscribe link (LAB-2853). */
    SUGGESTED_CANDIDATES_EMAIL_UNSUBSCRIBED: 'suggested-candidates-email-unsubscribed',
  },
  TEAM_NEWS: {
    /** The job stored AI news tags for one member (LAB-3249). */
    DEFAULT_TAGS_GENERATED: 'team-news-default-tags-generated',
    /** One AI news tags generation failed or gave too few news tags. */
    DEFAULT_TAGS_GENERATION_FAILED: 'team-news-default-tags-generation-failed',
    /** The member approved their default news tags as shown. */
    DEFAULT_TAGS_APPROVED: 'team-news-default-tags-approved',
    /** The member replaced their default news tags with their own on the tag card. */
    DEFAULT_TAGS_REPLACED: 'team-news-default-tags-replaced',
  },
  PERSONALIZATION: {
    /** One row added to the member signal log (LAB-3121, LAB-3123). */
    MEMBER_SIGNAL_RECORDED: 'member-signal-recorded',
    /** One member interest profile rebuild finished (LAB-3122). */
    MEMBER_INTEREST_PROFILE_COMPUTED: 'member-interest-profile-computed',
  },
};

export const ANALYTICS_SOURCE = 'directory-backend';

export const ANALYTICS_PROVIDER = {
  POSTHOG: 'posthog',
  CONSOLE: 'console',
  HYBRID: 'hybrid',
  DB: 'db',
};

/**
 * Max score threshold for OpenSearch score normalization.
 * Used to cap the denominator when normalizing scores to 0-1 range.
 */
export const MAX_SCORE_THRESHOLD = 20.0;
