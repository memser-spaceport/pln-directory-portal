import { POINT_MAX_CHARS, POINT_MIN_CHARS } from './candidate-ai-summaries.constants';
import { checkSummary } from './summary-checks';
import { SummaryData, SummaryExperience, SummaryInput } from './summary-input';
import { buildSummaryPrompt, CvSummaryOutputSchema, ProfileSummaryOutputSchema } from './summary-prompt';
import { nameMatcher } from './summary-text';

const job = (title: string, company: string, time: string, description: string): SummaryExperience => ({
  title,
  company,
  time,
  description,
  isCurrent: time.startsWith('since'),
});
const DATA: SummaryData = { role: 'Engineer', skills: ['Go'], experiences: [] };
const CV = buildSummaryPrompt({ source: 'CV', data: DATA }).system;
const PROFILE = buildSummaryPrompt({ source: 'PROFILE', data: { bio: 'x', experiences: [] } }).system;
const line = (system: string, start: string) => system.split('\n').find((text) => text.startsWith(start)) ?? '';
const inputWith = (experiences: SummaryExperience[]): SummaryInput => ({
  source: 'CV',
  data: { ...DATA, experiences },
  inputHash: 'hash',
  name: nameMatcher(''),
});
const codesOf = (point: string, experiences: SummaryExperience[]) =>
  checkSummary({ brief: 'Engineer who works with Go.', points: [point] }, inputWith(experiences)).violations.map(
    ({ code }) => code
  );

describe('the summary prompt', () => {
  it('gives the same lengths in the tool schema and in the system prompt', () => {
    const brief = 'sentence of 50 to 150 characters';
    expect(CvSummaryOutputSchema.shape.brief.description).toContain(brief);
    expect(ProfileSummaryOutputSchema.shape.brief.description).toContain(brief);
    expect(line(CV, '- brief:')).toContain(brief);
    expect(line(PROFILE, '- brief:')).toContain(brief);

    const points = '1 to 3 sentences of 6 to 20 words each';
    expect(CvSummaryOutputSchema.shape.points.description).toContain(points);
    expect(line(CV, '- points:')).toContain(points);
    expect(CvSummaryOutputSchema.shape.points.description).not.toContain('characters');
    expect(line(CV, '- points:')).not.toContain('characters');
  });

  it('asks for one or two things in a point, and not for the domain', () => {
    expect(CvSummaryOutputSchema.shape.points.description).toContain('one or two things about one job');
    expect(line(CV, '- points:')).toContain('about one job and says only one or two things about it');
    expect(`${CV}${CvSummaryOutputSchema.shape.points.description}`).not.toContain('domain');
  });

  it.each([
    ['CV', CV],
    ['profile', PROFILE],
  ])('asks for a copied time, one verb and whole sentences, for a %s', (_, system) => {
    expect(system).toContain('Copy it exactly, word for word, with no "and" and no comma inside it');
    expect(system).toContain('right next to the employer of that job');
    expect(system).toContain('Write "has worked", "has kept" and the like only about a job with "isCurrent": true');
    expect(system).toContain('A sentence with a time always names that employer too.');
    expect(system).toContain('Name the time of a job once in the whole answer.');
    expect(system).toContain('Do not add a second verb');
    expect(system).toContain('Do not add a part with "where" after the employer');
  });

  it.each([
    ['CV', CV],
    ['profile', PROFILE],
  ])('asks to keep who the work was done with, or to leave that work out, for a %s', (_, system) => {
    const rule = line(system, '- Keep who the person did the work with');
    ['together with', 'with assistants', 'jointly', 'co-'].forEach((marker) => expect(rule).toContain(marker));
    expect(rule).toContain('or leave that work out');
    expect(rule).toContain('Never give shared work to the person alone');
    // No check stops the name of another person that the CV has, and the prompt forbids numbers of people.
    expect(rule).toContain('in role words only');
    expect(rule).toContain('without a name or a number');
    expect(rule).toContain(
      '"Planned the exhibition jointly with the curator" must not become "Planned the exhibition"'
    );
  });

  // An example that our own checks reject would teach the model to fail.
  it.each([
    'Drew icons at Quayside.',
    'Worked as an analyst for 3 years 4 months at Quayside.',
    'Used Go for 3 years 4 months at Quayside.',
    'Worked on icons at Quayside.',
    'Has worked at Larkfield since 2021.',
    'Keeps the pipelines at Larkfield.',
    'Works on pipelines at Larkfield.',
    'Planned the exhibition jointly with the curator at Quayside.',
    'Catalogued prints with assistants at Quayside.',
    'Co-wrote the guide at Quayside.',
  ])('has examples in a form that the checks let through: %s', (point) => {
    const jobs = [
      { ...job('Analyst', 'Quayside', '3 years 4 months', 'Drew icons in Go.'), skills: ['Go'] },
      job('Engineer', 'Larkfield', 'since 2021', 'Keeps the pipelines.'),
    ];
    expect(codesOf(point, jobs)).toEqual([]);
  });

  describe('20 words about a job with a long name', () => {
    const LONG = [
      job(
        'Senior Regulatory Affairs Coordinator',
        'Northmere Institute for Marine Biotechnology Research',
        '2 years 10 months',
        'Prepared documentation.'
      ),
      job(
        'Infrastructure Automation Engineer',
        'Thornbury Telecommunications Infrastructure Services International',
        'since 2019',
        'Maintains the configuration management of laboratory installations with Kubernetes and Terraform.'
      ),
    ];

    it.each([
      'Worked as a Senior Regulatory Affairs Coordinator for 2 years 10 months at Northmere Institute for Marine Biotechnology Research.',
      'Maintains the configuration management of laboratory installations with Kubernetes and Terraform at Thornbury Telecommunications Infrastructure Services International since 2019.',
      'Has worked as an Infrastructure Automation Engineer at Thornbury Telecommunications Infrastructure Services International since 2019.',
    ])('fit in a point: %s', (point) => {
      expect(point.split(' ').length).toBeLessThanOrEqual(20);
      expect(point.length).toBeLessThan(POINT_MAX_CHARS);
      expect(codesOf(point, LONG)).toEqual([]);
    });

    it('six short words are not under the minimum', () => {
      expect('Does the tax for a shop.'.length).toBeGreaterThanOrEqual(POINT_MIN_CHARS);
    });
  });
});
