import { IntroRequestType } from '@prisma/client';
import { directoryUrl } from '../utils/directory-url';
import { telegramLink } from '../utils/telegram/telegram-link';
import { escapeTelegramHtml } from '../utils/telegram/escape-telegram-html';

const TYPE_LABEL: Record<IntroRequestType, string> = {
  MEMBER: 'intro to member',
  TEAM: 'intro to team',
};

export function requesterTeamLabel(roles: { mainTeam: boolean; teamName: string }[], plInfra: boolean): string {
  const names = [...roles]
    .sort((a, b) => Number(b.mainTeam) - Number(a.mainTeam) || a.teamName.localeCompare(b.teamName))
    .map((role) => role.teamName);
  const unique = [...new Set(names)];
  if (unique.length > 0) {
    return unique.join(', ');
  }
  if (plInfra) {
    return 'PL Infra';
  }
  return '-';
}

/** Telegram rejects a `sendMessage` text longer than this. */
export const INTRO_REQUEST_TELEGRAM_MAX_LENGTH = 4096;
/** Added to a value that was shortened to fit the limit. */
export const INTRO_REQUEST_SHORTENED_MARK = '… (shortened)';
/** The member text keeps at least this many HTML characters before names and team are shortened. */
const MIN_TEXT_LENGTH = 1000;
const MAX_TEAM_LABEL_LENGTH = 1000;
const MAX_NAME_LENGTH = 300;

/**
 * Shorten `value` so that its escaped HTML is at most `max` characters, mark included.
 * The cut happens before the escape, so no entity is cut in half; it also never splits a surrogate pair.
 */
export function shortenForTelegram(value: string, max: number): string {
  if (escapeTelegramHtml(value).length <= max) {
    return value;
  }
  const room = max - INTRO_REQUEST_SHORTENED_MARK.length;
  if (room <= 0) {
    return '';
  }
  let out = '';
  let used = 0;
  for (const char of value) {
    const size = escapeTelegramHtml(char).length;
    if (used + size > room) {
      break;
    }
    out += char;
    used += size;
  }
  return `${out.trimEnd()}${INTRO_REQUEST_SHORTENED_MARK}`;
}

/**
 * One Telegram HTML message for an intro request, at most {@link INTRO_REQUEST_TELEGRAM_MAX_LENGTH} characters.
 * The length counts the HTML, which is never shorter than the text Telegram counts after parsing.
 * When it is too long, the member text is shortened first. Only very long names or team labels are shortened next.
 * Link URLs, the type and the line labels are never shortened, and the message is never split.
 */
export function introRequestTelegramText(input: {
  requesterName: string;
  requesterUid: string;
  teamLabel: string;
  type: IntroRequestType;
  targetName: string;
  targetUid: string;
  text: string;
}): string {
  const targetPath = input.type === 'MEMBER' ? `/members/${input.targetUid}` : `/teams/${input.targetUid}`;
  const header = (requesterName: string, teamLabel: string, targetName: string): string =>
    [
      'Intro request',
      `Requester: ${telegramLink(directoryUrl(`/members/${input.requesterUid}`), requesterName)}`,
      `Team: ${escapeTelegramHtml(teamLabel)}`,
      `Type: ${TYPE_LABEL[input.type]}`,
      `Target: ${telegramLink(directoryUrl(targetPath), targetName)}`,
      'Text: ',
    ].join('\n');

  let head = header(input.requesterName, input.teamLabel, input.targetName);
  if (head.length + MIN_TEXT_LENGTH > INTRO_REQUEST_TELEGRAM_MAX_LENGTH) {
    head = header(
      shortenForTelegram(input.requesterName, MAX_NAME_LENGTH),
      shortenForTelegram(input.teamLabel, MAX_TEAM_LABEL_LENGTH),
      shortenForTelegram(input.targetName, MAX_NAME_LENGTH)
    );
  }
  const text = shortenForTelegram(input.text, Math.max(0, INTRO_REQUEST_TELEGRAM_MAX_LENGTH - head.length));
  return `${head}${escapeTelegramHtml(text)}`;
}
