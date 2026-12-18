import { DomUtils, parseDocument } from 'htmlparser2';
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

/**
 * The HTML as Outlook for Windows (the Word engine) reads it: the `<!--[if mso]>` parts shown, the
 * `<!--[if !mso]><!-- -->` parts dropped. Every other client reads the HTML as it is, those parts being comments.
 */
const asOutlook = (html: string) =>
  html.replace(/<!--\[if !mso\]>[\s\S]*?<!\[endif\]-->/g, '').replace(/<!--\[if mso\]>([\s\S]*?)<!\[endif\]-->/g, '$1');

/** The HTML with every comment gone: what clients other than Outlook for Windows lay out. */
const noComments = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '');

/**
 * Parsed as written, entities kept: htmlparser2 does not mend markup the way a browser does, so an `<a>` written
 * inside another stays inside it here and the nesting check sees it.
 */
const parse = (html: string) => parseDocument(html, { decodeEntities: false });
type Doc = ReturnType<typeof parse>;
type El = ReturnType<typeof DomUtils.getElementsByTagName>[number];

const href = (a: El) => a.attribs.href.replace(/&amp;/g, '&');
const allLinks = (doc: Doc) => DomUtils.getElementsByTagName('a', doc);
/** The `<a>` elements around `node`, nearest first. */
const linksAround = (node: El | Doc['children'][number]): El[] => {
  const out: El[] = [];
  for (let up = node.parent; up; up = up.parent) if (DomUtils.isTag(up) && up.name === 'a') out.push(up);
  return out;
};
const cardCells = (doc: Doc) => DomUtils.findAll((e) => e.attribs.class === 'email-card', doc.children);
/** A card's title and line paragraphs. */
const paragraphs = (card: El) => DomUtils.getElementsByTagName('p', card);
/** The text runs of a node: its text nodes that are not blank. */
const textRuns = (node: El) =>
  DomUtils.filter((n) => DomUtils.isText(n) && n.data.trim() !== '', node, true).filter(DomUtils.isText);

/** Every link of the HTML as [label, href], as clients other than Outlook for Windows read it; a card's label is its title. */
const links = (html: string) =>
  allLinks(parse(html)).map((a) => [DomUtils.textContent(paragraphs(a)[0] ?? a).trim(), href(a)]);

