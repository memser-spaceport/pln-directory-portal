import type { TeamProfileMissingField } from 'libs/contracts/src/schema/team-viewers';
import { ACTIVATION_EMAIL_UTM } from '../activation-emails/activation-emails.constants';
import {
  button,
  buttonStack,
  COLORS,
  escapeHtml,
  firstName,
  font,
  INTER,
  link,
  oneLine,
  rawText,
  row,
  spacer,
} from '../job-match/emails/email-layout';
import { webUiBase } from '../job-openings/job-openings-url';
import { F1_UTM_CAMPAIGN, TEAM_VIEWERS_WINDOW_PHRASE } from './team-viewers.constants';

/**
 * F1 "Who viewed your team" (LAB-3504), from the Figma frames F1 / Desktop (13367:2162) and F1 / Mobile (13367:2206).
 * Only the email's own rows: `ActivationEmailService.send` wraps them in the shell with the shared activation footer.
 * The email names no viewer: it gets counts and labels only. Under the cards (Figma 13367:2144, LAB-3534): the primary
 * button, the outlined "See who viewed" button under it at the same width, then the "Post team updates" link and the
 * note.
 */

export type F1EmailArgs = {
  team: { uid: string; name: string };
  leadName: string | null;
  viewerCount: number;
  investorCount: number;
  roleMixLabel: string;
  missing: TeamProfileMissingField[];
  /** `TEAM_VIEWERS_PAGE_ENABLED`: the "See who viewed" link and its note only while the page exists. */
  viewersPageEnabled: boolean;
};

export type F1EmailContent = { subject: string; preheader: string; html: string; text: string };

const MISSING_LABELS: Record<TeamProfileMissingField, string> = {
  focusAreas: 'Focus areas',
  events: 'Events',
  deals: 'Deals',
};

const F1_UTM = `${ACTIVATION_EMAIL_UTM}&${F1_UTM_CAMPAIGN}`;

/**
 * The F1 links, with the F1 UTM parameters. `events` opens the Events section of the team profile (LAB-3534 R5): the
 * query goes before the `#events` hash. `postNews` opens the team's post form (`?post=news`, LAB-3534 R6).
 */
export function f1Links(teamUid: string) {
  const base = webUiBase();
  const team = `${base}/teams/${encodeURIComponent(teamUid)}`;
  return {
    editProfile: `${team}?edit=profile&${F1_UTM}`,
    postNews: `${team}?post=news&${F1_UTM}`,
    viewers: `${team}/viewers?${F1_UTM}`,
    events: `${team}?${F1_UTM}#events`,
    deals: `${base}/deals?${F1_UTM}`,
  };
}

/** The "Post team updates" link text (LAB-3534 R6): a plain secondary link under the buttons. */
const POST_NEWS_TEXT = 'Post team updates';

const EDIT_PROFILE_TEXT = 'Keep your team profile up to date';

/** Under the buttons while the viewers page exists. */
const VIEWERS_NOTE = 'Who they are is on LabOS, not in this email.';

/** A secondary link under the buttons: centred, medium weight, a rule under it. */
function secondaryLink(href: string, text: string): string {
  return `<p style="margin: 0; text-align: center;">${link(href, escapeHtml(text), {
    weight: 500,
    decoration: 'rule',
  })}</p>`;
}

/** The investor clause of the preheader: '' for none. */
function preheaderInvestors(investorCount: number): string {
  if (investorCount <= 0) return '';
  return investorCount === 1 ? 'One of them is an investor. ' : `${investorCount} of them are investors. `;
}

/** The investor clause of the body paragraph: '' for none. */
function bodyInvestors(investorCount: number): string {
  if (investorCount <= 0) return '';
  return investorCount === 1 ? ', and one of them is an investor' : `, and ${investorCount} of them are investors`;
}

