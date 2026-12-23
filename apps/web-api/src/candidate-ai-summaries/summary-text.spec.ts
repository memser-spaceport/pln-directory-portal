import { mentionsName, nameMatcher, redactLabel, redactProse } from './summary-text';

const label = (name: string, text: string) => redactLabel(text, nameMatcher(name));
const prose = (name: string, text: string, keep: string[] = []) => redactProse(text, nameMatcher(name), keep);

/** The name of the profile often has more, or less, than the name in the CV. */
describe('the name of the profile is written in another way than in the CV', () => {
  const NAMES = [
    'Zelda Quackenbush',
    'Dr. Zelda Quackenbush',
    'Dr Zelda Quackenbush',
    'Prof. Dr. Zelda Quackenbush',
    'Mr Zelda Quackenbush',
    'Ms. Zelda Quackenbush',
    'Zelda Quackenbush, PhD',
    'Zelda Quackenbush Ph.D.',
    'Zelda Quackenbush, MD, MBA',
    'Zelda Quackenbush Jr.',
    'Zelda Quackenbush III',
    'Dr. Zelda Quackenbush Lindqvist, PhD',
    'Zelda Quackenbush Lindqvist',
    'Zelda Lindqvist Quackenbush',
    'Zelda Maria Quackenbush Lindqvist',
    'Quackenbush Zelda',
    'Quackenbush, Zelda',
    'Quackenbush Lindqvist, Zelda',
    'Zelda Quackenbush-Lindqvist',
    'Zelda Lindqvist-Quackenbush',
    'Z\u00e9lda Qu\u00e4ckenbush',
  ];

  it.each(NAMES)('%s', (name) => {
    expect(label(name, 'Backend Engineer Zelda Quackenbush')).toBe('Backend Engineer');
    expect(label(name, 'Zelda Quackenbush Consulting')).toBe('Consulting');
    expect(label(name, 'Quackenbush, Zelda - Engineer')).toBe('Engineer');
    expect(label(name, 'Z\u00e9lda Quackenbush Studio')).toBe('Studio');
    expect(label(name, 'zeldaquackenbush studio')).toBe('studio');
    expect(redactLabel('Zelda Quackenbush coaching', nameMatcher(name), 'skill')).toBe('coaching');
    expect(prose(name, 'Built by Zelda Quackenbush.')).toBe('Built by the candidate.');
    // Not taken out of other names.
    expect(label(name, 'Quackenbush Labs')).toBe('Quackenbush Labs');
    expect(label(name, 'Bloom')).toBe('Bloom');
  });

  it.each([
    ['Zelda Quackenbush Lindqvist', 'Engineer Zelda Quackenbush Lindqvist'],
    ['Zelda Quackenbush Lindqvist', 'Engineer Quackenbush Lindqvist, Zelda'],
    ['Zelda Quackenbush Lindqvist', 'Engineer Lindqvist, Zelda Quackenbush'],
    ['Zelda Quackenbush Lindqvist', 'Engineer Zelda Lindqvist'],
    ['Zelda Quackenbush Lindqvist', 'Engineer Quackenbush Lindqvist'],
    ['Zelda Quackenbush-Lindqvist', 'Engineer Zelda Quackenbush-Lindqvist'],
    ['Zelda Quackenbush-Lindqvist', 'Engineer Zelda Lindqvist'],
    ['Zelda Quackenbush Lindqvist', 'Engineer Zelda Q. Lindqvist'],
    ['Maria de la Cruz Lopez', 'Engineer Maria de la Cruz'],
    ['Maria Elena de la Cruz', 'Engineer Maria de la Cruz'],
    ['Maria de la Cruz Lopez', 'Engineer Maria Cruz'],
    ['Jos\u00e9 Mu\u00f1oz Garc\u00eda', 'Engineer Jose Munoz'],
    ['Jose Munoz Garcia', 'Engineer Jos\u00e9 Mu\u00f1oz'],
  ])('leaves nothing of %s in "%s"', (name, text) => {
    expect(label(name, text)).toBe('Engineer');
  });

  it.each(['Dr. Quackenbush', 'Quackenbush, PhD', 'Prof. Zelda', 'Zelda Quackenbush, Ph.D.', 'Mr. Quackenbush Jr.'])(
    'empties a label that is only a part of the name and a title: %s',
    (text) => {
      expect(label('Dr. Zelda Quackenbush, PhD', text)).toBe('');
      expect(label('Zelda Quackenbush', text)).toBe('');
    }
  );

  it.each(['Dr. Ilse Marrow-Kettering', 'Ilse Marrow Kettering'])('one of two surnames alone: %s', (name) => {
    const matcher = nameMatcher(name);
    for (const part of ['Marrow', 'Kettering', 'Ilse', 'Marrow-Kettering']) {
      const text = `${part} writes reports.`;
      expect(redactProse(text, matcher, [])).toMatch(
        /^the candidate( the candidate|-the candidate)? writes reports\.$/
      );
      expect(mentionsName(text, matcher, [], '')).toBe(true);
      expect(redactLabel(part, matcher)).toMatch(/^$/);
    }
    // Part of an employer: it stays, as one surname does.
    expect(redactLabel('Kettering Health', matcher)).toBe('Kettering Health');
    expect(redactProse('Kettering worked at Kettering Health.', matcher, ['Kettering Health'])).toBe(
      'the candidate worked at Kettering Health.'
    );
  });

  it('a double surname in prose goes as one', () => {
    expect(prose('Ilse Marrow-Kettering', 'Marrow-Kettering writes.')).toBe('the candidate writes.');
  });

  it('a name that is one double word is a name of two words', () => {
    expect(label('Ana-Morgan', 'Ana Morgan Consulting')).toBe('Consulting');
    expect(label('Ana-Morgan', 'Ana-Morgan Consulting')).toBe('Consulting');
    expect(label('Ana-Morgan', 'JP Morgan')).toBe('JP Morgan');
  });

  it.each([
    ['Dr. Miller', 'Dr. Miller Dental Clinic', 'Dental Clinic'],
    ['Dr. Miller', 'Clinic of Dr Miller', 'Clinic of'],
    ['Miller, PhD', 'Miller PhD Coaching', 'Coaching'],
    ['Miller Jr.', 'Miller Jr. Roofing', 'Roofing'],
    ['Dr. Miller, PhD', 'Dr. Miller, PhD - Clinic', 'Clinic'],
    ['Dr. Zelda Miller', 'Dr. Miller Dental Clinic', 'Dental Clinic'],
    ['Dr. Zelda Miller', 'Dr. Zelda K. Miller Clinic', 'Clinic'],
    ['Marrow-Kettering, PhD', 'PhD Marrow-Kettering Clinic', 'Clinic'],
    ['Dr. Marrow-Kettering', 'Dr. Kettering Clinic', 'Clinic'],
    ['Zelda Miller, PhD', 'Zelda Miller, PhD Clinic', 'Clinic'],
    ['Dr. Zelda Quackenbush', 'Dr. Quackenbush Dental Clinic', 'Dental Clinic'],
    // The word alone inside a longer employer can be an ordinary one (CAS-18).
    ['Dr. Miller', 'Miller Brewing', 'Miller Brewing'],
  ])('a title with a surname that is also a word: %s, "%s"', (name, text, expected) => {
    expect(label(name, text)).toBe(expected);
  });

  it.each(['An', 'Al', 'Van', 'San', 'Abu', 'Bin'])('a first name that is also a particle: %s', (first) => {
    for (const name of [`${first} Nguyen Tran`, `Dr. ${first} Nguyen Tran`, `${first} Nguyen-Tran`]) {
      expect(label(name, `Engineer ${first} Nguyen`)).toBe('Engineer');
      expect(label(name, `Engineer ${first} Tran`)).toBe('Engineer');
      expect(label(name, `Engineer Nguyen, ${first}`)).toBe('Engineer');
      expect(label(name, `${first} Phan Clinic`)).toBe(`${first} Phan Clinic`);
    }
  });

  it('a word of more than 4 parts is found only as it is written: the pattern gets slow with each part', () => {
    expect(label('Ana Bo-Co-Do-Fo-Go', 'Bo-Co-Do-Fo-Go Clinic')).toBe('Clinic');
    expect(label('Ana Bo-Co-Do-Fo-Go', 'Bo Co Do Fo Go Clinic')).toBe('Bo Co Do Fo Go Clinic');
  });

  it('a title and one word is a name of one word', () => {
    expect(label('Dr. Zelda', 'Zelda Consulting')).toBe('Consulting');
    expect(label('Dr', 'Engineer')).toBe('Engineer');
  });
});

