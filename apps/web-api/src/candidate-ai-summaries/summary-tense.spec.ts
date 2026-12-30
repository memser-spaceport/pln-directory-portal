import { DEV_ANSWERS, RECHECK_ANSWERS } from './eval/dev-answers';
import { checkSummary } from './summary-checks';
import { SummaryExperience } from './summary-input';
import { buildSummaryPrompt } from './summary-prompt';
import { skillFiller, wrongTense } from './summary-tense';
import { nameMatcher } from './summary-text';
import { skillsOfOneJob } from './summary-time';

const job = (company: string, isCurrent: boolean, description = ''): SummaryExperience => ({
  title: 'Analyst',
  company,
  description,
  isCurrent,
});
const JOBS = [job('Saltmarsh', true), job('Brindlewood Freight', false)];
const codeOf = (point: string, jobs = JOBS) => wrongTense(point, jobs)?.code;

describe('an ended job in the present tense', () => {
  it.each([
    'Writes SQL reports on delivery times at Brindlewood Freight.',
    'Leads the reporting of routes for Brindlewood Freight.',
    "Maintains Brindlewood Freight's SQL reports.",
    'At Brindlewood Freight, writes SQL reports.',
    'As an analyst at Brindlewood Freight, writes SQL reports.',
    'Data analyst who writes SQL reports at Brindlewood Freight.',
    'Launches delivery reports at Brindlewood Freight.',
    'Focuses on delivery reports at Brindlewood Freight.',
    'Currently an analyst at Brindlewood Freight.',
    'Now an analyst at Brindlewood Freight.',
    'Analyst at Brindlewood Freight, now on the routes team.',
    'Builds pipelines in SQL. Writes reports at Brindlewood Freight.',
  ])('rejects: %s', (point) => {
    expect(codeOf(point)).toBe('ENDED_JOB_IN_PRESENT');
  });

  it.each([
    'Wrote SQL reports on delivery times at Brindlewood Freight.',
    'Wrote SQL reports that are now in use at Brindlewood Freight.',
    'SQL reports and route tests at Brindlewood Freight.',
    'Analyst at Now Foods and at Brindlewood Freight.',
    'Writes pipelines in SQL, and wrote reports at Brindlewood Freight.',
    'Writes pipelines in SQL, previously at Brindlewood Freight.',
    'Writes pipelines in SQL after a time at Brindlewood Freight.',
    'Writes pipelines in SQL. Wrote reports at Brindlewood Freight.',
    'Writes integrations with the Brindlewood Freight API.',
    'Writes reports at Saltmarsh, as at Brindlewood Freight.',
    'Writes SQL reports on delivery times.',
    'Led a team at Brindlewood Freight until 2022.',
  ])('passes: %s', (point) => {
    expect(codeOf(point)).toBeUndefined();
  });

  it('reads an employer with no legal form, and no word of its name', () => {
    const jobs = [job('Cal.com, Inc.', false), job('Now Works Ltd', false)];
    expect(codeOf('Writes the calendar at Cal.com in the backend.', jobs)).toBe('ENDED_JOB_IN_PRESENT');
    expect(codeOf('Analyst for deliveries at Now Works.', jobs)).toBeUndefined();
  });
});

