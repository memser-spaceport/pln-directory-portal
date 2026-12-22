import type { CandidatesLaunchEmailVariant } from 'libs/contracts/src/schema/candidates-launch-email';
import {
  button,
  COLORS,
  escapeHtml,
  firstName,
  font,
  link,
  oneLine,
  rawText,
  row,
  spacer,
  swapOnPhone,
} from '../job-match/emails/email-layout';
import { webUiBase } from '../job-openings/job-openings-url';

/**
 * The Candidates launch email (LAB-3728, Figma "C1 · Candidates page is live"): the picture of the page, the greeting, why
 * the reader gets it (LAB-3738), one paragraph and the button, all centred. Only the email's own rows:
 * `ActivationEmailService.send` wraps them in the shell (`phoneSwap: true` for the phone picture) with the activation
 * footer.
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
    'The Job Board has a new Candidates page. It lists job seekers from outside the PL network. Each person created a job ' +
    'profile and is open to hearing from network teams. You can filter by your open roles, read their CVs and reach out ' +
    'with one message.',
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

export type CandidatesLaunchTeam = { uid: string; name: string };

/** Which sentence says why the reader gets the email, from their qualifying teams (led, or by title) that have an open role, each once. */
export function candidatesLaunchVariant(openRoleTeams: CandidatesLaunchTeam[]): CandidatesLaunchEmailVariant {
  if (openRoleTeams.length === 0) return 'no-open-roles';
  return openRoleTeams.length === 1 ? 'one-team' : 'several-teams';
}

/** The sentence, with one linked part. Plain text: nothing here is escaped yet. No UTM values on these links. */
type Reason = { before: string; linked: string; href: string; after: string };

function reason(openRoleTeams: CandidatesLaunchTeam[]): Reason {
  const jobBoard = `${webUiBase()}/jobs`;
  switch (candidatesLaunchVariant(openRoleTeams)) {
    case 'one-team': {
      const [team] = openRoleTeams;
      const name = oneLine(team.name);
      const href = `${webUiBase()}/teams/${encodeURIComponent(team.uid)}`;
      const after = 'on the PL job board.';
      return name
        ? { before: 'You get this email because your team, ', linked: name, href, after: `, has open roles ${after}` }
        : { before: 'You get this email because your team has ', linked: 'open roles', href, after: ` ${after}` };
    }
    case 'several-teams':
      return {
        before: 'You get this email because your teams have ',
        linked: 'open roles',
        href: jobBoard,
        after: ' on the PL job board.',
      };
    case 'no-open-roles':
      return {
        before: 'You get this email because you are on a team in the PL Portfolio. See the ',
        linked: 'PL job board',
        href: jobBoard,
        after: '.',
      };
  }
}

const BODY_TEXT = { size: 15, line: 24 } as const;

export type CandidatesLaunchEmailContent = { subject: string; preheader: string; html: string; text: string };

/** `openRoleTeams`: the member's qualifying teams that have an open role, each once. */
export function candidatesLaunchEmail(member: {
  name: string | null;
  openRoleTeams: CandidatesLaunchTeam[];
}): CandidatesLaunchEmailContent {
  const name = firstName(member.name);
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const url = candidatesLaunchUrl();
  const why = reason(member.openRoleTeams);
  const bodyFont = font({ ...BODY_TEXT, color: COLORS.text });
  const html = row(
    [
      swapOnPhone(picture('desktop', '520px'), picture('phone', '100%')),
      spacer(24),
      rawText(escapeHtml(greeting), font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })),
      spacer(8),
      rawText(
        `${escapeHtml(why.before)}${link(why.href, escapeHtml(why.linked), BODY_TEXT)}${escapeHtml(why.after)}`,
        bodyFont,
        // A long team name with no spaces must not widen the column on a phone.
        'margin: 0; word-break: break-word;'
      ),
      spacer(12),
      rawText(escapeHtml(COPY.body), bodyFont),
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
    text: [
      greeting,
      '',
      `${why.before}${why.linked} (${why.href})${why.after}`,
      '',
      COPY.body,
      '',
      `${COPY.button}: ${url}`,
    ].join('\n'),
  };
}