export function f1Email(args: F1EmailArgs): F1EmailContent {
  const team = oneLine(args.team.name);
  const name = firstName(args.leadName) || 'there';
  const links = f1Links(args.team.uid);
  const missing = args.missing.map((field) => MISSING_LABELS[field]).join(' · ');
  const people = `${args.viewerCount} people`;
  const viewersText = `See who viewed ${team}`;
  const inWindow = `in ${TEAM_VIEWERS_WINDOW_PHRASE}`;
  const label = `Your team ${inWindow}`;
  const viewersTitle = `${args.viewerCount} viewers ${inWindow}`;

  const subject = `${people} viewed ${team} ${inWindow}`;
  const preheader = `${preheaderInvestors(args.investorCount)}Make sure what they see is current.`;

  const lead = `${team}’s profile ${inWindow}${bodyInvestors(
    args.investorCount
  )}. Make sure what they see is up to date: company description, `;
  const body = font({ size: 15, line: 24, color: COLORS.text });
  const inlineLink = (href: string, text: string) => link(href, escapeHtml(text), { size: 15, line: 24 });
  const paragraph =
    `<strong style="font-weight: 700;">${escapeHtml(people)}</strong> viewed ${escapeHtml(lead)}` +
    `${inlineLink(links.events, 'events')} you’re going to, and any ${inlineLink(
      links.deals,
      'deal'
    )} for network teams.`;

  const blocks = [
    pill(label),
    spacer(8),
    rawText(
      escapeHtml(`Hi ${name},`),
      `${font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })} text-align: center;`
    ),
    spacer(8),
    rawText(paragraph, `${body} text-align: center;`),
    spacer(24),
    card(viewersTitle, args.roleMixLabel),
    ...(missing ? [spacer(12), card('Missing from your team profile', missing)] : []),
    spacer(24),
    args.viewersPageEnabled
      ? buttonStack(
          [
            { href: links.editProfile, text: EDIT_PROFILE_TEXT, variant: 'primary' },
            { href: links.viewers, text: viewersText, variant: 'outlined' },
          ],
          { gap: 8, fullOnPhone: true }
        )
      : button(links.editProfile, EDIT_PROFILE_TEXT, { fullOnPhone: true }),
    spacer(12),
    secondaryLink(links.postNews, POST_NEWS_TEXT),
    ...(args.viewersPageEnabled
      ? [
          spacer(12),
          rawText(escapeHtml(VIEWERS_NOTE), `${font({ size: 12, line: 18, color: COLORS.muted })} text-align: center;`),
        ]
      : []),
  ];
  const html = row(blocks.join('\n'), { padding: '16px 60px 32px 60px', align: 'center', phonePadding: 'wide' });

  const text = [
    label,
    '',
    `Hi ${name},`,
    '',
    `${people} viewed ${lead}events you’re going to, and any deal for network teams.`,
    `Events: ${links.events}`,
    `Deals: ${links.deals}`,
    '',
    viewersTitle,
    args.roleMixLabel,
    ...(missing ? ['', 'Missing from your team profile', missing] : []),
    '',
    `${EDIT_PROFILE_TEXT}: ${links.editProfile}`,
    ...(args.viewersPageEnabled ? [`${viewersText}: ${links.viewers}`] : []),
    `${POST_NEWS_TEXT}: ${links.postNews}`,
    ...(args.viewersPageEnabled ? [VIEWERS_NOTE] : []),
  ].join('\n');

  return { subject, preheader, html, text };
}

/** The "Your team in the last 2 weeks" label: a pale blue pill. */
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

/** A grey card: a title and one line under it (20px padding; 16px on a phone). */
function card(title: string, line: string): string {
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
      <p style="margin: 2px 0 0 0; font-family: ${INTER}; font-size: 14px; line-height: 22px; font-weight: 400; letter-spacing: -0.2px; color: ${
    COLORS.meta
  };">${escapeHtml(line)}</p>
    </td>
  </tr>
</table>`;
}
