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
    ['TIME_NOT_IN_DATA', 'Writes the ledger service for five years in the backend.'],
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

  it('rejects a point with a wrong tense or filler, and does not read the brief for them', () => {
    const point = 'Worked at JP Morgan using backend skills.';
    expect(checkSummary({ brief: BRIEF, points: [POINT, point] }, inputWith(CV_DATA)).violations).toEqual([
      { code: 'CURRENT_JOB_IN_PAST', match: 'worked' },
      { code: 'SKILL_FILLER', match: 'using backend skills' },
    ]);
    expect(codes({ brief: point, points: [POINT] })).toEqual([]);
  });

  it('passes a skill of the data that ends like filler', () => {
    const point = 'Builds agents using Claude Skills at JP Morgan.';
    expect(codesOf(point, inputWith({ ...CV_DATA, skills: [...CV_DATA.skills, 'Claude Skills'] }))).toEqual([]);
    expect(codesOf(point, inputWith({ ...CV_DATA, skills: [...CV_DATA.skills, 'Claude'] }))).toContain('SKILL_FILLER');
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

  describe('a stored handle that is the short form of an employer', () => {
    const answer = 'Built payments at AcmeLabs.';
    const withHandle = (company: string): SummaryInput => ({
      ...inputWith({ ...CV_DATA, experiences: [{ ...CV_DATA.experiences[0], company, description: answer }] }),
      name: nameMatcher('Ana Morgan', ['@acmelabs']),
    });

    it('allows it', () => {
      expect(codesOf(answer, withHandle('AcmeLabs, Inc.'))).toEqual([]);
    });

    it('rejects it when no employer, title or skill has that word', () => {
      expect(codesOf(answer, withHandle('Foo'))).toContain('MEMBER_NAME');
    });

    it('rejects it written as a handle', () => {
      expect(codesOf('Built payments, on GitHub acmelabs.', withHandle('AcmeLabs, Inc.'))).toContain('MEMBER_NAME');
    });
  });

  it('allows a word of the data that is also the name', () => {
    const grant = inputWith(CV_DATA, 'Grant Olsen');
    expect(codesOf('Grant writing workshops for the ledger team.', grant)).toEqual([]);
    const mark = inputWith(CV_DATA, 'Mark Olsen');
    expect(codesOf('Mark writes the ledger service in the backend.', mark)).toEqual(['MEMBER_NAME']);
  });

  /** The same person at another employer, or with another title or skill. */
  const at = (company: string, more: { title?: string; skills?: string[]; description?: string } = {}) =>
    inputWith({
      ...CV_DATA,
      skills: [...CV_DATA.skills, ...(more.skills ?? [])],
      experiences: [
        {
          ...CV_DATA.experiences[0],
          company,
          title: more.title ?? CV_DATA.experiences[0].title,
          description: more.description ?? CV_DATA.experiences[0].description,
        },
      ],
    });

  it.each([
    '3M',
    '0x',
    '0x Labs',
    '2K Games',
    'Cal.com, Inc.',
    'Crypto.com Exchange',
    'Fetch.ai Foundation',
    'Monday.com Ltd',
    'Booking.com',
    'Ideal Image',
    'Perfect Corp',
    'Award Force',
    'Studio 1984',
    'HER',
  ])('allows the employer %s to be named', (company) => {
    expect(codesOf(`Writes the ledger service at ${company} in the backend.`, at(company))).toEqual([]);
    expect(codesOf(`Writes the ledger service in Go at ${company}.`, at(company))).toEqual([]);
  });

  it.each([
    ['Drafts patents', 'Drafts patents and reviews licences for the ledger.'],
    ['Drafts software patents', 'Drafts software patents for the ledger team.'],
    ['Patent applications', 'Prepares patent applications for the ledger team.'],
    ['Models that recommend products', 'Trains models that recommend products to shoppers.'],
    ['Models that recommend songs', 'Trains a model that recommends similar songs.'],
  ])('allows the work: %s', (description, point) => {
    expect(codesOf(point, at('JP Morgan', { description }))).toEqual([]);
  });

  it('allows a title or skill that has such a word', () => {
    const input = at('JP Morgan', { title: 'Award Coordinator', skills: ['Perfect Forward Secrecy'] });
    expect(codesOf('Works as an Award Coordinator with Perfect Forward Secrecy.', input)).toEqual([]);
  });

  it.each<[string, SummaryInput, string, SummaryCheckCode]>([
    ['a metric next to the name', at('3M'), 'Writes the service at 3M for 3M users daily.', 'METRIC_OR_AWARD'],
    ['a multiplier next to the name', at('0x Labs'), 'Makes services 3x cheaper at 0x Labs.', 'METRIC_OR_AWARD'],
    ['a fit next to the name', at('Ideal Image'), 'Ideal Image engineer, ideal for the backend.', 'SCORE_OR_FIT'],
    ['the name in other letters', at('Ideal Image'), 'Writes services and has the ideal image.', 'SCORE_OR_FIT'],
    ['an award next to the name', at('Award Force'), 'Works at Award Force and got an award.', 'METRIC_OR_AWARD'],
    ['a link next to the host', at('Cal.com, Inc.'), 'Works at Cal.com, Inc. See me.dev for it.', 'CONTACT_DETAILS'],
    ['a path on the host', at('Cal.com, Inc.'), 'Writes services, see Cal.com/ana for it.', 'CONTACT_DETAILS'],
    ['a pronoun of an employer "her"', at('her'), 'Writes the service with her backend skills.', 'GENDERED_PRONOUN'],
    ['a skill 5', at('JP Morgan', { skills: ['5'] }), 'Writes the service for 5 years there.', 'METRIC_OR_AWARD'],
    ['a skill 10', at('JP Morgan', { skills: ['10'] }), 'Writes the service, rated 10/10 there.', 'SCORE_OR_FIT'],
    [
      'an employer that is a verdict',
      at('Top candidate'),
      'Writes the service and is a Top candidate.',
      'SCORE_OR_FIT',
    ],
    [
      'a title that is a verdict',
      at('JP Morgan', { title: 'Ideal candidate' }),
      'Ideal candidate for the ledger service.',
      'SCORE_OR_FIT',
    ],
    [
      'a skill that is a metric',
      at('JP Morgan', { skills: ['10 years of Go'] }),
      'Writes the service with 10 years of Go.',
      'METRIC_OR_AWARD',
    ],
    [
      'a title that is an award',
      at('JP Morgan', { title: 'Award-winning engineer' }),
      'Award-winning engineer of the ledger service.',
      'METRIC_OR_AWARD',
    ],
  ])('still rejects %s', (_, input, point, code) => {
    expect(codesOf(point, input)).toContain(code);
  });

  it.each<[SummaryCheckCode, string]>([
    ['METRIC_OR_AWARD', 'Writes the ledger service and holds patents.'],
    ['METRIC_OR_AWARD', 'Drafts code for the ledger and holds patents.'],
    ['METRIC_OR_AWARD', 'Drafts and holds patents for the ledger.'],
    ['METRIC_OR_AWARD', 'Holds several patent applications for ledgers.'],
    ['METRIC_OR_AWARD', 'Engineer with patents for the ledger service.'],
    ['METRIC_OR_AWARD', 'Drafted 12 patents for the ledger service.'],
    ['METRIC_OR_AWARD', 'Won an award for the ledger service.'],
    ['METRIC_OR_AWARD', 'Writes the ledger service for 40k users.'],
    ['SCORE_OR_FIT', 'Backend engineers recommend this candidate.'],
    ['SCORE_OR_FIT', 'We recommend hiring for products and jobs.'],
    ['SCORE_OR_FIT', 'Highly recommended for the ledger service.'],
    ['SCORE_OR_FIT', 'Writes the ledger service with perfect care.'],
  ])('still rejects the claim, %s: %s', (code, point) => {
    expect(codesOf(point)).toContain(code);
  });

  it('allows "AI" for a member called Ai, but not the name', () => {
    const { name } = inputWith(CV_DATA, 'Ai Tanaka');
    const input = { ...at('JP Morgan', { description: 'Builds artificial intelligence agents.' }), name };
    expect(codesOf('Builds AI agents for the ledger service.', input)).toEqual([]);
    expect(codesOf('Agents that Ai builds for the ledger service.', input)).toContain('MEMBER_NAME');
  });

  it('does not take a Latin technology next to Japanese text for a new name', () => {
    expect(codesOf('Works on a search page in TypeScript.', withDescription('検索画面をTypeScriptで開発'))).toEqual([]);
  });
});
