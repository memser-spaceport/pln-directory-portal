import { t2Email, t2ProfileUrl, type T2EmailArgs } from './viewed-member-email';

const ARGS: T2EmailArgs = {
  viewer: { name: 'Alex Kim' },
  viewed: {
    uid: 'maya-uid',
    name: 'Maya Okonkwo',
    imageUrl: null,
    role: 'Co-founder & CEO',
    location: 'Berlin, Germany',
  },
  teamName: 'Lattice Compute',
  canBook: true,
};
const URL = 'https://ui.example.com/members/maya-uid?utm_source=activation_email&utm_medium=email&utm_campaign=t2';

/** The HTML as a reader sees it: no tags, entities decoded. */
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, '\n')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ');

describe('T2 email (LAB-3600)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('has the Figma copy, top to bottom, for a member the viewer can book', () => {
    const { subject, preheader, html, text } = t2Email(ARGS);
    expect(subject).toBe('Still want to connect with Maya Okonkwo?');
    expect(preheader).toBe('Maya holds office hours. Book a slot from the profile.');
    const parts = [
      'Hi Alex,',
      'Last month you opened Maya Okonkwo’s profile from the Lattice Compute team page. Maya holds office hours, so you can book time directly.',
      '\nMaya Okonkwo\n',
      'Co-founder & CEO · Lattice Compute',
      'Holds office hours · Berlin, Germany',
      'Book office hours',
    ];
    for (const body of [visible(html), text]) {
      const at = parts.map((part) => body.indexOf(part));
      expect(at.every((index) => index >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    }
    expect(html).toContain('>MO</td>');
  });

  it('says nothing about office hours when the viewer cannot book, and opens the profile', () => {
    const { subject, preheader, html, text } = t2Email({ ...ARGS, canBook: false });
    expect(subject).toBe('Still want to connect with Maya Okonkwo?');
    expect(preheader).toBe('You opened Maya’s profile last month.');
    for (const body of [subject, preheader, visible(html), text]) expect(body).not.toMatch(/office hours|book/i);
    expect(text).toContain('\nLast month you opened Maya Okonkwo’s profile from the Lattice Compute team page.\n');
    expect(text).toContain('Co-founder & CEO · Lattice Compute\nBerlin, Germany\n');
    expect(text).toContain(`View Maya’s profile: ${URL}`);
    expect(html).toMatch(/<a [^>]*>View Maya’s profile<\/a>/);
  });

  it.each([true, false])(
    'has one link, the viewed member’s profile with the T2 UTM parameters (canBook %s)',
    (canBook) => {
      expect(t2ProfileUrl('maya-uid')).toBe(URL);
      const { html } = t2Email({ ...ARGS, canBook });
      expect(html.match(/<a /g)).toHaveLength(1);
      expect(html).toContain(`href="${URL.replace(/&/g, '&amp;')}"`);
    }
  );

  it('drops an unknown role and location', () => {
    const bare = { ...ARGS.viewed, role: ' ', location: null };
    expect(t2Email({ ...ARGS, viewed: bare }).text).toContain('Maya Okonkwo\nLattice Compute\nHolds office hours\n');
    const { html, text } = t2Email({ ...ARGS, viewed: bare, canBook: false });
    expect(text).toContain('Maya Okonkwo\nLattice Compute\n\nView Maya’s profile');
    expect(html).not.toContain('margin: 10px 0 0 0;');
  });

  it('shows the photo, with the initials as its alt text', () => {
    const { html } = t2Email({ ...ARGS, viewed: { ...ARGS.viewed, imageUrl: 'https://img.example.com/maya.png' } });
    expect(html).toMatch(/<img src="https:\/\/img\.example\.com\/maya\.png"[^>]* alt="MO"/);
  });

  it('escapes member and team names, and greets "there" without a name', () => {
    const { html } = t2Email({
      ...ARGS,
      viewer: { name: null },
      viewed: { ...ARGS.viewed, name: '<b>Eve</b> Doe', role: '<i>CEO</i>' },
      teamName: 'A<script>',
    });
    expect(html).toContain('Hi there,');
    expect(html).not.toMatch(/<b>|<i>|<script>/);
  });
});
