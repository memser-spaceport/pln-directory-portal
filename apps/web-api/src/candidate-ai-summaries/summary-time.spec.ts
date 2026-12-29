import { MemberCvImportStatus } from '@prisma/client';
import { CANDIDATE_SUMMARY_PROMPT_VERSION } from './candidate-ai-summaries.constants';
import { DEV_ANSWERS } from './eval/dev-answers';
import { checkSummary } from './summary-checks';
import { buildSummaryInput, SummaryExperience, SummaryInput, SummaryMember } from './summary-input';
import { buildSummaryPrompt } from './summary-prompt';
import { nameMatcher } from './summary-text';
import { jobTime, skillsOfOneJob } from './summary-time';

const NOW = new Date('2026-12-23T12:00:00.000Z');

describe('the time of a job', () => {
  it.each([
    // As the profile page counts: with the first and the last month.
    ['2019-01', '2021-12', false, '3 years'],
    ['2019-01', '2020-04', false, '1 year 4 months'],
    ['2020-01', '2021-01', false, '1 year 1 month'],
    ['2020-01', '2020-08', false, '8 months'],
    ['2019-11', '2020-02', false, '4 months'],
    ['2020-01', '2020-12', false, '1 year'],
    ['2020-01', '2020-02', false, '2 months'],
    ['2020-01-01T00:00:00.000Z', '2020-08-31T00:00:00.000Z', false, '8 months'],
    ['2021-05', '', true, 'since 2021'],
    ['2021-05', '2022-01', true, 'since 2021'],
    // Within one month nobody knows the length.
    ['2019-01', '2019-01', false, ''],
    ['2019-01-02T00:00:00.000Z', '2019-01-30T00:00:00.000Z', false, ''],
    // One date only.
    ['2019-01', '', false, ''],
    ['', '2021-12', false, ''],
    ['', '', true, ''],
    // A year only: the month is not guessed.
    ['2019', '2021', false, ''],
    ['2019', '', true, ''],
    ['2019-01', '2021', false, ''],
    ['2021-12', '2019-01', false, ''],
    ['2019-13', '2021-12', false, ''],
    ['0019-01', '2021-12', false, ''],
  ])('%s to %s, current: %s: "%s"', (start, end, isCurrent, time) => {
    expect(jobTime(start, end, isCurrent)).toBe(time);
  });
});

describe('the skills that have the time of one job', () => {
  const own = (skills: string[], ...descriptions: string[]) =>
    skillsOfOneJob(
      skills,
      descriptions.map((description) => ({ title: 'Engineer', description }))
    );

  it.each<[string, string[], string[], string[][]]>([
    ['a skill of one job', ['Go'], ['Writes Go services.', 'Wrote Rust.'], [['Go'], []]],
    ['a skill of two jobs', ['Go'], ['Writes Go services.', 'Wrote Go tools.'], [[], []]],
    ['a skill of no job', ['Go'], ['Writes services.', 'Wrote tools.'], [[], []]],
    ['a skill of two jobs in other letters', ['Kafka'], ['Runs Kafka.', 'Ran KAFKA.'], [[], []]],
    ['another name of the skill', ['PostgreSQL'], ['Runs PostgreSQL.', 'Ran Postgres.'], [[], []]],
    ['a verb', ['Go'], ['Helps teams go live.', 'Wrote tools.'], [[], []]],
    ['a part of another skill', ['C'], ['Writes C++ code.', 'Wrote tools.'], [[], []]],
    ['a part of a word', ['Java'], ['Writes JavaScript.', 'Wrote Java.'], [[], ['Java']]],
    ['a skill next to Japanese text', ['Vue'], ['検索画面をVueで開発', 'Wrote tools.'], [['Vue'], []]],
    ['a skill given twice', ['Go', 'Go'], ['Writes Go.', ''], [['Go'], []]],
  ])('%s', (_, skills, descriptions, expected) => {
    expect(own(skills, ...descriptions)).toEqual(expected);
  });

  it('counts the title too', () => {
    const jobs = [
      { title: 'Go Engineer', description: '' },
      { title: 'Analyst', description: 'Wrote Go.' },
    ];
    expect(skillsOfOneJob(['Go'], jobs)).toEqual([[], []]);
  });
});

