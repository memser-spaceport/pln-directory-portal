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
    expect(text).not.toContain('Your team in the last 2 weeks');
    expect(text.startsWith('Hi Maria,')).toBe(true);
    expect(text).toContain(
      '5 people viewed Acme’s profile in the last 2 weeks. Make sure what they see is up to date: company description, events you’re going to, and any deals, like discounts on your product, for network teams.'
    );
    expect(text).not.toContain('is an investor');
    expect(email.html).toContain('<strong style="font-weight: 700;">5 people</strong>');
    expect(text).toContain('5 viewers in the last 2 weeks 1 investor · 2 founders · 2 engineers');
    expect(text).toContain('Missing from your team profile Focus areas · Events · Deals');
    expect(text).toContain('Keep your team profile up to date');
    expect(text).toContain('See who viewed Acme');
    expect(text).not.toContain('Who they are is on LabOS');
  });

  it('puts the blocks in the Figma order', () => {
    const text = visible(f1Email(args()).html);
    const order = [
      'Hi Maria,',
      '5 people viewed',
      '5 viewers in the last 2 weeks',
      'Missing from your team profile',
      'Keep your team profile up to date',
      'See who viewed Acme',
      'Post team updates',
    ].map((part) => text.indexOf(part));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('says how many investors in the preheader when there are several, never in the body', () => {
    const email = f1Email(args({ investorCount: 2 }));
    expect(email.preheader).toBe('2 of them are investors. Make sure what they see is current.');
    expect(visible(email.html)).not.toContain('are investors');
    expect(email.text).not.toContain('are investors');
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
    expect(html).toContain(`href="https://ui.example.com/teams/team-acme?${UTM}"`);
    expect(html).toContain(`href="https://ui.example.com/teams/team-acme/viewers?${UTM}"`);
    expect(html).toMatch(new RegExp(`href="https://ui.example.com/teams/team-acme\\?${UTM}#events"[^>]*>events</a>`));
    expect(html).toMatch(new RegExp(`href="https://ui.example.com/deals\\?${UTM}"[^>]*>deals</a>`));
    expect(text).toContain(`Keep your team profile up to date: https://ui.example.com/teams/team-acme?${TEXT_UTM}`);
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

  it('offers "Post team updates" as a link under the buttons, in html and text (LAB-3534 R6)', () => {
    const { html, text } = f1Email(args());
    const href = `https://ui.example.com/teams/team-acme?post=news&amp;${UTM}`;
    expect(html).toMatch(
      new RegExp(`<a href="${href.replace(/[?.]/g, '\\$&')}" style="[^"]*border-bottom[^"]*">Post team updates</a>`)
    );
    expect(text).toContain(`Post team updates: https://ui.example.com/teams/team-acme?post=news&${TEXT_UTM}`);
    const lines = text.split('\n');
    const at = (start: string) => lines.findIndex((line) => line.startsWith(start));
    expect(lines.slice(at('Keep your team profile up to date:'))).toEqual([
      `Keep your team profile up to date: https://ui.example.com/teams/team-acme?${TEXT_UTM}`,
      `See who viewed Acme: https://ui.example.com/teams/team-acme/viewers?${TEXT_UTM}`,
      `Post team updates: https://ui.example.com/teams/team-acme?post=news&${TEXT_UTM}`,
    ]);
  });

  it('makes "See who viewed" an outlined button under the primary one, at its width (Figma 13367:2144)', () => {
    const { html } = f1Email(args());
    const viewers = `https://ui.example.com/teams/team-acme/viewers?${UTM}`;
    const esc = (value: string) => value.replace(/[?.]/g, '\\$&');
    // the outlined cell: white fill, 1px #1b4dff border, 8px radius; its link fills it, blue 14/20 medium text
    const cell = new RegExp(
      `<td align="center" bgcolor="#ffffff" style="background-color: #ffffff; border: 1px solid #1b4dff; border-radius: 8px;">\\s*` +
        `<a href="${esc(
          viewers
        )}" style="display: block; padding: 10px 20px; [^"]*font-size: 14px; line-height: 20px; ` +
        `font-weight: 500; letter-spacing: -0.2px; color: #1b4dff;[^"]*">See who viewed Acme</a>`
    );
    expect(html).toMatch(cell);
    expect(html).not.toMatch(/<a [^>]*border-bottom[^>]*>See who viewed/);
    // one column: the primary and the outlined button are rows of the same centred table, 8px apart, both full width
    const stack =
      /<table role="presentation" class="email-button-full" align="center"[^>]*>([\s\S]*?)\n<\/table>/.exec(
        html
      )?.[1] ?? '';
    expect(stack.indexOf('Keep your team profile up to date')).toBeGreaterThan(-1);
    expect(stack.indexOf('Keep your team profile up to date')).toBeLessThan(stack.indexOf('See who viewed Acme'));
    expect(stack).toContain('<td height="8" style="height: 8px;');
    expect(stack.match(/<table role="presentation" width="100%"/g)).toHaveLength(2);
    expect(stack.match(/display: block;/g)).toHaveLength(2);
    // "Post team updates" stays a link, after the buttons
    expect(html.indexOf('>Post team updates</a>')).toBeGreaterThan(html.indexOf('See who viewed Acme</a>'));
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

  it('leaves out the viewers link while the page is off', () => {
    const { html, text } = f1Email(args({ viewersPageEnabled: false }));
    expect(html).not.toContain('See who viewed');
    expect(html).not.toContain('/viewers');
    expect(text).not.toContain('See who viewed');
    expect(html).toContain('Keep your team profile up to date');
    expect(html).not.toContain('bgcolor="#ffffff"');
    expect(text.split('\n').slice(-2)).toEqual([
      `Keep your team profile up to date: https://ui.example.com/teams/team-acme?${TEXT_UTM}`,
      `Post team updates: https://ui.example.com/teams/team-acme?post=news&${TEXT_UTM}`,
    ]);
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
    expect(text.split('\n').slice(0, 3)).toEqual([
      'Hi Maria,',
      '',
      '5 people viewed Acme’s profile in the last 2 weeks. Make sure what they see is up to date: company description, events you’re going to, and any deals, like discounts on your product, for network teams.',
    ]);
  });
});

describe('F1 email with visitors outside the network (LAB-3556)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  const intro = (viewerCount: number, outsideNetworkCount?: number) =>
    f1Email(args({ viewerCount, outsideNetworkCount })).text.split('\n')[2];

  it('names members and visitors outside the network in the intro, and keeps the true count elsewhere', () => {
    const email = f1Email(
      args({ viewerCount: 7, outsideNetworkCount: 2, roleMixLabel: '1 investor · 4 other · 2 outside the network' })
    );
    expect(email.subject).toBe('7 people viewed Acme in the last 2 weeks');
    const text = visible(email.html);
    expect(text).toContain(
      '5 members and 2 visitors outside the network viewed Acme’s profile in the last 2 weeks. Make sure what they see is up to date'
    );
    expect(email.html).toContain(
      '<strong style="font-weight: 700;">5 members and 2 visitors outside the network</strong>'
    );
    expect(text).toContain('7 viewers in the last 2 weeks 1 investor · 4 other · 2 outside the network');
    expect(email.text.split('\n')[2]).toBe(
      '5 members and 2 visitors outside the network viewed Acme’s profile in the last 2 weeks. Make sure what they see is up to date: company description, events you’re going to, and any deals, like discounts on your product, for network teams.'
    );
    expect(email.text).toContain('\n7 viewers in the last 2 weeks\n');
  });

  it('uses singular words and drops the members part when only visitors came', () => {
    expect(intro(4, 1)).toMatch(/^3 members and 1 visitor outside the network viewed Acme’s profile/);
    expect(intro(4, 3)).toMatch(/^1 member and 3 visitors outside the network viewed/);
    expect(intro(3, 3)).toMatch(/^3 visitors outside the network viewed Acme’s profile/);
    expect(intro(1, 1)).toMatch(/^1 visitor outside the network viewed/);
  });

  it('reads exactly as before with no visitor, and with no viewer at all', () => {
    const before = f1Email(args());
    expect(f1Email(args({ outsideNetworkCount: 0 }))).toEqual(before);
    expect(intro(5)).toMatch(/^5 people viewed Acme’s profile/);
    expect(intro(0)).toMatch(/^0 people viewed Acme’s profile/);
  });
});
