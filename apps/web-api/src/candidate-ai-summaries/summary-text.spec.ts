import { nameMatcher, redactLabel, redactProse } from './summary-text';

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

  it('stays fast on a name of many words', () => {
    const name = Array.from({ length: 5_000 }, (_, index) => `Name${index}`).join(' ');
    const started = Date.now();
    label(name, 'Backend Engineer '.repeat(10));
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
