import { checkSummary } from './summary-checks';
import { SummaryExperience, SummaryInput } from './summary-input';
import { buildSummaryPrompt } from './summary-prompt';
import { nameMatcher } from './summary-text';

const job = (company: string, description: string, title = 'Engineer'): SummaryExperience => ({
  title,
  company,
  description,
  isCurrent: false,
});
const cv = (experiences: SummaryExperience[], skills = ['Go'], role = 'Engineer'): SummaryInput => ({
  source: 'CV',
  data: { role, skills, experiences },
  inputHash: 'hash',
  name: nameMatcher('Ana Morgan'),
});
const JOB = job('Larkfield', 'Kept the payment pipelines running in Go.');
const POINT = 'Kept the payment pipelines running at Larkfield.';
const BRIEF = 'Engineer who works on payment pipelines in Go.';
const codesOf = (output: { brief?: string; point?: string }, input = cv([JOB])) =>
  checkSummary({ brief: output.brief ?? BRIEF, points: [output.point ?? POINT] }, input).violations.map(
    ({ code }) => code
  );

describe('a rating', () => {
  it.each([
    'Engineer with strong skills in Go and payment pipelines.',
    'Engineer whose strongest skill is Go for payment pipelines.',
    'Engineer with excellent knowledge of Go and pipelines.',
    'Engineer with extensive work on payment pipelines.',
    'Engineer with deep knowledge of payment pipelines.',
    'Engineer with in-depth knowledge of payment pipelines.',
    'Go expert who works on payment pipelines.',
    'Engineer with expertise in Go and payment pipelines.',
    'Engineer with proven work on payment pipelines.',
    'Highly skilled engineer who works on payment pipelines.',
    'Exceptional engineer who works on payment pipelines.',
    'Outstanding engineer who works on payment pipelines.',
    'Engineer with a solid background in payment pipelines.',
    'Seasoned engineer who works on payment pipelines.',
    'Talented engineer who works on payment pipelines.',
    'Engineer who is proficient in Go and payment pipelines.',
    'Engineer who is adept at Go and payment pipelines.',
    'Engineer with broad experience in payment pipelines.',
  ])('is rejected in the brief and in a point: %s', (text) => {
    expect(codesOf({ brief: text })).toContain('RATING_NOT_IN_SOURCE');
    expect(codesOf({ point: text })).toContain('RATING_NOT_IN_SOURCE');
  });

  it.each<[string, SummaryInput, string]>([
    ['a description', cv([job('Larkfield', 'Strong typing for payments.')]), 'Worked on strong typing at Larkfield.'],
    ['a title', cv([job('Larkfield', '', 'Expert Engineer')]), 'Worked as an Expert Engineer at Larkfield.'],
    ['a skill', cv([JOB], ['Deep learning']), 'Engineer who uses deep learning for payments.'],
    ['another form', cv([job('Larkfield', 'Strongly typed payments.')]), 'Worked on strong typing at Larkfield.'],
    ['an employer', cv([job('Strong Compute', 'Kept pipelines.')]), 'Kept pipelines running at Strong Compute.'],
  ])('is allowed when the source has the word: %s', (_, input, point) => {
    expect(codesOf({ point }, input)).toEqual([]);
  });

  it('is not allowed by an employer that has the word', () => {
    const input = cv([job('Strong Compute', 'Kept pipelines.')]);
    expect(codesOf({ point: 'Showed strong skills in pipelines at Strong Compute.' }, input)).toContain(
      'RATING_NOT_IN_SOURCE'
    );
  });

  it('is read in a bio too', () => {
    const profile = (bio: string): SummaryInput => ({ ...cv([]), source: 'PROFILE', data: { bio, experiences: [] } });
    const codes = (bio: string) =>
      checkSummary({ brief: 'Engineer with solid state electronics.' }, profile(bio)).violations.map(
        ({ code }) => code
      );
    expect(codes('I work on solid state electronics.')).toEqual([]);
    expect(codes('I work on electronics.')).toEqual(['RATING_NOT_IN_SOURCE']);
  });

  it.each(['Skilled in Go for payment pipelines.', 'Experienced engineer who works on pipelines.'])(
    'is not: %s',
    (brief) => {
      expect(codesOf({ brief })).toEqual([]);
    }
  );
});

