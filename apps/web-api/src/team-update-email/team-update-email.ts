import { TEAM_UPDATE_ROWS, type TeamUpdateRow } from 'libs/contracts/src/schema/team-update-email';
import { ACTIVATION_EMAIL_UTM } from '../activation-emails/activation-emails.constants';
import {
  button,
  COLORS,
  escapeHtml,
  firstName,
  font,
  oneLine,
  rawText,
  row,
  spacer,
} from '../job-match/emails/email-layout';
import { webUiBase } from '../job-openings/job-openings-url';
import { TEAM_VIEWERS_WINDOW_PHRASE } from '../team-viewers/team-viewers.constants';
import { teamUpdateEventLine, type TeamUpdateEventCard } from './team-update-email.event';
import { TEAM_UPDATE_UTM_CAMPAIGN } from './team-update-email.constants';

/**
 * The "update your team" email (LAB-3606, LAB-3640, redrawn in LAB-3661 from Polina's mockup): left-aligned, the heading
 * with the viewer count, one line, the button to the team page, then one grey card per action: who viewed, focus areas
 * and the deal when their rule applies, events, post news. Only the email's own rows: `ActivationEmailService.send`
 * wraps them in the shell (logo at the left) with the shared activation footer. It names no viewer.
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

/** The cards, in the email's order: the viewers card, then the rows (`TEAM_UPDATE_ROWS`). */
export type TeamUpdateCard = 'viewers' | TeamUpdateRow;

export type TeamUpdateEmailArgs = {
  team: { uid: string; name: string };
  lead: { uid: string; name: string | null };
  views: TeamUpdateViews;
  todos: TeamUpdateTodos;
  /** `TEAM_VIEWERS_PAGE_ENABLED` (on unless `false`): the viewers card links to the page only while it exists. */
  viewersPageEnabled: boolean;
  /** `teamUpdateEventCard`: the reader's event, or their city with its events; null for the static line (LAB-3670). */
  event: TeamUpdateEventCard;
};

export type TeamUpdateEmailContent = { subject: string; preheader: string; html: string; text: string };

/** Every string of the email (LAB-3561, LAB-3640, LAB-3661), in one place. */
const COPY = {
  /** F1's subject, so a lead sees the same line as before. */
  subject: (viewerCount: number, team: string) =>
    `${viewerCount} people viewed ${team} in ${TEAM_VIEWERS_WINDOW_PHRASE}`,
  heading: (viewerCount: number, team: string) => `${viewerCount} people viewed ${possessive(team)} profile`,
  intro: (name: string, team: string) =>
    `Hi ${name}, that’s in ${TEAM_VIEWERS_WINDOW_PHRASE}. Reach more of the network: add what’s missing to ${possessive(
      team
    )} profile.`,
  editProfile: 'Keep your team profile up to date',
  viewers: (team: string) => `See who viewed ${team}`,
  /** The viewers card's title while the viewers page is off: no page to see, so no "See". */
  viewersNoPage: (team: string) => `Who viewed ${team}`,
  focusAreas: { title: 'Add focus areas', detail: 'Show what your team works on.' },
  deal: { title: 'Add a deal for network teams', detail: 'Increase your product’s reach with a deal, like 10% off.' },
  events: {
    title: 'Add events you’re going to',
    noEvent: 'Add an event your team hosts, speaks at or joins.',
    /** Two or more events in the reader's city (LAB-3670). */
    inCity: (count: number, city: string) => `${count} upcoming events in ${city}.`,
  },
  postNews: { title: 'Post team news', detail: 'Share a launch, hire or milestone with the network.' },
} as const;

/** "Acme’s", "Protocol Labs’". */
function possessive(name: string): string {
  return /s$/i.test(name) ? `${name}’` : `${name}’s`;
}

const UTM = `${ACTIVATION_EMAIL_UTM}&${TEAM_UPDATE_UTM_CAMPAIGN}`;

/**
 * Where the "Post team news" card goes: the team page with `?post=news`, which opens the team's Post news form (F1's
 * `postNews`, LAB-3534 R6), then the email's UTM; the query goes before any hash (LAB-3640, approved by Polina).
 */
function postNewsUrl(teamPage: string): string {
  return `${teamPage}?post=news&${UTM}`;
}

/**
 * The links. `event` opens that event's drawer on the All Events page (the frontend's `?event=`, as its share link;
 * the page keeps the UTM parameters it does not track); `city` is the page with its City filter on one city (LAB-3670);
 * `events` is the page itself, for the card with no event. The frontend has no link that opens the deal form.
 */
export function teamUpdateLinks(teamUid: string) {
  const team = `${webUiBase()}/teams/${encodeURIComponent(teamUid)}`;
  return {
    team: `${team}?${UTM}`,
    viewers: `${team}/viewers?${UTM}`,
    events: `${webUiBase()}/events/all?${UTM}`,
    event: (eventUid: string) => `${webUiBase()}/events/all?event=${encodeURIComponent(eventUid)}&${UTM}`,
    city: (city: string) => `${webUiBase()}/events/all?city=${encodeURIComponent(cityFilterValue(city))}&${UTM}`,
    deals: `${webUiBase()}/deals?${UTM}`,
    postNews: postNewsUrl(team),
  };
}

