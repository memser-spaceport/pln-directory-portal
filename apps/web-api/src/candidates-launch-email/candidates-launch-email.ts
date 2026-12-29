import type { CandidatesLaunchEmailVariant } from 'libs/contracts/src/schema/candidates-launch-email';
import { matchesRoleKeywords, roleKeywords } from '../candidate-pool/candidate-pool.logic';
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
 * a headline, a list (LAB-3810), the button and a small line that says why the reader gets it, all centred but the list's
 * text. Only the email's own rows:
 * `ActivationEmailService.send` wraps them in the shell (`phoneSwap` for the phone picture) with the activation footer
 * (`hideFooterReason`: the small line replaces the network one).
 */

/** The frontend reads exactly these values (its `job-board` spec, "Candidate pool"), so not `ACTIVATION_EMAIL_UTM`. */
const CANDIDATES_LAUNCH_UTM = 'utm_source=job_candidates_announcement_email&utm_medium=email';

/** With more open roles than this the filter shows most of the page behind a wall of chips (LAB-3725). */
const MAX_FILTER_ROLES = 5;

/** Longer links are cut or refused by some mail apps and proxies. */
const MAX_URL_LENGTH = 2000;

/** One of the teams that put the member in the audience, with the titles of its open roles. */
export type CandidatesLaunchTeam = { openRoles: string[] };

/**
 * The Candidates page, filtered by the open roles of all these teams (LAB-3725). `role` is the page's own filter param: role
 * titles joined with "|", and a "|" inside a title as the text "%7C" (the frontend's `encodeFilterValues`). It shows people
 * who fit any of them. All the roles or no filter: a part of them would hide people who fit the others. No filter with no
 * open role, with more than `MAX_FILTER_ROLES`, when nobody in `pool` (`CandidatePoolService.searchTexts`) fits, or when the
 * link would be too long.
 */
export function candidatesLaunchUrl(teams: CandidatesLaunchTeam[], pool: string[]): string {
  const url = `${webUiBase()}/jobs/candidates?${CANDIDATES_LAUNCH_UTM}`;
  const openRoles = teams.flatMap((team) => team.openRoles);
  if (openRoles.length > MAX_FILTER_ROLES) return url;
  const titles = [...new Set(openRoles.map((title) => title.trim()).filter(Boolean))];
  // The page matches a person who has any keyword of any role.
  const keywords = titles.flatMap(roleKeywords);
  if (!pool.some((text) => matchesRoleKeywords(text, keywords))) return url;
  const role = titles.map((title) => title.replace(/\|/g, '%7C')).join('|');
  const filtered = `${url}&role=${encodeURIComponent(role)}`;
  return filtered.length > MAX_URL_LENGTH ? url : filtered;
}

const COPY = {
  subject: 'Find candidates for your roles',
  preheader: 'Job seekers from outside the PL network, open to hearing from network teams.',
  /** `strong` is the bold part; a full stop follows. */
  headline: { start: 'Meet the', strong: 'Candidates page' },
  list: [
    'The page shows job seekers from outside the PL network.',
    'Each person created a job profile and is open to messages from network teams.',
    'Filter by role, read CVs, and send a short message.',
  ],
  button: 'Browse candidates',
  pictureAlt: 'The Candidates page: a list of people with their role, location, a short summary and CV',
};

/** Why the reader gets it. The linked "Job Board" and a full stop follow; `end` and they never wrap apart in the HTML. */
const REASONS: Record<CandidatesLaunchEmailVariant, { start: string; end: string }> = {
  'one-team': { start: 'You are getting this email since your team shows open roles', end: 'on the' },
  'several-teams': {
    start: 'You are getting this email since one of your teams shows open roles',
    end: 'on the',
  },
  'no-open-roles': {
    start: 'You received this email because you are on a team in the PL Portfolio.',
    end: 'See the',
  },
};
const JOB_BOARD = 'Job Board';

