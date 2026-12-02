import { f1Email, type F1EmailArgs } from './team-viewers-email';

const args = (over: Partial<F1EmailArgs> = {}): F1EmailArgs => ({
  team: { uid: 'team-acme', name: 'Acme' },
  leadName: 'Maria Lopez',
  viewerCount: 3,
  investorCount: 1,
  roleMixLabel: '1 investor · 1 founder · 1 engineer',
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
    expect(email.subject).toBe('3 people viewed Acme this month');
    expect(email.preheader).toBe('One of them is an investor. Make sure what they see is current.');
    const text = visible(email.html);
    expect(text).toContain('Your team this month');
    expect(text).toContain('Hi Maria,');
    expect(text).toContain(
      '3 people viewed Acme’s profile this month, and one of them is an investor. Make sure what they see is up to date: company description, events you’re going to, and any deal for network teams.'
    );
    expect(email.html).toContain('<strong style="font-weight: 700;">3 people</strong>');
    expect(text).toContain('3 viewers this month 1 investor · 1 founder · 1 engineer');
    expect(text).toContain('Missing from your team profile Focus areas · Events · Deals');
    expect(text).toContain('Keep your team profile up to date');
    expect(text).toContain('See who viewed Acme');
    expect(text).toContain('Who they are is on LabOS, not in this email.');
  });

  it('puts the blocks in the Figma order', () => {
    const text = visible(f1Email(args()).html);
    const order = [
      'Your team this month',
      'Hi Maria,',
      '3 people viewed',
      '3 viewers this month',
      'Missing from your team profile',
      'Keep your team profile up to date',
      'See who viewed Acme',
      'Who they are is on LabOS',
    ].map((part) => text.indexOf(part));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('says how many investors when there are several', () => {
    const email = f1Email(args({ investorCount: 2 }));
    expect(email.preheader).toBe('2 of them are investors. Make sure what they see is current.');
    expect(visible(email.html)).toContain('viewed Acme’s profile this month, and 2 of them are investors. Make sure');
  });

  it('drops the investor clause from the body and the preheader with no investor', () => {
    const email = f1Email(args({ investorCount: 0, roleMixLabel: '2 founders · 1 engineer' }));
    expect(email.preheader).toBe('Make sure what they see is current.');
    expect(visible(email.html)).toContain('3 people viewed Acme’s profile this month. Make sure what they see');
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
    expect(html).toMatch(new RegExp(`href="https://ui.example.com/events/all\\?${UTM}"[^>]*>events</a>`));
    expect(html).toMatch(new RegExp(`href="https://ui.example.com/deals\\?${UTM}"[^>]*>deal</a>`));
    expect(text).toContain(
      `Keep your team profile up to date: https://ui.example.com/teams/team-acme?edit=profile&${TEXT_UTM}`
    );
    expect(text).toContain(`See who viewed Acme: https://ui.example.com/teams/team-acme/viewers?${TEXT_UTM}`);
    expect(text).toContain(`Events: https://ui.example.com/events/all?${TEXT_UTM}`);
    expect(text).toContain(`Deals: https://ui.example.com/deals?${TEXT_UTM}`);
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
    expect(email.subject).toBe('3 people viewed A <b>& Co this month');
    expect(email.html).toContain('A &lt;b&gt;&amp; Co’s profile');
    expect(email.html).not.toContain('<b>&');
  });

  it('greets "there" when the lead has no name', () => {
    expect(visible(f1Email(args({ leadName: '  ' })).html)).toContain('Hi there,');
  });

  it('has the text version in the same order', () => {
    const { text } = f1Email(args());
    expect(text.split('\n').slice(0, 5)).toEqual([
      'Your team this month',
      '',
      'Hi Maria,',
      '',
      '3 people viewed Acme’s profile this month, and one of them is an investor. Make sure what they see is up to date: company description, events you’re going to, and any deal for network teams.',
    ]);
  });
});
