import { ACTIVATION_EMAIL_UTM } from '../activation-emails/activation-emails.constants';
import { button, COLORS, escapeHtml, firstName, font, rawText, row, spacer } from '../job-match/emails/email-layout';
import { memberProfileUrl } from '../job-openings/job-openings-url';
import { F4_UTM_CAMPAIGN } from './office-hours-email.constants';

/**
 * F4 "Set up Office Hours" (LAB-3596), from the Figma frames F4 / Desktop (13460:2699) and F4 / Mobile (13460:2728).
 * Only the email's own rows: `ActivationEmailService.send` wraps them in the shell with the shared activation footer.
 * The email names no viewer: it gets a count only.
 */

export type F4EmailArgs = {
  member: { uid: string; name: string | null };
  /** Different signed-in members who viewed the profile in the window. */
  viewerCount: number;
};

export type F4EmailContent = { subject: string; preheader: string; html: string; text: string };

const SUBJECT = 'Let members book 30 minutes with you';
const BUTTON_TEXT = 'Set up Office Hours';

/** The Figma card without its "Pick a slot length" row: LabOS has no slot-length setting (dropped pending Polina). */
const STEPS: readonly { title: string; note?: string }[] = [
  { title: 'Add your calendar link', note: 'Calendly, Cal.com or Google Calendar' },
  { title: 'Members book from your profile' },
];

/** The empty circle before a step: a 2px line, 20px across. */
const CIRCLE_COLOR = '#c5ccd6';

/**
 * The member's own profile, where the Office Hours section has "Add Office Hours" (the same target as "Set up office
 * hours" in the time-request email). The frontend has no link that opens the form itself.
 */
export function f4SetUpUrl(memberUid: string): string {
  return `${memberProfileUrl(memberUid)}?${ACTIVATION_EMAIL_UTM}&${F4_UTM_CAMPAIGN}`;
}

export function f4Email(args: F4EmailArgs): F4EmailContent {
  const name = firstName(args.member.name) || 'there';
  const setUpUrl = f4SetUpUrl(args.member.uid);
  // Two or more for a real send (`F4_MIN_VIEWERS`); a rendered preview can show 1.
  const viewed = `${args.viewerCount} ${args.viewerCount === 1 ? 'member' : 'members'} viewed your profile this month.`;
  const intro = `${viewed} Set up Office Hours so they can book a slot with you.`;

  const blocks = [
    rawText(
      escapeHtml(`Hi ${name},`),
      `${font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })} text-align: center;`
    ),
    spacer(8),
    rawText(escapeHtml(intro), `${font({ size: 15, line: 24, color: COLORS.text })} text-align: center;`),
    spacer(24),
    checklist(),
    spacer(24),
    button(setUpUrl, BUTTON_TEXT, { fullOnPhone: true }),
  ];
  const html = row(blocks.join('\n'), { padding: '16px 60px 32px 60px', align: 'center', phonePadding: 'wide' });

  const text = [
    `Hi ${name},`,
    '',
    intro,
    '',
    ...STEPS.map((step) => `- ${step.title}${step.note ? ` (${step.note})` : ''}`),
    '',
    `${BUTTON_TEXT}: ${setUpUrl}`,
  ].join('\n');

  return { subject: SUBJECT, preheader: viewed, html, text };
}

/** The grey card with the steps, 14px apart (20px padding; 16px on a phone). */
function checklist(): string {
  const rows = STEPS.map((step, index) => {
    const top = index ? 'padding-top: 14px;' : 'padding-top: 0;';
    const note = step.note
      ? `
            <p style="margin: 2px 0 0 0; ${font({
              size: 14,
              line: 22,
              color: COLORS.meta,
              tracking: -0.2,
            })}">${escapeHtml(step.note)}</p>`
      : '';
    return `        <tr>
          <td width="20" valign="top" style="width: 20px; ${top}">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse: separate;"><tr><td width="16" height="16" style="width: 16px; height: 16px; border: 2px solid ${CIRCLE_COLOR}; border-radius: 10px; font-size: 0; line-height: 0;">&nbsp;</td></tr></table>
          </td>
          <td valign="top" align="left" style="${top} padding-left: 12px; text-align: left;">
            <p style="margin: 0; ${font({ size: 15, line: 20, weight: 500, color: COLORS.text })}">${escapeHtml(
      step.title
    )}</p>${note}
          </td>
        </tr>`;
  });
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
  <tr>
    <td class="email-card" bgcolor="${COLORS.card}" align="left" style="background-color: ${
    COLORS.card
  }; border-radius: 10px; padding: 20px; text-align: left;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
${rows.join('\n')}
      </table>
    </td>
  </tr>
</table>`;
}