describe('the time in the input', () => {
  const NO_HANDLES = {
    linkedinHandler: null,
    githubHandler: null,
    twitterHandler: null,
    telegramHandler: null,
    discordHandler: null,
    blueskyHandler: null,
  };
  type Row = [company: string, start: string | null, end: string | null, isCurrent?: boolean];
  const fromCv = (jobs: Row[], skills: string[] = [], description = 'Writes Go.'): SummaryMember => ({
    uid: 'm1',
    name: 'Tomasz Wrzesniak',
    bio: null,
    ...NO_HANDLES,
    experiences: [],
    cvImport: {
      status: MemberCvImportStatus.SUCCEEDED,
      payload: {
        role: 'Engineer',
        skills,
        experiences: jobs.map(([company, startDate, endDate, isCurrent = false]) => ({
          title: 'Engineer',
          company,
          description,
          startDate,
          endDate,
          isCurrent,
        })),
      },
      uploadedAt: NOW,
      updatedAt: NOW,
    },
  });
  const fromProfile = (jobs: Row[]): SummaryMember => ({
    ...fromCv([]),
    bio: 'I write services.',
    cvImport: null,
    experiences: jobs.map(([company, start, end, isCurrent = false]) => ({
      title: 'Engineer',
      company,
      description: null,
      startDate: new Date(`${start}-01T00:00:00.000Z`),
      endDate: end ? new Date(`${end}-01T00:00:00.000Z`) : null,
      isCurrent,
      isModifiedByUser: true,
    })),
  });
  const inputOf = (member: SummaryMember, now = NOW) => buildSummaryInput(member, now).input as SummaryInput;
  const timesOf = (member: SummaryMember) =>
    Object.fromEntries(inputOf(member).data.experiences.map(({ company, time }) => [company, time]));

  it('gives each job its own time, also when jobs overlap, and no total', () => {
    const member = fromCv([
      ['A', '2021-05', null, true],
      ['B', '2019-01', '2021-12'],
      ['C', '2020-01', '2020-08'],
      ['D', '2017-03', null],
      ['E', '2016-01', '2016-01'],
      ['F', null, '2015-04'],
    ]);
    expect(timesOf(member)).toEqual({ A: 'since 2021', B: '3 years', C: '8 months' });
    expect(JSON.stringify(inputOf(member).data)).not.toMatch(/2019|2020|2017|2016|2015|total/);
  });

  it('reads the jobs of the profile the same way', () => {
    const jobs: Row[] = [
      ['A', '2021-05', null, true],
      ['B', '2019-01', '2021-12'],
      ['C', '2018-01', null],
    ];
    expect(timesOf(fromProfile(jobs))).toEqual({ A: 'since 2021', B: '3 years' });
  });

  it('gives no time where the LinkedIn import may have guessed January from a year', () => {
    const jobs: Row[] = [
      ['A', '2019-01', '2021-06'],
      ['B', '2018-03', '2021-01'],
      ['C', '2021-01', null, true],
      ['D', '2018-03', '2021-06'],
    ];
    const imported = fromProfile(jobs);
    imported.experiences.forEach((row) => (row.isModifiedByUser = false));
    expect(timesOf(imported)).toEqual({ D: '3 years 4 months' });
    // A CV import gives a month, and so does the form in which the member edits the job.
    expect(timesOf(fromProfile(jobs))).toEqual({
      A: '2 years 6 months',
      B: '2 years 11 months',
      C: 'since 2021',
      D: '3 years 4 months',
    });
  });

  it('does not depend on the row order of two jobs of which only one may have a guessed month', () => {
    const member = fromProfile([
      ['A', '2019-01', '2021-06'],
      ['A', '2019-01', '2021-06'],
    ]);
    member.experiences[0].isModifiedByUser = false;
    const turned = { ...member, experiences: [...member.experiences].reverse() };
    expect(inputOf(turned).inputHash).toBe(inputOf(member).inputHash);
  });

  it('gives no time to a job without an employer', () => {
    expect(inputOf(fromCv([['', '2019-01', '2021-12']], ['Go'])).data.experiences[0]).toEqual({
      title: 'Engineer',
      company: '',
      description: 'Writes Go.',
      isCurrent: false,
    });
  });

  it('gives a skill the time of its only job, and none without a time', () => {
    const skills = (member: SummaryMember) => inputOf(member).data.experiences.map((job) => job.skills);
    expect(skills(fromCv([['A', '2019-01', '2021-12']], ['Go', 'Rust']))).toEqual([['Go']]);
    expect(skills(fromCv([['A', '2019-01', null]], ['Go']))).toEqual([undefined]);
    expect(
      skills(
        fromCv(
          [
            ['A', '2019-01', '2021-12'],
            ['B', '2017-01', '2018-12'],
          ],
          ['Go']
        )
      )
    ).toEqual([undefined, undefined]);
  });

  it.each([
    ['CV', fromCv],
    ['profile', fromProfile],
  ])('has the same hash in every month, and another one when a date changes: %s', (_, make) => {
    const jobs: Row[] = [
      ['A', '2021-05', null, true],
      ['B', '2019-01', '2021-12'],
    ];
    const { inputHash } = inputOf(make(jobs));
    for (const later of ['2027-01-01', '2027-06-30', '2036-12-23']) {
      expect(inputOf(make(jobs), new Date(later)).inputHash).toBe(inputHash);
    }
    expect(inputOf(make([jobs[0], ['B', '2019-01', '2022-01']])).inputHash).not.toBe(inputHash);
    expect(inputOf(make([['A', '2022-05', null, true], jobs[1]])).inputHash).not.toBe(inputHash);
  });

  it('does not depend on the row order of two jobs that differ only in the end date', () => {
    const jobs: Row[] = [
      ['A', '2019-01', '2021-12'],
      ['A', '2019-01', '2020-12'],
    ];
    expect(inputOf(fromProfile([...jobs].reverse())).inputHash).toBe(inputOf(fromProfile(jobs)).inputHash);
  });
});

