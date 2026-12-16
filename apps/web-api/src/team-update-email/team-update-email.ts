import { TEAM_UPDATE_ROWS, type TeamUpdateRow } from 'libs/contracts/src/schema/team-update-email';
import { ACTIVATION_EMAIL_UTM } from '../activation-emails/activation-emails.constants';
import {
  button,
  buttonStack,
  COLORS,
  escapeHtml,
  firstName,
  font,
  link,
  oneLine,
  rawText,
  row,
  spacer,
} from '../job-match/emails/email-layout';
import { memberProfileUrl, webUiBase } from '../job-openings/job-openings-url';
import { card } from '../team-viewers/team-viewers-email';
import { TEAM_VIEWERS_WINDOW_PHRASE } from '../team-viewers/team-viewers.constants';
import { TEAM_UPDATE_UTM_CAMPAIGN } from './team-update-email.constants';

/**
 * The "update your team" email (LAB-3606): F1's header and viewers card, then the to-do rows drawn as F4's step
 * card (Figma 13367:2130 and 13460:2675; the combined email has no frame of its own). Only the email's own rows:
 * `ActivationEmailService.send` wraps them in the shell with the shared activation footer. It names no viewer.
 */

/** What the views block shows. Every email has it: only a team with `TEAM_UPDATE_MIN_SIGNED_IN_VIEWERS` gets one. */
export type TeamUpdateViews = {
  /** Signed-in viewers and visitors who were not signed in. */
  viewerCount: number;
  investorCount: number;
  roleMixLabel: string;
};

/** The things this lead can do, each with what its row says. A missing key leaves the row out. */
export type TeamUpdateTodos = {
  deal?: true;
  /** The team's first matching event. `dates` as "Dec 9–11". */
  events?: { name: string; place: string | null; dates: string };
  /** Different signed-in members who viewed the lead's own profile. */
  'office-hours'?: { viewerCount: number };
  'focus-areas'?: true;
};

export type TeamUpdateEmailArgs = {
  team: { uid: string; name: string };
  lead: { uid: string; name: string | null };
  views: TeamUpdateViews;
  todos: TeamUpdateTodos;
  /** `TEAM_VIEWERS_PAGE_ENABLED` (on unless `false`): "See who viewed" only while the page exists. */
  viewersPageEnabled: boolean;
};

export type TeamUpdateEmailContent = { subject: string; preheader: string; html: string; text: string };

/** Every string of the email that Anuj and Polina still review (LAB-3561, open questions) is here. */
const COPY = {
  /** F1's subject, so a lead sees the same line as before. */
  subject: (viewerCount: number, team: string) =>
    `${viewerCount} people viewed ${team} in ${TEAM_VIEWERS_WINDOW_PHRASE}`,
  intro: (team: string) =>
    ` viewed ${possessive(team)} profile in ${TEAM_VIEWERS_WINDOW_PHRASE}. Make sure what they see is up to date.`,
  viewersTitle: (viewerCount: number) => `${viewerCount} viewers in ${TEAM_VIEWERS_WINDOW_PHRASE}`,
  todosTitle: (team: string) => `Reach more of the network: add what’s missing to ${possessive(team)} profile`,
  deal: { title: 'Add a deal for network teams', detail: 'Increase your product’s reach with a deal, like 10% off.' },
  eventsTitle: 'Add events you’re going to',
  officeHoursTitle: 'Set up Office Hours',
  officeHoursDetail: (viewerCount: number) =>
    `${viewerCount} ${viewerCount === 1 ? 'member' : 'members'} viewed your profile this month.`,
  focusAreas: { title: 'Add focus areas', detail: 'Show what your team works on.' },
  editProfile: 'Keep your team profile up to date',
  viewers: (team: string) => `See who viewed ${team}`,
} as const;

/** "Acme’s", "Protocol Labs’". */
function possessive(name: string): string {
  return /s$/i.test(name) ? `${name}’` : `${name}’s`;
}

const UTM = `${ACTIVATION_EMAIL_UTM}&${TEAM_UPDATE_UTM_CAMPAIGN}`;