describe('what is not the name stays', () => {
  it.each([
    ['Dr. Ana Morgan Lopez', 'JP Morgan'],
    ['Ana Morgan-Lopez', 'JP Morgan'],
    ['Harrison Ford Lindqvist', 'Ford Motor Company'],
    ['Zelda Quackenbush Lindqvist', 'Ford'],
    ['Zelda Bloom Lindqvist', 'Bloom Energy'],
    ['Dr. Zelda Quackenbush', 'Bloom'],
    ['Dr. Zelda Quackenbush, PhD', 'Dr. Martens'],
    ['Dr. Zelda Quackenbush, PhD', 'PhD Researcher'],
    ['Dr. Zelda Quackenbush, MBA', 'MBA'],
    ['Zelda Quackenbush Jr.', 'Jr. Developer'],
    ['Zelda Quackenbush III', 'Phase III Trials'],
    ['Maria de la Cruz Lopez', 'Banco de la Nacion'],
    ['Maria de la Cruz Lopez', 'Maria DB Consulting'],
  ])('%s: "%s"', (name, text) => {
    expect(label(name, text)).toBe(text);
    expect(redactLabel(text, nameMatcher(name), 'skill')).toBe(text);
  });

  it('keeps a degree next to a link', () => {
    expect(label('Dr. Zelda Quackenbush, MBA', 'MBA https://school.example/zq')).toBe('MBA');
  });

  it('keeps ordinary words of a bio', () => {
    const bio = 'PhD in physics, MBA, senior staff at Banco de la Nacion and JP Morgan.';
    expect(prose('Dr. Maria de la Cruz Morgan, PhD, MBA', bio, ['JP Morgan'])).toBe(bio);
  });

  it('keeps a surname that looks like a degree', () => {
    expect(label('Yo Ma', 'Yo Ma Studio')).toBe('Studio');
  });

  // A name has no maximum length in the API. Run this without `--stack-size` too: a pattern of all the words is a stack
  // overflow there.
  const many = (count: number, separator: string) =>
    Array.from({ length: count }, (_, index) => `Nam${index}`).join(separator);
  const longParts = [1, 2, 3, 4].map((index) => `Nam${'abcdefghij'.repeat(8)}${index}`).join('-');
  it.each([
    ['407 characters, two words of 60 parts with a hyphen', `${many(60, '-')} ${many(60, '-')}`.slice(0, 407)],
    ['407 characters, words of 4 parts with a hyphen', `${many(4, '-')} `.repeat(40).slice(0, 407)],
    ['2,000 characters, words of 4 parts with a hyphen', `${many(4, '-')} `.repeat(200).slice(0, 2_000)],
    ['2,000 characters, words of 60 parts with a hyphen', `${many(60, '-')} `.repeat(20).slice(0, 2_000)],
    ['2,000 characters, particles before each surname', `Dr. ${'van der Nam-Nim '.repeat(200)}`.slice(0, 2_000)],
    ['12 words of 60 parts with a hyphen', Array.from({ length: 12 }, () => many(60, '-')).join(' ')],
    ['4 titles, a word of 4 long parts, 4 suffixes', `Dr. Prof. Sir Rev. ${longParts}, PhD, MBA, Jr., III`],
    ['12 accented words with a hyphen', Array.from({ length: 12 }, () => 'NamÉłżbiętå-ÑøñöÉłżbiętå').join(' ')],
    ['5,000 words', many(5_000, ' ')],
    ['5,000 parts with a hyphen', many(5_000, '-')],
    ['5,000 particles', 'de '.repeat(5_000)],
    ['5,000 titles', 'Dr. '.repeat(5_000)],
    ['one word of 40,000 characters', 'x'.repeat(40_000)],
  ])('takes under a second on %s, as a name', (_, name) => {
    const text = 'Backend Engineer Nam0 Nam1 writes reports. '.repeat(50);
    // The best of 3, so that a busy machine does not fail it. A new name each time: the engine keeps a compiled pattern,
    // and making it is the slow part.
    const times = ['Nam', 'Nem', 'Nim'].map((word) => {
      const tried = name.replace(/Nam/g, word);
      const started = process.hrtime.bigint();
      const matcher = nameMatcher(tried);
      redactLabel(text, matcher);
      mentionsName(redactProse(text, matcher, []), matcher, [], text);
      return Number(process.hrtime.bigint() - started) / 1e6;
    });
    expect(Math.min(...times)).toBeLessThan(1_000);
  });

  it('still takes the name out when it is longer than the limits', () => {
    expect(label(many(5_000, ' '), 'Engineer Nam0 Nam1')).toBe('Engineer');
    expect(label(many(5_000, '-'), 'Engineer Nam0 Nam1')).toBe('Engineer');
  });
});

