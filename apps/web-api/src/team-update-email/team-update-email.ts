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
import { webUiBase } from '../job-openings/job-openings-url';
import { card } from '../team-viewers/team-viewers-email';
import { TEAM_VIEWERS_WINDOW_PHRASE } from '../team-viewers/team-viewers.constants';
import { TEAM_UPDATE_UTM_CAMPAIGN } from './team-update-email.constants';

/**
 * The "update your team" email (LAB-3606, LAB-3640): F1's header and viewers card, then the card with the rows
 * (Figma 13367:2130 and 13460:2675; the combined email has no frame of its own). Only the email's own rows:
 * `ActivationEmailService.send` wraps them in the shell with the shared activation footer. It names no viewer.
 */

/** What the views block shows. Every email has it: only a team with `TEAM_UPDATE_MIN_SIGNED_IN_VIEWERS` gets one. */
export type TeamUpdateViews = {
  /** Signed-in viewers and visitors who were not signed in. */
  viewerCount: number;
  investorCount: number;
  roleMixLabel: string;
};

/** The rows in every email, whatever the team (LAB-3640). */
const STATIC_ROWS = ['events', 'post-news'] as const;
type StaticRow = typeof STATIC_ROWS[number];

/** The rows that show only when their rule applies to the team. A missing key leaves the row out. */
export type TeamUpdateTodos = { [Row in Exclude<TeamUpdateRow, StaticRow>]?: true };

export type TeamUpdateEmailArgs = {
  team: { uid: string; name: string };
  lead: { uid: string; name: string | null };
  views: TeamUpdateViews;
  todos: TeamUpdateTodos;
  /** `TEAM_VIEWERS_PAGE_ENABLED` (on unless `false`): "See who viewed" only while the page exists. */
  viewersPageEnabled: boolean;
};

export type TeamUpdateEmailContent = { subject: string; preheader: string; html: string; text: string };

/** Every string of the email that Anuj and Polina still review (LAB-3561, LAB-3640) is here. */
const COPY = {
  /** F1's subject, so a lead sees the same line as before. */
  subject: (viewerCount: number, team: string) =>
    `${viewerCount} people viewed ${team} in ${TEAM_VIEWERS_WINDOW_PHRASE}`,
  intro: (team: string) =>
    ` viewed ${possessive(team)} profile in ${TEAM_VIEWERS_WINDOW_PHRASE}. Make sure what they see is up to date.`,
  viewersTitle: (viewerCount: number) => `${viewerCount} viewers in ${TEAM_VIEWERS_WINDOW_PHRASE}`,
  todosTitle: (team: string) => `Reach more of the network: add what’s missing to ${possessive(team)} profile`,
  deal: { title: 'Add a deal for network teams', detail: 'Increase your product’s reach with a deal, like 10% off.' },
  // placeholder, pending Polina (LAB-3640)
  events: { title: 'Add your team’s events', detail: 'Add an event your team hosts, speaks at or joins.' },
  // placeholder, pending Polina (LAB-3640)
  postNews: {
    title: 'Post news',
    detail:
      'Want to share something? Post it on the news feed. It can be part of the next LabOS digest that goes to all subscribers.',
  },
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
 * Where the "Post news" row goes: the team page with `?post=news`, which opens the team's Post news form (F1's
 * `postNews`, LAB-3534 R6), then the email's UTM; the query goes before any hash. The forum (`/forum`) is the
 * alternative, pending Anuj/Polina (LAB-3640).
 */
function postNewsUrl(teamPage: string): string {
  return `${teamPage}?post=news&${UTM}`;
}

/**
 * The links. `events` opens the Events section of the team profile, where a lead has "Add event" (the query goes before
 * the hash). The frontend has no link that opens the deal form.
 */
export function teamUpdateLinks(teamUid: string) {
  const team = `${webUiBase()}/teams/${encodeURIComponent(teamUid)}`;
  return {
    team: `${team}?${UTM}`,
    viewers: `${team}/viewers?${UTM}`,
    events: `${team}?${UTM}#events`,
    deals: `${webUiBase()}/deals?${UTM}`,
    postNews: postNewsUrl(team),
  };
}

function isStaticRow(row: TeamUpdateRow): row is StaticRow {
  return (STATIC_ROWS as readonly TeamUpdateRow[]).includes(row);
}

/** The rows the email shows, in its order: `events` and `post-news` always, the others when their rule applies. */
export function teamUpdateRows(todos: TeamUpdateTodos): TeamUpdateRow[] {
  return TEAM_UPDATE_ROWS.filter((row) => isStaticRow(row) || todos[row] === true);
}

/**
 * The row icons (Figma "F1 · Who viewed your team · checklist with icons"), file names in the frontend's
 * `public/images/email/`, drawn at 20x20 (email clients render no SVG): Phosphor regular icons in the link colour as
 * 60x60 PNGs. Post news has no icon in Figma yet: the digest's megaphone (80x80, already on production) is a stand-in.
 */
export const TEAM_UPDATE_ICONS: Record<TeamUpdateRow, string> = {
  'focus-areas': 'email-icon-target@3x.png',
  deal: 'email-icon-tag@3x.png',
  events: 'email-icon-calendar-blank@3x.png',
  'post-news': 'email-icon-megaphone@2x.png',
};

export function teamUpdateIconUrl(row: TeamUpdateRow): string {
  return `${webUiBase()}/images/email/${TEAM_UPDATE_ICONS[row]}`;
}

type Step = { row: TeamUpdateRow; title: string; detail: string; href: string };

function steps(args: TeamUpdateEmailArgs): Step[] {
  const links = teamUpdateLinks(args.team.uid);
  return teamUpdateRows(args.todos).map((row) => ({ ...rowStep(row, links), row }));
}

function rowStep(key: TeamUpdateRow, links: ReturnType<typeof teamUpdateLinks>): Omit<Step, 'row'> {
  switch (key) {
    case 'focus-areas':
      return { ...COPY.focusAreas, href: links.team };
    case 'deal':
      return { ...COPY.deal, href: links.deals };
    case 'events':
      return { ...COPY.events, href: links.events };
    case 'post-news':
      return { ...COPY.postNews, href: links.postNews };
  }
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
  const links = teamUpdateLinks(args.team.uid);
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
    // Every email has rows: `events` and `post-news` are in all of them (LAB-3640).
    [card(COPY.viewersTitle(views.viewerCount), views.roleMixLabel), todoCard(todosTitle, todos)].join(
      `\n${spacer(12)}\n`
    ),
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
    '',
    `${todosTitle}:`,
    ...todos.flatMap((todo) => [`- ${todo.title}. ${todo.detail}`, `  ${todo.href}`]),
    '',
    `${COPY.editProfile}: ${links.team}`,
    ...(viewersButton ? [`${COPY.viewers(team)}: ${links.viewers}`] : []),
  ].join('\n');

  return { subject, preheader: preheaderOf(views), html, text };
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
            })}">${escapeHtml(todo.detail)}</p>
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
