import { DomUtils, parseDocument } from 'htmlparser2';
import { candidatesLaunchEmail } from './candidates-launch-email';

/** LAB-3728: the content of the Candidates launch email (Figma "C1 · Candidates page is live"). */

const LINK = 'https://ui.example.com/jobs/candidates?utm_source=job_candidates_announcement_email&utm_medium=email';
const BODY =
  'The Job Board has a new Candidates page. It lists job seekers from outside the PL network. Each person created a job profile and is open to hearing from network teams. You can filter by your open roles, read their CVs and reach out with one message.';
const JOBS = 'https://ui.example.com/jobs';
const NONE = 'You get this email because you are on a team in the PL Portfolio. See the PL job board.';
const ACME = { uid: 't-acme', name: 'Acme' };
const BETA = { uid: 't-beta', name: 'Beta' };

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
    const email = candidatesLaunchEmail({ name: 'Jordan Lee', openRoleTeams: [] });
    expect(email.subject).toBe('Find candidates for your roles');
    expect(email.preheader).toBe(
      'People outside the network are looking for work. Filter by your open roles, read CVs, reach out.'
    );
    expect(byTag(email.html, 'p').map((p) => DomUtils.textContent(p))).toEqual(['Hi Jordan,', NONE, BODY]);
    expect(email.text).toBe(
      `Hi Jordan,\n\n${NONE.replace('PL job board', `PL job board (${JOBS})`)}\n\n${BODY}\n\nBrowse candidates: ${LINK}`
    );
  });

  it('links the picture and the button to the Candidates page, and the reason to its own page', () => {
    const links = byTag(candidatesLaunchEmail({ name: 'Jordan', openRoleTeams: [] }).html, 'a');
    // The phone picture sits in a conditional comment pair, which the parser reads as plain markup.
    expect(links.map((a) => a.attribs.href)).toEqual([LINK, LINK, JOBS, LINK]);
    expect(DomUtils.textContent(links[3])).toBe('Browse candidates');
  });

  it('shows the desktop picture inline and hides the phone one until the media query', () => {
    const { html } = candidatesLaunchEmail({ name: 'Jordan', openRoleTeams: [] });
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
    expect(candidatesLaunchEmail({ name: null, openRoleTeams: [] }).text).toMatch(/^Hi,\n/);
    expect(candidatesLaunchEmail({ name: '<b>Al</b>', openRoleTeams: [] }).html).toContain('Hi &lt;b&gt;Al&lt;/b&gt;,');
  });

  describe('why the reader gets it (LAB-3738)', () => {
    /** The sentence between the greeting and the body, in both versions, and its one link in the HTML. */
    function reason(openRoleTeams: Array<{ uid: string; name: string }>) {
      const { html, text } = candidatesLaunchEmail({ name: 'Jordan', openRoleTeams });
      const paragraphs = byTag(html, 'p');
      expect(paragraphs.map((p) => DomUtils.textContent(p))).toEqual(['Hi Jordan,', expect.any(String), BODY]);
      const links = DomUtils.getElementsByTagName('a', paragraphs[1]);
      expect(links).toHaveLength(1);
      const lines = text.split('\n');
      expect(lines).toEqual(['Hi Jordan,', '', expect.any(String), '', BODY, '', `Browse candidates: ${LINK}`]);
      return {
        html: DomUtils.textContent(paragraphs[1]),
        linked: DomUtils.textContent(links[0]),
        href: links[0].attribs.href,
        text: lines[2],
        raw: html,
      };
    }

    it('names the one team with an open role and links its page', () => {
      expect(reason([ACME])).toMatchObject({
        html: 'You get this email because your team, Acme, has open roles on the PL job board.',
        linked: 'Acme',
        href: 'https://ui.example.com/teams/t-acme',
        text: 'You get this email because your team, Acme (https://ui.example.com/teams/t-acme), has open roles on the PL job board.',
      });
    });

    it.each([2, 3])('says "your teams" for %d teams and links the job board', (count) => {
      expect(reason([ACME, BETA, { uid: 't-c', name: 'C' }].slice(0, count))).toMatchObject({
        html: 'You get this email because your teams have open roles on the PL job board.',
        linked: 'open roles',
        href: JOBS,
        text: `You get this email because your teams have open roles (${JOBS}) on the PL job board.`,
      });
    });

    it('says they are on a Portfolio team when no team has an open role, and links the job board', () => {
      expect(reason([])).toMatchObject({
        html: NONE,
        linked: 'PL job board',
        href: JOBS,
        text: `You get this email because you are on a team in the PL Portfolio. See the PL job board (${JOBS}).`,
      });
    });

    // LAB-3743: founders and recruiters get it too, so no sentence says the reader leads a team.
    it.each([0, 1, 2])('calls nobody a lead (%d teams with open roles)', (count) => {
      const { html, text } = candidatesLaunchEmail({ name: 'Jordan', openRoleTeams: [ACME, BETA].slice(0, count) });
      expect(html + text).not.toMatch(/\b(lead|leads|manage|run)\b/i);
    });

    it('has the same text style as the body', () => {
      const [, why, body] = byTag(candidatesLaunchEmail({ name: 'Jordan', openRoleTeams: [ACME] }).html, 'p');
      const type = ({ attribs }: typeof why) => attribs.style.slice(attribs.style.indexOf('font-family'));
      expect(type(why)).toBe(type(body));
    });

    it('escapes the team name in the HTML and leaves it as typed in the text', () => {
      const name = 'A&B <script>x</script> "Labs"';
      const result = reason([{ uid: 't', name }]);
      expect(result.linked).toBe(name);
      expect(result.raw).toContain('>A&amp;B &lt;script&gt;x&lt;/script&gt; &quot;Labs&quot;</a>, has open roles');
      expect(result.raw).not.toContain('<script');
      expect(result.text).toContain(`your team, ${name} (https://ui.example.com/teams/t), has`);
    });

    it('puts a name with a newline or doubled spaces on one line', () => {
      const result = reason([{ uid: 't', name: '  Acme\r\n  Labs\t Inc ' }]);
      expect(result.html).toBe(
        'You get this email because your team, Acme Labs Inc, has open roles on the PL job board.'
      );
      expect(result.text).toContain('your team, Acme Labs Inc (https://');
    });

    it('keeps a very long name whole, and lets it wrap', () => {
      const name = 'x'.repeat(300);
      const result = reason([{ uid: 't', name }]);
      expect(result.linked).toBe(name);
      expect(byTag(result.raw, 'p')[1].attribs.style).toContain('word-break: break-word;');
    });

    it('encodes the team uid in the link', () => {
      const result = reason([{ uid: 'a/b?c&d "e"', name: 'Acme' }]);
      expect(result.href).toBe('https://ui.example.com/teams/a%2Fb%3Fc%26d%20%22e%22');
      expect(result.text).toContain('(https://ui.example.com/teams/a%2Fb%3Fc%26d%20%22e%22)');
    });

    it.each(['', ' \n '])('still reads well for a team with a blank name (%j)', (name) => {
      expect(reason([{ uid: 't-acme', name }])).toMatchObject({
        html: 'You get this email because your team has open roles on the PL job board.',
        linked: 'open roles',
        href: 'https://ui.example.com/teams/t-acme',
        text: 'You get this email because your team has open roles (https://ui.example.com/teams/t-acme) on the PL job board.',
      });
    });
  });
});
