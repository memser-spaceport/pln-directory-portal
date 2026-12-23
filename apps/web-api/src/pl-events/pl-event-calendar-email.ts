import {
  button,
  COLORS,
  emailShell,
  escapeHtml,
  firstName,
  font,
  icon,
  INTER,
  link,
  MANAGE_PREFERENCES_TEXT,
  rawText,
  row,
  spacer,
  UNSUBSCRIBE_TEXT,
} from '../job-match/emails/email-layout';
import { webUiBase } from '../job-openings/job-openings-url';
import {
  CALENDARS_LINK,
  calendarChangeTexts,
  calendarEventLink,
  type CalendarNoticeChange,
} from './pl-event-calendar-notice';

/**
 * The daily email about events in a member's calendars (LAB-3751), in the activation emails' layout (`emailShell` with
 * the activation footer: sign-off, why you get it, "Manage preferences" and "Unsubscribe").
 *
 * PRIVACY: as the in-app notices, built from events alone. No calendar, and not which one matched, may be named in the
 * subject, text, links or headers. Keep calendars out of these functions' arguments.
 */

/** Events shown in one email; the rest is "and N more", to the calendars page. */
export const CALENDAR_EMAIL_MAX_EVENTS = 10;

export const CALENDAR_EMAIL_UTM = 'utm_source=calendar_update_email&utm_medium=email';

export const CALENDAR_EMAIL_FOOTER_REASON = 'You received this email because you subscribed to or created an event calendar.';

/** One event as the email tells it: what the member last knew (`before`) next to what it is now (`after`). */
export type CalendarEmailEntry = Pick<CalendarNoticeChange, 'eventUid' | 'kind' | 'fields' | 'before' | 'after'>;

export type CalendarEmailContent = { subject: string; preheader: string; html: string; text: string };

const withUtm = (path: string) => `${webUiBase()}${path}${path.includes('?') ? '&' : '?'}${CALENDAR_EMAIL_UTM}`;

/** The links of one email. A removed event has no page any more, so it opens the calendars, as its notice does. */
export function calendarEmailLinks() {
  return {
    calendars: withUtm(CALENDARS_LINK),
    entry: (entry: Pick<CalendarEmailEntry, 'eventUid' | 'kind'>) =>
      withUtm(entry.kind === 'REMOVED' ? CALENDARS_LINK : calendarEventLink(entry.eventUid)),
    preferences: withUtm('/settings/email'),
    stop: (token: string) => withUtm(`/settings/email/calendar-updates/stop?token=${encodeURIComponent(token)}`),
  };
}

/** The email's subject, preheader and rows, then the whole page in the shell. `entries` come soonest event first. */
export function calendarUpdateEmail(args: {
  memberName: string | null;
  entries: CalendarEmailEntry[];
  stopUrl: string;
}): CalendarEmailContent {
  const { entries } = args;
  if (!entries.length) throw new Error('A calendar update email needs at least one event');
  const links = calendarEmailLinks();
  const shown = entries.slice(0, CALENDAR_EMAIL_MAX_EVENTS).map((entry) => ({ entry, ...calendarChangeTexts(entry) }));
  const more = entries.length - shown.length;
  const name = firstName(args.memberName) || 'there';

  const subject = entries.length === 1 ? shown[0].title : `${entries.length} updates to events in your calendars`;
  const preheader =
    entries.length === 1 ? shown[0].description : `${shown[0].title}, and ${entries.length - 1} more.`;
  const intro = 'Here’s what’s new in your event calendars.';

  const blocks = [
    rawText(
      escapeHtml(`Hi ${name},`),
      `${font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })} text-align: center;`
    ),
    spacer(8),
    rawText(escapeHtml(intro), `${font({ size: 15, line: 24, color: COLORS.text })} text-align: center;`),
    spacer(24),
    shown.map((item) => card(item.title, item.description, item.entry, links.entry(item.entry))).join(`\n${spacer(12)}\n`),
    ...(more > 0
      ? [
          spacer(16),
          `<p style="margin: 0; text-align: center;">${link(links.calendars, escapeHtml(`and ${more} more`), {
            weight: 500,
            decoration: 'rule',
          })}</p>`,
        ]
      : []),
    spacer(24),
    button(links.calendars, 'View your calendars', { fullOnPhone: true }),
  ];
  const rows = row(blocks.join('\n'), { padding: '16px 60px 32px 60px', align: 'center', phonePadding: 'wide' });

  const html = emailShell({
    title: subject,
    preheader,
    rawRows: [rows],
    stopUrl: args.stopUrl,
    activationPreferencesUrl: links.preferences,
    footerReason: CALENDAR_EMAIL_FOOTER_REASON,
  });

  const text = [
    `Hi ${name},`,
    '',
    intro,
    '',
    ...shown.flatMap((item) => [
      item.title,
      item.description,
      `${viewText(item.entry)}: ${links.entry(item.entry)}`,
      '',
    ]),
    ...(more > 0 ? [`and ${more} more: ${links.calendars}`, ''] : []),
    `View your calendars: ${links.calendars}`,
    '',
    'Cheers,',
    'The LabOS Team',
    '',
    CALENDAR_EMAIL_FOOTER_REASON,
    `${MANAGE_PREFERENCES_TEXT}: ${links.preferences}`,
    `${UNSUBSCRIBE_TEXT}: ${args.stopUrl}`,
    '',
  ].join('\n');

  return { subject, preheader, html, text };
}

const viewText = (entry: Pick<CalendarEmailEntry, 'kind'>) =>
  entry.kind === 'REMOVED' ? 'View calendars' : 'View event';

/** A grey card as in J3: the notice's title, its text, and "View event" (or "View calendars" for a removed event). */
function card(title: string, description: string, entry: CalendarEmailEntry, href: string): string {
  const view = `${link(href, escapeHtml(viewText(entry)), {
    weight: 500,
    decoration: 'rule',
  })}<a href="${escapeHtml(href)}" style="text-decoration: none;">${icon(
    'icon-arrow',
    'margin-left: 2px; vertical-align: middle;'
  )}</a>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
  <tr>
    <td class="email-card" bgcolor="${COLORS.card}" align="left" style="background-color: ${
    COLORS.card
  }; border-radius: 10px; padding: 20px; text-align: left;">
      <p style="margin: 0; ${font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })}">${escapeHtml(
    title
  )}</p>
      <p style="margin: 2px 0 0 0; font-family: ${INTER}; font-size: 14px; line-height: 22px; font-weight: 400; letter-spacing: -0.2px; color: ${
    COLORS.meta
  };">${escapeHtml(description)}</p>
      <p style="margin: 8px 0 0 0;">${view}</p>
    </td>
  </tr>
</table>`;
}
