import {
  button,
  COLORS,
  escapeHtml,
  firstName,
  font,
  rawText,
  row,
  spacer,
  swapOnPhone,
} from '../job-match/emails/email-layout';
import { webUiBase } from '../job-openings/job-openings-url';

/**
 * The Candidates launch email (LAB-3728, Figma "C1 · Candidates page is live"): the picture of the page, the greeting, one
 * paragraph and the button, all centred. Only the email's own rows: `ActivationEmailService.send` wraps them in the shell
 * (`phoneSwap: true` for the phone picture) with the activation footer.
 */

/** The frontend reads exactly these values (its `job-board` spec, "Candidate pool"), so not `ACTIVATION_EMAIL_UTM`. */
const CANDIDATES_LAUNCH_UTM = 'utm_source=job_candidates_announcement_email&utm_medium=email';

export function candidatesLaunchUrl(): string {
  return `${webUiBase()}/jobs/candidates?${CANDIDATES_LAUNCH_UTM}`;
}

const COPY = {
  subject: 'Find candidates for your roles',
  preheader: 'People outside the network are looking for work. Filter by your open roles, read CVs, reach out.',
  body:
    'The Job Board has a new Candidates page. It lists people from outside the network who are looking for work and open ' +
    'to hearing from portfolio teams. You can filter by your open roles, read their CVs and reach out with one message.',
  button: 'Browse candidates',
  pictureAlt: 'The Candidates page: a list of people with their role, location and CV',
};

/** The two drawings of the picture (frontend `public/images/email/`, 3x PNGs with the rounded corners in the file). */
const PICTURES = {
  desktop: { file: 'email-candidates-preview@3x.png', width: 520, height: 196 },
  phone: { file: 'email-candidates-preview-mobile@3x.png', width: 327, height: 196 },
} as const;

/** The picture as one link to the page. Without its image it shows the alt text. */
function picture(name: keyof typeof PICTURES, width: string): string {
  const { file, width: columns, height } = PICTURES[name];
  return `<a href="${escapeHtml(
    candidatesLaunchUrl()
  )}" style="display: block; text-decoration: none;"><img src="${webUiBase()}/images/email/${file}" width="${columns}" height="${height}" alt="${escapeHtml(
    COPY.pictureAlt
  )}" style="display: block; width: ${width}; max-width: 100%; height: auto; border: 0; outline: none; text-decoration: none; ${font(
    { size: 14, line: 20, color: COLORS.muted }
  )}" /></a>`;
}

export type CandidatesLaunchEmailContent = { subject: string; preheader: string; html: string; text: string };

export function candidatesLaunchEmail(member: { name: string | null }): CandidatesLaunchEmailContent {
  const name = firstName(member.name);
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const url = candidatesLaunchUrl();
  const html = row(
    [
      swapOnPhone(picture('desktop', '520px'), picture('phone', '100%')),
      spacer(24),
      rawText(escapeHtml(greeting), font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })),
      spacer(8),
      rawText(escapeHtml(COPY.body), font({ size: 15, line: 24, color: COLORS.text })),
      spacer(24),
      // 165x40 with the 1px border, as drawn.
      button(url, COPY.button, { fullOnPhone: true, padding: '9px 19px', tracking: -0.2 }),
    ].join('\n'),
    { padding: '16px 60px 32px 60px', align: 'center', phonePadding: 'wide' }
  );
  return {
    subject: COPY.subject,
    preheader: COPY.preheader,
    html,
    text: [greeting, '', COPY.body, '', `${COPY.button}: ${url}`].join('\n'),
  };
}
