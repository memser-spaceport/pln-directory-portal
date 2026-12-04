import { f1Email, type F1EmailArgs } from './team-viewers-email';

const args = (over: Partial<F1EmailArgs> = {}): F1EmailArgs => ({
  team: { uid: 'team-acme', name: 'Acme' },
  leadName: 'Maria Lopez',
  viewerCount: 5,
  investorCount: 1,
  roleMixLabel: '1 investor · 2 founders · 2 engineers',
  missing: ['focusAreas', 'events', 'deals'],
  viewersPageEnabled: true,
  ...over,
});

const UTM = 'utm_source=activation_email&amp;utm_medium=email&amp;utm_campaign=f1';
const TEXT_UTM = 'utm_source=activation_email&utm_medium=email&utm_campaign=f1';

/** The HTML with tags removed and whitespace collapsed, to check the copy as a reader sees it. */
const visible = (html: string) =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

describe('F1 email (LAB-3504)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('has the subject, preheader and copy of the Figma frame for one investor', () => {
    const email = f1Email(args());
    expect(email.subject).toBe('5 people viewed Acme in the last 2 weeks');
    expect(email.preheader).toBe('One of them is an investor. Make sure what they see is current.');
    const text = visible(email.html);
    expect(text).toContain('Your team in the last 2 weeks');
    expect(text).toContain('Hi Maria,');
    expect(text).toContain(
      '5 people viewed Acme’s profile in the last 2 weeks, and one of them is an investor. Make sure what they see is up to date: company description, events you’re going to, and any deal for network teams.'
    );
    expect(email.html).toContain('<strong style="font-weight: 700;">5 people</strong>');
    expect(text).toContain('5 viewers in the last 2 weeks 1 investor · 2 founders · 2 engineers');
    expect(text).toContain('Missing from your team profile Focus areas · Events · Deals');
    expect(text).toContain('Keep your team profile up to date');
    expect(text).toContain('See who viewed Acme');
    expect(text).toContain('Who they are is on LabOS, not in this email.');
  });

  it('puts the blocks in the Figma order', () => {
    const text = visible(f1Email(args()).html);
    const order = [
      'Your team in the last 2 weeks',
      'Hi Maria,',
      '5 people viewed',
      '5 viewers in the last 2 weeks',
      'Missing from your team profile',
      'Keep your team profile up to date',
      'Post team updates',
      'See who viewed Acme',
      'Who they are is on LabOS',
    ].map((part) => text.indexOf(part));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('says how many investors when there are several', () => {
    const email = f1Email(args({ investorCount: 2 }));
    expect(email.preheader).toBe('2 of them are investors. Make sure what they see is current.');
    expect(visible(email.html)).toContain(
      'viewed Acme’s profile in the last 2 weeks, and 2 of them are investors. Make sure'
    );
  });

  it('drops the investor clause from the body and the preheader with no investor', () => {
    const email = f1Email(args({ investorCount: 0, roleMixLabel: '3 founders · 2 engineers' }));
    expect(email.preheader).toBe('Make sure what they see is current.');
    expect(visible(email.html)).toContain(
      '5 people viewed Acme’s profile in the last 2 weeks. Make sure what they see'
    );
    expect(email.html).not.toMatch(/investor/i);
    expect(email.text).not.toMatch(/investor/i);
  });

  it('lists only the missing fields, in order, and has no card when nothing is missing', () => {
    expect(visible(f1Email(args({ missing: ['focusAreas', 'deals'] })).html)).toContain(
      'Missing from your team profile Focus areas · Deals'
    );
    const full = f1Email(args({ missing: [] }));
    expect(full.html).not.toContain('Missing from your team profile');
    expect(full.text).not.toContain('Missing from your team profile');
  });

  it('links the button, the viewers page, events and deals with the F1 UTM parameters', () => {
    const { html, text } = f1Email(args());
    expect(html).toContain(`href="https://ui.example.com/teams/team-acme?edit=profile&amp;${UTM}"`);
    expect(html).toContain(`href="https://ui.example.com/teams/team-acme/viewers?${UTM}"`);
    expect(html).toMatch(new RegExp(`href="https://ui.example.com/teams/team-acme\\?${UTM}#events"[^>]*>events</a>`));
    expect(html).toMatch(new RegExp(`href="https://ui.example.com/deals\\?${UTM}"[^>]*>deal</a>`));
    expect(text).toContain(
      `Keep your team profile up to date: https://ui.example.com/teams/team-acme?edit=profile&${TEXT_UTM}`
    );
    expect(text).toContain(`See who viewed Acme: https://ui.example.com/teams/team-acme/viewers?${TEXT_UTM}`);
    expect(text).toContain(`Events: https://ui.example.com/teams/team-acme?${TEXT_UTM}#events`);
    expect(text).toContain(`Deals: https://ui.example.com/deals?${TEXT_UTM}`);
  });

  it('opens the Events section of the team profile, with the UTM query before the hash (LAB-3534 R5)', () => {
    const { text } = f1Email(args());
    const events = /Events: (\S+)/.exec(text)?.[1] ?? '';
    const url = new URL(events);
    expect(url.pathname).toBe('/teams/team-acme');
    expect(url.hash).toBe('#events');
    expect(url.searchParams.get('utm_campaign')).toBe('f1');
    expect(events.indexOf('?')).toBeLessThan(events.indexOf('#'));
  });

  it('offers "Post team updates" under the button, above "See who viewed", in html and text (LAB-3534 R6)', () => {
    const { html, text } = f1Email(args());
    const href = `https://ui.example.com/teams/team-acme?post=news&amp;${UTM}`;
    expect(html).toMatch(
      new RegExp(`<a href="${href.replace(/[?.]/g, '\\$&')}" style="[^"]*border-bottom[^"]*">Post team updates</a>`)
    );
    expect(text).toContain(`Post team updates: https://ui.example.com/teams/team-acme?post=news&${TEXT_UTM}`);
    const lines = text.split('\n');
    const at = (start: string) => lines.findIndex((line) => line.startsWith(start));
    expect(at('Keep your team profile up to date:')).toBeLessThan(at('Post team updates:'));
    expect(at('Post team updates:')).toBeLessThan(at('See who viewed Acme:'));
  });

  it('keeps "Post team updates" while the viewers page is off', () => {
    const { html, text } = f1Email(args({ viewersPageEnabled: false }));
    expect(html).toContain('>Post team updates</a>');
    expect(text).toContain('Post team updates: https://ui.example.com/teams/team-acme?post=news&');
  });

  it('names no viewer: only counts and labels (LAB-3534 R5)', () => {
    const { html, text, subject, preheader } = f1Email(args());
    for (const part of [html, text, subject, preheader]) {
      expect(part).not.toMatch(/Daniel|Okoye|memberUid|\/members\//);
    }
    expect(Object.keys(args()).sort()).toEqual(
      ['investorCount', 'leadName', 'missing', 'roleMixLabel', 'team', 'viewerCount', 'viewersPageEnabled'].sort()
    );
  });

  it('leaves out the viewers link and its note while the page is off', () => {
    const { html, text } = f1Email(args({ viewersPageEnabled: false }));
    expect(html).not.toContain('See who viewed');
    expect(html).not.toContain('/viewers');
    expect(html).not.toContain('Who they are is on LabOS');
    expect(text).not.toContain('See who viewed');
    expect(text).not.toContain('Who they are is on LabOS');
    expect(html).toContain('Keep your team profile up to date');
  });

  it('escapes the team name and keeps it on one line', () => {
    const email = f1Email(args({ team: { uid: 'x', name: 'A <b>&\nCo' } }));
    expect(email.subject).toBe('5 people viewed A <b>& Co in the last 2 weeks');
    expect(email.html).toContain('A &lt;b&gt;&amp; Co’s profile');
    expect(email.html).not.toContain('<b>&');
  });

  it('greets "there" when the lead has no name', () => {
    expect(visible(f1Email(args({ leadName: '  ' })).html)).toContain('Hi there,');
  });

  it('has the text version in the same order', () => {
    const { text } = f1Email(args());
    expect(text).toContain('\n5 viewers in the last 2 weeks\n1 investor · 2 founders · 2 engineers\n');
    expect(text.split('\n').slice(0, 5)).toEqual([
      'Your team in the last 2 weeks',
      '',
      'Hi Maria,',
      '',
      '5 people viewed Acme’s profile in the last 2 weeks, and one of them is an investor. Make sure what they see is up to date: company description, events you’re going to, and any deal for network teams.',
    ]);
  });
});
