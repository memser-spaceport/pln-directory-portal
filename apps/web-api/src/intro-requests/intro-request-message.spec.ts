import {
  INTRO_REQUEST_SHORTENED_MARK,
  INTRO_REQUEST_TELEGRAM_MAX_LENGTH,
  introRequestTelegramText,
  shortenForTelegram,
} from './intro-request-message';

describe('introRequestTelegramText', () => {
  const previousBase = process.env.WEB_UI_BASE_URL;
  const base = 'https://directory.example.com';
  const input = {
    requesterName: 'Ada <Lovelace>',
    requesterUid: 'm-ada',
    teamLabel: 'Acme & Co',
    type: 'MEMBER' as const,
    targetName: 'Grace "Hopper"',
    targetUid: 'm-grace',
    text: 'Please <introduce> us',
  };

  beforeAll(() => {
    process.env.WEB_UI_BASE_URL = base;
  });

  afterAll(() => {
    process.env.WEB_UI_BASE_URL = previousBase;
  });

  it('keeps a short message unchanged', () => {
    expect(introRequestTelegramText(input)).toBe(
      [
        'Intro request',
        `Requester: <a href="${base}/members/m-ada">Ada &lt;Lovelace&gt;</a>`,
        'Team: Acme &amp; Co',
        'Type: intro to member',
        `Target: <a href="${base}/members/m-grace">Grace "Hopper"</a>`,
        'Text: Please &lt;introduce&gt; us',
      ].join('\n')
    );
  });

  it('shortens a long escaped text to one message and keeps the requester, target and links', () => {
    // 4000 characters that escape to 20000 characters.
    const message = introRequestTelegramText({ ...input, text: '&'.repeat(4000) });

    expect(message.length).toBeLessThanOrEqual(INTRO_REQUEST_TELEGRAM_MAX_LENGTH);
    expect(message.length).toBeGreaterThan(INTRO_REQUEST_TELEGRAM_MAX_LENGTH - 5);
    expect(message).toContain(`Requester: <a href="${base}/members/m-ada">Ada &lt;Lovelace&gt;</a>`);
    expect(message).toContain('Team: Acme &amp; Co');
    expect(message).toContain(`Target: <a href="${base}/members/m-grace">Grace "Hopper"</a>`);
    expect(message.endsWith(INTRO_REQUEST_SHORTENED_MARK)).toBe(true);
    // No entity is cut in half.
    const text = message.slice(message.indexOf('Text: ') + 'Text: '.length, -INTRO_REQUEST_SHORTENED_MARK.length);
    expect(text).toMatch(/^(&amp;)+$/);
  });

  it('shortens a TEAM request and keeps the team link', () => {
    const message = introRequestTelegramText({
      ...input,
      type: 'TEAM',
      targetUid: 't-acme',
      text: 'x'.repeat(4000) + '<b>',
    });

    expect(message.length).toBeLessThanOrEqual(INTRO_REQUEST_TELEGRAM_MAX_LENGTH);
    expect(message).toContain(`Target: <a href="${base}/teams/t-acme">`);
    expect(message).not.toContain('<b>');
  });

  it('does not split a surrogate pair', () => {
    const message = introRequestTelegramText({ ...input, text: '😀'.repeat(4000) });

    expect(message.length).toBeLessThanOrEqual(INTRO_REQUEST_TELEGRAM_MAX_LENGTH);
    expect(message).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(message).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });

  it('shortens very long names and team labels but keeps the link URLs and the text', () => {
    const message = introRequestTelegramText({
      ...input,
      requesterName: '<'.repeat(2000),
      teamLabel: 'Team, '.repeat(1000),
      targetName: '>'.repeat(2000),
      text: 'Hello, please introduce me.',
    });

    expect(message.length).toBeLessThanOrEqual(INTRO_REQUEST_TELEGRAM_MAX_LENGTH);
    expect(message).toContain(`Requester: <a href="${base}/members/m-ada">&lt;`);
    expect(message).toContain(`Target: <a href="${base}/members/m-grace">&gt;`);
    expect(message).toContain(`${INTRO_REQUEST_SHORTENED_MARK}</a>`);
    expect(message.endsWith('Text: Hello, please introduce me.')).toBe(true);
  });

  it('keeps a message that is exactly at the limit', () => {
    const head = introRequestTelegramText({ ...input, text: '' });
    const text = 'y'.repeat(INTRO_REQUEST_TELEGRAM_MAX_LENGTH - head.length);

    expect(introRequestTelegramText({ ...input, text })).toBe(`${head}${text}`);
  });
});

describe('shortenForTelegram', () => {
  it('returns a value that fits', () => {
    expect(shortenForTelegram('a & b', 9)).toBe('a & b');
  });

  it('cuts before the escape and adds the mark', () => {
    const value = shortenForTelegram('a & b c d e f g h', 15);

    expect(value).toBe(`a${INTRO_REQUEST_SHORTENED_MARK}`);
  });

  it('returns an empty value when the mark does not fit', () => {
    expect(shortenForTelegram('abcdefghijklmnopqrstuvwxyz', 5)).toBe('');
  });
});
