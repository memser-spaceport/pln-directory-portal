import { MemberCvImportStatus } from '@prisma/client';
import { AgentCandidate } from '../candidate-pool/candidate-pool.service';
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
