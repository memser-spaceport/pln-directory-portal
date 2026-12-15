import { f1Email } from '../team-viewers/team-viewers-email';
import { teamUpdateEmail, teamUpdateRows, type TeamUpdateEmailArgs } from './team-update-email';

const UTM = 'utm_source=activation_email&utm_medium=email&utm_campaign=team_update';
const VIEWS = { viewerCount: 5, investorCount: 1, roleMixLabel: '1 investor · 2 founders · 2 outside the network' };

const args = (over: Partial<TeamUpdateEmailArgs> = {}): TeamUpdateEmailArgs => ({
  team: { uid: 't1', name: 'Acme' },
  lead: { uid: 'm1', name: 'Maria Silva' },
  views: VIEWS,
  todos: {
    'focus-areas': true,
    'office-hours': { viewerCount: 3 },
    events: { name: 'FIL Dev Summit', place: 'Lisbon', dates: 'Dec 9–11' },
    deal: true,
  },
  viewersPageEnabled: true,
  ...over,
});

describe('the "update your team" email (LAB-3606)', () => {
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
        '- Set up Office Hours. 3 members viewed your profile this month.',
        `  https://ui.example.com/members/m1?${UTM}`,
        '- Add a deal for network teams. Increase your product’s reach with a deal, like 10% off.',
        `  https://ui.example.com/deals?${UTM}`,
        '- Add events you’re going to. FIL Dev Summit is in Lisbon on Dec 9–11.',
        `  https://ui.example.com/teams/t1?${UTM}#events`,
        '',
        `Keep your team profile up to date: https://ui.example.com/teams/t1?${UTM}`,
        `See who viewed Acme: https://ui.example.com/teams/t1/viewers?${UTM}`,
      ].join('\n')
    );
  });

  it('has the same titles, details and links in the HTML', () => {
    const { html } = teamUpdateEmail(args());
    const links = [...html.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => [
      m[2],
      m[1].replace(/&amp;/g, '&').replace(`?${UTM}`, '').replace('https://ui.example.com', ''),
    ]);
    expect(links).toEqual([
      ['Add focus areas', '/teams/t1'],
      ['Set up Office Hours', '/members/m1'],
      ['Add a deal for network teams', '/deals'],
      ['Add events you’re going to', '/teams/t1#events'],
      ['Keep your team profile up to date', '/teams/t1'],
      ['See who viewed Acme', '/teams/t1/viewers'],
    ]);
    for (const part of [
      'Reach more of the network: add what’s missing to Acme’s profile',
      '5 viewers in the last 2 weeks',
      '3 members viewed your profile this month.',
      'Increase your product’s reach with a deal, like 10% off.',
    ]) {
      expect(html).toContain(part);
    }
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

  it('has only the views block when there is nothing to do: F1’s subject, no to-do card', () => {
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
        `Keep your team profile up to date: https://ui.example.com/teams/t1?${UTM}`,
        `See who viewed Acme: https://ui.example.com/teams/t1/viewers?${UTM}`,
      ].join('\n')
    );
    expect(html).toContain('5 viewers in the last 2 weeks');
    expect(html).not.toMatch(/Increase your product|email-icon-/);
  });

  it('leaves out the place of an event without one, says "1 member", and greets a lead without a name', () => {
    const { text } = teamUpdateEmail(
      args({
        lead: { uid: 'm1', name: null },
        todos: { events: { name: 'Online\nday', place: null, dates: 'Dec 9' }, 'office-hours': { viewerCount: 1 } },
      })
    );
    expect(text).toContain('Hi there,');
    expect(text).toContain('Online day is on Dec 9.');
    expect(text).toContain('1 member viewed your profile this month.');
  });

  it('escapes names in the HTML', () => {
    const { html } = teamUpdateEmail(
      args({
        team: { uid: 't1', name: 'A<b>' },
        lead: { uid: 'm1', name: '<i>' },
        todos: { events: { name: 'E<u>', place: 'L<s>', dates: 'Dec 9' } },
      })
    );
    expect(html).not.toMatch(/<(b|i|u|s)>/);
    expect(html).toContain('viewed A&lt;b&gt;’s profile');
    expect(html).toContain('E&lt;u&gt; is in L&lt;s&gt; on <span style="white-space: nowrap;">Dec 9.</span>');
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
    expect(rows.map((m) => [m[5], m[2].replace('https://ui.example.com/images/email/', '')])).toEqual([
      ['Add focus areas', 'email-icon-target@3x.png'],
      ['Set up Office Hours', 'email-icon-clock@3x.png'],
      ['Add a deal for network teams', 'email-icon-tag@3x.png'],
      ['Add events you’re going to', 'email-icon-calendar-blank@3x.png'],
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
    const styles = [
      'Add focus areas',
      'Set up Office Hours',
      'Add a deal for network teams',
      'Add events you’re going to',
    ].map((title) => new RegExp(`<a href="[^"]+" style="([^"]+)">${title}</a>`).exec(html)?.[1]);
    for (const style of styles) {
      expect(style).toContain('font-size: 15px; line-height: 24px; font-weight: 600;');
      expect(style).toContain('color: #1b4dff; text-decoration: none; border-bottom: 1px solid #1b4dff;');
    }
  });

  it('lists the rows in the email’s order', () => {
    expect(teamUpdateRows(args().todos)).toEqual(['focus-areas', 'office-hours', 'deal', 'events']);
    expect(teamUpdateRows({})).toEqual([]);
  });
});