const job = (company: string, time: string | undefined, skills?: string[], description = ''): SummaryExperience => ({
  title: 'Engineer',
  company,
  ...(time && { time }),
  ...(skills && { skills }),
  description,
  isCurrent: !!time?.startsWith('since'),
});
const JOBS = [
  job('Larkfield Payments', 'since 2021', ['Kafka', 'gRPC']),
  job('Quayside Hosting', '5 years', ['Go', 'Terraform'], 'Wrote Rust.'),
  job('Cal.com, Inc.', '1 year 4 months'),
  job('Brightcart', '5 years'),
  job('Tidewater Maps', undefined, undefined, 'Wrote Python.'),
  job('Two Rivers', '2 years'),
  job('Two Rivers', '8 months'),
];
const inputWith = (experiences: SummaryExperience[], bio?: string): SummaryInput => ({
  source: bio ? 'PROFILE' : 'CV',
  data: bio
    ? { bio, experiences }
    : {
        role: 'Backend Engineer',
        skills: ['Go', 'Kafka', 'gRPC', 'Terraform', 'Rust', 'Python'],
        experiences,
      },
  inputHash: 'hash',
  name: nameMatcher('Ana Morgan'),
});
const BRIEF = 'Backend engineer who works on payments and hosting.';
const codesOf = (text: string, input = inputWith(JOBS)) => [
  checkSummary({ brief: text, points: ['Worked on payments and hosting with other teams.'] }, input).violations.map(
    ({ code }) => code
  ),
  checkSummary({ brief: BRIEF, points: [text] }, input).violations.map(({ code }) => code),
];

