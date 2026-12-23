import { MemberCvImportStatus } from '@prisma/client';
import { checkSummary } from './summary-checks';
import { buildSummaryInput, SummaryMember } from './summary-input';
import { mentionsName, nameMatcher, redactProse } from './summary-text';

const NOW = new Date('2026-12-23T12:00:00.000Z');

/** An invented member whose CV has `written` in the role, the title, the employer, a skill and the description. */
function inputFor(name: string, written: string) {
  const member: SummaryMember = {
    uid: 'm1',
    name,
    bio: null,
    linkedinHandler: null,
    githubHandler: null,
    twitterHandler: null,
    telegramHandler: null,
    discordHandler: null,
    blueskyHandler: null,
    experiences: [],
    cvImport: {
      status: MemberCvImportStatus.SUCCEEDED,
      uploadedAt: NOW,
      updatedAt: NOW,
      payload: {
        role: `Data Engineer ${written}`,
        skills: ['SQL', `${written} coaching`],
        experiences: [
          {
            title: `Analyst - ${written}`,
            company: `${written} Consulting`,
            description: `${written} writes SQL reports on routes.`,
            isCurrent: true,
            startDate: '2024-01',
          },
        ],
      },
    },
  };
  const { input } = buildSummaryInput(member, NOW);
  if (!input) throw new Error('no source');
  return input;
}

describe.each([
  ['Dr. Ilse Marrow-Kettering', ['Ilse Marrow-Kettering', 'Dr. Ilse Kettering', 'Ilse Marrow', 'Kettering, Ilse']],
  ['Dr. Ilse Marrow Kettering', ['Ilse Marrow Kettering', 'Ilse Kettering', 'Ilse Marrow', 'Marrow Kettering, Ilse']],
  ['Tobias Wren Jr.', ['Tobias Wren', 'Tobias Wren Jr.', 'Wren, Tobias']],
  ['Tobias Wren III', ['Tobias Wren', 'Tobias Wren III', 'Wren, Tobias']],
])('the name of %s', (name, spellings) => {
  it.each(spellings)('is not sent, written as "%s" in the role, title, employer, skill and description', (written) => {
    const { data } = inputFor(name, written);
    expect(JSON.stringify(data)).not.toMatch(/ilse|marrow|kettering|tobias|wren/i);
    expect(data).toMatchObject({
      role: expect.stringMatching(/^Data Engineer/),
      experiences: [
        {
          title: expect.stringMatching(/^Analyst/),
          company: expect.stringMatching(/Consulting$/),
          description: expect.stringMatching(/writes SQL reports on routes\.$/),
        },
      ],
    });
  });

  it.each(spellings)('is rejected as "%s" in the brief and in a point', (written) => {
    const input = inputFor(name, written);
    const brief = 'Data engineer who writes reports in SQL.';
    const point = 'Writes SQL reports on routes.';
    const codes = (raw: object) => checkSummary(raw, input).violations.map(({ code }) => code);
    expect(codes({ brief, points: [point] })).toEqual([]);
    expect(codes({ brief: `${written} writes reports in SQL.`, points: [point] })).toContain('MEMBER_NAME');
    expect(codes({ brief, points: [point, `SQL reports on routes by ${written}.`] })).toContain('MEMBER_NAME');
  });
});

describe('one half of a surname with a hyphen', () => {
  it.each(['Marrow', 'Kettering'])('"%s" alone goes from prose and is rejected in an answer', (half) => {
    const name = nameMatcher('Dr. Ilse Marrow-Kettering');
    expect(redactProse(`${half} writes reports.`, name, [])).toBe('the candidate writes reports.');
    expect(mentionsName(`${half} writes reports.`, name, [], 'reports')).toBe(true);
  });
});

describe('a very long name', () => {
  const words = Array.from({ length: 60 }, (_, index) => `Marrow${String.fromCharCode(97 + (index % 26))}`);

  // It blocked the process for 53 seconds. The real time is some milliseconds; the limit leaves room for a busy machine.
  it.each([
    ['one surname of 60 parts with hyphens', `Ilse ${words.join('-')}`],
    ['60 surnames with two parts each', `Ilse ${words.map((word) => `${word}-Kettering`).join(' ')}`],
    ['nothing but hyphens between the parts', words.join('-')],
  ])('is handled fast: %s', (_, name) => {
    const started = Date.now();
    const input = inputFor(name, name);
    checkSummary({ brief: `${name} writes reports.`, points: ['Writes SQL reports on routes.'] }, input);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
