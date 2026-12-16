import { TEAM_UPDATE_ROWS } from 'libs/contracts/src/schema/team-update-email';
import { f1Email, f1Links } from '../team-viewers/team-viewers-email';
import { TEAM_UPDATE_ICONS, teamUpdateEmail, teamUpdateRows, type TeamUpdateEmailArgs } from './team-update-email';

const UTM = 'utm_source=activation_email&utm_medium=email&utm_campaign=team_update';
const VIEWS = { viewerCount: 5, investorCount: 1, roleMixLabel: '1 investor · 2 founders · 2 outside the network' };
const EVENTS = '- Add your team’s events. Add an event your team hosts, speaks at or joins.';
const POST_NEWS =
  '- Post news. Want to share something? Post it on the news feed. It can be part of the next LabOS digest that goes to all subscribers.';

const args = (over: Partial<TeamUpdateEmailArgs> = {}): TeamUpdateEmailArgs => ({
  team: { uid: 't1', name: 'Acme' },
  lead: { uid: 'm1', name: 'Maria Silva' },
  views: VIEWS,
  todos: { 'focus-areas': true, deal: true },
  viewersPageEnabled: true,
  ...over,
});

/** The row links of the HTML, as [title, path], without the host and the UTM. */
const rowLinks = (html: string) =>
  [...html.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => [
    m[2],
    m[1]
      .replace(/&amp;/g, '&')
      .replace(new RegExp(`[?&]${UTM}`), '')
      .replace('https://ui.example.com', ''),
  ]);

