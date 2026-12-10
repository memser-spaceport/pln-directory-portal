import { ACTIVATION_EMAIL_UTM } from '../activation-emails/activation-emails.constants';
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
} from '../job-match/emails/email-layout';
import { webUiBase } from '../job-openings/job-openings-url';
import { isLocalEventSubmitEnabled } from '../pl-events/pl-event-submit.constants';
import { secondaryLink } from '../team-viewers/team-viewers-email';
import { F3_MAX_CARDS, F3_UTM_CAMPAIGN } from './team-events-email.constants';
import { eventDates, type F3Match } from './team-events-email.logic';

/**
 * F3 "Add events you're going to" (LAB-3599), from the Figma frame 13465:3598 (desktop and mobile). Only the email's own
 * rows: `ActivationEmailService.send` wraps them in the shell with the sign-off and the shared activation footer. The
 * email shows no count of members: few mark events as going.
 */

export type F3EmailArgs = {
  team: { uid: string; name: string };
  leadName: string | null;
  /** Every matching event, best first (`matchEvents`): the first one is named, the first `F3_MAX_CARDS` get a card. */
  matches: F3Match[];
};

export type F3EmailContent = { subject: string; preheader: string; html: string; text: string };

const F3_UTM = `${ACTIVATION_EMAIL_UTM}&${F3_UTM_CAMPAIGN}`;

/**
 * The F3 links, with the F3 UTM parameters. `event` opens the event's drawer on the All Events page, where a member
 * says "Yes, I'm going". The submit page exists only with `EVENTS_LOCAL_SUBMIT_ENABLED` on; without it, `submit` is the
 * All Events page, which has the "Submit an event" link.
 */
export function f3Links(teamUid: string) {
  const events = `${webUiBase()}/events`;
  const allEvents = `${events}/all?${F3_UTM}`;
  return {
    allEvents,
    event: (uid: string) => `${events}/all?event=${encodeURIComponent(uid)}&${F3_UTM}`,
    submit: isLocalEventSubmitEnabled() ? `${events}/submit?team=${encodeURIComponent(teamUid)}&${F3_UTM}` : allEvents,
  };
}

const MARK_GOING_TEXT = 'Mark as going';
const ALL_EVENTS_TEXT = 'See all upcoming events';
const SUBMIT_TEXT = 'Add an event that isn’t listed';

/** The tile behind the date (Figma 13465:3598). */
const TILE_COLOR = '#e8ecff';

type Card = { name: string; month: string; day: string; line: string; href: string };

export function f3Email(args: F3EmailArgs): F3EmailContent {
  if (!args.matches.length) throw new Error('F3 needs at least one event');
  const team = oneLine(args.team.name);
  const name = firstName(args.leadName) || 'there';
  const links = f3Links(args.team.uid);
  const cards = args.matches.slice(0, F3_MAX_CARDS).map(({ event, place }): Card => {
    const dates = eventDates(event);
    return {
      name: oneLine(event.name),
      month: dates.month,
      day: dates.day,
      line: [place && oneLine(place), dates.range].filter(Boolean).join(' · '),
      href: links.event(event.uid),
    };
  });

  const first = args.matches[0];
  const eventName = oneLine(first.event.name);
  const when = `is ${first.place ? `in ${oneLine(first.place)} ` : ''}on ${eventDates(first.event).range}.`;
  const subject = `Is ${team} going to ${eventName}?`;
  const preheader = `${eventName} ${when} Is ${team} going?`;
  const intro =
    `${when} If ${team} is going, add it to your team profile so members at the event know to look for you.` +
    (cards.length > 1 ? ' More events coming up in your network:' : '');

  const blocks = [
    rawText(
      escapeHtml(`Hi ${name},`),
      `${font({ size: 16, line: 24, weight: 500, color: COLORS.text, tracking: -0.3 })} text-align: center;`
    ),
    spacer(8),
    rawText(
      `<strong style="font-weight: 700;">${escapeHtml(eventName)}</strong> ${escapeHtml(intro)}`,
      `${font({ size: 15, line: 24, color: COLORS.text })} text-align: center;`
    ),
    spacer(24),
    cards.map(eventCard).join(`\n${spacer(12)}\n`),
    spacer(24),
    button(links.allEvents, ALL_EVENTS_TEXT, { fullOnPhone: true }),
    spacer(12),
    secondaryLink(links.submit, SUBMIT_TEXT),
  ];
  const html = row(blocks.join('\n'), { padding: '16px 60px 32px 60px', align: 'center', phonePadding: 'wide' });

  const text = [
    `Hi ${name},`,
    '',
    `${eventName} ${intro}`,
    ...cards.flatMap((card) => ['', card.name, card.line, `${MARK_GOING_TEXT}: ${card.href}`]),
    '',
    `${ALL_EVENTS_TEXT}: ${links.allEvents}`,
    `${SUBMIT_TEXT}: ${links.submit}`,
  ].join('\n');

  return { subject, preheader, html, text };
}

/** A grey card: the date tile, the event's name with its place and dates, and "Mark as going" under them. */
function eventCard(card: Card): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
  <tr>
    <td class="email-card" bgcolor="${COLORS.card}" align="left" style="background-color: ${
    COLORS.card
  }; border-radius: 10px; padding: 20px; text-align: left;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%;">
        <tr>
          <td width="48" valign="middle" style="width: 48px;">
            <table role="presentation" width="48" cellpadding="0" cellspacing="0" border="0" style="width: 48px;">
              <tr>
                <td align="center" bgcolor="${TILE_COLOR}" style="background-color: ${TILE_COLOR}; border-radius: 8px; padding: 6px 0; text-align: center;">
                  <p style="margin: 0; ${font({ size: 11, line: 16, weight: 600, color: COLORS.link })}">${escapeHtml(
    card.month.toUpperCase()
  )}</p>
                  <p style="margin: 0; ${font({ size: 18, line: 24, weight: 600, color: COLORS.text })}">${escapeHtml(
    card.day
  )}</p>
                </td>
              </tr>
            </table>
          </td>
          <td valign="middle" align="left" style="padding-left: 12px; text-align: left;">
            <p style="margin: 0; ${font({
              size: 16,
              line: 24,
              weight: 500,
              color: COLORS.text,
              tracking: -0.3,
            })}">${escapeHtml(card.name)}</p>
            <p style="margin: 2px 0 0 0; ${font({
              size: 14,
              line: 22,
              color: COLORS.meta,
              tracking: -0.2,
            })}">${escapeHtml(card.line)}</p>
          </td>
        </tr>
      </table>
      <p style="margin: 8px 0 0 0;">${link(card.href, escapeHtml(MARK_GOING_TEXT), {
        weight: 500,
        decoration: 'rule',
      })}</p>
    </td>
  </tr>
</table>`;
}
