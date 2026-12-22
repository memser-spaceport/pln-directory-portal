import { checkSummary, SummaryCheckCode } from './summary-checks';
import { SummaryData, SummaryInput } from './summary-input';
import { nameMatcher } from './summary-text';

const CV_DATA = {
  role: 'Backend Engineer',
  skills: ['Go', 'PostgreSQL', 'Kafka', 'C++', 'JavaScript', 'OpenTelemetry'],
  experiences: [
    {
      title: 'Site Reliability Engineer',
      company: 'JP Morgan',
      description: 'Writes the ledger service in Go. Runs grant writing workshops.',
      isCurrent: true,
    },
  ],
};

const inputWith = (data: SummaryData, name = 'Ana Morgan'): SummaryInput => ({
  source: 'bio' in data ? 'PROFILE' : 'CV',
  data,
  inputHash: 'hash',
  name: nameMatcher(name),
});

const withDescription = (description: string): SummaryInput =>
  inputWith({ ...CV_DATA, experiences: [{ ...CV_DATA.experiences[0], description }] });

const BRIEF = 'Builds ledger services in Go with PostgreSQL and Kafka.';
const POINT = 'Writes the ledger service at JP Morgan.';
const codes = (raw: unknown, input = inputWith(CV_DATA)) => checkSummary(raw, input).violations.map(({ code }) => code);
const codesOf = (point: string, input = inputWith(CV_DATA)) => codes({ brief: BRIEF, points: [point] }, input);

