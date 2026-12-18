import { ACTIVATION_EMAIL_UTM } from '../activation-emails/activation-emails.constants';
import {
  button,
  COLORS,
  escapeHtml,
  firstName,
  font,
  oneLine,
  present,
  rawText,
  row,
  spacer,
} from '../job-match/emails/email-layout';
import { initials } from '../job-match/emails/suggested-candidates-email';
import { webUiBase } from '../job-openings/job-openings-url';
import { T2_UTM_CAMPAIGN } from './viewed-team-email.constants';

/**
 * T2 "Viewed a team" (LAB-3625), from the Figma frame "T2 · Viewed a team" (13362:2131), copy from the ticket. Only the
 * email's own rows: `ActivationEmailService.send` wraps them in the shell with the "Cheers, The LabOS Team" sign-off and
 * the shared activation footer.
 */

export type T2EmailArgs = {
  /** The recipient. */
  viewer: { name: string | null };
  team: { uid: string; name: string; logoUrl: string | null; shortDescription: string | null };
};

export type T2EmailContent = { subject: string; preheader: string; html: string; text: string };

const COPY = {
  subject: (team: string) => `Want an intro to ${team}?`,
  preheader: 'We can help you get in touch with them.',
  intro: (team: string) => `You viewed ${possessive(team)} profile last month. We can help you get in touch with them.`,
  button: 'Request an intro',
} as const;

const LOGO_COLOR = '#dee8ff';

/** "Acme’s", "Protocol Labs’". */
function possessive(name: string): string {
  return /s$/i.test(name) ? `${name}’` : `${name}’s`;
}

/** The team page, where "Request an intro" is in the header. The frontend has no link that opens the intro form. */
export function t2TeamUrl(teamUid: string): string {
  return `${webUiBase()}/teams/${encodeURIComponent(teamUid)}?${ACTIVATION_EMAIL_UTM}&${T2_UTM_CAMPAIGN}`;
}

export function t2Email(args: T2EmailArgs): T2EmailContent {
  const hi = `Hi ${firstName(args.viewer.name) || 'there'},`;
  const team = oneLine(args.team.name);
  const description = oneLine(args.team.shortDescription);
  const intro = COPY.intro(team);
  const url = t2TeamUrl(args.team.uid);

  const blocks = [
    rawText(
      escapeHtml(hi),
      `${font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })} text-align: center;`
    ),
    spacer(8),
    // The last two words share a line, so "them." never ends up alone on a phone.
    rawText(
      escapeHtml(intro).replace(/ (\S+)$/, '&nbsp;$1'),
      `${font({ size: 15, line: 24, color: COLORS.text })} text-align: center;`
    ),
    spacer(24),
    teamCard({ name: team, logoUrl: args.team.logoUrl, description }),
    spacer(24),
    button(url, COPY.button, { fullOnPhone: true }),
  ];
  const html = row(blocks.join('\n'), { padding: '16px 60px 32px 60px', align: 'center', phonePadding: 'wide' });

  const text = [hi, '', intro, '', team, ...(description ? [description] : []), '', `${COPY.button}: ${url}`].join(
    '\n'
  );

  return { subject: COPY.subject(team), preheader: COPY.preheader, html, text };
}

/** The grey card: logo or initials, the team name and its short description (20px padding; 16px on a phone). */
function teamCard(args: { name: string; logoUrl: string | null; description: string }): string {
  const letters = escapeHtml(initials(args.name));
  const letterStyle = font({ size: 14, line: 20, weight: 500, color: COLORS.meta });
  // The logo's alt text is the initials, styled, for clients that block images.
  const mark = present(args.logoUrl)
    ? `<img src="${escapeHtml(
        args.logoUrl
      )}" width="40" height="40" alt="${letters}" style="display: block; width: 40px; height: 40px; border: 0; border-radius: 8px; object-fit: cover; ${letterStyle} text-align: center;" />`
    : letters;
  const description = args.description
    ? rawText(escapeHtml(args.description), font({ size: 14, line: 22, color: COLORS.meta, tracking: -0.2 }))
    : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
  <tr>
    <td class="email-card" bgcolor="${COLORS.card}" align="left" style="background-color: ${
    COLORS.card
  }; border-radius: 10px; padding: 20px; text-align: left;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
        <tr>
          <td width="40" valign="middle" style="width: 40px; padding-right: 12px;">
            <table role="presentation" width="40" cellpadding="0" cellspacing="0" border="0" style="width: 40px;">
              <tr>
                <td width="40" height="40" align="center" valign="middle" bgcolor="${LOGO_COLOR}" style="width: 40px; height: 40px; border-radius: 8px; background-color: ${LOGO_COLOR}; text-align: center; ${letterStyle}">${mark}</td>
              </tr>
            </table>
          </td>
          <td valign="middle" align="left" style="text-align: left;">
            ${rawText(
              escapeHtml(args.name),
              font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })
            )}
            ${description}
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>`;
}
