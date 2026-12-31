import {
  button,
  COLORS,
  emailShell,
  escapeHtml,
  firstName,
  font,
  link,
  oneLine,
  rawText,
  row,
  spacer,
} from '../job-match/emails/email-layout';
import { memberProfileUrl, webUiBase } from '../job-openings/job-openings-url';

export type RenderedEmail = { subject: string; html: string; text: string };
/** Why someone gets the email about a new request. */
export type ReviewerRole = 'lead' | 'admin' | 'directory-admin';
type Names = { name: string; team: string };
type Answer = { reviewer: string; reviewerFirst: string; team: string };

/** Every text of the three emails (LAB-3815). */
const COPY = {
  asked: {
    subject: ({ name, team }: Names) => `${name} asks to edit ${team}`,
    preview: 'Approve or decline on the team page.',
    /** Goes into the HTML as it is, with the names as links: no `&`, `<` or `>` in the words between them. */
    body: ({ name, team }: Names) =>
      `${name} is a member of the ${team} team and is requesting access to edit the team profile page.`,
    since: (date: string) => `On the team since ${date}`,
    button: 'Review request',
    reason: {
      lead: (team: string) => `You received this email because you are a team lead of ${team}.`,
      admin: (team: string) => `You received this email because you are a team admin of ${team}.`,
      'directory-admin': (team: string) =>
        `You received this email because you are a directory admin and ${team} has no team lead or team admin.`,
    },
  },
  approved: {
    subject: ({ team }: Answer) => `You can now edit ${team}`,
    preview: ({ reviewer }: Answer) => `${reviewer} approved your request.`,
    body: ({ reviewer }: Answer) => [
      `${reviewer} approved your request. You are now a team admin and can edit the team and its members, events and ` +
        'job listings.',
    ],
  },
  declined: {
    subject: ({ team }: Answer) => `Your request to edit ${team} was declined`,
    preview: ({ reviewer }: Answer) => `${reviewer} declined your request.`,
    body: ({ reviewer, reviewerFirst, team }: Answer) => [
      `${reviewer} declined your request to edit ${team}. If something on the page needs a change, ask ` +
        `${reviewerFirst} directly.`,
    ],
  },
  openTeam: (team: string) => `Open ${team}`,
  reasonAsked: (team: string) => `You received this email because you asked to edit ${team}.`,
  greeting: (first: string) => (first ? `Hi ${first},` : 'Hi,'),
  /** The name of a reviewer whose account is gone. */
  someone: 'A reviewer',
};

const NAME_LIMIT = 60;

/**
 * A name as a member typed it, safe in a subject line: one line, no control or text-direction characters, no `://` or
 * `www.` (mail programs make such text a link), at most `NAME_LIMIT` characters.
 */
export function plainName(value: string | null | undefined): string {
  const name = oneLine(
    (value ?? '')
      .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
      .replace(/\p{Cf}/gu, '')
      .replace(/:\/\/|www\./gi, ' ')
  );
  const characters = [...name];
  return characters.length > NAME_LIMIT
    ? `${characters
        .slice(0, NAME_LIMIT - 1)
        .join('')
        .trim()}…`
    : name;
}

export const teamPageUrl = (teamUid: string, requestUid?: string): string =>
  `${webUiBase()}/teams/${encodeURIComponent(teamUid)}${
    requestUid ? `?accessRequest=${encodeURIComponent(requestUid)}` : ''
  }`;

export type AskedEmailInput = {
  requestUid: string;
  team: { uid: string; name: string };
  member: { uid: string; name: string; imageUrl: string | null; role: string | null; joinedAt: Date | null };
  to: { name: string };
  reviewer: ReviewerRole;
};

/** To one reviewer. The button only opens the page: an approve link could be opened by a mail scanner. */
export function renderAskedEmail(input: AskedEmailInput): RenderedEmail {
  const name = plainName(input.member.name);
  const names = { name, team: plainName(input.team.name) };
  const since = input.member.joinedAt ? COPY.asked.since(day(input.member.joinedAt)) : null;
  const role = [plainName(input.member.role), names.team].filter(Boolean).join(' · ');
  const profileUrl = memberProfileUrl(input.member.uid);
  const teamUrl = teamPageUrl(input.team.uid);
  const rawLink = (url: string, text: string) => link(url, escapeHtml(text), { size: 15, line: 24 });
  return render({
    subject: COPY.asked.subject(names),
    preview: COPY.asked.preview,
    to: input.to.name,
    rawCard: personCard({ name, imageUrl: input.member.imageUrl, lines: [role, since] }),
    cardText: [name, role, since],
    body: [COPY.asked.body(names), `${name}: ${profileUrl}\n${names.team}: ${teamUrl}`],
    rawBody: [COPY.asked.body({ name: rawLink(profileUrl, name), team: rawLink(teamUrl, names.team) })],
    button: { text: COPY.asked.button, url: teamPageUrl(input.team.uid, input.requestUid) },
    reason: COPY.asked.reason[input.reviewer](names.team),
  });
}