/** The cards of the HTML, in order: [icon file, title, the HTML of the line's text run]. */
const cards = (html: string) =>
  cardCells(parse(html)).map((card) => {
    const [title, detail] = paragraphs(card);
    const run = detail ? DomUtils.getElementsByTagName('span', detail, true, 1)[0] : undefined;
    return [
      DomUtils.getElementsByTagName('img', card)[0].attribs.src.replace(`${UI}/images/email/`, ''),
      DomUtils.textContent(title),
      run ? DomUtils.getInnerHTML(run, { decodeEntities: false }) : null,
    ];
  });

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
        'Hi Maria, that’s in the last 2 weeks. Reach more of the network: add what’s missing to Acme’s profile.',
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
        'FIL Dev Summit is in Lisbon on <span style="white-space: nowrap; color: #455468; text-decoration: none;">Dec 21–23.</span>',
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
    for (const email of [
      teamUpdateEmail(args()),
      teamUpdateEmail(args({ todos: {}, event: null, viewersPageEnabled: false })),
      teamUpdateEmail(args({ event: { city: 'A|B City', count: 2 } })),
    ]) {
      // Both readings of the HTML: Outlook for Windows links the icon, title and line, the others the whole card.
      const hrefs = [
        ...allLinks(parse(email.html)).map(href),
        ...allLinks(parse(asOutlook(email.html))).map(href),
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
      /<p style="margin: 0; font-family: Inter, Arial, Helvetica, sans-serif; font-size: 16px; line-height: 24px; font-weight: 600; color: #000000;"><span style="color: #000000; text-decoration: none;">Who viewed Acme<\/span><\/p>/
    );
  });

  it('keeps each role-mix item on one line in the HTML, with plain spaces in the text, escaped', () => {
    const views = { ...VIEWS, roleMixLabel: '2 R&D leads · 1 founder · 3 outside the network' };
    const { html, text } = teamUpdateEmail(args({ views }));
    expect(cards(html)[0][2]).toBe('2&nbsp;R&amp;D&nbsp;leads · 1&nbsp;founder · 3&nbsp;outside&nbsp;the&nbsp;network');
    expect(text).toContain('\n  2 R&D leads · 1 founder · 3 outside the network\n');
    // Only the viewers card: the other lines wrap as usual.
    expect(html).toContain('>Show what your team works on.</span>');
  });

  it('draws each card as in the mockup: grey, 20px 24px padding, a 40px icon in the middle, 16px before the text', () => {
    const html = noComments(teamUpdateEmail(args()).html);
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
    const gap =
      /<\/table>\n(?:<\/a>\n)?<table [^\n]+<td height="(\d+)"[^\n]+\n(?:<a [^\n]+\n)?<table [^\n]+>\n  <tr>\n    <td class="email-card"/g;
    expect([...html.matchAll(gap)].map((m) => m[1])).toEqual(['24', '12', '12', '12', '12']);
  });

  it('has blue 16/24 semibold titles with no underline or rule, and 14/22 details 4px under them', () => {
    const html = noComments(teamUpdateEmail(args()).html);
    for (const title of ['See who viewed Acme', 'Add focus areas', 'Post team news']) {
      expect(html).toContain(
        `<p style="margin: 0; font-family: Inter, Arial, Helvetica, sans-serif; font-size: 16px; line-height: 24px; font-weight: 600; color: #1b4dff;"><span style="color: #1b4dff; text-decoration: none;">${title}</span></p>`
      );
    }
    expect(html).not.toContain('border-bottom');
    expect(html).toContain(
      '<p style="margin: 4px 0 0 0; font-family: Inter, Arial, Helvetica, sans-serif; font-size: 14px; line-height: 22px; font-weight: 400; color: #455468;"><span style="color: #455468; text-decoration: none;">Show what your team works on.</span></p>'
    );
  });

  it('has the heading in 28/36 semibold and the line in 16/24, left-aligned, and a left-aligned button', () => {
    const { html } = teamUpdateEmail(args());
    expect(html).toContain(
      '<p style="margin: 0; font-family: Inter, Arial, Helvetica, sans-serif; font-size: 28px; line-height: 36px; font-weight: 600; letter-spacing: -0.8px; color: #000000; text-align: left;">5 people viewed Acme’s&nbsp;profile</p>'
    );
    expect(html).toContain(
      '<p style="margin: 0; font-family: Inter, Arial, Helvetica, sans-serif; font-size: 16px; line-height: 24px; font-weight: 400; color: #000000; text-align: left;">Hi Maria, that’s in the last 2 weeks. Reach more of the network: add what’s missing to Acme’s profile.</p>'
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
      expect(body).not.toMatch(/viewers in the last 2 weeks|Hi Maria,\n|Post news\.|Add your team’s events/);
      // Only inside the line under the heading (LAB-3661), never as a heading of its own.
      expect(body.match(/Reach more of the network/g)).toHaveLength(1);
    }
    expect(html).not.toMatch(/>\s*Reach more of the network/);
    expect(text.split('\n')).not.toContain('Reach more of the network');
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
    expect(text).toContain(
      '\nHi there, that’s in the last 2 weeks. Reach more of the network: add what’s missing to Acme’s profile.\n'
    );
    expect(html).toContain('>Hi there, that’s in the last 2 weeks.');
  });

  it('escapes names in the HTML', () => {
    const { html } = teamUpdateEmail(args({ team: { uid: 't1', name: 'A<b>' }, lead: { uid: 'm1', name: '<i>' } }));
    expect(html).not.toMatch(/<(b|i)>/);
    expect(html).toContain('5 people viewed A&lt;b&gt;’s&nbsp;profile');
    expect(html).toContain('Hi &lt;i&gt;, that’s');
    expect(html).toContain('add what’s missing to A&lt;b&gt;’s profile.</p>');
    expect(html).toContain('>See who viewed A&lt;b&gt;</span>');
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
    expect(html).toContain(`add what’s missing to ${possessive} profile.</p>`);
    expect(text).toContain(`add what’s missing to ${possessive} profile.\n`);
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

describe('the "update your team" cards are one link each (LAB-3661)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = UI;
  });
  afterEach(() => {
    process.env = { ...env };
  });

  /** The URL of each card of `args()`, in order. */
  const CARD_URLS = [
    `${UI}/teams/t1/viewers?${UTM}`,
    `${UI}/teams/t1?${UTM}`,
    `${UI}/deals?${UTM}`,
    `${UI}/events/all?event=ev%201&${UTM}`,
    `${UI}/teams/t1?post=news&${UTM}`,
  ];
  const TEXT = '#1b4dff';
  const META = '#455468';

  it('wraps each whole card, padding, icon, title and line, in one link, for every client but Outlook for Windows', () => {
    const doc = parse(teamUpdateEmail(args()).html);
    const cells = cardCells(doc);
    expect(cells).toHaveLength(5);
    cells.forEach((card, i) => {
      const around = linksAround(card);
      expect(around).toHaveLength(1);
      const [wrap] = around;
      expect(href(wrap)).toBe(CARD_URLS[i]);
      expect(wrap.attribs.style).toBe(`display: block; color: ${META}; text-decoration: none;`);
      // Only the card's own table is in the link: the cell with the padding and the grey, nothing around it.
      const inside = wrap.children.filter(DomUtils.isTag);
      expect(inside).toHaveLength(1);
      expect(inside[0].name).toBe('table');
      expect(card.parent?.parent === inside[0]).toBe(true);
      // The icon, the title and the line are all in it, and no other link is inside the card.
      const [title, detail] = paragraphs(card);
      for (const node of [DomUtils.getElementsByTagName('img', card)[0], title, detail]) {
        expect(linksAround(node).map((a) => a === wrap)).toEqual([true]);
      }
      expect(textRuns(detail).length).toBeGreaterThan(0);
      expect(DomUtils.getElementsByTagName('a', card)).toHaveLength(0);
    });
  });

  it('links the icon, the title and the line, each to the card’s URL, in Outlook for Windows', () => {
    const doc = parse(asOutlook(teamUpdateEmail(args()).html));
    const cells = cardCells(doc);
    expect(cells).toHaveLength(5);
    cells.forEach((card, i) => {
      expect(linksAround(card)).toHaveLength(0);
      const inside = DomUtils.getElementsByTagName('a', card);
      expect(inside.map(href)).toEqual([CARD_URLS[i], CARD_URLS[i], CARD_URLS[i]]);
      // Word takes the text's size from the link around it, so each link has its paragraph's font.
      expect(inside.map((a) => a.attribs.style)).toEqual([
        'display: block; text-decoration: none;',
        `font-family: Inter, Arial, Helvetica, sans-serif; font-size: 16px; line-height: 24px; font-weight: 600; color: ${TEXT}; text-decoration: none;`,
        `font-family: Inter, Arial, Helvetica, sans-serif; font-size: 14px; line-height: 22px; font-weight: 400; color: ${META}; text-decoration: none;`,
      ]);
      const [title, detail] = paragraphs(card);
      const img = DomUtils.getElementsByTagName('img', card)[0];
      expect(linksAround(img).map((a) => a === inside[0])).toEqual([true]);
      for (const [p, link] of [
        [title, inside[1]],
        [detail, inside[2]],
      ] as const) {
        const runs = textRuns(p);
        expect(runs.length).toBeGreaterThan(0);
        for (const run of runs) expect(linksAround(run).map((a) => a === link)).toEqual([true]);
      }
    });
  });

  it('has no <a> in or around the "Who viewed" card with the viewers page off, in either reading', () => {
    const { html } = teamUpdateEmail(args({ viewersPageEnabled: false }));
    for (const doc of [parse(html), parse(asOutlook(html))]) {
      const [viewers, ...rest] = cardCells(doc);
      expect(DomUtils.textContent(paragraphs(viewers)[0])).toBe('Who viewed Acme');
      expect(linksAround(viewers)).toHaveLength(0);
      expect(DomUtils.getElementsByTagName('a', viewers)).toHaveLength(0);
      for (const card of rest) {
        expect(linksAround(card).length + DomUtils.getElementsByTagName('a', card).length).toBeGreaterThan(0);
      }
    }
  });

  it('never puts an <a> inside another, in either reading', () => {
    const emails = [
      args(),
      args({ viewersPageEnabled: false, todos: {}, event: null }),
      args({ event: { city: 'Lisbon', count: 3 } }),
    ].map((a) => teamUpdateEmail(a));
    for (const { html } of emails) {
      for (const doc of [parse(html), parse(asOutlook(html))]) {
        const all = allLinks(doc);
        // At least the button and the events and post news cards.
        expect(all.length).toBeGreaterThanOrEqual(3);
        for (const a of all) expect(linksAround(a)).toHaveLength(0);
      }
    }
  });

  it('gives every text run in a link its own colour and no underline, so no client draws it blue or underlined', () => {
    const { html } = teamUpdateEmail(args());
    for (const doc of [parse(html), parse(asOutlook(html))]) {
      for (const card of cardCells(doc)) {
        const [title, detail] = paragraphs(card);
        for (const [p, color] of [
          [title, TEXT],
          [detail, META],
        ] as const) {
          const runs = textRuns(p);
          expect(runs.length).toBeGreaterThan(0);
          for (const run of runs) {
            const parent = run.parent as El;
            expect(parent.name).toBe('span');
            expect(parent.attribs.style).toMatch(new RegExp(`(^|; )color: ${color};`));
            expect(parent.attribs.style).toContain('text-decoration: none;');
          }
        }
      }
      for (const a of allLinks(doc)) {
        expect(a.attribs.style).toContain('text-decoration: none;');
        expect(a.attribs.style).not.toMatch(/underline/);
      }
    }
  });
});