describe('the "update your team" email (LAB-3606, LAB-3640)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('shows the views block, the rows in order, the button and the viewers link, each link with the UTM', () => {
    const { text } = teamUpdateEmail(args());
    expect(text).toBe(
      [
        'Hi Maria,',
        '',
        '5 people viewed Acme’s profile in the last 2 weeks. Make sure what they see is up to date.',
        '',
        '5 viewers in the last 2 weeks',
        '1 investor · 2 founders · 2 outside the network',
        '',
        'Reach more of the network: add what’s missing to Acme’s profile:',
        '- Add focus areas. Show what your team works on.',
        `  https://ui.example.com/teams/t1?${UTM}`,
        '- Add a deal for network teams. Increase your product’s reach with a deal, like 10% off.',
        `  https://ui.example.com/deals?${UTM}`,
        EVENTS,
        `  https://ui.example.com/teams/t1?${UTM}#events`,
        POST_NEWS,
        `  https://ui.example.com/teams/t1?post=news&${UTM}`,
        '',
        `Keep your team profile up to date: https://ui.example.com/teams/t1?${UTM}`,
        `See who viewed Acme: https://ui.example.com/teams/t1/viewers?${UTM}`,
      ].join('\n')
    );
  });

  it('has the same titles, details and links in the HTML', () => {
    const { html } = teamUpdateEmail(args());
    expect(rowLinks(html)).toEqual([
      ['Add focus areas', '/teams/t1'],
      ['Add a deal for network teams', '/deals'],
      ['Add your team’s events', '/teams/t1#events'],
      ['Post news', '/teams/t1?post=news'],
      ['Keep your team profile up to date', '/teams/t1'],
      ['See who viewed Acme', '/teams/t1/viewers'],
    ]);
    for (const part of [
      'Reach more of the network: add what’s missing to Acme’s profile',
      '5 viewers in the last 2 weeks',
      'Increase your product’s reach with a deal, like 10% off.',
      'Add an event your team hosts, speaks at or joins.',
      'Want to share something? Post it on the news feed. It can be part of the next LabOS digest that goes to all subscribers.',
    ]) {
      expect(html).toContain(part);
    }
  });

  it('links "Post news" to the team page with ?post=news (F1’s Post news form), then the UTM, and no hash', () => {
    const { html, text } = teamUpdateEmail(args({ todos: {} }));
    const href = `https://ui.example.com/teams/t1?post=news&${UTM}`;
    expect(text).toContain(`${POST_NEWS}\n  ${href}\n`);
    expect(html).toContain(`<a href="${href.replace(/&/g, '&amp;')}"`);
    // The same form F1 opens; only the campaign differs.
    expect(href.split('&')[0]).toBe(f1Links('t1').postNews.split('&')[0]);
  });

  it('uses F1’s subject and preheader with the views block', () => {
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
  });

  it('has the events and post news rows when no other rule applies: there is always a rows card', () => {
    const { subject, html, text } = teamUpdateEmail(args({ todos: {} }));
    expect(subject).toBe('5 people viewed Acme in the last 2 weeks');
    expect(text).toBe(
      [
        'Hi Maria,',
        '',
        '5 people viewed Acme’s profile in the last 2 weeks. Make sure what they see is up to date.',
        '',
        '5 viewers in the last 2 weeks',
        '1 investor · 2 founders · 2 outside the network',
        '',
        'Reach more of the network: add what’s missing to Acme’s profile:',
        EVENTS,
        `  https://ui.example.com/teams/t1?${UTM}#events`,
        POST_NEWS,
        `  https://ui.example.com/teams/t1?post=news&${UTM}`,
        '',
        `Keep your team profile up to date: https://ui.example.com/teams/t1?${UTM}`,
        `See who viewed Acme: https://ui.example.com/teams/t1/viewers?${UTM}`,
      ].join('\n')
    );
    expect(rowLinks(html).map(([title]) => title)).toEqual([
      'Add your team’s events',
      'Post news',
      'Keep your team profile up to date',
      'See who viewed Acme',
    ]);
  });

  it('never has an Office Hours row, also with the old Office Hours key', () => {
    const todos = { 'focus-areas': true, deal: true, 'office-hours': { viewerCount: 3 } } as never;
    expect(teamUpdateRows(todos)).toEqual(['focus-areas', 'deal', 'events', 'post-news']);
    const { html, text } = teamUpdateEmail(args({ todos }));
    for (const body of [html, text]) {
      expect(body).not.toMatch(/Office Hours|viewed your profile|\/members\/|clock/);
    }
    expect(TEAM_UPDATE_ROWS).toEqual(['focus-areas', 'deal', 'events', 'post-news']);
    expect(Object.keys(TEAM_UPDATE_ICONS).sort()).toEqual([...TEAM_UPDATE_ROWS].sort());
  });

  it('greets a lead without a name', () => {
    expect(teamUpdateEmail(args({ lead: { uid: 'm1', name: null } })).text).toContain('Hi there,');
  });

  it('escapes names in the HTML', () => {
    const { html } = teamUpdateEmail(args({ team: { uid: 't1', name: 'A<b>' }, lead: { uid: 'm1', name: '<i>' } }));
    expect(html).not.toMatch(/<(b|i)>/);
    expect(html).toContain('viewed A&lt;b&gt;’s profile');
  });

  it.each([
    ['Acme', 'Acme’s'],
    ['Protocol Labs', 'Protocol Labs’'],
    ['ATLAS', 'ATLAS’'],
    ['Labs\n', 'Labs’'],
  ])('has every "{Team}’s" in the possessive: %j', (name, possessive) => {
    const { html, text } = teamUpdateEmail(args({ team: { uid: 't1', name } }));
    expect(html).toContain(` viewed ${possessive} profile in the last 2 weeks.`);
    expect(text).toContain(`5 people viewed ${possessive} profile in the last 2 weeks.`);
    expect(html).toContain(`>Reach more of the network: add what’s missing to ${possessive} profile</p>`);
    expect(text).toContain(`Reach more of the network: add what’s missing to ${possessive} profile:`);
  });

  it('has both card titles in Inter 16/24 medium, as F1’s card (Polina’s Figma update)', () => {
    const titleStyle = (html: string, title: string) => new RegExp(`<p style="([^"]+)">${title}</p>`).exec(html)?.[1];
    const { html } = teamUpdateEmail(args());
    const medium =
      'font-family: Inter, Arial, Helvetica, sans-serif; font-size: 16px; line-height: 24px; font-weight: 500; letter-spacing: -0.3px; color: #000000;';
    expect(titleStyle(html, '5 viewers in the last 2 weeks')).toContain(medium);
    expect(titleStyle(html, 'Reach more of the network: add what’s missing to Acme’s profile')).toContain(medium);
    const f1 = f1Email({
      team: { uid: 't1', name: 'Acme' },
      leadName: 'Maria Silva',
      ...VIEWS,
      missing: [],
      viewersPageEnabled: true,
    });
    expect(titleStyle(f1.html, '5 viewers in the last 2 weeks')).toContain(medium);
  });

  it('starts each row with its 20px icon from the directory domain, 2px down, then a 12px gap', () => {
    const { html } = teamUpdateEmail(args());
    const rows = [
      ...html.matchAll(
        /<td width="20" valign="top" style="([^"]+)">\s*<img src="([^"]+)" ([^>]+)\/>\s*<\/td>\s*<td [^>]*style="([^"]+)">\s*<p[^>]*><a[^>]*>([^<]+)<\/a>/g
      ),
    ];
    expect(rows.map((m) => [m[5], m[2]])).toEqual([
      ['Add focus areas', 'https://ui.example.com/images/email/email-icon-target@3x.png'],
      ['Add a deal for network teams', 'https://ui.example.com/images/email/email-icon-tag@3x.png'],
      ['Add your team’s events', 'https://ui.example.com/images/email/email-icon-calendar-blank@3x.png'],
      // The digest's megaphone, an 80x80 PNG already on production, drawn at 20x20 like the others.
      ['Post news', 'https://ui.example.com/images/email/email-icon-megaphone@2x.png'],
    ]);
    for (const [, cell, , img, text] of rows) {
      expect(cell).toBe('width: 20px; padding-top: 16px;');
      expect(img).toBe(
        'width="20" height="20" alt="" style="display: block; width: 20px; height: 20px; border: 0; outline: none; text-decoration: none;" '
      );
      expect(text).toBe('padding-top: 14px; padding-left: 12px; text-align: left;');
    }
    expect(html).not.toContain('border-radius: 10px; font-size: 0;');
  });

  it('has the row titles in semibold on the link itself, on a 24px line, underlined and in the link color', () => {
    const { html } = teamUpdateEmail(args());
    const styles = ['Add focus areas', 'Add a deal for network teams', 'Add your team’s events', 'Post news'].map(
      (title) => new RegExp(`<a href="[^"]+" style="([^"]+)">${title}</a>`).exec(html)?.[1]
    );
    for (const style of styles) {
      expect(style).toContain('font-size: 15px; line-height: 24px; font-weight: 600;');
      expect(style).toContain('color: #1b4dff; text-decoration: none; border-bottom: 1px solid #1b4dff;');
    }
  });

  it('lists the rows in the email’s order: focus areas and deal when their rule applies, events and post news always', () => {
    expect(teamUpdateRows(args().todos)).toEqual(['focus-areas', 'deal', 'events', 'post-news']);
    expect(teamUpdateRows({ deal: true })).toEqual(['deal', 'events', 'post-news']);
    expect(teamUpdateRows({ 'focus-areas': true })).toEqual(['focus-areas', 'events', 'post-news']);
    expect(teamUpdateRows({})).toEqual(['events', 'post-news']);
  });
});
