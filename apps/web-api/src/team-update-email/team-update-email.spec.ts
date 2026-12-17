import { TEAM_UPDATE_ROWS } from 'libs/contracts/src/schema/team-update-email';
import { f1Email, f1Links } from '../team-viewers/team-viewers-email';
import {
  TEAM_UPDATE_ICONS,
  teamUpdateEmail,
  teamUpdateRows,
  type TeamUpdateCard,
  type TeamUpdateEmailArgs,
} from './team-update-email';
import type { TeamUpdateEvent } from './team-update-email.event';

const UTM = 'utm_source=activation_email&utm_medium=email&utm_campaign=team_update';
const UI = 'https://ui.example.com';
const VIEWS = {
  viewerCount: 5,
  investorCount: 1,
  roleMixLabel: '1 investor · 1 founder · 1 engineer · 2 outside the network',
};
const EVENT: TeamUpdateEvent = {
  uid: 'ev 1',
  name: 'FIL Dev Summit',
  city: 'Lisbon',
  startDate: new Date('2026-12-21T09:00:00Z'),
  endDate: new Date('2026-12-23T18:00:00Z'),
  isAllDay: false,
  timezone: 'Europe/Lisbon',
};

/** The role mix in the HTML: each item's words joined by non-breaking spaces, so a phone breaks only at " · ". */
const MIX_HTML = '1&nbsp;investor · 1&nbsp;founder · 1&nbsp;engineer · 2&nbsp;outside&nbsp;the&nbsp;network';

const args = (over: Partial<TeamUpdateEmailArgs> = {}): TeamUpdateEmailArgs => ({
  team: { uid: 't1', name: 'Acme' },
  lead: { uid: 'm1', name: 'Maria Silva' },
  views: VIEWS,
  todos: { 'focus-areas': true, deal: true },
  viewersPageEnabled: true,
  event: EVENT,
  ...over,
});

/** Every link of the HTML as [text, href], `&amp;` read back. */
const links = (html: string) =>
  [...html.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => [m[2], m[1].replace(/&amp;/g, '&')]);

/** The cards of the HTML, in order: [icon file, title, detail HTML]. */
const cards = (html: string) =>
  [
    ...html.matchAll(
      /<img src="https:\/\/ui\.example\.com\/images\/email\/([^"]+)"[^>]*\/>\s*<\/td>\s*<td [^>]*>\s*<p style="[^"]+">(?:<a [^>]+>)?([^<]+)(?:<\/a>)?<\/p>(?:\s*<p style="[^"]+">(.*?)<\/p>)?/g
    ),
  ].map((m) => [m[1], m[2], m[3] ?? null]);

