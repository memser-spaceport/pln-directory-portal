import { renderActivationEmail } from '../activation-emails/activation-email.service';
import { t2Email, t2TeamUrl, type T2EmailArgs } from './viewed-team-email';

const ARGS: T2EmailArgs = {
  viewer: { name: 'Alex Kim' },
  team: {
    uid: 'acme-uid',
    name: 'Acme Compute',
    logoUrl: null,
    shortDescription: 'Verifiable compute for open networks',
  },
};
const URL = 'https://ui.example.com/teams/acme-uid?utm_source=activation_email&utm_medium=email&utm_campaign=t2';

/** The HTML as a reader sees it: no tags, entities decoded. */
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, '\n')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ');

describe('T2 "Viewed a team" email (LAB-3625)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('has the ticket copy, top to bottom', () => {
    const { subject, preheader, html, text } = t2Email(ARGS);
    expect(subject).toBe('Want an intro to Acme Compute?');
    expect(preheader).toBe('We can help you get in touch with them.');
    const parts = [
      'Hi Alex,',
      'You viewed Acme Compute’s profile last month. We can help you get in touch with them.',
      '\nAcme Compute\n',
      'Verifiable compute for open networks',
      'Request an intro',
    ];
    for (const body of [visible(html), text]) {
      const at = parts.map((part) => body.indexOf(part));
      expect(at.every((index) => index >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    }
    expect(text).toContain(`Request an intro: ${URL}`);
    expect(html).toContain('get in touch with&nbsp;them.');
  });

  it('ends with "Cheers, The LabOS Team" and the shared footer once the send wraps it', () => {
    const content = t2Email(ARGS);
    const rendered = renderActivationEmail(
      {
        memberUid: 'alex',
        kind: 'viewed-team',
        teamUid: 'acme-uid',
        notSeenSince: null,
        profilePrompt: false,
        subject: content.subject,
        preheader: content.preheader,
        html: () => content.html,
        text: () => content.text,
      },
      'https://stop'
    );
    expect(rendered.text).toMatch(/Request an intro: [^\n]+\n\nCheers,\nThe LabOS Team\n/);
    expect(rendered.text).toContain('Unsubscribe: https://stop');
    expect(visible(rendered.html)).toContain('We can help you get in touch with them.');
  });

  it('has one link, the team page with the T2 UTM parameters', () => {
    expect(t2TeamUrl('acme-uid')).toBe(URL);
    const { html } = t2Email(ARGS);
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain(`href="${URL.replace(/&/g, '&amp;')}"`);
    expect(html).toMatch(/<a [^>]*>Request an intro<\/a>/);
  });

  it('shows the initials without a logo, and the logo with the initials as its alt text', () => {
    expect(t2Email(ARGS).html).toContain('>AC</td>');
    const { html } = t2Email({ ...ARGS, team: { ...ARGS.team, logoUrl: 'https://img.example.com/acme.png' } });
    expect(html).toMatch(/<img src="https:\/\/img\.example\.com\/acme\.png"[^>]* alt="AC"/);
    expect(html).not.toContain('>AC</td>');
  });

  it('drops a blank short description', () => {
    const { html, text } = t2Email({ ...ARGS, team: { ...ARGS.team, shortDescription: '  ' } });
    expect(text).toContain('\nAcme Compute\n\nRequest an intro: ');
    expect(visible(html)).not.toContain('Verifiable');
  });

  it('writes the possessive of a name ending in s without another s', () => {
    const { text } = t2Email({ ...ARGS, team: { ...ARGS.team, name: 'Protocol Labs' } });
    expect(text).toContain('You viewed Protocol Labs’ profile last month.');
  });

  it('escapes the names and greets "there" without a name', () => {
    const { subject, html } = t2Email({
      viewer: { name: null },
      team: { uid: 'a b', name: 'A<script>', logoUrl: null, shortDescription: '<b>bold</b>' },
    });
    expect(subject).toBe('Want an intro to A<script>?');
    expect(html).toContain('Hi there,');
    expect(html).not.toMatch(/<b>|<script>/);
    expect(html).toContain('/teams/a%20b?');
  });
});
