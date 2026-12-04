import { ACTIVATION_EMAIL_UTM, DAY_MS } from '../activation-emails/activation-emails.constants';
import {
  button,
  COLORS,
  escapeHtml,
  firstName,
  font,
  icon,
  INTER,
  link,
  oneLine,
  present,
  rawText,
  row,
  spacer,
} from '../job-match/emails/email-layout';
import { initials } from '../job-match/emails/suggested-candidates-email';
import { jobBoardDetailUrl, webUiBase } from '../job-openings/job-openings-url';
import { J3_MAX_CARDS, J3_NEW_BADGE_DAYS, J3_UTM_CAMPAIGN } from './new-roles-email.constants';
import { boardCategories, boardLocations } from './new-roles-email.logic';

/**
 * J3 "New roles for you" (LAB-3505). Only the email's own rows: `ActivationEmailService.send` wraps them in the shell
 * with the shared activation footer. Built with the F1 layout (`team-viewers-email.ts`): label pill, greeting, centred
 * paragraph, grey cards, one button and a quiet secondary link.
 */

export type J3Role = {
  uid: string;
  roleTitle: string;
  roleCategory: string | null;
  location: string[];
  publishedAt: Date;
  team: { name: string; logoUrl: string | null };
};

export type J3EmailArgs = {
  /** The recipient: "Keep your profile up to date" opens their own member page. */
  memberUid: string;
  memberName: string | null;
  /** At most 2 role categories of the roles the member saved, marked interest in or applied to. */
  topics: string[];
  /** Every distinct category of the signal roles: the "See all new roles" filter keeps only these. */
  signalCategories: string[];
  /** The member's shared places when the location filter is on (LAB-3535), normalized; empty or unset when off. */
  locations?: string[];
  /** Every matching new role, best first (`matchNewRoles`): {N} counts them all, the cards show the first 3. */
  roles: J3Role[];
  now: Date;
};

export type J3EmailContent = { subject: string; preheader: string; html: string; text: string };

const J3_UTM = `${ACTIVATION_EMAIL_UTM}&${J3_UTM_CAMPAIGN}`;

/** The J3 links, with the J3 UTM parameters. */
export function j3Links(
  memberUid: string,
  roles: Array<Pick<J3Role, 'roleCategory' | 'location'>>,
  signalCategories: readonly string[],
  locations: readonly string[] = []
) {
  const base = webUiBase();
  // The board's own multi-value form (`roleCategory=A|B`), as the job-alert digest builds its "View all" link.
  const categories = boardCategories(roles, signalCategories);
  const places = boardLocations(roles, locations);
  const filter = new URLSearchParams();
  if (categories?.length) filter.set('roleCategory', categories.join('|'));
  if (places?.length) filter.set('location', places.join('|'));
  filter.set('sort', 'newest');
  return {
    allRoles: `${base}/jobs?${filter.toString()}&${J3_UTM}`,
    // The recipient's own member page, where they edit their profile.
    profile: `${base}/members/${encodeURIComponent(memberUid)}?${J3_UTM}`,
    role: (uid: string) => `${jobBoardDetailUrl(uid)}?${J3_UTM}`,
  };
}

/** True when the role was published at most 7 days before `now`. */
export function isNewRole(publishedAt: Date, now: Date): boolean {
  return now.getTime() - publishedAt.getTime() <= J3_NEW_BADGE_DAYS * DAY_MS;
}

/** "Last month you looked at {topics} roles.", or a plain line when the roles have no category. */
function lookedAt(topics: string[]): string {
  const names = topics.map((topic) => oneLine(topic)).filter(Boolean);
  return names.length
    ? `Last month you looked at ${names.join(' and ')} roles.`
    : 'Last month you looked at a few roles.';
}

/** "{Team} · {location}", or the team alone when the role has no location. */
function roleLine(role: J3Role): string {
  const location = role.location
    .map((place) => oneLine(place))
    .filter(Boolean)
    .join(', ');
  const team = oneLine(role.team.name);
  return location ? `${team} · ${location}` : team;
}