describe('a time in an answer', () => {
  it.each([
    'Backend engineer, 5 years at Quayside Hosting, Go and Kafka.',
    'Backend engineer at Quayside Hosting for 5 years, with Go.',
    'Backend engineer (5 years at Quayside Hosting).',
    'Engineer at Quayside Hosting (5 years) and Two Rivers (2 years).',
    'Engineer at Two Rivers for 8 months on maps.',
    'Engineer at Cal.com for 1 year 4 months on calendars.',
    'Engineer at Cal.com, Inc. for 1 year 4 months.',
    'Engineer at Quayside Hosting, 5 years.',
    'At Quayside Hosting, wrote Go services for 5 years.',
    'Spent 5 years writing Go services at Quayside Hosting.',
    'Used Go for 5 years at Quayside Hosting.',
    'Backend engineer, 5\u00a0years at Quayside Hosting.',
    'Spent 5 years at Quayside Hosting and 2 years at Two Rivers.',
    'Ran hosting at Quayside Hosting for 5 years and maps at Two Rivers for 2 years.',
    'Spent 5 years at Quayside Hosting and at Two Rivers for 2 years.',
    'Spent 5 years each at Quayside Hosting and Brightcart.',
    'Engineer at Quayside Hosting and Brightcart for 5 years.',
    'Runs payments at Larkfield Payments since 2021.',
    'Since 2021, runs payments and budgets at Larkfield Payments.',
    'At Larkfield Payments since 2021, runs payments on Kafka.',
    'Spent 5 years at Quayside Hosting, and has been at Larkfield Payments since 2021.',
    'Has 5 years of Go at Quayside Hosting.',
    'Has 5 years of Go and Terraform at Quayside Hosting.',
    'Backend engineer with 5 years of Go.',
    'Backend engineer with 5 years of experience in Go and Terraform.',
    'Backend engineer who uses Kafka since 2021.',
    // The same time in other words (LAB-3806).
    'Engineer at Cal.com for 1 year and 4 months.',
    'Engineer at Cal.com for 1 year, 4 months on calendars.',
    'Engineer at Cal.com, 1 year and 4 months.',
    'Runs payments at Larkfield Payments since 2021, after 5 years at Quayside Hosting.',
    'Joined Larkfield Payments after 1 year and 4 months at Cal.com.',
    'After 5 years as an engineer at Quayside Hosting, runs payments at Larkfield Payments.',
    'Runs payments at Larkfield Payments; formerly 5 years at Quayside Hosting.',
    'Runs payments at Larkfield Payments, previously 5 years at Quayside Hosting.',
    'Runs payments at Larkfield Payments since 2021, previously 5 years at Quayside Hosting and 2 years at Two Rivers.',
    'Wrote Go services during a tenure of 5 years at Quayside Hosting.',
    'Wrote Go services at Quayside Hosting, with a tenure of 5 years.',
    'Runs payments at Larkfield Payments, after a tenure of 5 years at Quayside Hosting.',
    'Former backend engineer (5 years) at Quayside Hosting, Go and Terraform.',
    'Runs payments at Larkfield Payments, former engineer (1 year, 4 months) at Cal.com.',
    'Worked as a backend engineer (5 years) at Quayside Hosting and as an engineer (2 years) at Two Rivers.',
    'Uses Kafka since 2021, after 5 years of Go.',
    'Used Go and Terraform (5 years) at Quayside Hosting.',
  ])('is allowed: %s', (text) => {
    expect(codesOf(text)).toEqual([[], []]);
  });

  it.each([
    // Invented, rounded or reworded.
    'Backend engineer, 6 years at Quayside Hosting.',
    'Backend engineer, over 5 years at Quayside Hosting.',
    'Backend engineer, more than five years at Quayside Hosting.',
    'Backend engineer, nearly 5 years at Quayside Hosting.',
    'Backend engineer, ~5 years at Quayside Hosting.',
    'Backend engineer, 5+ years at Quayside Hosting.',
    'Backend engineer, 5 or more years at Quayside Hosting.',
    'Backend engineer, 5 years or more at Quayside Hosting.',
    'Backend engineer, 5 and a half years at Quayside Hosting.',
    'Backend engineer, 5.5 years at Quayside Hosting.',
    'Backend engineer, half a decade at Quayside Hosting.',
    'Backend engineer, over a decade at Quayside Hosting.',
    'Backend engineer, several years at Quayside Hosting.',
    'Backend engineer, a few years at Quayside Hosting.',
    'Backend engineer, sixteen years at Quayside Hosting.',
    'Backend engineer, thirty-one months at Quayside Hosting.',
    'Backend engineer for a year at Quayside Hosting.',
    'Ran a 5-year project at Quayside Hosting.',
    'Engineer at Cal.com for 1 year on calendars.',
    'Left Quayside Hosting 5 years ago.',
    // Only the phrase of the data, copied.
    'Backend engineer, five years at Quayside Hosting.',
    'Backend engineer, sixty months at Quayside Hosting.',
    'Backend engineer, 60 months at Quayside Hosting.',
    'Backend engineer, 5yrs at Quayside Hosting.',
    'Backend engineer, three whole years at Quayside Hosting.',
    'Backend engineer, three-plus years at Quayside Hosting.',
    'Backend engineer, seventy months at Quayside Hosting.',
    'Backend engineer, a hundred months at Quayside Hosting.',
    'Engineer at Cal.com for one year and four months.',
    'Built the web shop at Brightcart for over a year.',
    'Built the web shop at Brightcart for more than a year.',
    'Built the web shop at Brightcart for nearly a year.',
    'Built the web shop at Brightcart for a year and a half.',
    'Built the web shop at Brightcart for years.',
    'Backend engineer, upwards of 5 years at Quayside Hosting.',
    'Backend engineer, circa 5 years at Quayside Hosting.',
    'Backend engineer, c. 5 years at Quayside Hosting.',
    'Backend engineer, >= 5 years at Quayside Hosting.',
    'Backend engineer, close on 5 years at Quayside Hosting.',
    'Backend engineer, not quite 5 years at Quayside Hosting.',
    'Backend engineer for almost all of 5 years at Quayside Hosting.',
    'Backend engineer, exceeding 5 years at Quayside Hosting.',
    'Backend engineer, easily 5 years at Quayside Hosting.',
    'Backend engineer at Quayside Hosting, 5 years so far.',
    'Backend engineer at Quayside Hosting, 5 years total.',
    'Backend engineer at Quayside Hosting, 5 years in total.',
    'Backend engineer at Quayside Hosting for 5 years and counting.',
    'Runs payments at Larkfield Payments roughly since 2021.',
    'Runs payments at Larkfield Payments since early 2021.',
    'Prepares accounts for one academic year.',
    'Prepares accounts for a full financial year.',
    'Prepares accounts over 3 fiscal years.',
    'Prepares the accounts of the past fiscal year.',
    'Prepares accounts once a year for years.',
    'Prepares year-end accounts, over a decade in all.',
    'Prepares year-ending accounts for a team.',
    'Prepares the budget twice a year.',
    'Prepares the budget every 3 months.',
    // Of another topic in the same sentence.
    'Works in Go, with 5 years in the payments industry overall.',
    'Works at Quayside Hosting, with 5 years in the payments industry.',
    'Used Kafka for 5 years at Quayside Hosting.',
    'Has 5 years of backend Kafka at Quayside Hosting.',
    'Used Kafka for 5 years with Go at Quayside Hosting.',
    'Has 5 years of Go and Kafka at Quayside Hosting.',
    // Of another employer.
    'Engineer at Two Rivers for 5 years.',
    'Engineer at Quayside Hosting and Two Rivers for 5 years.',
    'Spent 2 years at Quayside Hosting and 5 years at Two Rivers.',
    'Built hosting at Quayside Hosting for 2 years and maps at Two Rivers for 5 years.',
    'Engineer at Two Rivers for 5 years with Quayside Hosting.',
    'Backend engineer at Larkfield Payments with 5 years of Go.',
    // Of an employer without a time, or added up.
    'Engineer at Tidewater Maps for 5 years.',
    'Engineer at Two Rivers for 2 years and 8 months.',
    'Backend engineer with 5 years of experience.',
    'Backend engineer with 12 years of experience, now at Larkfield Payments.',
    // A start that is not in the data.
    'Runs payments at Larkfield Payments since 2020.',
    'Runs payments at Larkfield Payments since May 2021.',
    'Runs payments at Larkfield Payments for 5 years.',
    'Engineer at Quayside Hosting since 2021.',
    // A skill of several jobs, of no job, or of another job.
    'Backend engineer with 5 years of Rust.',
    'Backend engineer with 5 years of Python.',
    'Backend engineer with 5 years of Kafka.',
    'Backend engineer with 5 years of Go and Kafka.',
    'Has 5 years of Kafka at Quayside Hosting.',
    'Has 5 years of Go at Brightcart.',
    'Backend engineer for 5 years, uses Go.',
    // The new words do not let a hedge, a changed number or two times through (LAB-3806).
    'Engineer at Cal.com for over 1 year and 4 months.',
    'Engineer at Cal.com for nearly 1 year and 4 months.',
    'Engineer at Cal.com for more than 1 year, 4 months.',
    'Engineer at Cal.com for 1 year and 5 months.',
    'Engineer at Cal.com for 2 years, 4 months.',
    'Engineer at Cal.com for 1 year and almost 4 months.',
    'Engineer at Cal.com for 1 year or 4 months.',
    'Engineer at Quayside Hosting for 1 year and 4 months.',
    'Engineer at Two Rivers for 2 years, 8 months.',
    'Runs payments at Larkfield Payments, after over 5 years at Quayside Hosting.',
    'Runs payments at Larkfield Payments, after nearly 5 years at Quayside Hosting.',
    'Runs payments at Larkfield Payments, after more than 5 years at Quayside Hosting.',
    'Runs payments at Larkfield Payments, after 6 years at Quayside Hosting.',
    'Runs payments at Larkfield Payments, formerly over 5 years at Quayside Hosting.',
    'Runs payments at Larkfield Payments, formerly 4 years at Quayside Hosting.',
    'Runs payments at Larkfield Payments, previously nearly 5 years at Quayside Hosting.',
    'Runs payments at Larkfield Payments, previously 4 years at Quayside Hosting.',
    'Wrote Go services during a tenure of over 5 years at Quayside Hosting.',
    'Wrote Go services during a tenure of 4 years at Quayside Hosting.',
    'Former backend engineer (over 5 years) at Quayside Hosting.',
    'Former backend engineer (5+ years) at Quayside Hosting.',
    'Former backend engineer (4 years) at Quayside Hosting.',
    // The time of another employer in the sentence.
    'Runs payments at Larkfield Payments since 2021, after 5 years at Two Rivers.',
    'Worked at Quayside Hosting, formerly 5 years at Two Rivers.',
    'Worked at Quayside Hosting, previously 5 years at Cal.com.',
    'Worked at Quayside Hosting after a tenure of 5 years at Two Rivers.',
    'Worked at Quayside Hosting, former engineer (5 years) at Two Rivers.',
    'Worked as a backend engineer (2 years) at Quayside Hosting and as an engineer (5 years) at Two Rivers.',
    // Before the job at Quayside Hosting, so not the time there.
    'Joined Quayside Hosting after 5 years.',
    'Joined Quayside Hosting after a tenure of 5 years.',
    'Engineer at Quayside Hosting, formerly 5 years.',
    'Engineer at Quayside Hosting, previously 5 years.',
    // Of a skill that this job does not have.
    'Used Kafka (5 years) at Quayside Hosting.',
    'Used Go and Kafka (5 years) at Quayside Hosting.',
    'Used Kafka and Go (5 years) at Quayside Hosting.',
  ])('is rejected: %s', (text) => {
    for (const codes of codesOf(text)) expect(codes).toContain('TIME_NOT_IN_DATA');
  });

  it('is rejected for a bio without jobs, also when the bio says it', () => {
    const input = inputWith([], 'I have 5 years of Go and work at Quayside Hosting since 2021.');
    for (const text of [
      'Backend engineer with 5 years of Go.',
      'Works at Quayside Hosting since 2021.',
      'Engineer who spent over a year on web hosting.',
      'Engineer who writes budgets for years.',
    ]) {
      expect(codesOf(text, input)[0]).toContain('TIME_NOT_IN_DATA');
    }
  });

  it.each([
    'QUAYSIDE HOSTING',
    'quayside hosting',
    'Quayside Hosting S.L.',
    'Quayside Hosting, S.A.',
    'Quayside Hosting AG',
    'Quayside Hosting B.V.',
    'Quayside Hosting Pvt. Ltd.',
    'Quayside Hosting Pty Ltd',
    'Quayside Hosting Co., Ltd.',
    'Quayside Hosting, Berlin',
    'Quayside Hosting GmbH, Berlin',
    'Quayside Hosting (YC W19)',
    'Quayside Hosting Inc. (YC W19)',
    'Quayside Hosting - Remote',
    'The Quayside Hosting',
  ])('is allowed when the CV spells the employer as %s', (company) => {
    const input = inputWith([job(company, '5 years')]);
    expect(codesOf('Worked for 5 years at Quayside Hosting on web hosting.', input)).toEqual([[], []]);
    expect(codesOf(`Worked for 5 years at ${company} on web hosting.`, input)).toEqual([[], []]);
    expect(codesOf('Worked for 4 years at Quayside Hosting on web hosting.', input)[1]).toContain('TIME_NOT_IN_DATA');
  });

  it.each(['X', 'A', 'HP', 'Next', 'Notion'])('is allowed for the employer %s, as a whole word only', (company) => {
    const input = inputWith([job(company, '5 years', undefined, 'Hosting for Xerox, HPE, Nextdoor and Notional.')]);
    expect(codesOf(`Worked for 5 years at ${company} on web hosting.`, input)).toEqual([[], []]);
    expect(codesOf(`A backend engineer, 5 years at ${company}.`, input)).toEqual([[], []]);
    for (const other of ['Xerox', 'HPE', 'Nextdoor', 'Notional']) {
      expect(codesOf(`Worked for 5 years at ${other} on web hosting.`, input)[1]).toContain('TIME_NOT_IN_DATA');
    }
  });

  it('does not take the article "A" for the employer', () => {
    const input = inputWith([job('A', '5 years')]);
    expect(codesOf('A backend engineer for 5 years, uses Rust.', input)[1]).toContain('TIME_NOT_IN_DATA');
  });

  it('does not take a small word for an employer in capitals', () => {
    const input = inputWith([job('NOTION', '5 years'), job('GO', '2 years')]);
    expect(codesOf('Has a notion of hosting for 5 years.', input)[1]).toContain('TIME_NOT_IN_DATA');
    expect(codesOf('Lets teams go live for 2 years.', input)[1]).toContain('TIME_NOT_IN_DATA');
  });

  it('is allowed for another name of the skill', () => {
    const input = { ...inputWith([job('Brightcart', '5 years', ['PostgreSQL'], 'Ran PostgreSQL.')]) };
    input.data = { role: 'Engineer', skills: ['PostgreSQL'], experiences: input.data.experiences };
    expect(codesOf('Backend engineer with 5 years of Postgres.', input)).toEqual([[], []]);
  });

  it('is allowed for a job of the profile', () => {
    const input = inputWith(JOBS, 'I write services.');
    expect(codesOf('Backend engineer, 5 years at Quayside Hosting.', input)[0]).toEqual([]);
    expect(codesOf('Backend engineer, 4 years at Quayside Hosting.', input)[0]).toEqual([
      'TIME_NOT_IN_DATA',
      'METRIC_OR_AWARD',
      'NAME_NOT_IN_SOURCE',
    ]);
  });

  it.each([
    'Prepares the year-end accounts of a shop.',
    'Prepares the year end accounts of a shop.',
    'Prepares the month-end accounts of a shop.',
    'Prepares the accounts at the end of year.',
    'Prepares the end-of-year accounts of a shop.',
    'Prepares the accounts at the end of the year.',
    'Prepares the budget every month.',
    'Prepares the budget each month and each year.',
    'Prepares the budget once a year.',
    'Prepares the budget per year and per month.',
    'Prepares monthly budgets for a shop.',
    'Prepares yearly budgets for a shop.',
    'Prepares annual budgets for a shop.',
    'Reviews the budgets annually for a shop.',
    'Plans the budget of the fiscal year.',
    'Plans the budget of the financial year.',
    'Plans the lessons of the academic year.',
  ])('is not a phrase that names no length: %s', (text) => {
    expect(codesOf(text)).toEqual([[], []]);
    const bio = inputWith([], 'I prepare budgets, lessons and accounts for a shop.');
    expect(codesOf(text, bio)[0]).toEqual([]);
  });

  it('must still match the data next to such a phrase', () => {
    const input = inputWith([job('Quayside Hosting', '3 years')]);
    const text = (time: string) => `Prepared year-end accounts for ${time} at Quayside Hosting.`;
    expect(codesOf(text('3 years'), input)).toEqual([[], []]);
    expect(codesOf(text('4 years'), input)[1]).toContain('TIME_NOT_IN_DATA');
    expect(codesOf('Prepared accounts for 3 years at Quayside Hosting.', inputWith(JOBS))[1]).toContain(
      'TIME_NOT_IN_DATA'
    );
  });

  it('does not let another number, year or metric through', () => {
    for (const text of [
      'Spent 5 years at Quayside Hosting with 5 million users.',
      'Spent 5 years at Quayside Hosting until 2020.',
      'Spent 5 years at Quayside Hosting and has decades of practice.',
    ]) {
      expect(codesOf(text)[0]).toContain('METRIC_OR_AWARD');
    }
    expect(codesOf('Spent 5 years at Quayside Hosting on ISO 27001.')[0]).toContain('NAME_NOT_IN_SOURCE');
  });

  it.each(['Experienced backend engineer.', 'Long-time backend engineer.', 'Prepares monthly budgets.'])(
    'words without a number stay allowed: %s',
    (text) => {
      expect(codesOf(text)).toEqual([[], []]);
    }
  );
});

