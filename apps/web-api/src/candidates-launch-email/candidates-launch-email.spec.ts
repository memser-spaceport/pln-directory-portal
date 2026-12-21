import { DomUtils, parseDocument } from 'htmlparser2';
import { candidatesLaunchEmail } from './candidates-launch-email';

/** LAB-3728: the content of the Candidates launch email (Figma "C1 · Candidates page is live"). */

const LINK = 'https://ui.example.com/jobs/candidates?utm_source=job_candidates_announcement_email&utm_medium=email';
const BODY =
  'The Job Board has a new Candidates page. It lists people from outside the network who are looking for work and open to hearing from portfolio teams. You can filter by your open roles, read their CVs and reach out with one message.';

describe('candidatesLaunchEmail (LAB-3728)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com/';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  const byTag = (html: string, tag: string) =>
    DomUtils.getElementsByTagName(tag, parseDocument(html, { decodeEntities: true }));

  it('has the subject, the preheader and the copy', () => {
    const email = candidatesLaunchEmail({ name: 'Jordan Lee' });
    expect(email.subject).toBe('Find candidates for your roles');
    expect(email.preheader).toBe(
      'People outside the network are looking for work. Filter by your open roles, read CVs, reach out.'
    );
    expect(byTag(email.html, 'p').map((p) => DomUtils.textContent(p))).toEqual(['Hi Jordan,', BODY]);
    expect(email.text).toBe(`Hi Jordan,\n\n${BODY}\n\nBrowse candidates: ${LINK}`);
  });

  it('links the picture and the button to the Candidates page, and nothing else', () => {
    const links = byTag(candidatesLaunchEmail({ name: 'Jordan' }).html, 'a');
    // The phone picture sits in a conditional comment pair, which the parser reads as plain markup.
    expect(links.map((a) => a.attribs.href)).toEqual([LINK, LINK, LINK]);
    expect(DomUtils.textContent(links[2])).toBe('Browse candidates');
  });

  it('shows the desktop picture inline and hides the phone one until the media query', () => {
    const { html } = candidatesLaunchEmail({ name: 'Jordan' });
    const images = byTag(html, 'img').map(({ attribs }) => [attribs.src, attribs.width, attribs.height]);
    expect(images).toEqual([
      ['https://ui.example.com/images/email/email-candidates-preview@3x.png', '520', '196'],
      ['https://ui.example.com/images/email/email-candidates-preview-mobile@3x.png', '327', '196'],
    ]);
    expect(byTag(html, 'img').every(({ attribs }) => attribs.alt.length > 20)).toBe(true);
    const wrappers = byTag(html, 'div').map(({ attribs }) => [attribs.class, attribs.style]);
    expect(wrappers).toEqual([
      ['email-desktop-only', undefined],
      ['email-phone-only', 'display: none; max-height: 0; overflow: hidden;'],
    ]);
    expect(html).toMatch(/<!--\[if !mso\]><!-- --><div class="email-phone-only"[\s\S]*<\/div><!--<!\[endif\]-->/);
  });

  it('greets a member with no name, and escapes a name', () => {
    expect(candidatesLaunchEmail({ name: null }).text).toMatch(/^Hi,\n/);
    expect(candidatesLaunchEmail({ name: '<b>Al</b>' }).html).toContain('Hi &lt;b&gt;Al&lt;/b&gt;,');
  });
});
