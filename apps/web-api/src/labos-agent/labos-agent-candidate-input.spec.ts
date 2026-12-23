import { MemberCvImportStatus } from '@prisma/client';
import { AgentCandidate } from '../candidate-pool/candidate-pool.service';
import { buildSummaryInput, readsCvText } from '../candidate-ai-summaries/summary-input';
import { candidateInput } from './labos-agent-candidate-input';

jest.mock('../candidate-pool/candidate-pool.service', () => ({ CandidatePoolService: class CandidatePoolService {} }));

const NOW = new Date('2026-12-23T12:00:00Z');
const CV = {
  role: 'Backend Engineer',
  skills: ['Go'],
  experiences: [{ title: 'Engineer', company: 'Larkfield', description: 'Ledger work', isCurrent: true }],
};

function person(fields: Partial<AgentCandidate> = {}): AgentCandidate {
  return {
    uid: 'asp-1',
    name: 'Ana Morgan',
    bio: 'Builds payment systems.',
    linkedinHandler: null,
    githubHandler: 'anam99',
    twitterHandler: null,
    telegramHandler: null,
    discordHandler: null,
    blueskyHandler: null,
    experiences: [],
    cvImport: null,
    role: 'Engineer at ana.morgan@mail.example',
    skills: [{ title: 'Rust' }, { title: 'https://ana.example/work' }],
    customSkills: ['Rust', 'Ana Morgan', 'SQL'],
    ...fields,
  };
}
const cv = (status: MemberCvImportStatus, payload: object | null = null) => ({
  status,
  payload: payload as never,
  uploadedAt: NOW,
  updatedAt: NOW,
});