/** The frontend's `decodeFilterValues` (services/filters/decodeFilterValues.ts): how All Events reads `?city=`. */
const decodeFilterValues = (raw: string | null) =>
  (raw ?? '')
    .split('|')
    .map((value) => value.trim().replaceAll('%7C', '|'))
    .filter(Boolean);

describe('the events card by the reader’s city (LAB-3670)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = UI;
  });
  afterEach(() => {
    process.env = { ...env };
  });

  const SF = { city: 'San Francisco', count: 3 };
  const SF_URL = `${UI}/events/all?city=San%20Francisco&${UTM}`;
  const EVENTS_CARD = 3;

  it('says "N upcoming events in City." and links the City filter, in the HTML and the text', () => {
    const { html, text } = teamUpdateEmail(args({ event: SF }));
    expect(cards(html)[EVENTS_CARD]).toEqual([
      'email-icon-calendar-dots@3x.png',
      'Add events you’re going to',
      '3 upcoming events in San Francisco.',
    ]);
    expect(links(html)).toContainEqual(['Add events you’re going to', SF_URL]);
    expect(text).toContain(`- Add events you’re going to\n  3 upcoming events in San Francisco.\n  ${SF_URL}\n`);
    expect(text).not.toMatch(/is in San Francisco|\?event=/);
  });

  it('links the whole card for every client, and the icon, the title and the line in Outlook for Windows', () => {
    const { html } = teamUpdateEmail(args({ event: SF }));
    const card = cardCells(parse(html))[EVENTS_CARD];
    expect(linksAround(card).map(href)).toEqual([SF_URL]);
    expect(DomUtils.getElementsByTagName('a', card)).toHaveLength(0);
    const outlook = cardCells(parse(asOutlook(html)))[EVENTS_CARD];
    expect(linksAround(outlook)).toHaveLength(0);
    expect(DomUtils.getElementsByTagName('a', outlook).map(href)).toEqual([SF_URL, SF_URL, SF_URL]);
    const [, detail] = paragraphs(outlook);
    expect(DomUtils.textContent(detail)).toBe('3 upcoming events in San Francisco.');
  });

  it.each([
    ['San Francisco', `${UI}/events/all?city=San%20Francisco&${UTM}`],
    ['A|B City', `${UI}/events/all?city=A%257CB%20City&${UTM}`],
    ['A|B|C City', `${UI}/events/all?city=A%257CB%257CC%20City&${UTM}`],
    ['São "Paulo" & <Co>', `${UI}/events/all?city=S%C3%A3o%20%22Paulo%22%20%26%20%3CCo%3E&${UTM}`],
    ['100% Town', `${UI}/events/all?city=100%25%20Town&${UTM}`],
  ])('encodes the city %j so the frontend reads it back as one value', (city, url) => {
    const { html, text } = teamUpdateEmail(args({ event: { city, count: 2 } }));
    expect(links(html)).toContainEqual(['Add events you’re going to', url]);
    expect(text).toContain(`  2 upcoming events in ${city}.\n  ${url}\n`);
    expect(decodeFilterValues(new URL(url).searchParams.get('city'))).toEqual([city]);
  });

  it('escapes the city in the HTML', () => {
    const { html } = teamUpdateEmail(args({ event: { city: 'São "Paulo" & <Co>', count: 2 } }));
    expect(cards(html)[EVENTS_CARD][2]).toBe('2 upcoming events in São &quot;Paulo&quot; &amp; &lt;Co&gt;.');
    expect(html).not.toContain('<Co>');
  });
});