export type AnsweredEmailInput = {
  approved: boolean;
  team: { uid: string; name: string };
  to: { name: string };
  reviewerName: string | null;
};

export function renderAnsweredEmail(input: AnsweredEmailInput): RenderedEmail {
  const copy = input.approved ? COPY.approved : COPY.declined;
  const team = plainName(input.team.name);
  const known = plainName(input.reviewerName);
  const answer = { reviewer: known || COPY.someone, reviewerFirst: firstName(known) || 'them', team };
  return render({
    subject: copy.subject(answer),
    preview: copy.preview(answer),
    to: input.to.name,
    body: copy.body(answer),
    button: { text: COPY.openTeam(team), url: teamPageUrl(input.team.uid) },
    reason: COPY.reasonAsked(team),
  });
}

type Parts = {
  subject: string;
  preview: string;
  to: string;
  rawCard?: string;
  cardText?: (string | null)[];
  body: string[];
  /** The paragraphs of the HTML, already escaped, when they differ from `body` (they have links). */
  rawBody?: string[];
  button: { text: string; url: string };
  reason: string;
};

function render(parts: Parts): RenderedEmail {
  const greeting = COPY.greeting(firstName(plainName(parts.to)));
  const preferencesUrl = `${webUiBase()}/settings/email`;
  const body = font({ size: 15, line: 24, color: COLORS.text, tracking: -0.2 });
  const content = [
    rawText(escapeHtml(greeting), font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })),
    ...(parts.rawCard ? [spacer(16), parts.rawCard, spacer(8)] : []),
    ...(parts.rawBody ?? parts.body.map(escapeHtml)).map((raw) => rawText(raw, body, 'margin: 8px 0 0 0;')),
    spacer(24),
    button(parts.button.url, parts.button.text, { fullOnPhone: true }),
  ];
  const html = emailShell({
    title: parts.subject,
    preheader: parts.preview,
    preferencesUrl,
    footerReason: parts.reason,
    rawRows: [row(content.join('\n'), { padding: '16px 60px 32px 60px' })],
  });
  const card = (parts.cardText ?? []).filter((line): line is string => !!line);
  const text = [
    greeting,
    '',
    ...(card.length ? [...card, ''] : []),
    ...parts.body.flatMap((paragraph) => [paragraph, '']),
    `${parts.button.text}: ${parts.button.url}`,
    '',
    parts.reason,
    `Manage your email preferences: ${preferencesUrl}`,
    '',
  ].join('\n');
  return { subject: parts.subject, html, text };
}

/** `Dec 29, 2026`, in UTC. */
function day(date: Date): string {
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function personCard(args: { name: string; imageUrl: string | null; lines: (string | null)[] }): string {
  const meta = font({ size: 14, line: 22, color: COLORS.meta, tracking: -0.2 });
  const initials = args.name
    .split(' ')
    .slice(0, 2)
    .map((word) => [...word][0]?.toUpperCase() ?? '')
    .join('');
  const avatar = args.imageUrl?.startsWith('https://')
    ? `<img src="${escapeHtml(
        args.imageUrl
      )}" width="40" height="40" alt="" style="display: block; width: 40px; height: 40px; border: 0; border-radius: 20px;" />`
    : escapeHtml(initials);
  // A table of its own: a cell of the row would grow with the lines beside it.
  const rawAvatar = `<table role="presentation" width="40" cellpadding="0" cellspacing="0" border="0"><tr><td width="40" height="40" align="center" bgcolor="#dee8ff" style="width: 40px; height: 40px; background-color: #dee8ff; border-radius: 20px; ${font(
    { size: 14, line: 40, weight: 500, color: COLORS.meta }
  )}">${avatar}</td></tr></table>`;
  const lines = args.lines
    .filter((line): line is string => !!line)
    .map((line) => rawText(escapeHtml(line), meta, 'margin: 2px 0 0 0;'));
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${
    COLORS.card
  }" style="background-color: ${COLORS.card}; border-radius: 10px;">
  <tr>
    <td style="padding: 20px;">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0">
        <tr>
          <td width="40" valign="top">${rawAvatar}</td>
          <td width="12" style="width: 12px;"></td>
          <td valign="middle">${rawText(
            escapeHtml(args.name),
            font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })
          )}${lines.join('')}</td>
        </tr>
      </table>
    </td>
  </tr>
</table>`;
}
