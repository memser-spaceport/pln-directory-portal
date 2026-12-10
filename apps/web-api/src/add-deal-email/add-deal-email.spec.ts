import { f2DealsUrl, f2Email } from './add-deal-email';

const ARGS = { team: { name: 'Acme', shortDescription: 'Decentralised storage for apps' }, leadName: 'Maria Lopez' };
const URL = 'https://ui.example.com/deals?utm_source=activation_email&utm_medium=email&utm_campaign=f2';

describe('F2 email (LAB-3598)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('has the subject and preview text', () => {
    const { subject, preheader } = f2Email(ARGS);
    expect(subject).toBe('Put Acme in front of the PL network');
    expect(preheader).toBe('List a deal, like 10% off for network teams.');
  });

  it('has the copy, top to bottom, in the HTML and the text', () => {
    const { html, text } = f2Email(ARGS);
    const parts = [
      'Hi Maria,',
      'The Deals page is now open to network teams. If Acme has a product other teams could use, list a deal there, for example 10% off for network teams.',
      'How Acme’s deal would look on the Deals page',
      'Acme · Decentralised storage for apps. First 12 months.',
      'Start from a common offer',
      '3 months free',
      'Free onboarding call',
      'Submit a deal',
      'See the Deals page',
    ];
    for (const body of [html, text]) {
      const at = parts.map((part) => body.indexOf(part));
      expect(at.every((index) => index >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    }
    expect(html).toMatch(/>AC<\/td>/);
    expect(html).toMatch(/>10% off for network teams<\/p>/);
  });

  it('has no "Network deal" label: a card on the Deals page has none', () => {
    const { html, text } = f2Email(ARGS);
    for (const body of [html, text]) expect(body).not.toContain('Network deal');
  });

  it('has two links, the button and the link under it, both to the Deals page with the F2 UTM parameters', () => {
    expect(f2DealsUrl()).toBe(URL);
    const { html, text } = f2Email(ARGS);
    const links = [...html.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map(([, href, label]) => [label, href]);
    const href = URL.replace(/&/g, '&amp;');
    expect(links).toEqual([
      ['Submit a deal', href],
      ['See the Deals page', href],
    ]);
    expect(text).toContain(`Submit a deal: ${URL}`);
    expect(text).toContain(`See the Deals page: ${URL}`);
  });

  it.each([
    ['no description', null, 'Acme · First 12 months.'],
    ['a blank description', ' \n ', 'Acme · First 12 months.'],
    ['a full sentence', 'We store\nthings.', 'Acme · We store things. First 12 months.'],
    ['100 characters', 'x'.repeat(100), `Acme · ${'x'.repeat(100)}. First 12 months.`],
    [
      'a long text, cut at a whole word',
      `${'word '.repeat(19)}end, and more`,
      `Acme · ${'word '.repeat(19)}end… First 12 months.`,
    ],
  ])('writes the example line with %s', (_label, shortDescription, line) => {
    const { html, text } = f2Email({ ...ARGS, team: { name: 'Acme', shortDescription } });
    expect(html).toContain(`>${line}</p>`);
    expect(text.split('\n')).toContain(line);
  });

  it.each([
    ['Filecoin Foundation', 'FF'],
    ['Stealth (Banyan)', 'SB'],
    ['x', 'X'],
    ['Protocol Labs Dev Guild', 'PL'],
  ])('shows the initials of %s', (name, initials) => {
    expect(f2Email({ ...ARGS, team: { name, shortDescription: null } }).html).toContain(`>${initials}</td>`);
  });

  it('escapes the names and greets "there" without a lead name', () => {
    const { html, subject } = f2Email({
      team: { name: '<b>A&B</b>', shortDescription: '<i>hi</i>' },
      leadName: '<u>Eve</u> Doe',
    });
    expect(subject).toBe('Put <b>A&B</b> in front of the PL network');
    expect(html).toContain('Hi &lt;u&gt;Eve&lt;/u&gt;,');
    expect(html).toContain('If &lt;b&gt;A&amp;B&lt;/b&gt; has a product');
    expect(html).toContain('&lt;i&gt;hi&lt;/i&gt;');
    expect(html).not.toMatch(/<[bui]>/);
    expect(f2Email({ ...ARGS, leadName: null }).text).toContain('Hi there,');
  });
});