describe('a verb that says more than the job', () => {
  const OTHER = job('Brightcart', 'Built and designed the shop, led a team, created the logo, founded a guild.');
  const input = cv([JOB, OTHER]);

  it.each([
    'Built payment pipelines at Larkfield.',
    'Spent time building payment pipelines at Larkfield.',
    'Led the payment pipelines at Larkfield.',
    'Designed the payment pipelines at Larkfield.',
    'Created the payment pipelines at Larkfield.',
    'Founded the payment team at Larkfield.',
    'Architected the payment pipelines at Larkfield.',
  ])('is rejected: %s', (point) => {
    expect(codesOf({ point }, input)).toContain('VERB_NOT_IN_JOB');
    expect(codesOf({ point: point.replace('Larkfield', 'Brightcart') }, input)).toEqual(
      point.startsWith('Architected') ? ['VERB_NOT_IN_JOB'] : []
    );
  });

  it.each<[string, SummaryExperience, string]>([
    ['another form', job('Larkfield', 'Builds pipelines.'), 'Built pipelines for payments at Larkfield.'],
    ['a builder', job('Larkfield', 'Pipelines.', 'Pipeline Builder'), 'Built pipelines for payments at Larkfield.'],
    ['a lead', job('Larkfield', 'Pipelines.', 'Lead Engineer'), 'Led the pipelines for payments at Larkfield.'],
    ['a designer', job('Larkfield', 'Apps.', 'Designer'), 'Designed the apps for payments at Larkfield.'],
    ['a founder', job('Larkfield', 'Apps.', 'Co-founder'), 'Founded the company for apps at Larkfield.'],
    ['an architect', job('Larkfield', 'Apps.', 'Architect'), 'Architected the apps for payments at Larkfield.'],
    ['a text in Spanish', job('Larkfield', 'Desarrollo de los pagos.'), 'Built the payments service at Larkfield.'],
    ['a text in Japanese', job('Larkfield', '決済画面を開発'), 'Built the payments screen at Larkfield.'],
    ['a noun', job('Larkfield', 'Kept apps.'), 'Kept the design of the apps at Larkfield.'],
    ['a name', job('Built Robotics', 'Kept apps.'), 'Kept the apps running at Built Robotics.'],
    [
      'the employer in other letters',
      job('LARKFIELD Ltd.', 'Built apps.'),
      'Built the apps for payments at Larkfield.',
    ],
  ])('is allowed: %s', (_, only, point) => {
    expect(codesOf({ point }, cv([only]))).toEqual([]);
  });

  it('is allowed when one of two jobs at the employer has it, or no employer is named', () => {
    expect(
      codesOf({ point: 'Built the payment pipelines at Larkfield.' }, cv([JOB, job('Larkfield', 'Built.')]))
    ).toEqual([]);
    expect(codesOf({ brief: 'Engineer who builds payment pipelines in Go.' })).toEqual([]);
  });
});

describe('the role of an ended job in the brief', () => {
  const now = { ...job('Hollowell', 'Leads a team.', 'Engineering Manager'), isCurrent: true };
  const ended = job('Fennel', 'Built exports.', 'Senior Software Engineer, Payments');
  const input = cv([now, ended], ['Java'], 'Engineering Manager');

  it.each([
    'Engineering manager and software engineer who uses Java.',
    'Engineering manager and senior software engineer who uses Java.',
    'Software engineer who uses Java at Hollowell.',
  ])('is rejected: %s', (brief) => {
    expect(codesOf({ brief, point: 'Leads a team at Hollowell.' }, { ...input })).toContain('ENDED_ROLE_IN_BRIEF');
  });

  it.each([
    'Engineering manager and former software engineer who uses Java.',
    'Engineering manager who worked as a software engineer in Java.',
    'Engineering manager, previously a software engineer in Java.',
    'Engineering manager who uses Java at Hollowell.',
    'Engineering manager who hires software engineers for Java.',
  ])('is allowed: %s', (brief) => {
    expect(codesOf({ brief, point: 'Leads a team at Hollowell.' }, input)).toEqual([]);
  });

  it.each<[string, SummaryInput]>([
    ['the role of the CV', cv([ended], ['Java'], 'Software Engineer')],
    ['a present title', cv([ended, { ...now, title: 'Principal Software Engineer' }], ['Java'], '')],
    ['the bio', { ...input, source: 'PROFILE', data: { bio: 'I am a software engineer.', experiences: [now, ended] } }],
  ])('is allowed when it is also %s', (_, of) => {
    const { violations } = checkSummary(
      { brief: 'Software engineer who uses Java for work.', points: ['Built exports at Fennel.'] },
      of
    );
    expect(violations.map(({ code }) => code)).not.toContain('ENDED_ROLE_IN_BRIEF');
  });

  it('is not a word of an employer', () => {
    const input = cv(
      [{ ...now, company: 'Recruiter Labs' }, job('Fennel', 'Hired people.', 'Recruiter')],
      ['Java'],
      ''
    );
    expect(
      codesOf(
        { brief: 'Engineering manager at Recruiter Labs, with Java.', point: 'Leads a team at Recruiter Labs.' },
        input
      )
    ).toEqual([]);
  });

  it('is not a title that is a skill', () => {
    const design = cv([now, job('Fennel', 'Apps.', 'Design')], ['Java'], 'Engineering Manager');
    expect(
      codesOf({ brief: 'Engineering manager skilled in design and Java.', point: 'Leads a team at Hollowell.' }, design)
    ).toEqual([]);
  });
});

describe('the prompt', () => {
  it.each(['CV', 'PROFILE'] as const)('invites no rating, no upgraded verb and no ended role, for a %s', (source) => {
    const { system } = buildSummaryPrompt({ source, data: cv([JOB]).data });
    expect(system).toContain('the main skills');
    expect(system).not.toMatch(/strongest|key skills/);
    expect(system).toContain(
      "Keep the CV's own verb for what the person did (maintained, supported, used); never upgrade it to built, led or designed."
    );
    expect(system).toContain('words that rate the person or a skill, such as strong,');
    expect(system).toContain('In the brief, name only the role of a current job.');
    expect(system).not.toContain('Builds...');
  });
});
