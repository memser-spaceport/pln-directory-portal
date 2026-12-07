import {
  TEAM_VIEWER_ROLES,
  type TeamViewerRole,
  type TeamViewerRoleCount,
} from 'libs/contracts/src/schema/team-viewers';
import { DAY_MS } from '../activation-emails/activation-emails.constants';
import {
  F1_MAX_VISITORS_TOWARD_MIN,
  F1_MIN_SIGNED_IN_VIEWERS,
  F1_MIN_VIEWERS,
  TEAM_VIEWERS_WINDOW_DAYS,
} from './team-viewers.constants';

/**
 * Pure helpers of F1 "Who viewed your team" (LAB-3504): the window, the role of a viewer, the role mix and its label.
 * Kept out of the services so they can be tested without Prisma.
 */

/** The first UTC day of the window, `YYYY-MM-DD`: the last `TEAM_VIEWERS_WINDOW_DAYS` UTC days, today included (the LAB-3507 rows keep more days). */
export function windowStartDay(now: Date): string {
  return new Date(now.getTime() - (TEAM_VIEWERS_WINDOW_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
}

export type ViewerTeamRole = {
  id: number;
  role: string | null;
  roleTags: string[];
  mainTeam: boolean;
  team: { name: string } | null;
};

/** The viewer's primary team role: the main team's role, else the oldest (lowest id). */
export function primaryRole<T extends Pick<ViewerTeamRole, 'id' | 'mainTeam'>>(roles: T[]): T | null {
  if (!roles.length) return null;
  return [...roles].sort((a, b) => Number(b.mainTeam) - Number(a.mainTeam) || a.id - b.id)[0];
}

const FOUNDER = /founder/i;

/** Title rules after investor and founder, first match wins (design D3). */
const TITLE_RULES: Array<[TeamViewerRole, RegExp]> = [
  ['designer', /design|\bux\b|\bui\b|creative|art director|illustrat/i],
  [
    'engineer',
    /engineer|developer|\bdev\b|devops|\bcto\b|architect|programmer|scientist|research|\bsre\b|\bswe\b|technical|technolog|cryptograph|\bml\b/i,
  ],
  ['product', /\bproduct\b|\bpm\b|\bcpo\b/i],
  [
    'operations',
    /operation|\bops\b|\bcoo\b|chief of staff|\bpeople\b|\bhr\b|human resources|talent|recruit|financ|\bcfo\b|accounting|legal|counsel|admin|office manager|program manager|project manager/i,
  ],
];

/** The category of a role title that is neither investor nor founder. */
export function titleCategory(title: string | null | undefined): TeamViewerRole {
  const text = (title ?? '').trim();
  if (!text) return 'other';
  for (const [role, rule] of TITLE_RULES) {
    if (rule.test(text)) return role;
  }
  return 'other';
}

/** One category per viewer: investor, then founder (any role title or role tag), then the primary role's title. */
export function viewerRole(args: {
  isInvestor: boolean;
  roles: Array<Pick<ViewerTeamRole, 'id' | 'mainTeam' | 'role' | 'roleTags'>>;
}): TeamViewerRole {
  if (args.isInvestor) return 'investor';
  if (args.roles.some((r) => FOUNDER.test(r.role ?? '') || r.roleTags.some((tag) => FOUNDER.test(tag)))) {
    return 'founder';
  }
  return titleCategory(primaryRole(args.roles)?.role);
}

/** Only roles with viewers, by count desc, then in `TEAM_VIEWER_ROLES` order. */
export function roleMixOf(roles: TeamViewerRole[]): TeamViewerRoleCount[] {
  const counts = new Map<TeamViewerRole, number>();
  for (const role of roles) counts.set(role, (counts.get(role) ?? 0) + 1);
  return TEAM_VIEWER_ROLES.filter((role) => counts.has(role))
    .map((role) => ({ role, count: counts.get(role) ?? 0 }))
    .sort((a, b) => b.count - a.count || TEAM_VIEWER_ROLES.indexOf(a.role) - TEAM_VIEWER_ROLES.indexOf(b.role));
}

export interface RoleMixLabelOptions {
  /** Say "1 member" / "3 members" for viewers with no known role, instead of "1 other" (M1; F1 keeps "other"). */
  otherAsMember?: boolean;
}

function roleWords(role: TeamViewerRole, count: number, options?: RoleMixLabelOptions): string {
  switch (role) {
    case 'product':
      return `${count} in product`;
    case 'operations':
      return `${count} in operations`;
    case 'other':
      return options?.otherAsMember ? `${count} member${count === 1 ? '' : 's'}` : `${count} other`;
    default:
      return `${count} ${role}${count === 1 ? '' : 's'}`;
  }
}

/**
 * "1 investor · 2 founders · 1 in product". The email and the viewers API (`roleMixLabel`) both use this, so the
 * page shows the same words as the email (agreed with FE). '' for no viewers.
 */
export function roleMixLabel(mix: TeamViewerRoleCount[], options?: RoleMixLabelOptions): string {
  return mix
    .filter((item) => item.count > 0)
    .map((item) => roleWords(item.role, item.count, options))
    .join(' · ');
}

/** Comma list of team uids from `ACTIVATION_F1_TEAM_UIDS`; null when unset or empty (every team). */
export function parseTeamUidList(value: string | undefined): string[] | null {
  const uids = (value ?? '')
    .split(',')
    .map((uid) => uid.trim())
    .filter(Boolean);
  return uids.length ? uids : null;
}

/** `ACTIVATION_F1_INACTIVE_DAYS`: a positive integer, else null (every lead, no came-back check). */
export function parseInactiveDays(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null;
  const days = Number(value);
  return Number.isInteger(days) && days > 0 ? days : null;
}

/**
 * Whether a team has enough viewers for F1 (LAB-3556): at least `F1_MIN_SIGNED_IN_VIEWERS` signed-in viewer, and
 * signed-in viewers plus visitors who were not signed in (counted up to `F1_MAX_VISITORS_TOWARD_MIN`) reach
 * `F1_MIN_VIEWERS`. Anonymous visits are cheap to fake, so they alone never trigger the email.
 */
export function meetsF1Minimum(signedInViewers: number, outsideVisitors: number): boolean {
  return (
    signedInViewers >= F1_MIN_SIGNED_IN_VIEWERS &&
    signedInViewers + Math.min(outsideVisitors, F1_MAX_VISITORS_TOWARD_MIN) >= F1_MIN_VIEWERS
  );
}