/**
 * One city as the City filter's value, before URL encoding: the frontend's `encodeFilterValues([city])`, which escapes a
 * "|" (its separator between values) as the text "%7C"; `decodeFilterValues(params.get('city'))` reads it back.
 */
function cityFilterValue(city: string): string {
  return city.replace(/\|/g, '%7C');
}

function isStaticRow(row: TeamUpdateRow): row is StaticRow {
  return (STATIC_ROWS as readonly TeamUpdateRow[]).includes(row);
}

/** The rows the email shows, in its order: `events` and `post-news` always, the others when their rule applies. */
export function teamUpdateRows(todos: TeamUpdateTodos): TeamUpdateRow[] {
  return TEAM_UPDATE_ROWS.filter((row) => isStaticRow(row) || todos[row] === true);
}

/**
 * The card icons, file names in the frontend's `public/images/email/` (email clients render no SVG): Phosphor regular
 * icons, a black outline with the link colour at 25% inside, as 120x120 PNGs drawn at 40x40 (LAB-3661). The old row
 * icons stay on the image host for emails already sent.
 */
export const TEAM_UPDATE_ICONS: Record<TeamUpdateCard, string> = {
  viewers: 'email-icon-eye-duo@3x.png',
  'focus-areas': 'email-icon-target-duo@3x.png',
  deal: 'email-icon-seal-percent-duo@3x.png',
  events: 'email-icon-calendar-dots@3x.png',
  'post-news': 'email-icon-megaphone-duo@3x.png',
};

export function teamUpdateIconUrl(card: TeamUpdateCard): string {
  return `${webUiBase()}/images/email/${TEAM_UPDATE_ICONS[card]}`;
}

/** One card: its title (a link, or plain text with no `href`) and its line, as text and as HTML. */
type Card = { card: TeamUpdateCard; title: string; href: string | null; detail: string; detailHtml: string };

const plain = (detail: string) => ({ detail, detailHtml: escapeHtml(detail) });

/**
 * The role mix with each item on one line: "2&nbsp;outside&nbsp;the&nbsp;network", so a phone breaks it only at " · ",
 * never "2 / outside the network". The text version keeps plain spaces.
 */
function unbrokenItems(roleMix: string): string {
  return roleMix
    .split(' · ')
    .map((item) => escapeHtml(item).replace(/ /g, '&nbsp;'))
    .join(' · ');
}

function cards(args: TeamUpdateEmailArgs, team: string): Card[] {
  const links = teamUpdateLinks(args.team.uid);
  const viewers: Card = {
    card: 'viewers',
    // With the viewers page off the card stays, as the breakdown, and its title is no link.
    title: args.viewersPageEnabled ? COPY.viewers(team) : COPY.viewersNoPage(team),
    href: args.viewersPageEnabled ? links.viewers : null,
    detail: args.views.roleMixLabel,
    detailHtml: unbrokenItems(args.views.roleMixLabel),
  };
  return [viewers, ...teamUpdateRows(args.todos).map((key) => rowCard(key, links, args.event))];
}