describe('checkSummary', () => {
  it('passes a summary that keeps to the data, trimmed', () => {
    expect(checkSummary({ brief: ` ${BRIEF} `, points: [POINT] }, inputWith(CV_DATA))).toEqual({
      output: { brief: BRIEF, points: [POINT] },
      violations: [],
    });
  });

  it('gives a profile summary no points, also when the model returns some', () => {
    const input = inputWith({ bio: 'I build ledger services in Go with PostgreSQL and Kafka.', experiences: [] });
    expect(checkSummary({ brief: BRIEF, points: [POINT] }, input)).toEqual({
      output: { brief: BRIEF, points: [] },
      violations: [],
    });
  });

  it.each<[string, unknown, SummaryCheckCode]>([
    ['nothing', null, 'INVALID_SHAPE'],
    ['no points field', { brief: BRIEF }, 'INVALID_SHAPE'],
    ['a point that is not text', { brief: BRIEF, points: [1] }, 'INVALID_SHAPE'],
    ['an empty answer', { brief: ' ', points: [] }, 'EMPTY_SUMMARY'],
    ['an empty brief with points', { brief: '', points: [POINT] }, 'BRIEF_LENGTH'],
    ['a brief of 19', { brief: 'a'.repeat(19), points: [POINT] }, 'BRIEF_LENGTH'],
    ['a brief of 161', { brief: 'a'.repeat(161), points: [POINT] }, 'BRIEF_LENGTH'],
    ['no points', { brief: BRIEF, points: [] }, 'POINTS_COUNT'],
    ['4 points', { brief: BRIEF, points: [POINT, POINT, POINT, POINT] }, 'POINTS_COUNT'],
    ['a point of 19', { brief: BRIEF, points: ['a'.repeat(19)] }, 'POINT_LENGTH'],
    ['a point of 181', { brief: BRIEF, points: ['a'.repeat(181)] }, 'POINT_LENGTH'],
  ])('rejects %s', (_, raw, code) => {
    expect(codes(raw)).toEqual([code]);
  });

  it.each([
    [20, 20],
    [160, 180],
  ])('passes a brief of %i and points of %i', (brief, point) => {
    expect(codes({ brief: 'a'.repeat(brief), points: Array(3).fill('a'.repeat(point)) })).toEqual([]);
  });

  it('checks the brief too', () => {
    expect(codes({ brief: 'Writes the ledger service, an ideal hire.', points: [POINT] })).toEqual(['SCORE_OR_FIT']);
  });

  it.each<[SummaryCheckCode, string]>([
    ['FORMATTING', 'Writes the ledger\nservice in the backend.'],
    ['FORMATTING', 'Writes the <b>ledger</b> service in the backend.'],
    ['FORMATTING', 'Writes the **ledger** service in the backend.'],
    ['FORMATTING', '- writes the ledger service in the backend.'],
    ['CONTACT_DETAILS', 'Writes the ledger service, see www.ledger.example now.'],
    ['CONTACT_DETAILS', 'Writes the ledger service, reach at a@b.example now.'],
    ['CONTACT_DETAILS', 'Writes the ledger service, call +351 912 345 678 now.'],
    ['MEMBER_NAME', 'The ledger service that ana morgan writes in the backend.'],
    ['MEMBER_NAME', 'The ledger service that ana writes in the backend.'],
    ['SCORE_OR_FIT', 'Writes the ledger service, rated 10/10 for the backend.'],
    ['SCORE_OR_FIT', 'Writes the ledger service, a strong fit for the backend.'],
    ['SCORE_OR_FIT', 'Writes the ledger service and is recommended for the role.'],
    ['SCORE_OR_FIT', 'Writes the ledger service; a top candidate for the backend.'],
    ['METRIC_OR_AWARD', 'Writes the ledger service for five years in the backend.'],
    ['METRIC_OR_AWARD', 'Writes the award-winning ledger service in the backend.'],
    ['GENDERED_PRONOUN', 'Writes the ledger service with her backend skills.'],
    ['SENIORITY_NOT_IN_SOURCE', 'Writes the ledger service as a senior engineer.'],
    ['SENIORITY_NOT_IN_SOURCE', 'Leads the work on the ledger service in the backend.'],
    ['SENIORITY_NOT_IN_SOURCE', 'Writes the ledger service with extensive backend skills.'],
    ['NAME_NOT_IN_SOURCE', 'Writes the ledger service at Goldman in the backend.'],
    ['NAME_NOT_IN_SOURCE', 'Writes the ledger service over REST in the backend.'],
    ['NAME_NOT_IN_SOURCE', 'Writes the ledger service with kubernetes in the backend.'],
    ['NAME_NOT_IN_SOURCE', 'Kubernetes work on the ledger service in the backend.'],
    ['NAME_NOT_IN_SOURCE', 'Writes the ledger service in Java in the backend.'],
    ['NAME_NOT_IN_SOURCE', 'Writes the ledger service in C# in the backend.'],
    ['NAME_NOT_IN_SOURCE', 'Writes the ledger service 台帳 in the backend.'],
  ])('%s: %s', (code, point) => {
    // The first code is the one that is stored.
    expect(codesOf(point)[0]).toBe(code);
  });

  it('rejects a percentage and a multiplier', () => {
    expect(codesOf('Makes the ledger service 47% cheaper in the backend.')).toContain('SCORE_OR_FIT');
    expect(codesOf('Makes the ledger service 3x cheaper in the backend.')).toContain('METRIC_OR_AWARD');
  });

  it.each([
    'Writes the ledger service in Postgres and C++ at JP Morgan.',
    'Works as an SRE on the ledger service with Open Telemetry.',
    'Works as a Software Engineer on the ledger service.',
    "Runs JP Morgan's workshops on writing for the ledger team.",
    'Backend work, e.g. the ledger service, in JS and Go.',
  ])('allows %s', (point) => {
    expect(codesOf(point)).toEqual([]);
  });

  it.each([
    ['Senior engineer on the ledger.', 'Works as a senior engineer on the ledger service.'],
    ['Led the ledger team.', 'Leads the team of the ledger service.'],
    ['Ingeniera sénior; lideró el equipo.', 'Works as a senior engineer and leads the team.'],
    ['Built recommendation engines.', 'Builds recommendation engines for the ledger service.'],
    ['Credit scoring and rating models.', 'Builds credit scoring and rating models for ledgers.'],
  ])('allows a word that the source has: %s', (description, point) => {
    expect(codesOf(point, withDescription(description))).toEqual([]);
  });

  it('allows a word of the data that is also the name', () => {
    const grant = inputWith(CV_DATA, 'Grant Olsen');
    expect(codesOf('Grant writing workshops for the ledger team.', grant)).toEqual([]);
    const mark = inputWith(CV_DATA, 'Mark Olsen');
    expect(codesOf('Mark writes the ledger service in the backend.', mark)).toEqual(['MEMBER_NAME']);
  });

  it('does not take a Latin technology next to Japanese text for a new name', () => {
    expect(codesOf('Works on a search page in TypeScript.', withDescription('検索画面をTypeScriptで開発'))).toEqual([]);
  });
});
