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
        'Ways to keep Acme’s profile up to date:',
        '- Add focus areas. Show what your team works on.',
        `  https://ui.example.com/teams/t1?${UTM}`,
        '- Set up Office Hours. 3 members viewed your profile this month.',
        `  https://ui.example.com/members/m1?${UTM}`,
        '- Add a deal for network teams. For example, 10% off your product.',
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
      'Ways to keep Acme’s profile up to date',
      '5 viewers in the last 2 weeks',
      '3 members viewed your profile this month.',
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

  it('counts the rows in the subject without the views block, and has no viewers link', () => {
    const three = teamUpdateEmail(
      args({ views: null, todos: { deal: true, 'focus-areas': true, 'office-hours': { viewerCount: 2 } } })
    );
    expect(three.subject).toBe('3 ways to keep Acme up to date');
    expect(three.preheader).toBe('Add focus areas · Set up Office Hours · Add a deal for network teams');
    expect(three.text).toContain(
      '\nKeep Acme’s profile up to date with 3 quick steps.\n\nAdd to Acme’s profile:\n- Add focus areas.'
    );
    expect(three.html).toContain('>Keep Acme’s profile up to date with 3 quick steps.<');
    const one = teamUpdateEmail(args({ views: null, todos: { deal: true } }));
    expect(one.subject).toBe('1 way to keep Acme up to date');
    expect(one.text).toContain('\nKeep Acme’s profile up to date with one quick step.\n\nAdd to Acme’s profile:\n');
    expect(one.html).toContain('>Keep Acme’s profile up to date with one quick step.<');
    for (const email of [three, one]) {
      expect(email.html).not.toContain('See who viewed');
      expect(email.text).not.toContain('See who viewed');
      expect(email.html).not.toContain('viewers in');
      expect(email.html).toContain('>Add to Acme’s profile<');
      expect(email.html).not.toContain('Ways to keep');
    }
  });

  it('leaves out the to-do card when there is nothing to do, and throws with nothing at all', () => {
    const { html, text } = teamUpdateEmail(args({ todos: {} }));
    for (const part of [html, text]) expect(part).not.toMatch(/Ways to keep|Add to/);
    expect(() => teamUpdateEmail(args({ views: null, todos: {} }))).toThrow('at least one row');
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
        views: null,
        lead: { uid: 'm1', name: '<i>' },
        todos: { events: { name: 'E<u>', place: 'L<s>', dates: 'Dec 9' } },
      })
    );
    expect(html).not.toMatch(/<(b|i|u|s)>/);
    expect(html).toContain('Add to A&lt;b&gt;’s profile');
    expect(html).toContain('E&lt;u&gt; is in L&lt;s&gt; on <span style="white-space: nowrap;">Dec 9.</span>');
  });

  it.each([
    ['Acme', 'Acme’s'],
    ['Protocol Labs', 'Protocol Labs’'],
    ['ATLAS', 'ATLAS’'],
    ['Labs\n', 'Labs’'],
  ])('has every "{Team}’s" in the possessive, with and without the views block: %j', (name, possessive) => {
    const { html, text } = teamUpdateEmail(args({ team: { uid: 't1', name } }));
    expect(html).toContain(`>Ways to keep ${possessive} profile up to date<`);
    expect(html).toContain(` viewed ${possessive} profile in the last 2 weeks.`);
    expect(text).toContain(`\nWays to keep ${possessive} profile up to date:\n`);
    expect(text).toContain(`5 people viewed ${possessive} profile in the last 2 weeks.`);
    const plain = teamUpdateEmail(args({ team: { uid: 't1', name }, views: null, todos: { deal: true } }));
    for (const part of [plain.html, plain.text]) {
      expect(part).toContain(`Keep ${possessive} profile up to date with one quick step.`);
      expect(part).toContain(`Add to ${possessive} profile`);
    }
  });

  it.each([
    ['with', VIEWS, 'Ways to keep Acme’s profile up to date'],
    ['without', null, 'Add to Acme’s profile'],
  ])('has the to-do card title in bold, %s the views block', (_, views, title) => {
    const { html } = teamUpdateEmail(args({ views }));
    expect(new RegExp(`<p style="([^"]+)">${title}</p>`).exec(html)?.[1]).toContain('font-weight: 700;');
  });

  it('has the viewers card title in bold too, and F1 keeps its own weight', () => {
    const weight = (html: string) =>
      /<p style="[^"]*font-weight: (\d+);[^"]*">5 viewers in the last 2 weeks<\/p>/.exec(html)?.[1];
    expect(weight(teamUpdateEmail(args()).html)).toBe('700');
    const f1 = f1Email({
      team: { uid: 't1', name: 'Acme' },
      leadName: 'Maria Silva',
      ...VIEWS,
      missing: [],
      viewersPageEnabled: true,
    });
    expect(weight(f1.html)).toBe('500');
  });

  it('has the row titles in bold on the link itself, underlined and in the link color as before', () => {
    const { html } = teamUpdateEmail(args());
    const styles = [
      'Add focus areas',
      'Set up Office Hours',
      'Add a deal for network teams',
      'Add events you’re going to',
    ].map((title) => new RegExp(`<a href="[^"]+" style="([^"]+)">${title}</a>`).exec(html)?.[1]);
    for (const style of styles) {
      expect(style).toContain('font-weight: 600;');
      expect(style).toContain('color: #1b4dff; text-decoration: none; border-bottom: 1px solid #1b4dff;');
    }
  });

  it('lists the rows in the email’s order', () => {
    expect(teamUpdateRows(args().todos)).toEqual(['focus-areas', 'office-hours', 'deal', 'events']);
    expect(teamUpdateRows({})).toEqual([]);
  });
});
