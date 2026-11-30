import { memberProfileUrl, webUiBase } from '../job-openings/job-openings-url';
import {
  COLORS,
  emailShell,
  escapeHtml,
  firstName,
  font,
  FOOTER_REASON,
  link,
  multilineText,
  oneLine,
  rawText,
  row,
} from '../job-match/emails/email-layout';
import { RenderedTimeRequestEmail, TimeRequestEmailCopy } from './time-requests.types';

export interface TimeRequestEmailInput {
  requesterUid: string;
  requesterName: string;
  requesterRole: string | null;
  requesterTeam: string | null;
  targetUid: string;
  targetName: string;
  /** Trimmed plain text; the template escapes it. */
  message: string;
}

/** Pure: renders, never sends. Every input string is HTML-escaped. */
export function renderTimeRequestEmail(input: TimeRequestEmailInput): RenderedTimeRequestEmail {
  const copy = emailCopy(input);
  return { subject: copy.subject, html: emailHtml(copy), text: emailText(copy) };
}

function emailCopy(input: TimeRequestEmailInput): TimeRequestEmailCopy {
  const requesterName = oneLine(input.requesterName);
  const requesterFirst = firstName(input.requesterName);
  const targetFirst = firstName(input.targetName);
  const context = [oneLine(input.requesterRole), oneLine(input.requesterTeam)].filter(Boolean).join(', ');
  return {
    subject: `${requesterName} would like time with you`,
    greeting: targetFirst ? `Hi ${targetFirst},` : 'Hi,',
    intro: [
      `${requesterName}${context ? ` (${context})` : ''} asked for a call on your LabOS profile.`,
      "You haven't set up office hours, so we're passing the request on.",
    ],
    message: input.message,
    links: [
      { text: `View ${requesterFirst}'s profile`, url: memberProfileUrl(input.requesterUid) },
      { text: 'Set up office hours', url: memberProfileUrl(input.targetUid) },
    ],
    finePrint: [
      `Replying shares your email address with ${requesterFirst}.`,
      "This isn't a booking, and it isn't an intro from the PL team. You can ignore it.",
    ],
    preferencesUrl: `${webUiBase()}/settings/email`,
  };
}

function emailHtml(copy: TimeRequestEmailCopy): string {
  const body = font({ size: 14, line: 22, color: COLORS.text, tracking: -0.2 });
  const caption = font({ size: 12, line: 16, weight: 500, color: COLORS.caption });
  const links = copy.links.map((item) => link(item.url, escapeHtml(item.text))).join(' &middot; ');
  const content = [
    rawText(escapeHtml(copy.greeting), font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })),
    rawText(escapeHtml(copy.intro.join(' ')), body, 'margin: 4px 0 0 0;'),
    `<div style="margin: 16px 0 0 0; padding: 0 0 0 12px; border-left: 3px solid ${COLORS.divider};">${multilineText(
      copy.message,
      body
    )}</div>`,
    rawText(links, body, 'margin: 16px 0 0 0;'),
  ];
  return emailShell({
    title: copy.subject,
    preheader: copy.intro[0],
    preferencesUrl: copy.preferencesUrl,
    rawRows: [
      row(content.join('\n'), { padding: '24px 24px 0 24px', width: 418 }),
      row(copy.finePrint.map((line) => rawText(escapeHtml(line), caption)).join('\n'), {
        padding: '24px 24px 32px 24px',
        width: 418,
        align: 'center',
      }),
    ],
  });
}

function emailText(copy: TimeRequestEmailCopy): string {
  return [
    copy.greeting,
    '',
    ...copy.intro,
    '',
    ...copy.message.split('\n').map((line) => `> ${line}`),
    '',
    ...copy.links.map((item) => `${item.text}: ${item.url}`),
    '',
    ...copy.finePrint,
    '',
    FOOTER_REASON,
    `Manage your email preferences: ${copy.preferencesUrl}`,
    '',
  ].join('\n');
}
