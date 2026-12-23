import { webUiBase, memberProfileUrl, withEmailUtm } from '../job-openings/job-openings-url';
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

export interface PoolReachOutEmailInput {
  candidateName: string;
  senderName: string;
  senderRole: string | null;
  senderTeam: string | null;
  senderEmail: string;
  senderUid: string;
  message: string;
}

export interface RenderedPoolEmail {
  subject: string;
  html: string;
  text: string;
}

/**
 * One note from someone who may open the Candidates page (a lead, a founder, a recruiter, an admin) to a Job Aspirant. No role, because the pool is not one posting.
 * The candidate replies to the sender (Reply-To is set by the caller).
 */
export function renderPoolReachOutEmail(input: PoolReachOutEmailInput): RenderedPoolEmail {
  const senderName = oneLine(input.senderName) || 'A LabOS member';
  const senderFirst = firstName(input.senderName);
  const candidateFirst = firstName(input.candidateName);
  const role = oneLine(input.senderRole);
  const team = oneLine(input.senderTeam);
  const message = (input.message ?? '').trim();
  const fromBits = [role, team].filter(Boolean).join(', ');
  const profileUrl = withEmailUtm(memberProfileUrl(input.senderUid), {
    source: 'job_candidates_pool_reach_out',
    content: 'profile',
    jobUid: 'candidate-pool',
  });
  const preferencesUrl = `${webUiBase()}/settings/email`;
  const canReply = oneLine(input.senderEmail) !== '';

  const subject = fromBits ? `${senderName} (${fromBits}) would like to talk` : `${senderName} would like to talk`;
  const greeting = candidateFirst ? `Hi ${candidateFirst},` : 'Hi,';
  const intro = fromBits
    ? `${senderName} — ${fromBits} — wrote to you from the Protocol Labs candidate pool.`
    : `${senderName} wrote to you from the Protocol Labs candidate pool.`;
  const wrote = `${senderFirst || 'They'} wrote:`;
  const replyLine = canReply
    ? `Reply to this email to respond to ${senderFirst || 'them'} directly.`
    : `You can reach ${senderFirst || 'them'} through their profile.`;

  const body = font({ size: 14, line: 22, color: COLORS.text, tracking: -0.2 });
  const caption = font({ size: 12, line: 16, weight: 500, color: COLORS.caption });
  const profileLink = link(profileUrl, escapeHtml(senderName), { size: 14, line: 20 });
  const introHtml = fromBits
    ? `${profileLink} — ${escapeHtml(fromBits)} — wrote to you from the Protocol Labs candidate pool.`
    : `${profileLink} wrote to you from the Protocol Labs candidate pool.`;

  const html = emailShell({
    title: subject,
    preheader: `${senderName} wrote to you.`,
    preferencesUrl,
    rawRows: [
      row(
        [
          rawText(escapeHtml(greeting), font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })),
          rawText(introHtml, body, 'margin: 4px 0 0 0;'),
          ...(message
            ? [
                rawText(escapeHtml(wrote), font({ size: 14, line: 22, color: COLORS.muted }), 'margin: 16px 0 0 0;'),
                `<div style="margin: 4px 0 0 0;">${multilineText(message, body)}</div>`,
              ]
            : []),
        ].join('\n'),
        { padding: '24px 24px 0 24px', width: 418 }
      ),
      row(rawText(escapeHtml(replyLine), caption, 'margin: 0; text-align: center;'), {
        padding: '24px 24px 32px 24px',
        width: 418,
        align: 'center',
      }),
    ],
  });

  const text = [
    greeting,
    '',
    intro,
    `${senderName}: ${profileUrl}`,
    '',
    ...(message ? [wrote, message, ''] : []),
    replyLine,
    '',
    'Cheers,',
    'The LabOS Team',
    '',
    FOOTER_REASON,
    `Manage your email preferences: ${preferencesUrl}`,
    '',
  ].join('\n');

  return { subject, html, text };
}