describe('a double name with a hyphen in the profile and a space, or nothing, in the CV', () => {
  it.each([
    ['Dr. Ilse Marrow-Kettering', 'Engineer Ilse Marrow Kettering', 'Engineer'],
    ['Ilse Marrow-Kettering', 'Ilse Marrow Kettering Consulting', 'Consulting'],
    ['Jean-Pierre Dubois', 'Engineer Jean Pierre Dubois', 'Engineer'],
    ['Jean-Pierre Dubois', 'Dubois Jean Pierre Studio', 'Studio'],
    ['Jean-Pierre Dubois', 'Engineer Jeanpierre Dubois', 'Engineer'],
    ['Ilse Marrow-Kettering', 'Marrow Kettering Consulting', 'Consulting'],
    ['Ilse Marrow-Kettering', 'Marrow Kettering Ilse Consulting', 'Consulting'],
    ['Anne-Marie Marrow', 'Anne Marie Marrow Consulting', 'Consulting'],
    ['Ilse Marrow-Kettering', 'Kettering Consulting', 'Kettering Consulting'],
    ['Ilse Marrow-Kettering', 'Kettering Health', 'Kettering Health'],
    ['Ana-Maria Morgan', 'JP Morgan', 'JP Morgan'],
  ])('%s: "%s" is sent as "%s"', (name, text, sent) => {
    expect(redactLabel(text, nameMatcher(name))).toBe(sent);
  });

  it('is rejected in an answer', () => {
    const name = nameMatcher('Dr. Ilse Marrow-Kettering');
    expect(mentionsName('Reports by Ilse Marrow Kettering.', name, ['Marrow Kettering'], 'reports')).toBe(true);
  });
});