/** Text as HTML that cannot wrap. */
const unbroken = (text: string) => escapeHtml(text).replace(/ /g, '&nbsp;');

/** The two drawings of the picture (frontend `public/images/email/`, 3x PNGs with the rounded corners in the file). */
const PICTURES = {
  desktop: { file: 'email-candidates-summaries@3x.png', width: 520, height: 284 },
  phone: { file: 'email-candidates-summaries-mobile@3x.png', width: 327, height: 316 },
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

/** The list, 440px wide in the middle of the email and as wide as the text on a phone. A table: Outlook moves a `<ul>`. */
function list(items: string[]): string {
  const style = font({ size: 15, line: 24, color: COLORS.text });
  const rows = items.map((item, index) => {
    const gap = index ? 'padding-top: 8px;' : '';
    return `<tr>
    <td width="22" valign="top" style="width: 22px; ${gap} text-align: center; ${style}">&bull;</td>
    <td align="left" valign="top" style="${gap} text-align: left; ${style}">${escapeHtml(item)}</td>
  </tr>`;
  });
  return `<table class="email-fluid" role="presentation" width="440" align="center" cellpadding="0" cellspacing="0" border="0" style="width: 440px; max-width: 440px; margin: 0 auto;">
  ${rows.join('\n  ')}
</table>`;
}

/** Which sentence says why the reader gets the email. `teams`: every team that put them in the audience, each once. */
export function candidatesLaunchVariant(teams: CandidatesLaunchTeam[]): CandidatesLaunchEmailVariant {
  if (!teams.some(({ openRoles }) => openRoles.length > 0)) return 'no-open-roles';
  return teams.length === 1 ? 'one-team' : 'several-teams';
}

const SMALL_TEXT = { size: 13, line: 20 } as const;

export type CandidatesLaunchEmailContent = { subject: string; preheader: string; html: string; text: string };

/**
 * `teams`: every team that put the member in the audience, each once, with or without open roles. `pool`: one text per
 * candidate on the page (`CandidatePoolService.searchTexts`).
 */
export function candidatesLaunchEmail(member: {
  name: string | null;
  teams: CandidatesLaunchTeam[];
  pool: string[];
}): CandidatesLaunchEmailContent {
  const name = firstName(member.name);
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const url = candidatesLaunchUrl(member.teams, member.pool);
  const jobBoardUrl = `${webUiBase()}/jobs`;
  const variant = candidatesLaunchVariant(member.teams);
  const why = REASONS[variant];
  const { headline } = COPY;
  const html = row(
    [
      swapOnPhone(picture('desktop', '520px', url), picture('phone', '100%', url)),
      spacer(24),
      rawText(escapeHtml(greeting), font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })),
      spacer(12),
      rawText(
        `${escapeHtml(headline.start)} <strong style="font-weight: 600;">${escapeHtml(headline.strong)}</strong>.`,
        font({ size: 18, line: 26, color: COLORS.text })
      ),
      spacer(12),
      list(COPY.list),
      spacer(24),
      // 165x40 with the 1px border, as drawn.
      button(url, COPY.button, { fullOnPhone: true, padding: '9px 19px', tracking: -0.2 }),
      spacer(24),
      rawText(
        `${escapeHtml(why.start)} ${unbroken(why.end)}&nbsp;${link(jobBoardUrl, unbroken(JOB_BOARD), SMALL_TEXT)}.`,
        font({ ...SMALL_TEXT, color: COLORS.meta })
      ),
    ].join('\n'),
    { padding: '16px 60px 32px 60px', align: 'center', phonePadding: 'wide' }
  );
  return {
    subject: COPY.subject,
    preheader: COPY.preheader,
    html,
    text: [
      greeting,
      '',
      `${headline.start} ${headline.strong}.`,
      '',
      ...COPY.list.map((item) => `- ${item}`),
      '',
      `${COPY.button}: ${url}`,
      '',
      `${why.start} ${why.end} ${JOB_BOARD} (${jobBoardUrl}).`,
    ].join('\n'),
  };
}