describe('the "update your team" email (LAB-3606, LAB-3640, LAB-3661 layout)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = UI;
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('has the heading, the line, the button, then every card in order, in the text version', () => {
    expect(teamUpdateEmail(args()).text).toBe(
      [
        '5 people viewed Acme’s profile',
        '',
        'Hi Maria, that’s in the last 2 weeks. Keep what they see up to date.',
        '',
        `Keep your team profile up to date: ${UI}/teams/t1?${UTM}`,
        '',
        '- See who viewed Acme',
        '  1 investor · 1 founder · 1 engineer · 2 outside the network',
        `  ${UI}/teams/t1/viewers?${UTM}`,
        '- Add focus areas',
        '  Show what your team works on.',
        `  ${UI}/teams/t1?${UTM}`,
        '- Add a deal for network teams',
        '  Increase your product’s reach with a deal, like 10% off.',
        `  ${UI}/deals?${UTM}`,
        '- Add events you’re going to',
        '  FIL Dev Summit is in Lisbon on Dec 21–23.',
        `  ${UI}/events/all?event=ev%201&${UTM}`,
        '- Post team news',
        '  Share a launch, hire or milestone with the network.',
        `  ${UI}/teams/t1?post=news&${UTM}`,
      ].join('\n')
    );
  });

  it('has the same order, titles, details, icons and links in the HTML', () => {
    const { html } = teamUpdateEmail(args());
    expect(cards(html)).toEqual([
      ['email-icon-eye-duo@3x.png', 'See who viewed Acme', MIX_HTML],
      ['email-icon-target-duo@3x.png', 'Add focus areas', 'Show what your team works on.'],
      [
        'email-icon-seal-percent-duo@3x.png',
        'Add a deal for network teams',
        'Increase your product’s reach with a deal, like 10% off.',
      ],
      [
        'email-icon-calendar-dots@3x.png',
        'Add events you’re going to',
        'FIL Dev Summit is in Lisbon on <span style="white-space: nowrap;">Dec 21–23.</span>',
      ],
      ['email-icon-megaphone-duo@3x.png', 'Post team news', 'Share a launch, hire or milestone with the network.'],
    ]);
    expect(links(html)).toEqual([
      ['Keep your team profile up to date', `${UI}/teams/t1?${UTM}`],
      ['See who viewed Acme', `${UI}/teams/t1/viewers?${UTM}`],
      ['Add focus areas', `${UI}/teams/t1?${UTM}`],
      ['Add a deal for network teams', `${UI}/deals?${UTM}`],
      ['Add events you’re going to', `${UI}/events/all?event=ev%201&${UTM}`],
      ['Post team news', `${UI}/teams/t1?post=news&${UTM}`],
    ]);
    expect(html.indexOf('5 people viewed Acme’s profile')).toBeLessThan(html.indexOf('Hi Maria, that’s in'));
    expect(html.indexOf('Hi Maria, that’s in')).toBeLessThan(html.indexOf('Keep your team profile up to date'));
    expect(html.indexOf('Keep your team profile up to date')).toBeLessThan(html.indexOf('email-icon-eye-duo'));
  });

  it('puts the UTM on every link, after the query and before any hash, and no link without it', () => {
    for (const email of [teamUpdateEmail(args()), teamUpdateEmail(args({ todos: {}, event: null }))]) {
      const hrefs = [
        ...links(email.html).map(([, href]) => href),
        ...[...email.text.matchAll(/https:\/\/\S+/g)].map((m) => m[0]),
      ];
      expect(hrefs.length).toBeGreaterThan(4);
      for (const href of hrefs) {
        expect(href).toMatch(new RegExp(`^${UI}/[^#]*[?&]${UTM}(#|$)`));
      }
    }
  });

  it('shows focus areas and the deal only when their rule applies; viewers, events and post news always', () => {
    const titles = (todos: TeamUpdateEmailArgs['todos']) =>
      cards(teamUpdateEmail(args({ todos })).html).map((c) => c[1]);
    expect(titles({})).toEqual(['See who viewed Acme', 'Add events you’re going to', 'Post team news']);
    expect(titles({ deal: true })).toEqual([
      'See who viewed Acme',
      'Add a deal for network teams',
      'Add events you’re going to',
      'Post team news',
    ]);
    expect(titles({ 'focus-areas': true })).toEqual([
      'See who viewed Acme',
      'Add focus areas',
      'Add events you’re going to',
      'Post team news',
    ]);
    expect(teamUpdateRows({})).toEqual(['events', 'post-news']);
    expect(teamUpdateRows({ 'focus-areas': true, deal: true })).toEqual(['focus-areas', 'deal', 'events', 'post-news']);
  });

  it('has the static events line and links the All Events page when there is no upcoming event', () => {
    const { html, text } = teamUpdateEmail(args({ todos: {}, event: null }));
    expect(cards(html)[1]).toEqual([
      'email-icon-calendar-dots@3x.png',
      'Add events you’re going to',
      'Add an event your team hosts, speaks at or joins.',
    ]);
    expect(links(html)).toContainEqual(['Add events you’re going to', `${UI}/events/all?${UTM}`]);
    expect(text).toContain(
      `- Add events you’re going to\n  Add an event your team hosts, speaks at or joins.\n  ${UI}/events/all?${UTM}\n`
    );
  });

  it('escapes the event’s name and city, and its uid in the link', () => {
    const event = { ...EVENT, uid: 'a&b', name: 'R&D <Summit>', city: 'São "Paulo"' };
    const { html, text } = teamUpdateEmail(args({ event }));
    expect(html).toContain('R&amp;D &lt;Summit&gt; is in São &quot;Paulo&quot; on ');
    expect(html).not.toContain('<Summit>');
    expect(links(html)).toContainEqual(['Add events you’re going to', `${UI}/events/all?event=a%26b&${UTM}`]);
    expect(text).toContain('  R&D <Summit> is in São "Paulo" on Dec 21–23.\n');
  });

  it('keeps the viewers card with the page off: "Who viewed {Team}" as plain text in the text colour, no link', () => {
    const { html, text } = teamUpdateEmail(args({ viewersPageEnabled: false }));
    expect(cards(html)[0]).toEqual(['email-icon-eye-duo@3x.png', 'Who viewed Acme', MIX_HTML]);
    expect(html).not.toMatch(/\/viewers|See who viewed/);
    expect(text).not.toMatch(/\/viewers|See who viewed/);
    expect(text).toContain(`- Who viewed Acme\n  ${VIEWS.roleMixLabel}\n- Add focus areas`);
    expect(html).toMatch(
      /<p style="margin: 0; font-family: Inter, Arial, Helvetica, sans-serif; font-size: 16px; line-height: 24px; font-weight: 600; color: #000000;">Who viewed Acme<\/p>/
    );
  });

  it('keeps each role-mix item on one line in the HTML, with plain spaces in the text, escaped', () => {
    const views = { ...VIEWS, roleMixLabel: '2 R&D leads · 1 founder · 3 outside the network' };
    const { html, text } = teamUpdateEmail(args({ views }));
    expect(cards(html)[0][2]).toBe('2&nbsp;R&amp;D&nbsp;leads · 1&nbsp;founder · 3&nbsp;outside&nbsp;the&nbsp;network');
    expect(text).toContain('\n  2 R&D leads · 1 founder · 3 outside the network\n');
    // Only the viewers card: the other lines wrap as usual.
    expect(html).toContain('>Show what your team works on.</p>');
  });

  it('draws each card as in the mockup: grey, 20px 24px padding, a 40px icon in the middle, 16px before the text', () => {
    const { html } = teamUpdateEmail(args());
    const cells = [...html.matchAll(/<td class="email-card" ([^>]+)>/g)].map((m) => m[1]);
    expect(cells).toHaveLength(5);
    for (const cell of cells) {
      expect(cell).toBe(
        'bgcolor="#f9fafb" align="left" style="background-color: #f9fafb; border-radius: 10px; padding: 20px 24px; text-align: left;"'
      );
    }
    const icons = [
      ...html.matchAll(
        /<td width="40" valign="middle" style="width: 40px;">\s*<img src="[^"]+" ([^>]+)\/>\s*<\/td>\s*<td ([^>]+)>/g
      ),
    ];
    expect(icons).toHaveLength(5);
    for (const [, img, text] of icons) {
      expect(img).toBe(
        'width="40" height="40" alt="" style="display: block; width: 40px; height: 40px; border: 0; outline: none; text-decoration: none;" '
      );
      expect(text).toBe('valign="middle" align="left" style="padding-left: 16px; text-align: left;"');
    }
    // 24px under the button, then five cards 12px apart.
    const gap = /<\/table>\n<table [^\n]+<td height="(\d+)"[^\n]+\n<table [^\n]+>\n  <tr>\n    <td class="email-card"/g;
    expect([...html.matchAll(gap)].map((m) => m[1])).toEqual(['24', '12', '12', '12', '12']);
  });

  it('has blue 16/24 semibold titles with no underline or rule, and 14/22 details 4px under them', () => {
    const { html } = teamUpdateEmail(args());
    const titleStyle =
      'font-family: Inter, Arial, Helvetica, sans-serif; font-size: 16px; line-height: 24px; font-weight: 600; color: #1b4dff; text-decoration: none;';
    for (const title of ['See who viewed Acme', 'Add focus areas', 'Post team news']) {
      expect(new RegExp(`<a href="[^"]+" style="([^"]+)">${title}</a>`).exec(html)?.[1]).toBe(titleStyle);
    }
    expect(html).not.toContain('border-bottom');
    expect(html).toContain(
      '<p style="margin: 4px 0 0 0; font-family: Inter, Arial, Helvetica, sans-serif; font-size: 14px; line-height: 22px; font-weight: 400; color: #455468;">Show what your team works on.</p>'
    );
  });

  it('has the heading in 28/36 semibold and the line in 16/24, left-aligned, and a left-aligned button', () => {
    const { html } = teamUpdateEmail(args());
    expect(html).toContain(
      '<p style="margin: 0; font-family: Inter, Arial, Helvetica, sans-serif; font-size: 28px; line-height: 36px; font-weight: 600; letter-spacing: -0.8px; color: #000000; text-align: left;">5 people viewed Acme’s&nbsp;profile</p>'
    );
    expect(html).toContain(
      '<p style="margin: 0; font-family: Inter, Arial, Helvetica, sans-serif; font-size: 16px; line-height: 24px; font-weight: 400; color: #000000; text-align: left;">Hi Maria, that’s in the last 2 weeks. Keep what they see up to date.</p>'
    );
    expect(html).toContain(
      '<table role="presentation" class="email-button-full" cellpadding="0" cellspacing="0" border="0" style="margin: 0;">'
    );
    // The mockup's button, about 256x40: padding 9px 19px and tracking -0.2px (the shared one has 10px 20px, none).
    expect(html).toContain(
      'style="display: inline-block; padding: 9px 19px; font-family: Inter, Arial, Helvetica, sans-serif; font-size: 14px; line-height: 20px; font-weight: 500; letter-spacing: -0.2px; color: #ffffff; text-decoration: none; border-radius: 8px;">Keep your team profile up to date</a>'
    );
    expect(html).toContain('<td class="email-pad-wide" align="left" style="padding: 16px 60px 32px 60px;">');
    expect(html).not.toContain('text-align: center');
    // Only the button's own cell centres its text.
    expect(html.match(/align="center"/g)).toEqual(['align="center"']);
    expect(html).toContain('<td align="center" bgcolor="#1b4dff"');
    // No text in 700: the runner loads no Inter 700.
    expect(html).not.toContain('font-weight: 700');
  });

  it('has no second button, no old viewers card and no "Reach more of the network" heading', () => {
    const { html, text } = teamUpdateEmail(args());
    for (const body of [html, text]) {
      expect(body).not.toMatch(
        /Reach more of the network|viewers in the last 2 weeks|Hi Maria,\n|Post news\.|Add your team’s events/
      );
    }
    expect(html).not.toContain('border: 1px solid #1b4dff');
    expect(links(html).filter(([text]) => text === 'See who viewed Acme')).toHaveLength(1);
  });

  it('links "Post team news" to the team page with ?post=news (F1’s Post news form), then the UTM, and no hash', () => {
    const href = `${UI}/teams/t1?post=news&${UTM}`;
    expect(links(teamUpdateEmail(args()).html)).toContainEqual(['Post team news', href]);
    expect(href.split('&')[0]).toBe(f1Links('t1').postNews.split('&')[0]);
  });

  it('keeps F1’s subject and preheader', () => {
    for (const investorCount of [0, 1, 2]) {
      const f1 = f1Email({
        team: { uid: 't1', name: 'Acme' },
        leadName: 'Maria',
        viewerCount: 5,
        investorCount,
        roleMixLabel: '',
        missing: [],
        viewersPageEnabled: true,
      });
      const email = teamUpdateEmail(args({ views: { ...VIEWS, investorCount } }));
      expect([email.subject, email.preheader]).toEqual([f1.subject, f1.preheader]);
    }
    expect(teamUpdateEmail(args()).subject).toBe('5 people viewed Acme in the last 2 weeks');
  });

  it('greets a lead without a name as "there"', () => {
    const { html, text } = teamUpdateEmail(args({ lead: { uid: 'm1', name: null } }));
    expect(text).toContain('\nHi there, that’s in the last 2 weeks. Keep what they see up to date.\n');
    expect(html).toContain('>Hi there, that’s in the last 2 weeks.');
  });

  it('escapes names in the HTML', () => {
    const { html } = teamUpdateEmail(args({ team: { uid: 't1', name: 'A<b>' }, lead: { uid: 'm1', name: '<i>' } }));
    expect(html).not.toMatch(/<(b|i)>/);
    expect(html).toContain('5 people viewed A&lt;b&gt;’s&nbsp;profile');
    expect(html).toContain('Hi &lt;i&gt;, that’s');
    expect(html).toContain('>See who viewed A&lt;b&gt;</a>');
  });

  it.each([
    ['Acme', 'Acme’s', 'Acme'],
    ['Protocol Labs', 'Protocol Labs’', 'Protocol Labs'],
    ['ATLAS', 'ATLAS’', 'ATLAS'],
    ['Labs\n', 'Labs’', 'Labs'],
  ])('has the heading in the possessive: %j', (name, possessive, plain) => {
    const { html, text } = teamUpdateEmail(args({ team: { uid: 't1', name } }));
    // "profile" stays with the name on a phone; the text version has a plain space.
    expect(html).toContain(`>5 people viewed ${possessive}&nbsp;profile</p>`);
    expect(text.split('\n')[0]).toBe(`5 people viewed ${possessive} profile`);
    expect(text).toContain(`- See who viewed ${plain}\n`);
  });

  it('has an icon for every card and never an Office Hours card, also with the old Office Hours key', () => {
    const todos = { 'focus-areas': true, deal: true, 'office-hours': { viewerCount: 3 } } as never;
    expect(teamUpdateRows(todos)).toEqual(['focus-areas', 'deal', 'events', 'post-news']);
    const { html, text } = teamUpdateEmail(args({ todos }));
    for (const body of [html, text]) {
      expect(body).not.toMatch(/Office Hours|viewed your profile|\/members\/|clock/);
    }
    expect(Object.keys(TEAM_UPDATE_ICONS).sort()).toEqual(
      (['viewers', ...TEAM_UPDATE_ROWS] as TeamUpdateCard[]).sort()
    );
  });
});