/**
 * The links. `events` opens the Events section of the team profile, where a lead has "Add event" (the query goes before
 * the hash). `officeHours` is the lead's own profile: the frontend has no link that opens the Office Hours form, and none
 * that opens the deal form.
 */
export function teamUpdateLinks(teamUid: string, memberUid: string) {
  const team = `${webUiBase()}/teams/${encodeURIComponent(teamUid)}`;
  return {
    team: `${team}?${UTM}`,
    viewers: `${team}/viewers?${UTM}`,
    events: `${team}?${UTM}#events`,
    deals: `${webUiBase()}/deals?${UTM}`,
    officeHours: `${memberProfileUrl(memberUid)}?${UTM}`,
  };
}

/** The rows the email shows, in its order. */
export function teamUpdateRows(todos: TeamUpdateTodos): TeamUpdateRow[] {
  return TEAM_UPDATE_ROWS.filter((key) => todos[key] !== undefined);
}

/**
 * The row icons (Figma "F1 · Who viewed your team · checklist with icons"): Phosphor regular icons in the link colour,
 * as 60x60 PNGs drawn at 20x20 (email clients render no SVG), in the frontend's `public/images/email/`. Office Hours has
 * no icon in Figma yet; `Clock` is a stand-in.
 */
export const TEAM_UPDATE_ICONS: Record<TeamUpdateRow, string> = {
  'focus-areas': 'target',
  'office-hours': 'clock',
  deal: 'tag',
  events: 'calendar-blank',
};

export function teamUpdateIconUrl(row: TeamUpdateRow): string {
  return `${webUiBase()}/images/email/email-icon-${TEAM_UPDATE_ICONS[row]}@3x.png`;
}

/** `unbroken`: the part of `detail` that stays on one line on a phone. */
type Step = { row: TeamUpdateRow; title: string; detail: string; unbroken?: string; href: string };

function steps(args: TeamUpdateEmailArgs): Step[] {
  const links = teamUpdateLinks(args.team.uid, args.lead.uid);
  return teamUpdateRows(args.todos).flatMap((row) => rowStep(row, args, links).map((step) => ({ ...step, row })));
}

function rowStep(
  key: TeamUpdateRow,
  args: TeamUpdateEmailArgs,
  links: ReturnType<typeof teamUpdateLinks>
): Omit<Step, 'row'>[] {
  const { events, 'office-hours': officeHours } = args.todos;
  switch (key) {
    case 'deal':
      return [{ ...COPY.deal, href: links.deals }];
    case 'events':
      return events
        ? [{ title: COPY.eventsTitle, detail: eventLine(events), unbroken: `${events.dates}.`, href: links.events }]
        : [];
    case 'office-hours':
      return officeHours
        ? [
            {
              title: COPY.officeHoursTitle,
              detail: COPY.officeHoursDetail(officeHours.viewerCount),
              href: links.officeHours,
            },
          ]
        : [];
    case 'focus-areas':
      return [{ ...COPY.focusAreas, href: links.team }];
  }
}

/** "FIL Dev Summit is in Lisbon on Dec 9–11." (F3's line); without a place "FIL Dev Summit is on Dec 9–11." */
function eventLine(event: { name: string; place: string | null; dates: string }): string {
  return `${oneLine(event.name)} is ${event.place ? `in ${oneLine(event.place)} ` : ''}on ${event.dates}.`;
}

/** F1's preheader. */
function preheaderOf({ investorCount }: TeamUpdateViews): string {
  const investors =
    investorCount <= 0
      ? ''
      : investorCount === 1
      ? 'One of them is an investor. '
      : `${investorCount} of them are investors. `;
  return `${investors}Make sure what they see is current.`;
}

