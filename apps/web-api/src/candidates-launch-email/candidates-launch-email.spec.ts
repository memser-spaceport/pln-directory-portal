import { DomUtils, parseDocument } from 'htmlparser2';
import { candidatesLaunchEmail } from './candidates-launch-email';

/** LAB-3728: the content of the Candidates launch email (Figma "C1 · Candidates page is live"). */

const LINK = 'https://ui.example.com/jobs/candidates?utm_source=job_candidates_announcement_email&utm_medium=email';
/** The same for every reader (LAB-3810). */
const HEADLINE = 'Meet the Candidates page.';
const LIST = [
  'The page shows job seekers from outside the PL network.',
  'Each person created a job profile and is open to messages from network teams.',
  'Filter by role, read CVs, and send a short message.',
];
const JOBS = 'https://ui.example.com/jobs';
const ONE = 'You are getting this email since your team shows open roles on the Job Board.';
const ONE_OF = 'You are getting this email since one of your teams shows open roles on the Job Board.';
const NONE = 'You received this email because you are on a team in the PL Portfolio. See the Job Board.';
const ACME = { openRoles: ['Rust Engineer'] };
const NO_ROLES = { openRoles: [] };

describe('candidatesLaunchEmail (LAB-3728)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com/';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  /** The text with its non-breaking spaces as plain ones. */
  const plain = (text: string) => text.replace(/\u00a0/g, ' ');
  const byTag = (html: string, tag: string) =>
    DomUtils.getElementsByTagName(tag, parseDocument(html, { decodeEntities: true }));

  it('has the subject, the preheader and the copy', () => {
    const email = candidatesLaunchEmail({ name: 'Jordan Lee', teams: [NO_ROLES], pool: [] });
    expect(email.subject).toBe('Find candidates for your roles');
    expect(email.preheader).toBe('Job seekers from outside the PL network, open to hearing from network teams.');
    expect(byTag(email.html, 'p').map((p) => plain(DomUtils.textContent(p)))).toEqual(['Hi Jordan,', HEADLINE, NONE]);
    expect(email.text).toBe(
      `Hi Jordan,\n\n${HEADLINE}\n\n- ${LIST.join('\n- ')}\n\nBrowse candidates: ${LINK}\n\n${NONE.replace(
        'Job Board',
        `Job Board (${JOBS})`
      )}`
    );
  });

  it('has "Candidates page" in bold with no quotation marks, and a left-aligned list (LAB-3810)', () => {
    const { html, text } = candidatesLaunchEmail({ name: 'Jordan', teams: [ACME], pool: [] });
    const strong = byTag(html, 'strong');
    expect(strong.map((el) => [DomUtils.textContent(el), el.attribs.style])).toEqual([
      ['Candidates page', 'font-weight: 600;'],
    ]);
    const visible = byTag(html, 'p').map((p) => DomUtils.textContent(p));
    expect(visible.join(' ') + text).not.toMatch(/["“”]/);
    // 440px in the middle; `email-fluid` makes it as wide as the text on a phone.
    const lists = byTag(html, 'table').filter(({ attribs }) => attribs.class === 'email-fluid');
    expect(lists.map(({ attribs }) => [attribs.width, attribs.align])).toEqual([['440', 'center']]);
    const cells = DomUtils.getElementsByTagName('td', lists[0]);
    expect(cells.map((td) => DomUtils.textContent(td))).toEqual(LIST.flatMap((item) => ['•', item]));
    const texts = cells.filter((_td, index) => index % 2 === 1);
    expect(texts.every(({ attribs }) => attribs.align === 'left' && /text-align: left;/.test(attribs.style))).toBe(
      true
    );
  });

  it('links the picture and the button to the Candidates page, and the line under the button to the Job Board', () => {
    const links = byTag(candidatesLaunchEmail({ name: 'Jordan', teams: [NO_ROLES], pool: [] }).html, 'a');
    // The phone picture sits in a conditional comment pair, which the parser reads as plain markup.
    expect(links.map((a) => a.attribs.href)).toEqual([LINK, LINK, LINK, JOBS]);
    expect(DomUtils.textContent(links[2])).toBe('Browse candidates');
  });

  it('shows the desktop picture inline and hides the phone one until the media query', () => {
    const { html } = candidatesLaunchEmail({ name: 'Jordan', teams: [NO_ROLES], pool: [] });
    const images = byTag(html, 'img').map(({ attribs }) => [attribs.src, attribs.width, attribs.height]);
    expect(images).toEqual([
      ['https://ui.example.com/images/email/email-candidates-summaries@3x.png', '520', '284'],
      ['https://ui.example.com/images/email/email-candidates-summaries-mobile@3x.png', '327', '316'],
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
    expect(candidatesLaunchEmail({ name: null, teams: [NO_ROLES], pool: [] }).text).toMatch(/^Hi,\n/);
    expect(candidatesLaunchEmail({ name: '<b>Al</b>', teams: [NO_ROLES], pool: [] }).html).toContain(
      'Hi &lt;b&gt;Al&lt;/b&gt;,'
    );
  });

  it('goes in the order picture, greeting, headline, list, button, why the reader gets it, all centred', () => {
    const { html } = candidatesLaunchEmail({ name: 'Jordan', teams: [ACME], pool: [] });
    const at = [
      'email-candidates-summaries@3x.png',
      'Hi Jordan,',
      'Meet the',
      ...LIST,
      'Browse candidates',
      'You are getting',
    ];
    const positions = at.map((part) => html.indexOf(part));
    expect(positions).not.toContain(-1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(byTag(html, 'td')[0].attribs).toMatchObject({ align: 'center' });
  });

  it('leaves 24px between the button and the line under it', () => {
    const { html } = candidatesLaunchEmail({ name: 'Jordan', teams: [ACME], pool: [] });
    const between = html.slice(html.indexOf('Browse candidates'), html.indexOf('You are getting'));
    expect(between.match(/height="\d+"/g)).toEqual(['height="24"']);
  });

  describe('why the reader gets it (LAB-3738, LAB-3725)', () => {
    /** The small line under the button, in both versions, and its one link in the HTML. */
    function reason(teams: Array<{ openRoles: string[] }>) {
      const { html, text } = candidatesLaunchEmail({ name: 'Jordan', teams, pool: [] });
      const paragraphs = byTag(html, 'p');
      expect(paragraphs.map((p) => DomUtils.textContent(p))).toEqual(['Hi Jordan,', HEADLINE, expect.any(String)]);
      expect(text.split('\n\n').slice(1, 3)).toEqual([HEADLINE, LIST.map((item) => `- ${item}`).join('\n')]);
      const links = DomUtils.getElementsByTagName('a', paragraphs[2]);
      expect(links.map((a) => [plain(DomUtils.textContent(a)), a.attribs.href])).toEqual([['Job Board', JOBS]]);
      // As drawn: 13px #455468, the link in the brand blue.
      expect(paragraphs[2].attribs.style).toMatch(/font-size: 13px;.* color: #455468;/);
      expect(links[0].attribs.style).toMatch(/font-size: 13px;.* color: #1b4dff;/);
      // The end stays in one piece when the line wraps; the link is only on "Job Board".
      expect(html).toMatch(/ (on&nbsp;the|See&nbsp;the)&nbsp;<a [^>]+>Job&nbsp;Board<\/a>\.<\/p>/);
      expect(text).not.toMatch(/\u00a0|&nbsp;/);
      const line = plain(DomUtils.textContent(paragraphs[2]));
      expect(text.split('\n').pop()).toBe(line.replace('Job Board', `Job Board (${JOBS})`));
      return line;
    }

    it.each([
      ['one team with one open role', [ACME], ONE],
      ['one team with several open roles', [{ openRoles: ['A', 'B'] }], ONE],
      ['one team with none', [NO_ROLES], NONE],
      ['two teams, the first with roles', [ACME, NO_ROLES], ONE_OF],
      ['two teams, the last with roles', [NO_ROLES, ACME], ONE_OF],
      ['two teams, both with roles', [ACME, ACME], ONE_OF],
      ['three teams, none with roles', [NO_ROLES, NO_ROLES, NO_ROLES], NONE],
    ])('%s', (_label, teams, line) => {
      expect(reason(teams)).toBe(line);
    });

    // LAB-3743: founders and recruiters get it too, so no sentence says the reader leads a team.
    it.each([[[NO_ROLES]], [[ACME]], [[ACME, ACME]]])('calls nobody a lead (%j)', (teams) => {
      const { html, text } = candidatesLaunchEmail({ name: 'Jordan', teams, pool: [] });
      expect(html + text).not.toMatch(/\b(lead|leads|manage|run)\b/i);
    });
  });

  describe('the role filter in the link (LAB-3725)', () => {
    /** What the frontend reads: `decodeFilterValues(searchParams.get('role'))`. Null: no role filter. */
    function roles(teams: Array<{ openRoles: string[] }>, pool?: string[]) {
      // Unless a test says who is on the page, one person there fits every role.
      const fitsAll = teams.flatMap(({ openRoles }) => openRoles).join(' ');
      const { html, text } = candidatesLaunchEmail({ name: 'Jordan', teams, pool: pool ?? [fitsAll] });
      const hrefs = byTag(html, 'a').map((a) => a.attribs.href);
      const url = hrefs[2];
      expect(hrefs).toEqual([url, url, url, JOBS]);
      expect(text).toContain(`Browse candidates: ${url}\n`);
      expect(url.startsWith(LINK)).toBe(true);
      const query = new URL(url).searchParams;
      expect([query.get('utm_source'), query.get('utm_medium')]).toEqual([
        'job_candidates_announcement_email',
        'email',
      ]);
      const role = query.get('role');
      return role === null ? null : role.split('|').map((value) => value.trim().replace(/%7C/g, '|'));
    }

    it('has the open roles of the team', () => {
      expect(roles([{ openRoles: ['Rust Engineer', 'Head of Growth'] }])).toEqual(['Rust Engineer', 'Head of Growth']);
    });

    it('has the open roles of every team, each title once', () => {
      expect(roles([{ openRoles: ['Designer', 'CTO'] }, NO_ROLES, { openRoles: ['CTO', 'Analyst'] }])).toEqual([
        'Designer',
        'CTO',
        'Analyst',
      ]);
    });

    it('has none when no team has an open role', () => {
      expect(roles([NO_ROLES, NO_ROLES])).toBeNull();
    });

    it('keeps titles with special characters whole', () => {
      const titles = ['R&D Lead, C++ / C#', 'Ops | Finance', "Chef d'équipe 100%", '"QA" <x>'];
      expect(roles([{ openRoles: titles }])).toEqual(titles);
    });

    it('trims titles and leaves out blank ones', () => {
      expect(roles([{ openRoles: [' CTO ', 'CTO', '  '] }])).toEqual(['CTO']);
      expect(roles([{ openRoles: [' '] }])).toBeNull();
    });

    it('has them up to 5 open roles over all teams, and none from the 6th', () => {
      const five = ['Designer', 'Analyst', 'Writer', 'Counsel', 'Recruiter'];
      expect(roles([{ openRoles: five }])).toEqual(five);
      expect(roles([{ openRoles: [...five, 'Cook'] }])).toBeNull();
      expect(roles([{ openRoles: five.slice(0, 2) }, NO_ROLES, { openRoles: five.slice(2) }])).toEqual(five);
      expect(roles([{ openRoles: five.slice(0, 3) }, { openRoles: [...five.slice(3), 'Cook'] }])).toBeNull();
      // Open roles, not titles: six openings for one title are six.
      expect(roles([{ openRoles: Array(6).fill('Designer') }])).toBeNull();
    });

    it('has none when it would show nobody, and all when one person fits one of them', () => {
      const teams = [{ openRoles: ['Senior Rust Engineer', 'Designer'] }];
      expect(roles(teams, [])).toBeNull();
      expect(roles(teams, ['Ann, senior engineer in Berlin', 'Bob, lawyer'])).toBeNull();
      expect(roles(teams, ['Bob, lawyer', 'Cy, Product DESIGNER'])).toEqual(['Senior Rust Engineer', 'Designer']);
    });

    it('has none for a title of general words only, which the page matches to nobody', () => {
      expect(roles([{ openRoles: ['Lead Engineer'] }])).toBeNull();
    });

    it('has every role up to 2,000 characters of URL, and past it none rather than a part of them', () => {
      const room = 2000 - `${LINK}&role=`.length;
      expect(roles([{ openRoles: ['x'.repeat(room)] }])).toEqual(['x'.repeat(room)]);
      expect(roles([{ openRoles: ['x'.repeat(room + 1)] }])).toBeNull();
      expect(roles([{ openRoles: ['CTO', 'x'.repeat(room)] }])).toBeNull();
    });
  });
});
