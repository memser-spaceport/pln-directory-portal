import { memberProfileUrl, webUiBase } from '../job-openings/job-openings-url';
import {
  button,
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
  spacer,
} from '../job-match/emails/email-layout';
import { RenderedTimeRequestEmail, TimeRequestEmailCopy } from './time-requests.types';

export interface TimeRequestEmailInput {
  requesterUid: string;
  requesterName: string;
  requesterEmail: string;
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
  return {
    subject: `${requesterName} would like time with you`,
    greeting: `Hi ${firstName(input.targetName)},`,
    intro:
      `${requesterName} asked for a conversation with you. ${requesterFirst} couldn’t book a time because you ` +
      'haven’t set up office hours on your LabOS profile, so we’re passing the request on.',
    requester: {
      name: requesterName,
      initials: initials(requesterName),
      context: [oneLine(input.requesterRole), oneLine(input.requesterTeam)].filter(Boolean).join(' · '),
      profileUrl: memberProfileUrl(input.requesterUid),
    },
    message: input.message,
    reply: { text: `Reply to ${requesterFirst}`, url: `mailto:${input.requesterEmail}` },
    setUpUrl: memberProfileUrl(input.targetUid),
    contactUrl: `${webUiBase()}/?dialog=contactSupport`,
    preferencesUrl: `${webUiBase()}/settings/email`,
  };
}

function initials(name: string): string {
  return name
    .split(' ')
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? '')
    .join('');
}

function emailHtml(copy: TimeRequestEmailCopy): string {
  const body = font({ size: 15, line: 24, color: COLORS.text, tracking: -0.2 });
  const meta = font({ size: 14, line: 22, color: COLORS.meta, tracking: -0.2 });
  const content = [
    rawText(escapeHtml(copy.greeting), font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })),
    rawText(escapeHtml(copy.intro), body, 'margin: 8px 0 0 0;'),
    spacer(24),
    requesterCard(copy, body, meta),
    spacer(24),
    button(copy.reply.url, copy.reply.text, { fullOnPhone: true }),
    spacer(12),
    `<div style="text-align: center;">${link(copy.setUpUrl, 'Set up office hours', {
      weight: 500,
      decoration: 'rule',
    })}</div>`,
    spacer(24),
    rawText(
      `Questions about this email? ${link(copy.contactUrl, 'Contact the LabOS team', { line: 22 })}`,
      meta,
      'margin: 0; text-align: center;'
    ),
  ];
  return emailShell({
    title: copy.subject,
    preheader: copy.intro,
    preferencesUrl: copy.preferencesUrl,
    rawRows: [row(content.join('\n'), { padding: '16px 60px 32px 60px' })],
  });
}

function requesterCard(copy: TimeRequestEmailCopy, body: string, meta: string): string {
  const { requester } = copy;
  const avatar = `<td width="40" valign="middle" style="width: 40px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="40" height="40" align="center" valign="middle" bgcolor="#dee8ff" style="width: 40px; height: 40px; background-color: #dee8ff; border-radius: 20px; ${font(
    { size: 14, line: 20, weight: 500, color: COLORS.meta }
  )}">${escapeHtml(requester.initials)}</td></tr></table></td>`;
  const name = rawText(
    escapeHtml(requester.name),
    font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })
  );
  const context = requester.context ? rawText(escapeHtml(requester.context), meta, 'margin: 2px 0 0 0;') : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${
    COLORS.card
  }" style="background-color: ${COLORS.card}; border-radius: 10px;">
  <tr>
    <td style="padding: 20px;">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0">
        <tr>
          ${avatar}
          <td width="12" style="width: 12px;"></td>
          <td valign="middle">${name}${context}</td>
        </tr>
      </table>
      ${spacer(10)}
      ${multilineText(`“${copy.message}”`, body)}
      ${spacer(10)}
      ${link(requester.profileUrl, 'View profile', { weight: 500, decoration: 'rule' })}
    </td>
  </tr>
</table>`;
}

function emailText(copy: TimeRequestEmailCopy): string {
  const { requester } = copy;
  return [
    copy.greeting,
    '',
    copy.intro,
    '',
    requester.context ? `${requester.name} (${requester.context})` : requester.name,
    ...copy.message.split('\n').map((line) => `> ${line}`),
    `View profile: ${requester.profileUrl}`,
    '',
    `${copy.reply.text}: ${copy.reply.url}`,
    `Set up office hours: ${copy.setUpUrl}`,
    '',
    `Questions about this email? Contact the LabOS team: ${copy.contactUrl}`,
    '',
    FOOTER_REASON,
    `Manage your email preferences: ${copy.preferencesUrl}`,
    '',
  ].join('\n');
}
