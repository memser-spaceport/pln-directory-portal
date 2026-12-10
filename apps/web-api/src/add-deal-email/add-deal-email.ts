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
import { secondaryLink } from '../team-viewers/team-viewers-email';
import { F2_UTM_CAMPAIGN } from './add-deal-email.constants';

/**
 * F2 "Add a deal" (LAB-3598), from the Figma frame F2 (13465:3712), desktop and mobile. Only the email's own rows:
 * `ActivationEmailService.send` wraps them in the shell with the shared activation footer.
 */

export type F2EmailArgs = {
  team: { name: string; shortDescription: string | null };
  leadName: string | null;
};

export type F2EmailContent = { subject: string; preheader: string; html: string; text: string };

const PREHEADER = 'List a deal, like 10% off for network teams.';
const BUTTON_TEXT = 'Submit a deal';
const LINK_TEXT = 'See the Deals page';
/** The example deal's title. The Figma phone frame says "10% off Acme for network teams"; the desktop text is used. */
const EXAMPLE_TITLE = '10% off for network teams';
const EXAMPLE_TERMS = 'First 12 months.';
const OFFERS_TITLE = 'Start from a common offer';
const OFFERS = ['10% off', '3 months free', 'Free onboarding call'] as const;

/** Longest team description on the example card; some teams have a whole paragraph. */
const DESCRIPTION_MAX = 100;

const AVATAR_COLOR = '#dee8ff';
const PILL_COLOR = '#e8edff';

/**
 * The Deals page, for both the button and the link: the frontend has no link that opens the submit form. A signed-in
 * member without Deals access gets the landing page there, whose "List Your Product" opens the same form.
 */
export function f2DealsUrl(): string {
  return `${webUiBase()}/deals?${ACTIVATION_EMAIL_UTM}&${F2_UTM_CAMPAIGN}`;
}

export function f2Email(args: F2EmailArgs): F2EmailContent {
  const team = oneLine(args.team.name);
  const name = firstName(args.leadName) || 'there';
  const url = f2DealsUrl();
  const intro =
    `The Deals page is now open to network teams. If ${team} has a product other teams could use, ` +
    'list a deal there, for example 10% off for network teams.';
  const caption = `How ${team}’s deal would look on the Deals page`;
  const line = exampleLine(team, args.team.shortDescription);

  const blocks = [
    rawText(
      escapeHtml(`Hi ${name},`),
      `${font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })} text-align: center;`
    ),
    spacer(8),
    rawText(escapeHtml(intro), `${font({ size: 15, line: 24, color: COLORS.text })} text-align: center;`),
    spacer(24),
    rawText(
      escapeHtml(caption),
      `${font({ size: 14, line: 22, color: COLORS.meta, tracking: -0.2 })} text-align: left;`
    ),
    spacer(12),
    card(exampleDeal(teamInitials(team), line)),
    spacer(12),
    card(`${cardTitle(OFFERS_TITLE)}
      <div style="text-align: left;">${OFFERS.map(pill).join(' ')}</div>`),
    spacer(24),
    button(url, BUTTON_TEXT, { fullOnPhone: true }),
    spacer(12),
    secondaryLink(url, LINK_TEXT),
  ];
  const html = row(blocks.join('\n'), { padding: '16px 60px 32px 60px', align: 'center', phonePadding: 'wide' });

  const text = [
    `Hi ${name},`,
    '',
    intro,
    '',
    `${caption}:`,
    EXAMPLE_TITLE,
    line,
    '',
    `${OFFERS_TITLE}: ${OFFERS.join(', ')}`,
    '',
    `${BUTTON_TEXT}: ${url}`,
    `${LINK_TEXT}: ${url}`,
  ].join('\n');

  return { subject: `Put ${team} in front of the PL network`, preheader: PREHEADER, html, text };
}

/** "Acme · Decentralised storage for apps. First 12 months."; without a description "Acme · First 12 months." */
function exampleLine(team: string, shortDescription: string | null): string {
  const description = clip(oneLine(shortDescription), DESCRIPTION_MAX);
  if (!description) return `${team} · ${EXAMPLE_TERMS}`;
  return `${team} · ${description}${/[.!?…]$/.test(description) ? '' : '.'} ${EXAMPLE_TERMS}`;
}

/** Cuts at the last whole word that fits and adds "…". */
function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  const end = cut.lastIndexOf(' ');
  return `${(end > 0 ? cut.slice(0, end) : cut).replace(/[\s,;:.–-]+$/, '')}…`;
}

/** "Acme" → "AC", "Filecoin Foundation" → "FF". */
function teamInitials(team: string): string {
  const words = team
    .split(' ')
    .map((word) => Array.from(word).filter((char) => /[\p{L}\p{N}]/u.test(char)))
    .filter((letters) => letters.length);
  const letters = words.length > 1 ? [words[0][0], words[1][0]] : (words[0] ?? []).slice(0, 2);
  return letters.join('').toUpperCase();
}

/** A grey card (20px padding; 16px on a phone) around already-built HTML. */
function card(rawContent: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
  <tr>
    <td class="email-card" bgcolor="${COLORS.card}" align="left" style="background-color: ${COLORS.card}; border-radius: 10px; padding: 20px; text-align: left;">
      ${rawContent}
    </td>
  </tr>
</table>`;
}

function cardTitle(title: string): string {
  return `<p style="margin: 0; ${font({
    size: 16,
    line: 24,
    weight: 500,
    color: COLORS.text,
    tracking: -0.3,
  })}">${escapeHtml(title)}</p>`;
}

/**
 * The example deal: initials, title and one line. The Figma "Network deal" pill above the title is left out: a card on
 * the Deals page has no such label.
 */
function exampleDeal(initials: string, line: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
        <tr>
          <td width="40" valign="middle" style="width: 40px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse: separate;"><tr><td width="40" height="40" align="center" valign="middle" bgcolor="${AVATAR_COLOR}" style="width: 40px; height: 40px; background-color: ${AVATAR_COLOR}; border-radius: 8px; text-align: center; ${font(
    { size: 14, line: 20, weight: 500, color: COLORS.meta }
  )}">${escapeHtml(initials)}</td></tr></table>
          </td>
          <td valign="middle" align="left" style="padding-left: 12px; text-align: left;">
            ${cardTitle(EXAMPLE_TITLE)}
            <p style="margin: 2px 0 0 0; ${font({
              size: 14,
              line: 22,
              color: COLORS.meta,
              tracking: -0.2,
            })}">${escapeHtml(line)}</p>
          </td>
        </tr>
      </table>`;
}

/** A blue label. The top margin is also the gap between rows when the labels wrap on a phone. */
function pill(text: string): string {
  return `<span style="display: inline-block; margin: 10px 4px 0 0; padding: 3px 8px; background-color: ${PILL_COLOR}; border-radius: 100px; white-space: nowrap; ${font(
    { size: 12, line: 16, weight: 500, color: COLORS.link }
  )}">${escapeHtml(text)}</span>`;
}