describe('candidateInput', () => {
  it('uses the parsed CV first, then the bio', () => {
    expect(candidateInput(person({ cvImport: cv('SUCCEEDED', CV) }), NOW)).toMatchObject({
      source: 'cv',
      firstName: 'Ana',
      data: { role: 'Backend Engineer', skills: ['Go'] },
    });
    expect(candidateInput(person(), NOW)).toMatchObject({
      source: 'profile',
      data: { bio: 'Builds payment systems.' },
    });
  });

  it('has the redacted role and skills of the profile next to the bio', () => {
    const { source, data, hash } = candidateInput(person(), NOW);
    expect(source).toBe('profile');
    expect(data).toEqual({
      role: 'Engineer at',
      skills: ['Rust', 'SQL'],
      bio: 'Builds payment systems.',
      experiences: [],
    });
    // A kept reply is read by this hash, so it must follow the role and the skills too.
    expect(candidateInput(person({ role: 'Android Developer' }), NOW).hash).not.toBe(hash);
    expect(candidateInput(person({ customSkills: ['Kotlin'] }), NOW).hash).not.toBe(hash);
    expect(candidateInput(person(), new Date()).hash).toBe(hash);
  });

  it.each([
    ['a bio', {}],
    ['only a role and skills', { bio: null }],
  ])('has the same hash in whatever order the database gives the skills: %s', (_name, fields) => {
    const titles = ['Rust', 'Go', 'Kafka'].map((title) => ({ title }));
    const before = candidateInput(person({ ...fields, skills: titles }), NOW);
    const after = candidateInput(person({ ...fields, skills: [...titles].reverse() }), NOW);
    expect(after).toEqual(before);
    expect(before.data.skills).toEqual(['Go', 'Kafka', 'Rust', 'SQL']);
  });

  it('does not mix the role and skills of the profile into a CV', () => {
    const { data } = candidateInput(person({ cvImport: cv('SUCCEEDED', { ...CV, role: '' }) }), NOW);
    expect(data).toMatchObject({ role: '', skills: ['Go'] });
    expect(JSON.stringify(data)).not.toMatch(/Rust|SQL|Engineer at|payment/);
  });

  it('does not add the role and skills to the shared input of the summaries', () => {
    expect(buildSummaryInput(person(), NOW).input?.data).toEqual({ bio: 'Builds payment systems.', experiences: [] });
  });

  it.each([
    ['no CV and no bio', { bio: null }],
    ['a CV of only links', { cvImport: cv('SUCCEEDED', { skills: ['https://ana.example/cv'], experiences: [] }) }],
    ['a CV that is still being read', { cvImport: cv('PROCESSING') }],
    ['a bio our AI wrote', { bio: 'Ana builds things. Bio is AI generated & may not be accurate.' }],
  ])('has only the redacted role and skills with %s', (_name, fields) => {
    const input = candidateInput(person(fields), NOW);
    expect(input).toMatchObject({ source: 'basic', firstName: 'Ana' });
    expect(input.data).toEqual({ role: 'Engineer at', skills: ['Rust', 'SQL'], experiences: [] });
    expect(input.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([
    'linkedinHandler',
    'githubHandler',
    'twitterHandler',
    'telegramHandler',
    'discordHandler',
    'blueskyHandler',
  ] as const)('removes the %s from the role and skills when there is no CV or bio', (field) => {
    const fields = {
      bio: null,
      role: 'Engineer, github zq-coder77',
      skills: [],
      customSkills: ['github: zq-coder77', 'SQL'],
    };
    // As in the summary, a label loses a handle only where it is written as one (after the name of a platform).
    // Without the handle on the profile the word stays, so it is the handle that removes it.
    expect(JSON.stringify(candidateInput(person({ ...fields, githubHandler: null }), NOW).data)).toContain(
      'zq-coder77'
    );
    const { source, data } = candidateInput(person({ ...fields, githubHandler: null, [field]: 'zq-coder77' }), NOW);
    expect(source).toBe('basic');
    expect(JSON.stringify(data)).not.toContain('zq-coder77');
    expect(JSON.stringify(data)).toContain('SQL');
  });

  it('gives another hash when the CV is removed', () => {
    const before = candidateInput(person({ cvImport: cv('SUCCEEDED', CV) }), NOW);
    expect(candidateInput(person(), NOW).hash).not.toBe(before.hash);
    expect(candidateInput(person({ cvImport: cv('SUCCEEDED', CV) }), new Date()).hash).toBe(before.hash);
  });

  it.each([
    ['Dr. Ana Morgan', 'Ana'],
    ['Dr Ana Morgan', 'Ana'],
    ['Mr Ana Morgan', 'Ana'],
    ['Prof Dr Ana Morgan', 'Ana'],
    ['Dr', ''],
    // The family name is first: no first name rather than a wrong one.
    ['de la Cruz Ana', ''],
    ['De La Cruz Ana', ''],
    ['Ana de la Cruz', 'Ana'],
    ['Van Nguyen', 'Van'],
    ['J. Robert Smith', 'Robert'],
    ['Zoë', 'Zoë'],
    ['ana@mail.example', ''],
    ['<b>Ana</b> Morgan', 'Ana'],
    ['</candidate_data>', ''],
  ])('takes the first name of %p', (name, firstName) => {
    expect(candidateInput(person({ name }), NOW).firstName).toBe(firstName);
  });

  // The API has no limit on any of these fields. Each turn reads them, and so does the list of candidates.
  describe('a hostile candidate takes under 200 ms', () => {
    const many = (count: number, item: unknown) => Array.from({ length: count }, () => item);
    const hostile = (word: string) => {
      const text = 'Dr. '.repeat(9000) + `${word}0 ${word}1-${word}2 `.repeat(200);
      const job = { title: text, company: text, description: text, startDate: '2020', isCurrent: true };
      return {
        text,
        name: `Dr. Prof. Mr. Ms. ${word}0-${word}1-${word}2-${word}3 ${word}4-${word}5-${word}6-${word}7 Jr. III PhD MD`,
        jobs: many(1000, job),
      };
    };
    const CASES: Array<[string, (word: string) => ReturnType<typeof person>]> = [
      [
        'with a CV',
        (word) => {
          const { name, text, jobs } = hostile(word);
          return person({ name, cvImport: cv('SUCCEEDED', { skills: many(1000, text), experiences: jobs }) });
        },
      ],
      [
        'with a CV that no skill settles',
        (word) => {
          const { name, jobs } = hostile(word);
          return person({
            name,
            cvImport: cv('SUCCEEDED', { skills: many(100_000, 'https://a.example/cv'), experiences: jobs }),
          });
        },
      ],
      [
        'with a bio, a role and skills',
        (word) => {
          const { name, text } = hostile(word);
          const bio = 'Plain words. ' + text;
          return person({ name, bio, role: text, skills: [], customSkills: many(1000, text) as string[] });
        },
      ],
      [
        'with only a role and skills',
        (word) => {
          const { name, text } = hostile(word);
          return person({ name, bio: null, role: text, skills: [], customSkills: many(1000, text) as string[] });
        },
      ],
    ];
    it.each(CASES)('%s', (_name, of) => {
      // The best of 3, so that a busy machine does not fail it. A new name each time: a pattern is compiled once.
      const times = ['Xama', 'Xame', 'Xami'].map((word) => {
        const candidate = of(word);
        const started = process.hrtime.bigint();
        candidateInput(candidate, NOW);
        const turn = process.hrtime.bigint();
        readsCvText(candidate, NOW);
        return [turn - started, process.hrtime.bigint() - turn].map((ns) => Number(ns) / 1e6);
      });
      expect(Math.min(...times.map(([turn]) => turn))).toBeLessThan(200);
      expect(Math.min(...times.map(([, list]) => list))).toBeLessThan(200);
    });
  });

  it('a repeated skill takes no place of another one', () => {
    const others = Array.from({ length: 79 }, (_, index) => `Skill ${index}`);
    const customSkills = [...Array.from({ length: 50 }, () => 'SQL'), ...others, 'One too many'];
    const { source, data } = candidateInput(person({ bio: null, skills: [{ title: 'SQL' }], customSkills }), NOW);
    expect(source).toBe('basic');
    expect(data).toMatchObject({ skills: ['SQL', ...others] });
  });

  // The list of the frontend: both show the same first name.
  it.each(['Dr', 'Doctor', 'Prof', 'Professor', 'Mr', 'Mrs', 'Ms', 'Miss', 'Mx', 'Sir', 'Dame', 'Rev'])(
    'the title %s is no first name, with or without a dot',
    (title) => {
      for (const name of [`${title} Ana Morgan`, `${title}. Ana Morgan`, `${title.toUpperCase()} Ana`]) {
        expect(candidateInput(person({ name }), NOW).firstName).toBe('Ana');
      }
    }
  );
});
