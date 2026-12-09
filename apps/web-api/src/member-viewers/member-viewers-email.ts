import type { MemberProfileMissingField } from 'libs/contracts/src/schema/member-viewers';
import { ACTIVATION_EMAIL_UTM } from '../activation-emails/activation-emails.constants';
import { button, COLORS, escapeHtml, firstName, font, rawText, row, spacer } from '../job-match/emails/email-layout';
import { webUiBase } from '../job-openings/job-openings-url';
import { card, secondaryLink } from '../team-viewers/team-viewers-email';
import { M1_UTM_CAMPAIGN } from './member-viewers.constants';

/**
 * M1 "Who viewed your profile" (LAB-3547), from the Figma frames M1 / Desktop (13367:3272) and M1 / Mobile
 * (13367:3313). Only the email's own rows: `ActivationEmailService.send` wraps them in the shell with the sign-off
 * ("Cheers, The LabOS Team") and the shared activation footer. The email names no viewer (R5): it gets counts and
 * labels only. The cards and the secondary link are the F1 helpers.
 */

export type M1EmailArgs = {
  member: { uid: string; name: string | null };
  /** All viewers: signed-in members plus `outsideNetworkCount`. */
  viewerCount: number;
  /** Of `viewerCount`, the visitors who were not signed in (LAB-3555). Default 0. */
  outsideNetworkCount?: number;
  roleMixLabel: string;
  missing: MemberProfileMissingField[];
  /**
   * The member has LabOS agent access (`LabosAgentAccessService.isEnabled`). True: the secondary link opens the agent
   * on the own profile. False: it opens the own profile without the agent (LAB-3565 R3, R4).
   */
  agentAccess: boolean;
};

export type M1EmailContent = { subject: string; preheader: string; html: string; text: string };

const MISSING_LABELS: Record<MemberProfileMissingField, string> = {
  bio: 'Bio',
  skills: 'Skills',
  officeHours: 'Office hours',
};

const M1_UTM = `${ACTIVATION_EMAIL_UTM}&${M1_UTM_CAMPAIGN}`;

/**
 * The M1 links, with the M1 UTM parameters. `profile` opens the member's own profile (the link for a member without
 * agent access, LAB-3565 R4). `agent` opens the member's own profile with `?agent=profile`: the FE
 * opens the LabOS agent with the `{ page: 'profile' }` context there (R8). That parameter is the lead's assumption for
 * the ticket's open question 4 (no link opened the agent before); the FE PR adds it.
 */
export function m1Links(memberUid: string) {
  const profile = `${webUiBase()}/members/${encodeURIComponent(memberUid)}`;
  return {
    viewers: `${profile}/viewers?${M1_UTM}`,
    profile: `${profile}?${M1_UTM}`,
    agent: `${profile}?agent=profile&${M1_UTM}`,
  };
}

const VIEWERS_TEXT = 'See who viewed you';
const AGENT_TEXT = 'Keep your profile up to date with LabOS agent';
const PROFILE_TEXT = 'Keep your profile up to date';
const MISSING_TITLE = 'Missing from your profile';

export function m1Email(args: M1EmailArgs): M1EmailContent {
  const name = firstName(args.member.name) || 'there';
  const links = m1Links(args.member.uid);
  // One secondary link: the agent for a member with agent access (R3), else the own profile (R4).
  const secondary = args.agentAccess
    ? { href: links.agent, text: AGENT_TEXT }
    : { href: links.profile, text: PROFILE_TEXT };
  const missing = args.missing.map((field) => MISSING_LABELS[field]).join(' · ');
  const viewersTitle = `${args.viewerCount} viewers this month`;
  const outside = args.outsideNetworkCount ?? 0;
  const members = args.viewerCount - outside;
  const who = [
    members > 0 ? `${members} ${members === 1 ? 'member' : 'members'}` : '',
    outside > 0 ? `${outside} ${outside === 1 ? 'visitor' : 'visitors'} outside the network` : '',
  ]
    .filter(Boolean)
    .join(' and ');
  const intro = `${
    who || `${args.viewerCount} members`
  } viewed your profile this month. Keep it up to date so they can see what you work on.`;

  const people = args.viewerCount === 1 ? 'person' : 'people';
  const subject = `${args.viewerCount} ${people} viewed your profile this month`;
  const preheader = 'See who they are, and finish your profile.';

  const blocks = [
    rawText(
      escapeHtml(`Hi ${name},`),
      `${font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })} text-align: center;`
    ),
    spacer(8),
    rawText(escapeHtml(intro), `${font({ size: 15, line: 24, color: COLORS.text })} text-align: center;`),
    spacer(24),
    card(viewersTitle, args.roleMixLabel),
    // Hidden when no field is empty (open question on R4, decided like F1).
    ...(missing ? [spacer(12), card(MISSING_TITLE, missing)] : []),
    spacer(24),
    button(links.viewers, VIEWERS_TEXT, { fullOnPhone: true }),
    spacer(12),
    secondaryLink(secondary.href, secondary.text),
  ];
  const html = row(blocks.join('\n'), { padding: '16px 60px 32px 60px', align: 'center', phonePadding: 'wide' });

  const text = [
    `Hi ${name},`,
    '',
    intro,
    '',
    viewersTitle,
    args.roleMixLabel,
    ...(missing ? ['', MISSING_TITLE, missing] : []),
    '',
    `${VIEWERS_TEXT}: ${links.viewers}`,
    `${secondary.text}: ${secondary.href}`,
  ].join('\n');

  return { subject, preheader, html, text };
}