export function j3Email(args: J3EmailArgs): J3EmailContent {
  const count = args.roles.length;
  if (count === 0) throw new Error('J3 needs at least one role');
  const name = firstName(args.memberName) || 'there';
  const links = j3Links(args.memberUid, args.roles, args.signalCategories, args.locations);
  const cards = args.roles.slice(0, J3_MAX_CARDS);
  const one = count === 1;

  const subject = `${count} new ${one ? 'role' : 'roles'} like the ones you viewed`;
  const preheader = 'Posted since you last visited. Keep your profile up to date so teams find you.';
  const paragraph = `${lookedAt(args.topics)} ${count} new ${
    one ? 'one was' : 'ones were'
  } posted since. Keep your profile up to date so you don’t miss the next one.`;

  const blocks = [
    pill('New roles for you'),
    spacer(8),
    rawText(
      escapeHtml(`Hi ${name},`),
      `${font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })} text-align: center;`
    ),
    spacer(8),
    rawText(escapeHtml(paragraph), `${font({ size: 15, line: 24, color: COLORS.text })} text-align: center;`),
    spacer(24),
    cards
      .map((role) => card(role, links.role(role.uid), isNewRole(role.publishedAt, args.now)))
      .join(`\n${spacer(12)}\n`),
    spacer(24),
    button(links.allRoles, 'See all new roles', { fullOnPhone: true }),
    spacer(12),
    `<p style="margin: 0; text-align: center;">${link(links.profile, escapeHtml('Keep your profile up to date'), {
      weight: 500,
      decoration: 'rule',
    })}</p>`,
  ];
  const html = row(blocks.join('\n'), { padding: '16px 60px 32px 60px', align: 'center', phonePadding: 'wide' });

  const text = [
    'New roles for you',
    '',
    `Hi ${name},`,
    '',
    paragraph,
    '',
    ...cards.flatMap((role) => [
      `${oneLine(role.roleTitle)}${isNewRole(role.publishedAt, args.now) ? ' · New' : ''}`,
      roleLine(role),
      `View role: ${links.role(role.uid)}`,
      '',
    ]),
    `See all new roles: ${links.allRoles}`,
    `Keep your profile up to date: ${links.profile}`,
  ].join('\n');

  return { subject, preheader, html, text };
}

/** The "New roles for you" label: the F1 pale blue pill. */
function pill(text: string): string {
  return `<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin: 0 auto;">
  <tr>
    <td bgcolor="#e8edff" style="background-color: #e8edff; border-radius: 100px; padding: 3px 8px; ${font({
      size: 12,
      line: 16,
      weight: 500,
      color: COLORS.link,
    })}">${escapeHtml(text)}</td>
  </tr>
</table>`;
}

/** The team logo, or its initials on a pale blue square for a team without one or a client that blocks images. */
function teamMark(team: J3Role['team']): string {
  const letters = escapeHtml(initials(team.name));
  const letterStyle = font({ size: 14, line: 20, weight: 500, color: COLORS.meta, tracking: -0.2 });
  const inner = present(team.logoUrl)
    ? `<img src="${escapeHtml(
        team.logoUrl
      )}" width="40" height="40" alt="${letters}" style="display: block; width: 40px; height: 40px; border: 0; border-radius: 8px; object-fit: cover; ${letterStyle} text-align: center;" />`
    : letters;
  return `<td width="40" valign="top" style="width: 40px; padding-right: 12px;">
            <table role="presentation" width="40" cellpadding="0" cellspacing="0" border="0" style="width: 40px;">
              <tr>
                <td width="40" height="40" align="center" valign="middle" bgcolor="#dee8ff" style="width: 40px; height: 40px; border-radius: 8px; background-color: #dee8ff; text-align: center; ${letterStyle}">${inner}</td>
              </tr>
            </table>
          </td>`;
}

/** A grey role card: team mark, title with the "New" badge, "{Team} · {location}", and "View role". */
function card(role: J3Role, roleUrl: string, isNew: boolean): string {
  const badge = isNew
    ? `<td valign="top" align="right" style="padding-left: 10px; padding-top: 2px; white-space: nowrap;"><span style="display: inline-block; background-color: #e8edff; padding: 2px 6px; border-radius: 26px; ${font(
        { size: 12, line: 16, weight: 500, color: COLORS.link, tracking: -0.2 }
      )} white-space: nowrap;">New</span></td>`
    : '';
  const viewRole = `${link(roleUrl, escapeHtml('View role'), {
    weight: 500,
    decoration: 'rule',
  })}<a href="${escapeHtml(roleUrl)}" style="text-decoration: none;">${icon(
    'icon-arrow',
    'margin-left: 2px; vertical-align: middle;'
  )}</a>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
  <tr>
    <td class="email-card" bgcolor="${COLORS.card}" align="left" style="background-color: ${
    COLORS.card
  }; border-radius: 10px; padding: 20px; text-align: left;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        <tr>
          ${teamMark(role.team)}
          <td valign="top">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td valign="top" style="${font({
                  size: 16,
                  line: 24,
                  weight: 500,
                  color: COLORS.text,
                  tracking: -0.3,
                })}">${escapeHtml(oneLine(role.roleTitle))}</td>${badge}
              </tr>
            </table>
            <p style="margin: 2px 0 0 0; font-family: ${INTER}; font-size: 14px; line-height: 22px; font-weight: 400; letter-spacing: -0.2px; color: ${
    COLORS.meta
  };">${escapeHtml(roleLine(role))}</p>
            <p style="margin: 8px 0 0 0;">${viewRole}</p>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>`;
}
