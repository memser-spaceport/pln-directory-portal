import { checkSummary } from './summary-checks';
import { SummaryExperience, SummaryInput } from './summary-input';
import { nameMatcher } from './summary-text';

const job = (title: string, company: string, time: string, description: string, skills?: string[]) => ({
  title,
  company,
  ...(time && { time }),
  ...(skills && { skills }),
  description,
  isCurrent: time.startsWith('since'),
});
const LADLE = 'The Copper Ladle Restaurant and Function Rooms';
const STUDIO = 'Studio Nine Harbours Marketing and Print';
const ROUTE = 'Mapleroute Accessible Travel Planning and Ticketing Cooperative';
/** An invented CV with long employer names, one of the real dev check. */
const EXPERIENCES: SummaryExperience[] = [
  job('Full Stack Developer', ROUTE, 'since 2023', 'Implements features of the trip planner in React.', ['React']),
  job('Web Developer (part-time)', STUDIO, '2 years', 'Made campaign sites in Next.js.', ['Next.js']),
  job('Sous Chef', LADLE, '6 years 6 months', 'Ran the pastry section and ordered stock.'),
  job('Kitchen Porter', LADLE, '', 'Washed up at weddings.'),
];
const INPUT: SummaryInput = {
  source: 'CV',
  data: { role: 'Full Stack Developer', skills: ['React', 'Next.js', 'JavaScript'], experiences: EXPERIENCES },
  inputHash: 'hash',
  name: nameMatcher(''),
};
const check = (point: string) =>
  checkSummary({ brief: 'Full Stack Developer working with React.', points: [point] }, INPUT).violations;
const FOLLOW_ON = ['TIME_NOT_IN_DATA', 'METRIC_OR_AWARD', 'NAME_NOT_IN_SOURCE'];

describe('the cause of a time that is not in the data', () => {
  it.each([
    // No known employer in the sentence: a shortened name, or none.
    ['no-employer', true, 'Worked as a sous chef for 6 years 6 months at The Copper Ladle.'],
    ['no-employer', true, 'Worked as a sous chef for 6 years 6 months at copper ladle.'],
    ['no-employer', true, 'Worked as a web developer for 2 years at Studio Nine Harbours.'],
    ['no-employer', true, 'Worked for 6 years 6 months at The Copper Ladle Restaurant & Function Rooms.'],
    ['no-employer', false, 'Has worked at Mapleroute since 2023.'],
    ['no-employer', false, 'Worked as a sous chef for 6 years 6 months at the restaurant.'],
    ['no-employer', false, 'Worked as a sous chef for 6 years 6 months, running the pastry section.'],
    ['no-employer', false, `Ran the pastry section at ${LADLE}. Worked as a sous chef for 6 years 6 months.`],
    // The employer is there, and the sentence does not tie the time to it.
    ['unclear', true, `Worked for 6 years 6 months running the pastry section and ordering stock at ${LADLE}.`],
    ['unclear', true, `Worked for 2 years as a web developer (part-time) at ${STUDIO}.`],
    // The time of another job, or of a skill that this job does not name.
    ['other-value', true, `Worked as a sous chef for 2 years at ${LADLE}.`],
    ['other-value', true, `Used JavaScript for 2 years at ${STUDIO}.`],
    // A wrong length, or a hedge.
    ['not-a-known-time', true, `Worked as a sous chef for 5 years at ${LADLE}.`],
    ['not-a-known-time', true, 'Worked as a sous chef for 5 years at The Copper Ladle.'],
    ['not-a-known-time', true, `Worked as a sous chef for over 6 years 6 months at ${LADLE}.`],
    ['not-a-known-time', false, 'Worked as a sous chef for 5 years.'],
  ])('is %s (start of an employer: %s) for: %s', (cause, employerStart, point) => {
    const violations = check(point);
    // The codes are those of before the cause was there.
    expect([...new Set(violations.map(({ code }) => code))]).toEqual(FOLLOW_ON);
    expect(violations[0]).toMatchObject({ code: 'TIME_NOT_IN_DATA', time: { cause, employerStart } });
    violations.slice(1).forEach((violation) => expect(violation).not.toHaveProperty('time'));
  });

  it.each([
    `Worked as a sous chef for 6 years 6 months at ${LADLE}.`,
    `Worked at ${LADLE} for 6 years 6 months.`,
    `Has worked at ${ROUTE} since 2023.`,
    'Ran the pastry section at The Copper Ladle.',
    'Implements features in React since 2023.',
  ])('does not reject what passed before: %s', (point) => {
    expect(check(point)).toEqual([]);
  });
});