/** How Claude words a time (LAB-3806), about the invented people of the dev check. */
describe('a time as Claude words it', () => {
  const inputOf = (file: string): SummaryInput => {
    const found = DEV_ANSWERS.find((answer) => answer.file === file);
    if (!found) throw new Error(file);
    return { source: 'CV', data: found.data, inputHash: 'hash', name: nameMatcher('') };
  };
  const codes = (file: string, text: string) => {
    const [brief, points] = text.startsWith('brief: ')
      ? [text.slice(7), ['Works with other teams on software.']]
      : ['Engineer who works on software.', [text]];
    return checkSummary({ brief, points }, inputOf(file)).violations.map(({ code }) => code);
  };

  it.each([
    ['A1', 'Wrote map tiles in Python at Tidewater Maps for 2 years 10 months.'],
    ['A1', 'Wrote map tiles in Python at Tidewater Maps for 2 years and 10 months.'],
    ['A1', 'Wrote map tiles in Python at Tidewater Maps for 2 years, 10 months.'],
    ['A1', 'Builds the payment ledger at Larkfield Payments since 2020, after 2 years 10 months at Tidewater Maps.'],
    [
      'A2',
      'brief: Data engineer at Saltmarsh Analytics since 2021, Airflow; formerly 3 years 4 months at Brindlewood Freight.',
    ],
    ['A4', 'Former system administrator (4 years 1 month) at Oakmere Clinic, looked after the Linux servers.'],
    ['A4', 'Looked after the Linux servers during a tenure of 4 years 1 month at Oakmere Clinic.'],
    ['A1', 'Former junior developer at Tidewater Maps (2 years 10 months), wrote map tiles in Python.'],
    ['A1', 'Spent 2 years 10 months at Tidewater Maps on map tiles in Python.'],
    ['A1', 'Junior developer for 2 years 10 months at Tidewater Maps, wrote map tiles.'],
    ['A1', 'Builds the payment ledger in Go, working at Larkfield Payments since 2020.'],
    ['A4', 'Currently at Cinderpath Cloud, since 2023, runs the Kubernetes clusters.'],
  ])('is allowed for %s: %s', (file, text) => {
    expect(codes(file, text)).toEqual([]);
  });

  it.each([
    ['A1', 'At Tidewater Maps, wrote map tiles in Python over 2 years 10 months.'],
    ['A1', 'Wrote map tiles in Python at Tidewater Maps over the course of 2 years 10 months.'],
    ['A1', 'Wrote map tiles in Python at Tidewater Maps. Held the role for 2 years 10 months.'],
    ['A2', 'Wrote SQL reports during a 3-year 4-month role at Brindlewood Freight.'],
    ['A1', 'Wrote map tiles in Python at Tidewater Maps for nearly 2 years and 10 months.'],
    ['A1', 'Wrote map tiles in Python at Tidewater Maps for more than 2 years, 10 months.'],
    ['A1', 'Wrote map tiles in Python at Tidewater Maps for 2 years and 11 months.'],
    ['A2', 'Works at Saltmarsh Analytics, after 2 years 10 months at Brindlewood Freight.'],
    ['A2', 'Works at Saltmarsh Analytics after 3 years 4 months.'],
    ['A4', 'Former system administrator (4 years 1 month) at Cinderpath Cloud.'],
  ])('is rejected for %s: %s', (file, text) => {
    expect(codes(file, text)).toContain('TIME_NOT_IN_DATA');
  });
});

describe('the prompt', () => {
  it.each(['CV', 'PROFILE'] as const)('allows only the times of the data, for a %s', (source) => {
    const { system, prompt } = buildSummaryPrompt({ source, data: inputWith(JOBS).data });
    expect(system).toContain('It is the only time you may name. Copy it exactly');
    expect(system).toContain('Never work out, add up, round or reword a time');
    expect(system).toContain('numbers of people, users or money, also when the data has them');
    expect(system).not.toContain('years or lengths of time, also when');
    expect(prompt).toContain('"company":"Quayside Hosting","time":"5 years","skills":["Go","Terraform"]');
  });

  it('has a new version, so that every summary is made again', () => {
    expect(CANDIDATE_SUMMARY_PROMPT_VERSION).toBe(5);
  });

  it('asks for the time in the brief of a CV', () => {
    const { system } = buildSummaryPrompt(inputWith(JOBS));
    expect(system).toContain('"Backend engineer at Quayside Hosting since 2021, Go and Kafka"');
  });
});
