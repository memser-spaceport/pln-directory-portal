import { isNewRole, j3Email, type J3EmailArgs, type J3Role } from './new-roles-email';

const NOW = new Date('2026-12-08T09:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

const role = (uid: string, over: Partial<J3Role> = {}): J3Role => ({
  uid,
  roleTitle: `Role ${uid}`,
  roleCategory: 'Engineering',
  location: ['Remote'],
  publishedAt: ago(2),
  team: { name: 'Acme Labs', logoUrl: null },
  ...over,
});

const args = (over: Partial<J3EmailArgs> = {}): J3EmailArgs => ({
  memberUid: 'ada-uid',
  memberName: 'Ada Lovelace',
  topics: ['Engineering', 'Design'],
  signalCategories: ['Engineering', 'Design', 'Operations'],
  roles: [role('r1'), role('r2', { roleCategory: 'Design' })],
  now: NOW,
  ...over,
});

const UTM = 'utm_source=activation_email&amp;utm_medium=email&amp;utm_campaign=j3';
const TEXT_UTM = 'utm_source=activation_email&utm_medium=email&utm_campaign=j3';

/** The HTML with tags removed and whitespace collapsed, to check the copy as a reader sees it. */
const visible = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

describe('J3 email (LAB-3505)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('has the subject, preheader and copy of the ticket', () => {
    const email = j3Email(args());
    expect(email.subject).toBe('2 new roles like the ones you viewed');
    expect(email.preheader).toBe('Posted since you last visited. Keep your profile up to date so teams find you.');
    const text = visible(email.html);
    expect(text).toContain('New roles for you');
    expect(text).toContain('Hi Ada,');
    expect(text).toContain(
      'Last month you looked at Engineering and Design roles. 2 new ones were posted since. Keep your profile up to date so you don’t miss the next one.'
    );
    expect(text).toContain('See all new roles');
    expect(text).toContain('Keep your profile up to date');
  });

  it('puts the blocks in order: label, greeting, paragraph, cards, button, profile link', () => {
    const text = visible(j3Email(args()).html);
    const order = ['New roles for you', 'Hi Ada,', 'Last month', 'Role r1', 'Role r2', 'See all new roles'];
    const positions = order.map((part) => text.indexOf(part));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(text.lastIndexOf('Keep your profile up to date')).toBeGreaterThan(text.indexOf('See all new roles'));
  });

  it('reads well for one role', () => {
    const email = j3Email(args({ roles: [role('r1')], topics: ['Engineering'] }));
    expect(email.subject).toBe('1 new role like the ones you viewed');
    expect(visible(email.html)).toContain('Last month you looked at Engineering roles. 1 new one was posted since.');
    expect(email.text).toContain('1 new one was posted since.');
  });

  it('falls back to a plain line without topics, and to "there" without a name', () => {
    const text = visible(j3Email(args({ topics: [], memberName: ' ' })).html);
    expect(text).toContain('Hi there,');
    expect(text).toContain('Last month you looked at a few roles. 2 new ones were posted since.');
  });

  it('counts every role but shows the 3 newest as cards', () => {
    const roles = ['r1', 'r2', 'r3', 'r4', 'r5'].map((uid) => role(uid));
    const email = j3Email(args({ roles }));
    expect(email.subject).toBe('5 new roles like the ones you viewed');
    expect(count(email.html, 'class="email-card"')).toBe(3);
    expect(count(email.html, '>View role</a>')).toBe(3);
    expect(visible(email.html)).toContain('Role r3');
    expect(visible(email.html)).not.toContain('Role r4');
    expect(count(email.text, 'View role:')).toBe(3);
  });

  it('refuses to render without a role', () => {
    expect(() => j3Email(args({ roles: [] }))).toThrow();
  });

  it('shows "{Team} · {location}" and the team alone without a location', () => {
    const email = j3Email(
      args({
        roles: [role('r1', { location: ['Berlin', 'Remote'] }), role('r2', { location: [], publishedAt: ago(9) })],
      })
    );
    expect(visible(email.html)).toContain('Acme Labs · Berlin, Remote');
    expect(email.text).toContain('Role r2\nAcme Labs\nView role:');
  });

  it('shows the team logo, or the initials without one', () => {
    const html = j3Email(
      args({
        roles: [role('r1', { team: { name: 'Acme Labs', logoUrl: 'https://cdn.example.com/acme.png' } }), role('r2')],
      })
    ).html;
    expect(html).toContain('<img src="https://cdn.example.com/acme.png" width="40" height="40" alt="AL"');
    expect(count(html, '>AL</td>')).toBe(1);
  });

  it('puts the "New" badge on roles published at most 7 days ago', () => {
    expect(isNewRole(ago(7), NOW)).toBe(true);
    expect(isNewRole(new Date(ago(7).getTime() - 1), NOW)).toBe(false);
    const email = j3Email(
      args({ roles: [role('fresh', { publishedAt: ago(7) }), role('old', { publishedAt: ago(8) })] })
    );
    expect(count(email.html, '>New</span>')).toBe(1);
    expect(email.text).toContain('Role fresh · New');
    expect(email.text).not.toContain('Role old · New');
  });

  it('links each card to its role, the button to the board filtered by the roles’ categories, the link to the recipient’s own profile', () => {
    const email = j3Email(args());
    expect(email.html).toContain(`href="https://ui.example.com/jobs/openings/r1?${UTM}"`);
    expect(email.html).toContain(
      `href="https://ui.example.com/jobs?roleCategory=Design%7CEngineering&amp;sort=newest&amp;${UTM}"`
    );
    expect(email.html).toContain(`href="https://ui.example.com/members/ada-uid?${UTM}"`);
    expect(email.html).not.toContain('/settings/profile');
    expect(email.text).toContain(`View role: https://ui.example.com/jobs/openings/r1?${TEXT_UTM}`);
    expect(email.text).toContain(
      `See all new roles: https://ui.example.com/jobs?roleCategory=Design%7CEngineering&sort=newest&${TEXT_UTM}`
    );
    expect(email.text).toContain(`Keep your profile up to date: https://ui.example.com/members/ada-uid?${TEXT_UTM}`);
  });

  it('encodes the member uid in the profile link', () => {
    const email = j3Email(args({ memberUid: 'a b/c' }));
    expect(email.text).toContain(`Keep your profile up to date: https://ui.example.com/members/a%20b%2Fc?${TEXT_UTM}`);
  });

  it('filters "See all new roles" by the categories of all matched roles, not only the shown ones', () => {
    const roles = [role('r1'), role('r2'), role('r3'), role('r4', { roleCategory: 'Operations' })];
    expect(j3Email(args({ roles })).text).toContain('jobs?roleCategory=Engineering%7COperations&sort=newest');
  });

  it('keeps only the signal categories in the "See all new roles" filter', () => {
    const roles = [role('r1'), role('r2', { roleCategory: 'Design' }), role('r3', { roleCategory: 'Protocol/Infra' })];
    const email = j3Email(args({ roles, signalCategories: ['Engineering', 'Design'] }));
    expect(email.text).toContain('jobs?roleCategory=Design%7CEngineering&sort=newest');
  });

  it('does not filter the board when no signal role has a category', () => {
    const email = j3Email(args({ signalCategories: [] }));
    expect(email.text).toContain(`See all new roles: https://ui.example.com/jobs?sort=newest&${TEXT_UTM}`);
  });

  it('does not filter the board when a matched role has no category', () => {
    const email = j3Email(args({ roles: [role('r1'), role('r2', { roleCategory: null })] }));
    expect(email.text).toContain(`See all new roles: https://ui.example.com/jobs?sort=newest&${TEXT_UTM}`);
  });

  it('escapes role and team text', () => {
    const html = j3Email(
      args({ roles: [role('r1', { roleTitle: '<b>Dev</b>', team: { name: 'A & B', logoUrl: null } })] })
    ).html;
    expect(html).toContain('&lt;b&gt;Dev&lt;/b&gt;');
    expect(html).toContain('A &amp; B · Remote');
  });
});
