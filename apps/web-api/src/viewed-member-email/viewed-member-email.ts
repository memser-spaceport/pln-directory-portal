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
import { memberProfileUrl } from '../job-openings/job-openings-url';
import { T2_UTM_CAMPAIGN } from './viewed-member-email.constants';

/**
 * T2 "Viewed a member" (LAB-3600), from the Figma frames T2 / Desktop and T2 / Mobile (13362:2139). Only the email's
 * own rows: `ActivationEmailService.send` wraps them in the shell with the shared activation footer.
 *
 * Figma draws only the Office Hours version. Without Office Hours the email drops the sentences and the card text about
 * them, and the button opens the profile.
 */

export type T2EmailArgs = {
  /** The recipient. */
  viewer: { name: string | null };
  viewed: {
    uid: string;
    name: string;
    imageUrl: string | null;
    /** Their role on `teamName`. */
    role: string | null;
    /** "Berlin, Germany"; null when unknown. */
    location: string | null;
  };
  /** The team whose page the viewer opened the same day. */
  teamName: string;
  /** The viewed member has Office Hours and the viewer can book them. */
  canBook: boolean;
};

export type T2EmailContent = { subject: string; preheader: string; html: string; text: string };

const BOOK_TEXT = 'Book office hours';
const AVATAR_COLOR = '#dee8ff';

/** The viewed member's profile, for both buttons: its Office Hours section has "Schedule Meeting". */
export function t2ProfileUrl(memberUid: string): string {
  return `${memberProfileUrl(memberUid)}?${ACTIVATION_EMAIL_UTM}&${T2_UTM_CAMPAIGN}`;
}

export function t2Email(args: T2EmailArgs): T2EmailContent {
  const hi = `Hi ${firstName(args.viewer.name) || 'there'},`;
  const name = oneLine(args.viewed.name);
  const first = firstName(name);
  const team = oneLine(args.teamName);
  const url = t2ProfileUrl(args.viewed.uid);

  const opened = `Last month you opened ${name}’s profile from the ${team} team page.`;
  const intro = args.canBook ? `${opened} ${first} holds office hours, so you can book time directly.` : opened;
  const preheader = args.canBook
    ? `${first} holds office hours. Book a slot from the profile.`
    : `You opened ${first}’s profile last month.`;
  const buttonText = args.canBook ? BOOK_TEXT : `View ${first}’s profile`;

  const roleLine = [oneLine(args.viewed.role), team].filter(Boolean).join(' · ');
  const detailLine = [args.canBook ? 'Holds office hours' : '', oneLine(args.viewed.location)]
    .filter(Boolean)
    .join(' · ');

  const blocks = [
    rawText(
      escapeHtml(hi),
      `${font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })} text-align: center;`
    ),
    spacer(8),
    rawText(escapeHtml(intro), `${font({ size: 15, line: 24, color: COLORS.text })} text-align: center;`),
    spacer(24),
    memberCard({ name, imageUrl: args.viewed.imageUrl, roleLine, detailLine }),
    spacer(24),
    button(url, buttonText, { fullOnPhone: true }),
  ];
  const html = row(blocks.join('\n'), { padding: '16px 60px 32px 60px', align: 'center', phonePadding: 'wide' });

  const text = [
    hi,
    '',
    intro,
    '',
    name,
    roleLine,
    ...(detailLine ? [detailLine] : []),
    '',
    `${buttonText}: ${url}`,
  ].join('\n');

  return { subject: `Still want to connect with ${name}?`, preheader, html, text };
}

/** The grey card: photo or initials, name and role, then the detail line 10px below (20px padding; 16px on a phone). */
function memberCard(args: { name: string; imageUrl: string | null; roleLine: string; detailLine: string }): string {
  const meta = font({ size: 14, line: 22, color: COLORS.meta, tracking: -0.2 });
  const letters = escapeHtml(initials(args.name));
  const letterStyle = font({ size: 14, line: 20, weight: 500, color: COLORS.meta });
  // The photo's alt text is the initials, styled, for clients that block images.
  const mark = present(args.imageUrl)
    ? `<img src="${escapeHtml(
        args.imageUrl
      )}" width="40" height="40" alt="${letters}" style="display: block; width: 40px; height: 40px; border: 0; border-radius: 20px; object-fit: cover; ${letterStyle} text-align: center;" />`
    : letters;
  const detail = args.detailLine ? rawText(escapeHtml(args.detailLine), meta, 'margin: 10px 0 0 0;') : '';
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
                <td width="40" height="40" align="center" valign="middle" bgcolor="${AVATAR_COLOR}" style="width: 40px; height: 40px; border-radius: 20px; background-color: ${AVATAR_COLOR}; text-align: center; ${letterStyle}">${mark}</td>
              </tr>
            </table>
          </td>
          <td valign="middle" align="left" style="text-align: left;">
            ${rawText(
              escapeHtml(args.name),
              font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })
            )}
            ${rawText(escapeHtml(args.roleLine), meta)}
          </td>
        </tr>
      </table>
      ${detail}
    </td>
  </tr>
</table>`;
}