describe('an ended job with "has" and a participle', () => {
  const TWO_ENDED = [...JOBS, job('Tidewater Maps', false)];

  it.each([
    'Has written map tiles at Tidewater Maps for 2 years 10 months.',
    'Has worked at Tidewater Maps for 2 years 10 months.',
    'Has kept the build scripts at Tidewater Maps.',
    'Has run the nightly jobs at Tidewater Maps.',
    'Has used Python at Tidewater Maps.',
    'Has spent 2 years 10 months at Tidewater Maps.',
    'Has been working at Tidewater Maps for 2 years 10 months.',
    'Has been an analyst at Tidewater Maps.',
    'Has also mainly written map tiles at Tidewater Maps.',
    'At Tidewater Maps, has written map tiles.',
    'Analyst who has worked at Tidewater Maps.',
    'Wrote map tiles and has kept the build scripts at Tidewater Maps.',
    'Analysts who have worked at Tidewater Maps.',
    'Has worked at Tidewater Maps and Brindlewood Freight.',
    'Has worked at Tidewater Maps after Brindlewood Freight.',
  ])('rejects: %s', (point) => {
    expect(codeOf(point, TWO_ENDED)).toBe('ENDED_JOB_IN_PRESENT');
  });

  it.each([
    'Has previously worked at Tidewater Maps on map tiles.',
    'Has formerly kept the build scripts at Tidewater Maps.',
    'Worked at Tidewater Maps for 2 years 10 months.',
    'Has worked at Saltmarsh since 2021.',
    'Has kept the pipelines at Saltmarsh since 2021.',
    'Has been working at Saltmarsh since 2021.',
    // A point with both kinds of employer is not read.
    'Has worked at Saltmarsh since 2021 and wrote map tiles at Tidewater Maps.',
    'Keeps the pipelines at Saltmarsh and has written map tiles at Tidewater Maps.',
    // Not about the person, or no participle.
    'Wrote build scripts that have replaced the manual steps at Tidewater Maps.',
    'Wrote a tool that runs at night and has replaced the manual steps at Tidewater Maps.',
    'Has advanced SQL training from the time at Tidewater Maps.',
    'Has written integrations with the Tidewater Maps API.',
  ])('passes: %s', (point) => {
    expect(codeOf(point, TWO_ENDED)).toBeUndefined();
  });

  it('is a reason to reject a point, not a brief', () => {
    const input = {
      source: 'CV' as const,
      inputHash: 'hash',
      name: nameMatcher(''),
      data: { role: 'Analyst', skills: [], experiences: TWO_ENDED },
    };
    const text = 'Analyst who has worked at Tidewater Maps and Brindlewood Freight.';
    const codes = (brief: string, point: string) =>
      checkSummary({ brief, points: [point] }, input).violations.map(({ code }) => code);
    expect(codes('Analyst at Saltmarsh.', text)).toEqual(['ENDED_JOB_IN_PRESENT']);
    expect(codes(text, 'Works as an analyst at Saltmarsh.')).toEqual([]);
  });
});

describe('a current job in the past tense', () => {
  it.each([
    'Worked at Saltmarsh as an analyst.',
    'Previously worked at Saltmarsh as an analyst.',
    'Built Airflow pipelines at Saltmarsh.',
    'At Saltmarsh, built Airflow pipelines.',
    'Data engineer who maintained the pipelines at Saltmarsh.',
    "Managed Saltmarsh's pipelines.",
  ])('rejects: %s', (point) => {
    expect(codeOf(point)).toBe('CURRENT_JOB_IN_PAST');
  });

  it.each([
    'Builds Airflow pipelines at Saltmarsh.',
    'Built the pipelines at Saltmarsh and maintains them.',
    'Built the pipelines that are now in use at Saltmarsh.',
    'Founded the data team at Saltmarsh.',
    'Launched the shipping data product at Saltmarsh.',
    'Wrote reports before the work on pipelines at Saltmarsh.',
    'Built connectors to the Saltmarsh API.',
    'Pipelines built in Airflow at Saltmarsh.',
    'Built Airflow pipelines for shipping data.',
    'Worked at Brindlewood Freight, then at Saltmarsh.',
    'Focused on shipping pipelines at Saltmarsh.',
    'Specialized in Airflow at Saltmarsh.',
    'Specialised in Airflow at Saltmarsh.',
    'Has led the pipelines team at Saltmarsh.',
    'Leads the pipelines team at Saltmarsh.',
    'Worked in retail; builds Airflow pipelines at Saltmarsh.',
    'Managed services engineer who runs the pipelines at Saltmarsh.',
  ])('passes: %s', (point) => {
    expect(codeOf(point)).toBeUndefined();
  });

  it('allows finished work that the candidate describes in the past, but not "worked at"', () => {
    const jobs = [job('Saltmarsh', true, 'Runs peer sync. Wrote the gossip layer.')];
    expect(codeOf('Wrote the gossip layer at Saltmarsh.', jobs)).toBeUndefined();
    expect(codeOf('Worked at Saltmarsh on the gossip layer.', jobs)).toBe('CURRENT_JOB_IN_PAST');
    const other = [job('Saltmarsh', true, 'Runs peer sync.'), job('Halden', false, 'Wrote the gossip layer.')];
    expect(codeOf('Wrote the gossip layer at Saltmarsh.', other)).toBe('CURRENT_JOB_IN_PAST');
  });
});

describe('an employer with an ended and a current job', () => {
  const points = ['Writes SQL reports at Copperline.', 'Worked at Copperline on SQL reports.'];

  it.each([
    ['the same name', 'Copperline', 'Copperline'],
    ['another legal form', 'Copperline, Inc.', 'Copperline'],
    ['a longer name, ended', 'Copperline', 'Copperline Labs'],
    ['a longer name, current', 'Copperline Labs', 'Copperline'],
  ])('is skipped: %s', (_, current, ended) => {
    const jobs = [job(current, true), job(ended, false)];
    expect(points.map((point) => codeOf(point, jobs))).toEqual([undefined, undefined]);
  });
});