function rowCard(key: TeamUpdateRow, links: ReturnType<typeof teamUpdateLinks>, event: TeamUpdateEventCard): Card {
  switch (key) {
    case 'focus-areas':
      return { card: key, title: COPY.focusAreas.title, href: links.team, ...plain(COPY.focusAreas.detail) };
    case 'deal':
      return { card: key, title: COPY.deal.title, href: links.deals, ...plain(COPY.deal.detail) };
    case 'events': {
      if (!event) return { card: key, title: COPY.events.title, href: links.events, ...plain(COPY.events.noEvent) };
      if ('count' in event) {
        const detail = COPY.events.inCity(event.count, event.city);
        return { card: key, title: COPY.events.title, href: links.city(event.city), ...plain(detail) };
      }
      const { lead, dates } = teamUpdateEventLine(event);
      return {
        card: key,
        title: COPY.events.title,
        href: links.event(event.uid),
        detail: `${lead}${dates}.`,
        // The dates stay on one line on a phone: no "Dec 21–" with "23." alone below it. The span is a text run inside
        // the card's link, so it has its own colour and no underline (`cardHtml`).
        detailHtml: `${escapeHtml(lead)}<span style="white-space: nowrap; color: ${
          LAYOUT.detail.color
        }; text-decoration: none;">${escapeHtml(dates)}.</span>`,
      };
    }
    case 'post-news':
      return { card: key, title: COPY.postNews.title, href: links.postNews, ...plain(COPY.postNews.detail) };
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
  const team = oneLine(args.team.name);
  const name = firstName(args.lead.name) || 'there';
  const links = teamUpdateLinks(args.team.uid);
  const all = cards(args, team);

  const heading = COPY.heading(views.viewerCount, team);
  const intro = COPY.intro(name, team);

  const blocks = [
    // "profile" never alone on a phone's second line.
    rawText(escapeHtml(heading).replace(/ profile$/, '&nbsp;profile'), `${font(LAYOUT.heading)} text-align: left;`),
    spacer(LAYOUT.headingGap),
    rawText(escapeHtml(intro), `${font(LAYOUT.intro)} text-align: left;`),
    spacer(LAYOUT.buttonGap),
    button(links.team, COPY.editProfile, { fullOnPhone: true, align: 'left', ...LAYOUT.button }),
    spacer(LAYOUT.cardsGap),
    all.map(cardHtml).join(`\n${spacer(LAYOUT.cardGap)}\n`),
  ];
  const html = row(blocks.join('\n'), { padding: LAYOUT.bodyPadding, align: 'left', phonePadding: 'wide' });

  const text = [
    heading,
    '',
    intro,
    '',
    `${COPY.editProfile}: ${links.team}`,
    '',
    ...all.flatMap((card) => [
      `- ${card.title}`,
      ...(card.detail ? [`  ${card.detail}`] : []),
      ...(card.href ? [`  ${card.href}`] : []),
    ]),
  ].join('\n');

  return { subject: COPY.subject(views.viewerCount, team), preheader: preheaderOf(views), html, text };
}

/** The sizes of Polina's mockup (LAB-3661, measured at the 640px column), in px. */
const LAYOUT = {
  bodyPadding: '16px 60px 32px 60px',
  heading: { size: 28, line: 36, weight: 600, color: COLORS.text, tracking: -0.8 },
  headingGap: 12,
  intro: { size: 16, line: 24, color: COLORS.text },
  /** The mockup's button, about 256x40: 1px less padding each side and tighter text than the shared one. */
  button: { padding: '9px 19px', tracking: -0.2 },
  buttonGap: 24,
  cardsGap: 24,
  cardGap: 12,
  cardRadius: 10,
  /** 16px on a phone (`email-card`). */
  cardPadding: '20px 24px',
  iconSize: 40,
  iconGap: 16,
  title: { size: 16, line: 24, weight: 600, color: COLORS.link },
  detailGap: 4,
  detail: { size: 14, line: 22, color: COLORS.meta },
} as const;

/**
 * Outlook for Windows (the Word engine) reads `<!--[if mso]>`; every other client takes those parts as comments and
 * reads the `<!--[if !mso]><!-- -->` ones. An `<a>` may open in one conditional part and close in another.
 */
const ifMso = (html: string) => `<!--[if mso]>${html}<![endif]-->`;
const ifNotMso = (html: string) => `<!--[if !mso]><!-- -->${html}<!--<![endif]-->`;

/**
 * One grey card: the icon in the middle of the text's height, then the title and its line. A card with a link is one
 * link (LAB-3661): one block `<a>` around the whole card, padding included, for every client but classic Outlook for
 * Windows, whose Word engine does not keep a link around a table; there the icon, the title and the line are each a
 * link to the same URL instead. Every text run has its own colour and no underline, so no client draws it blue or
 * underlined. A card with no link (the viewers card with the page off) has no `<a>` at all.
 */
function cardHtml(card: Card): string {
  const { href } = card;
  const titleFont = href ? LAYOUT.title : { ...LAYOUT.title, color: COLORS.text };
  const textRun = (color: string, rawInner: string) =>
    `<span style="color: ${color}; text-decoration: none;">${rawInner}</span>`;
  /** In Outlook for Windows only: `rawInner` as a link to the card's URL, in the given font. */
  const msoLink = (rawInner: string, style: string) =>
    href
      ? `${ifMso(`<a href="${escapeHtml(href)}" style="${style} text-decoration: none;">`)}${rawInner}${ifMso('</a>')}`
      : rawInner;
  const title = msoLink(textRun(titleFont.color, escapeHtml(card.title)), font(titleFont));
  const detail = card.detailHtml
    ? `\n            <p style="margin: ${LAYOUT.detailGap}px 0 0 0; ${font(LAYOUT.detail)}">${msoLink(
        textRun(LAYOUT.detail.color, card.detailHtml),
        font(LAYOUT.detail)
      )}</p>`
    : '';
  const icon = LAYOUT.iconSize;
  const img = `<img src="${teamUpdateIconUrl(
    card.card
  )}" width="${icon}" height="${icon}" alt="" style="display: block; width: ${icon}px; height: ${icon}px; border: 0; outline: none; text-decoration: none;" />`;
  const table = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
  <tr>
    <td class="email-card" bgcolor="${COLORS.card}" align="left" style="background-color: ${
    COLORS.card
  }; border-radius: ${LAYOUT.cardRadius}px; padding: ${LAYOUT.cardPadding}; text-align: left;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
        <tr>
          <td width="${icon}" valign="middle" style="width: ${icon}px;">
            ${msoLink(img, 'display: block;')}
          </td>
          <td valign="middle" align="left" style="padding-left: ${LAYOUT.iconGap}px; text-align: left;">
            <p style="margin: 0; ${font(titleFont)}">${title}</p>${detail}
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>`;
  if (!href) return table;
  return `${ifNotMso(
    `<a href="${escapeHtml(href)}" style="display: block; color: ${LAYOUT.detail.color}; text-decoration: none;">`
  )}
${table}
${ifNotMso('</a>')}`;
}
