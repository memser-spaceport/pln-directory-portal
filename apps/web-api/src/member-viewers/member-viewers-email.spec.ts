import { m1Email, m1Links } from './member-viewers-email';

const ARGS = {
  member: { uid: 'alex-uid', name: 'Alex Morgan' },
  viewerCount: 5,
  roleMixLabel: '2 founders · 2 engineers · 1 investor',
  missing: ['bio', 'skills', 'officeHours'] as Array<'bio' | 'skills' | 'officeHours'>,
  agentAccess: true,
};

describe('M1 email (LAB-3547)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('has the R3 subject and preview text', () => {
    const email = m1Email(ARGS);
    expect(email.subject).toBe('5 people viewed your profile this month');
    expect(email.preheader).toBe('See who they are, and finish your profile.');
  });

  it('has the R4 copy, top to bottom, in the HTML and the text', () => {
    const { html, text } = m1Email(ARGS);
    const parts = [
      'Hi Alex,',
      '5 members viewed your profile this month. Keep it up to date so they can see what you work on.',
      '5 viewers this month',
      '2 founders · 2 engineers · 1 investor',
      'Missing from your profile',
      'Bio · Skills · Office hours',
      'See who viewed you',
      'Keep your profile up to date with LabOS agent',
    ];
    for (const body of [html, text]) {
      const at = parts.map((part) => body.indexOf(part));
      expect(at.every((index) => index >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    }
  });

  it('lists only the empty fields and hides the card when none is empty', () => {
    expect(m1Email({ ...ARGS, missing: ['skills'] }).html).toContain('>Skills</p>');
    expect(m1Email({ ...ARGS, missing: ['skills'] }).html).not.toContain('Bio');
    const full = m1Email({ ...ARGS, missing: [] });
    expect(full.html).not.toContain('Missing from your profile');
    expect(full.text).not.toContain('Missing from your profile');
  });

  it('opens the viewers page and the own profile with ?agent=profile, with the M1 UTM parameters', () => {
    const links = m1Links('alex-uid');
    const utm = 'utm_source=activation_email&utm_medium=email&utm_campaign=m1';
    expect(links.viewers).toBe(`https://ui.example.com/members/alex-uid/viewers?${utm}`);
    expect(links.agent).toBe(`https://ui.example.com/members/alex-uid?agent=profile&${utm}`);
    const { html, text } = m1Email(ARGS);
    expect(html).toContain(`href="${links.viewers.replace(/&/g, '&amp;')}"`);
    expect(html).toContain(`href="${links.agent.replace(/&/g, '&amp;')}"`);
    expect(text).toContain(`See who viewed you: ${links.viewers}`);
    expect(text).toContain(`Keep your profile up to date with LabOS agent: ${links.agent}`);
  });

  it('opens the own profile, with the M1 UTM parameters, for a member without agent access (LAB-3565 R4)', () => {
    const links = m1Links('alex-uid');
    const utm = 'utm_source=activation_email&utm_medium=email&utm_campaign=m1';
    expect(links.profile).toBe(`https://ui.example.com/members/alex-uid?${utm}`);
    const { html, text } = m1Email({ ...ARGS, agentAccess: false });
    expect(html).toContain(`href="${links.profile.replace(/&/g, '&amp;')}"`);
    expect(html).toContain('>Keep your profile up to date<');
    expect(text).toContain(`Keep your profile up to date: ${links.profile}`);
    for (const body of [html, text]) {
      expect(body).not.toContain('agent=profile');
      expect(body).not.toContain('with LabOS agent');
      // The rest of the email is the same, in the same order.
      const parts = ['Hi Alex,', '5 viewers this month', 'See who viewed you', 'Keep your profile up to date'];
      const at = parts.map((part) => body.indexOf(part));
      expect(at.every((index) => index >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    }
  });

  it('escapes the name and greets "there" without one', () => {
    expect(m1Email({ ...ARGS, member: { uid: 'x', name: '<b>Eve</b> Doe' } }).html).toContain(
      'Hi &lt;b&gt;Eve&lt;/b&gt;,'
    );
    expect(m1Email({ ...ARGS, member: { uid: 'x', name: null } }).text).toContain('Hi there,');
  });
});

describe('M1 email with visitors outside the network (LAB-3555)', () => {
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
  });

  const intro = (viewerCount: number, outsideNetworkCount?: number) =>
    m1Email({ ...ARGS, viewerCount, outsideNetworkCount }).text;

  it('names members and visitors outside the network, in the count and the intro', () => {
    const { subject, text, html } = m1Email({
      ...ARGS,
      viewerCount: 5,
      outsideNetworkCount: 2,
      roleMixLabel: '3 members · 2 outside the network',
    });
    expect(subject).toBe('5 people viewed your profile this month');
    for (const body of [text, html]) {
      expect(body).toContain('3 members and 2 visitors outside the network viewed your profile this month.');
      expect(body).toContain('5 viewers this month');
      expect(body).toContain('3 members · 2 outside the network');
    }
  });

  it('says person when one viewer is in the subject', () => {
    expect(m1Email({ ...ARGS, viewerCount: 1 }).subject).toBe('1 person viewed your profile this month');
  });

  it('uses singular words and drops the members part when only visitors came', () => {
    expect(intro(3, 1)).toContain('2 members and 1 visitor outside the network viewed');
    expect(intro(4, 3)).toContain('1 member and 3 visitors outside the network viewed');
    expect(intro(3, 3)).toContain('3 visitors outside the network viewed your profile this month.');
    expect(intro(3, 3)).not.toContain('3 members');
  });

  it('still reads as a sentence for a preview with no viewers at all', () => {
    expect(intro(0)).toContain('0 members viewed your profile this month.');
  });

  it('reads as before when nobody was outside the network', () => {
    expect(intro(5)).toContain('5 members viewed your profile this month.');
    expect(intro(5, 0)).toContain('5 members viewed your profile this month.');
  });
});
