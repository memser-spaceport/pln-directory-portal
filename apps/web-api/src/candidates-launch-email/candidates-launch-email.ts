import type { CandidatesLaunchEmailVariant } from 'libs/contracts/src/schema/candidates-launch-email';
import {
  button,
  COLORS,
  escapeHtml,
  firstName,
  font,
  link,
  rawText,
  row,
  spacer,
  swapOnPhone,
} from '../job-match/emails/email-layout';
import { webUiBase } from '../job-openings/job-openings-url';

/**
 * The Candidates launch email (LAB-3728, LAB-3725, Figma page "Agent launch email"): the picture of the page, the greeting,
 * one paragraph, the button and a small line that says why the reader gets it, all centred. Only the email's own rows:
 * `ActivationEmailService.send` wraps them in the shell (`phoneSwap` for the phone picture) with the activation footer
 * (`hideFooterReason`: the small line replaces the network one).
 */

/** The frontend reads exactly these values (its `job-board` spec, "Candidate pool"), so not `ACTIVATION_EMAIL_UTM`. */
const CANDIDATES_LAUNCH_UTM = 'utm_source=job_candidates_announcement_email&utm_medium=email';

/** Longer links are cut or refused by some mail apps and proxies. The longest one on production was 1,562 (LAB-3725). */
const MAX_URL_LENGTH = 2000;

/** One of the teams that put the member in the audience, with the titles of its open roles. */
export type CandidatesLaunchTeam = { openRoles: string[] };

/**
 * The Candidates page, filtered by the open roles of all these teams (LAB-3725). `role` is the page's own filter param: role
 * titles joined with "|", and a "|" inside a title as the text "%7C" (the frontend's `encodeFilterValues`). It shows people
 * who fit any of them. No filter when there is no open role, or when the link would be too long: a part of the roles would
 * hide people who fit the others.
 */
export function candidatesLaunchUrl(teams: CandidatesLaunchTeam[]): string {
  const url = `${webUiBase()}/jobs/candidates?${CANDIDATES_LAUNCH_UTM}`;
  const titles = new Set(teams.flatMap(({ openRoles }) => openRoles.map((title) => title.trim())).filter(Boolean));
  if (titles.size === 0) return url;
  const role = [...titles].map((title) => title.replace(/\|/g, '%7C')).join('|');
  const filtered = `${url}&role=${encodeURIComponent(role)}`;
  return filtered.length > MAX_URL_LENGTH ? url : filtered;
}

const COPY = {
  subject: 'Find candidates for your roles',
  preheader: 'Job seekers from outside the PL network, open to hearing from network teams.',
  body:
    'Introducing "Candidates" page: job seekers from outside the PL network. Each person created a job profile and is open ' +
    'to hearing from network teams. Filter by your open roles, read their CVs and reach out with a short message.',
  button: 'Browse candidates',
  pictureAlt: 'The Candidates page: a list of people with their role, location and CV',
};

/** Why the reader gets it. The linked "Job Board" and a full stop follow. */
const REASONS: Record<CandidatesLaunchEmailVariant, string> = {
  'one-team': 'You are getting this email since your team shows open roles on the ',
  'several-teams': 'You are getting this email since one of your teams shows open roles on the ',
  'no-open-roles': 'You are getting this email because you are on a team in the PL Portfolio. See the ',
};
const JOB_BOARD = 'Job Board';

/** The two drawings of the picture (frontend `public/images/email/`, 3x PNGs with the rounded corners in the file). */
const PICTURES = {
  desktop: { file: 'email-candidates-preview@3x.png', width: 520, height: 196 },
  phone: { file: 'email-candidates-preview-mobile@3x.png', width: 327, height: 196 },
} as const;

/** The picture as one link to the page. Without its image it shows the alt text. */
function picture(name: keyof typeof PICTURES, width: string, url: string): string {
  const { file, width: columns, height } = PICTURES[name];
  return `<a href="${escapeHtml(
    url
  )}" style="display: block; text-decoration: none;"><img src="${webUiBase()}/images/email/${file}" width="${columns}" height="${height}" alt="${escapeHtml(
    COPY.pictureAlt
  )}" style="display: block; width: ${width}; max-width: 100%; height: auto; border: 0; outline: none; text-decoration: none; ${font(
    { size: 14, line: 20, color: COLORS.muted }
  )}" /></a>`;
}

/** Which sentence says why the reader gets the email. `teams`: every team that put them in the audience, each once. */
export function candidatesLaunchVariant(teams: CandidatesLaunchTeam[]): CandidatesLaunchEmailVariant {
  if (!teams.some(({ openRoles }) => openRoles.length > 0)) return 'no-open-roles';
  return teams.length === 1 ? 'one-team' : 'several-teams';
}

const SMALL_TEXT = { size: 12, line: 16 } as const;

export type CandidatesLaunchEmailContent = { subject: string; preheader: string; html: string; text: string };

/** `teams`: every team that put the member in the audience, each once, with or without open roles. */
export function candidatesLaunchEmail(member: {
  name: string | null;
  teams: CandidatesLaunchTeam[];
}): CandidatesLaunchEmailContent {
  const name = firstName(member.name);
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const url = candidatesLaunchUrl(member.teams);
  const jobBoardUrl = `${webUiBase()}/jobs`;
  const why = REASONS[candidatesLaunchVariant(member.teams)];
  const html = row(
    [
      swapOnPhone(picture('desktop', '520px', url), picture('phone', '100%', url)),
      spacer(24),
      rawText(escapeHtml(greeting), font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })),
      spacer(8),
      rawText(escapeHtml(COPY.body), font({ size: 15, line: 24, color: COLORS.text })),
      spacer(24),
      // 165x40 with the 1px border, as drawn.
      button(url, COPY.button, { fullOnPhone: true, padding: '9px 19px', tracking: -0.2 }),
      spacer(16),
      rawText(
        `${escapeHtml(why)}${link(jobBoardUrl, JOB_BOARD, SMALL_TEXT)}.`,
        font({ ...SMALL_TEXT, color: COLORS.muted })
      ),
    ].join('\n'),
    { padding: '16px 60px 32px 60px', align: 'center', phonePadding: 'wide' }
  );
  return {
    subject: COPY.subject,
    preheader: COPY.preheader,
    html,
    text: [greeting, '', COPY.body, '', `${COPY.button}: ${url}`, '', `${why}${JOB_BOARD} (${jobBoardUrl}).`].join(
      '\n'
    ),
  };
}
