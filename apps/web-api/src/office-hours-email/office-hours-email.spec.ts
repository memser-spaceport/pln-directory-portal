import { f4Email, f4SetUpUrl } from './office-hours-email';

const ARGS = { member: { uid: 'maria-uid', name: 'Maria Lopez' }, viewerCount: 5 };
const UTM = 'utm_source=activation_email&utm_medium=email&utm_campaign=f4';

describe('F4 email (LAB-3596)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('has the Figma subject and preview text', () => {
    const { subject, preheader } = f4Email(ARGS);
    expect(subject).toBe('Let members book 30 minutes with you');
    expect(preheader).toBe('5 members viewed your profile this month.');
  });

  it('has the copy, top to bottom, in the HTML and the text', () => {
    const { html, text } = f4Email(ARGS);
    const parts = [
      'Hi Maria,',
      '5 members viewed your profile this month. Set up Office Hours so they can book a slot with you.',
      'Add your calendar link',
      'Calendly, Cal.com or Google Calendar',
      'Members book from your profile',
    ];
    for (const body of [html, text]) {
      const at = [...parts.map((part) => body.indexOf(part)), body.lastIndexOf('Set up Office Hours')];
      expect(at.every((index) => index >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    }
  });

  it('has no slot-length step: LabOS has no such setting', () => {
    const { html, text } = f4Email(ARGS);
    for (const body of [html, text]) expect(body).not.toMatch(/slot length|45 minutes/);
  });

  it('has one link: the button to the member’s own profile with the F4 UTM parameters', () => {
    const url = `https://ui.example.com/members/maria-uid?${UTM}`;
    expect(f4SetUpUrl('maria-uid')).toBe(url);
    const { html, text } = f4Email(ARGS);
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toMatch(/<a [^>]*>Set up Office Hours<\/a>/);
    expect(html).toContain(`href="${url.replace(/&/g, '&amp;')}"`);
    expect(text).toContain(`Set up Office Hours: ${url}`);
  });

  it('says 1 member in a preview of one viewer', () => {
    expect(f4Email({ ...ARGS, viewerCount: 1 }).preheader).toBe('1 member viewed your profile this month.');
  });

  it('escapes the name and greets "there" without one', () => {
    expect(f4Email({ ...ARGS, member: { uid: 'x', name: '<b>Eve</b> Doe' } }).html).toContain(
      'Hi &lt;b&gt;Eve&lt;/b&gt;,'
    );
    expect(f4Email({ ...ARGS, member: { uid: 'x', name: null } }).text).toContain('Hi there,');
  });
});