it('takes the longer of two surnames that begin alike', () => {
  const name = nameMatcher('Jose Garcia Garcia-Lopez Ruiz');
  expect(redactLabel('Engineer Jose Garcia-Lopez', name)).toBe('Engineer');
});

describe('stored handles', () => {
  it.each([
    [
      'six handles of 7,000 characters',
      (word: string) => Array.from({ length: 6 }, (_, i) => `${word}${i}`.repeat(1400)),
    ],
    ['a handle of 14,000 characters', (word: string) => [word.repeat(3500)]],
    [
      'six links of 39,000 slashes',
      (word: string) => Array.from({ length: 6 }, (_, i) => `https://x.example/${'/'.repeat(39_000)}${word}${i}`),
    ],
  ])('takes under a second on %s', (_, handlesOf) => {
    const times = ['Qzxa', 'Qzxb', 'Qzxc'].map((word) => {
      const text = `Backend Engineer github ${word}0 writes reports. `.repeat(50);
      const started = process.hrtime.bigint();
      const matcher = nameMatcher('Zelda Quackenbush', handlesOf(word));
      redactLabel(text, matcher);
      mentionsName(redactProse(text, matcher, []), matcher, [], text);
      return Number(process.hrtime.bigint() - started) / 1e6;
    });
    expect(Math.min(...times)).toBeLessThan(1_000);
  });

  it.each([
    ['of 100 characters', 'q'.repeat(100), true],
    ['of 101 characters', 'q'.repeat(101), false],
    ['with spaces around it', ' zq-coder77 ', true],
    ['stored as a link', 'https://www.linkedin.com/in/zq-coder77/', true],
    ['after one that is too long', 'zq-coder77', true],
  ])('a stored handle %s', (_, stored, isRead) => {
    const matcher = nameMatcher('Zelda Quackenbush', ['x'.repeat(9_000), stored]);
    const handle = stored.trim().replace(/\/$/, '').split('/').pop() as string;
    expect(redactProse(`Find ${handle} there.`, matcher, []).includes(handle)).toBe(!isRead);
    expect(redactLabel(`Engineer, github ${handle}`, matcher).includes(handle)).toBe(!isRead);
  });
});