export function teamUpdateEmail(args: TeamUpdateEmailArgs): TeamUpdateEmailContent {
  const { views } = args;
  const todos = steps(args);
  const team = oneLine(args.team.name);
  const name = firstName(args.lead.name) || 'there';
  const links = teamUpdateLinks(args.team.uid, args.lead.uid);
  const viewersButton = args.viewersPageEnabled;

  const subject = COPY.subject(views.viewerCount, team);
  const people = `${views.viewerCount} people`;
  const todosTitle = COPY.todosTitle(team);
  const intro = COPY.intro(team);

  const blocks = [
    rawText(
      escapeHtml(`Hi ${name},`),
      `${font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })} text-align: center;`
    ),
    spacer(8),
    rawText(
      `<strong style="font-weight: 700;">${people}</strong>${escapeHtml(intro)}`,
      `${font({ size: 15, line: 24, color: COLORS.text })} text-align: center;`
    ),
    spacer(24),
    [
      card(COPY.viewersTitle(views.viewerCount), views.roleMixLabel),
      ...(todos.length ? [todoCard(todosTitle, todos)] : []),
    ].join(`\n${spacer(12)}\n`),
    spacer(24),
    viewersButton
      ? buttonStack(
          [
            { href: links.team, text: COPY.editProfile, variant: 'primary' },
            { href: links.viewers, text: COPY.viewers(team), variant: 'outlined' },
          ],
          { gap: 8, fullOnPhone: true }
        )
      : button(links.team, COPY.editProfile, { fullOnPhone: true }),
  ];
  const html = row(blocks.join('\n'), { padding: '16px 60px 32px 60px', align: 'center', phonePadding: 'wide' });

  const text = [
    `Hi ${name},`,
    '',
    `${people}${intro}`,
    '',
    COPY.viewersTitle(views.viewerCount),
    views.roleMixLabel,
    ...(todos.length
      ? ['', `${todosTitle}:`, ...todos.flatMap((todo) => [`- ${todo.title}. ${todo.detail}`, `  ${todo.href}`])]
      : []),
    '',
    `${COPY.editProfile}: ${links.team}`,
    ...(viewersButton ? [`${COPY.viewers(team)}: ${links.viewers}`] : []),
  ].join('\n');

  return { subject, preheader: preheaderOf(views), html, text };
}

function rawDetail({ detail, unbroken }: Step): string {
  if (!unbroken || !detail.endsWith(unbroken)) return escapeHtml(detail);
  const start = detail.slice(0, -unbroken.length);
  return `${escapeHtml(start)}<span style="white-space: nowrap;">${escapeHtml(unbroken)}</span>`;
}

/**
 * The grey card with the rows, 14px apart (20px padding; 16px on a phone). Each row: its 20px icon, 2px down so it sits
 * in the middle of the title's 24px line, 12px gap, then the title, which is the row's link, and the detail.
 */
function todoCard(title: string, todos: Step[]): string {
  const rows = todos.map(
    (todo) => `        <tr>
          <td width="20" valign="top" style="width: 20px; padding-top: 16px;">
            <img src="${teamUpdateIconUrl(
              todo.row
            )}" width="20" height="20" alt="" style="display: block; width: 20px; height: 20px; border: 0; outline: none; text-decoration: none;" />
          </td>
          <td valign="top" align="left" style="padding-top: 14px; padding-left: 12px; text-align: left;">
            <p style="margin: 0; ${font({ size: 15, line: 24, weight: 600, color: COLORS.link })}">${link(
      todo.href,
      escapeHtml(todo.title),
      { size: 15, line: 24, weight: 600, decoration: 'rule' }
    )}</p>
            <p style="margin: 2px 0 0 0; ${font({
              size: 14,
              line: 22,
              color: COLORS.meta,
              tracking: -0.2,
            })}">${rawDetail(todo)}</p>
          </td>
        </tr>`
  );
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
  <tr>
    <td class="email-card" bgcolor="${COLORS.card}" align="left" style="background-color: ${
    COLORS.card
  }; border-radius: 10px; padding: 20px; text-align: left;">
      <p style="margin: 0; ${font({
        size: 16,
        line: 24,
        weight: 500,
        color: COLORS.text,
        tracking: -0.3,
      })}">${escapeHtml(title)}</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
${rows.join('\n')}
      </table>
    </td>
  </tr>
</table>`;
}