describe('filler', () => {
  it.each([
    'Answers tickets using support skills.',
    'Tests the web app using quality assurance skills at Bluefinch.',
    'Answers tickets, applying customer service expertise.',
    'Answers tickets utilizing Support Skills',
  ])('rejects: %s', (point) => {
    expect(skillFiller(point, ['Support', 'Quality assurance'])).not.toBeNull();
  });

  it.each([
    'Answers tickets using Zendesk and SQL.',
    'Skilled in support and quality assurance.',
    'Builds a job search using a skills taxonomy.',
    'Builds agents using shared knowledge bases.',
    'Builds private payments using zero knowledge at Aztec.',
    'Builds private payments using zero knowledge and Rust.',
    'Builds dashboards using Tableau and teaches writing skills.',
    'Writes tests using Go and teaches skills.',
  ])('passes: %s', (point) => {
    expect(skillFiller(point, [])).toBeNull();
  });

  it.each([
    ['Builds voice apps using Alexa Skills for smart homes.', 'Alexa Skills'],
    ['Builds agents using Claude Skills and MCP.', 'Claude Skills'],
    ['Builds agents using the Claude Skills.', 'Claude Skills'],
  ])('passes a name of the data: %s', (point, name) => {
    expect(skillFiller(point, [name])).toBeNull();
    expect(skillFiller(point, ['Claude', 'Alexa'])).not.toBeNull();
  });

  it('finds filler after such a name', () => {
    const point = 'Builds agents using Claude Skills and answers tickets using support skills.';
    expect(skillFiller(point, ['Claude Skills'])).toBe('using support skills');
  });
});

describe('the 19 answers of the dev check', () => {
  it('have the skills of each job as the code finds them', () => {
    for (const { data } of DEV_ANSWERS) {
      const found = skillsOfOneJob('bio' in data ? [] : data.skills, data.experiences);
      expect(data.experiences.map(({ skills }) => skills ?? [])).toEqual(
        found.map((skills, index) => (data.experiences[index].time ? skills : []))
      );
    }
  });

  const rejectedOf = (answers: typeof DEV_ANSWERS) =>
    answers.flatMap(({ file, data, brief, points }) => {
      const input = {
        source: 'bio' in data ? 'PROFILE' : 'CV',
        data,
        inputHash: 'hash',
        name: nameMatcher(''),
      } as const;
      return checkSummary({ brief, points }, input).violations.map(({ code, match }) => `${file} ${code} ${match}`);
    });

  it('rejects the 8 with a wrong tense, and one more', () => {
    expect(DEV_ANSWERS).toHaveLength(19);
    expect(rejectedOf(DEV_ANSWERS)).toEqual([
      'A1 CURRENT_JOB_IN_PAST built',
      'A2 ENDED_JOB_IN_PRESENT writes',
      'A4 CURRENT_JOB_IN_PAST operated',
      'B1 CURRENT_JOB_IN_PAST worked',
      'C3 CURRENT_JOB_IN_PAST worked',
      'E1 CURRENT_JOB_IN_PAST developed',
      'E2 CURRENT_JOB_IN_PAST developed',
      'E3 CURRENT_JOB_IN_PAST worked',
      // The CV says "Drew screens": the one right answer of the 39 that the verb check rejects.
      'E4 VERB_NOT_IN_JOB Created',
    ]);
  });

  it('rejects of the 20 answers of the recheck only the rating, the upgraded verb and the ended role', () => {
    expect(RECHECK_ANSWERS).toHaveLength(20);
    expect(rejectedOf(RECHECK_ANSWERS)).toEqual([
      'A1 RATING_NOT_IN_SOURCE strong',
      'A2 VERB_NOT_IN_JOB Builds',
      'A3 ENDED_ROLE_IN_BRIEF software engineer',
    ]);
  });
});

describe('the prompt', () => {
  const systemOf = (source: 'CV' | 'PROFILE') =>
    buildSummaryPrompt({ source, data: { role: '', skills: [], experiences: JOBS } }).system;

  it.each(['CV', 'PROFILE'] as const)('states the tense both ways and forbids filler, for a %s', (source) => {
    const system = systemOf(source);
    expect(system).toContain('- "isCurrent" says whether the person still has the job.');
    expect(system).toContain('a job with "isCurrent": true in the present tense ("Maintains...", "Works at...")');
    expect(system).toContain('a job with "isCurrent": false in the past tense ("Maintained...", "Worked at...")');
    expect(system).toContain('Never write about an ended job as if it goes on, or about a current job as if it ended.');
    expect(system).toContain('("Maintains..." or, for an ended job, "Maintained..."; "Backend engineer who...")');
    expect(system).toContain('filler that names a skill and adds no fact, such as "using support skills"');
  });

  it('asks where the person works or worked', () => {
    expect(systemOf('CV')).toContain('where the person works or worked');
  });
});