describe('the handle in a stored link', () => {
  const HANDLE = 'zq-coder77';
  const at500 = (link: string) => link + 'a'.repeat(500 - link.length);
  const NOT_READ = `https://github.com/${HANDLE}?utm_source=`;

  it.each([
    `https://www.linkedin.com/in/${HANDLE}?utm_source=share&utm_medium=member`,
    `https://www.linkedin.com/in/${HANDLE}/?trk=https://a.example/b`,
    `linkedin.com/in/${HANDLE}/details/experience/`,
    `https://www.linkedin.com/in/${HANDLE}/en`,
    `https://www.linkedin.com/mwlite/in/${HANDLE}`,
    `in/${HANDLE}/`,
    `https://www.linkedin.com/pub/${HANDLE}/1/2b/345`,
    `https://github.com/${HANDLE}#top`,
    `github.com/${HANDLE}/repo`,
    `${HANDLE}/repo`,
    `https://github.com/orgs/${HANDLE}/people`,
    `https://github.com/${HANDLE}/users/tree/main`,
    `https://x.com/${HANDLE}/status/1`,
    `https://twitter.com/@${HANDLE}?lang=en`,
    `https://t.me/s/${HANDLE}`,
    `https://bsky.app/profile/${HANDLE}/post/3k`,
    `https://discord.com/users/${HANDLE}`,
    `https://github.com/${HANDLE}//`,
    `/${HANDLE}/`,
    `https://www.linkedin.com/comm/in/${HANDLE}`,
    `https://www.linkedin.com/m/in/${HANDLE}/`,
    `https://www.linkedin.com/public-profile/in/${HANDLE}`,
    `https://es.linkedin.com/es/in/${HANDLE}`,
    `linkedin/in/${HANDLE}`,
    `https://x.com/#!/${HANDLE}`,
    `https://github.com/sponsors/${HANDLE}`,
    `github/${HANDLE}`,
    `twitter/@${HANDLE}`,
    `u/${HANDLE}`,
    `https://www.linkedin.com/in/@${HANDLE}`,
    `https://www.linkedin.com/sales/people/${HANDLE}`,
    `facebook/${HANDLE}`,
    `https:/github.com/${HANDLE}`,
    at500(NOT_READ),
  ])('is taken out of a description: %s', (stored) => {
    const matcher = nameMatcher('Zelda Quackenbush', [stored]);
    expect(redactProse(`Code is on GitHub as ${HANDLE} and in the wiki.`, matcher, [])).not.toContain(HANDLE);
  });

  it('is not read from a link over 500 characters', () => {
    const matcher = nameMatcher('Zelda Quackenbush', [`${at500(NOT_READ)}a`]);
    expect(redactProse(`Find ${HANDLE} there.`, matcher, [])).toContain(HANDLE);
  });

  it('does not take a page of the profile for the handle', () => {
    const links = [`https://github.com/${HANDLE}/ledger`, `https://www.linkedin.com/in/${HANDLE}/details/experience`];
    const text = 'Builds the ledger, with details of each experience.';
    expect(redactProse(text, nameMatcher('Zelda Quackenbush', links), [])).toBe(text);
  });

  it.each([
    `github/${HANDLE}`,
    `twitter/@${HANDLE}`,
    `https://www.linkedin.com/comm/in/${HANDLE}`,
    `https://github.com/sponsors/${HANDLE}`,
    'https://discord.com/channels/1/2',
    'https://discord.com/invite/abc',
    'https://www.linkedin.com/profile/view?id=1',
    'https://www.linkedin.com/feed/',
    'https://www.linkedin.com/school/',
    'https://x.com/settings',
  ])('takes no plain word for the handle: %s', (stored) => {
    const text =
      'Runs github and twitter channels, comm tools, sponsors, a profile view, the feed, invite status, settings, company and school pages.';
    expect(redactProse(text, nameMatcher('Zelda Quackenbush', [stored]), [])).toBe(text);
  });

  it('keeps the number of an old Discord name with its handle', () => {
    const matcher = nameMatcher('Zelda Quackenbush', ['zqcoder#1234']);
    expect(redactProse('Discord zqcoder#1234 answers.', matcher, [])).not.toMatch(/zqcoder|1234/);
  });
});
