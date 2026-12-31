// p-limit ships ESM only; run the limited tasks inline.
jest.mock('p-limit', () => ({ __esModule: true, default: () => (fn: () => unknown) => fn() }));

import { JobsListQueryParams } from 'libs/contracts/src/schema/job-opening';
import { JobOpeningsQueryService } from '../job-openings/job-openings-query.service';
import { SENIORITY_DISPLAY } from '../job-openings/seniority-level';
import { JobAlertsDispatchService } from './job-alerts-dispatch.service';
import { JobAlertsService } from './job-alerts.service';
import { canonicalizeFilterState, hashFilterState } from './job-alerts.utils';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-31T12:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const BOTH_FORMS = { seniority: { in: ['Senior (L4)', 'Senior'] } };
const SHORT = { roleCategory: ['Engineering'], seniority: ['Senior'], focus: [], location: [], workMode: [] };

const alertRow = (fields: object = {}) => ({
  uid: 'alert-1',
  memberUid: 'm1',
  name: 'Engineering · Senior',
  filterState: SHORT,
  lastSentAt: null,
  createdAt: ago(200),
  updatedAt: ago(200),
  deletedAt: null,
  member: { uid: 'm1', email: 'ada@example.com', name: 'Ada', deletedAt: null },
  ...fields,
});

const role = (uid: string, seniority: string, days: number) => ({
  uid,
  seniority,
  publishedAt: ago(days),
  roleTitle: 'Engineer',
  location: [],
  team: null,
});
const ROLES = [
  role('full, 2 days', 'Senior (L4)', 2),
  role('short, 3 days', 'Senior', 3),
  role('full, 20 days', 'Senior (L4)', 20),
  role('short, 20 days', 'Senior', 20),
];

function setup(alert: any = alertRow(), others: any[] = [], roles = ROLES) {
  const prisma = {
    jobAlert: {
      findMany: jest.fn(async ({ where }: any) =>
        [alert, ...others].filter((row) => Object.entries(where).every(([field, value]) => row[field] === value))
      ),
      findFirst: jest.fn(async () => alert),
      findUnique: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => ({ ...alert, ...data })),
      update: jest.fn(async ({ data }: any) => ({ ...alert, ...data })),
    },
    jobAlertSendRun: { findMany: jest.fn(async () => []), create: jest.fn(async () => ({})) },
    jobOpening: {
      findMany: jest.fn(
        async ({ where }: any): Promise<any[]> =>
          roles.filter(({ publishedAt }) => publishedAt > where.AND[1].publishedAt.gt)
      ),
      groupBy: jest.fn(async (_args: any): Promise<any[]> => []),
    },
  };
  const query = new JobOpeningsQueryService(prisma as any);
  const dispatch = new JobAlertsDispatchService(prisma as any, query, {} as any);
  const sent = jest.spyOn(dispatch as any, 'sendDigestEmail').mockResolvedValue(undefined);
  const alerts = new JobAlertsService(prisma as any, query, dispatch);
  /** One run: the alerts that got an email, with the roles in it. */
  const run = async () => {
    await dispatch.dispatch({ runId: 'r1' } as any);
    return sent.mock.calls.map(([email]: any) => [email.alertUid, email.matches.map(({ uid }: any) => uid)]);
  };
  return { prisma, query, alerts, sent, run };
}

describe('a job alert with a short seniority label (LAB-3838)', () => {
  beforeEach(() => jest.useFakeTimers('modern').setSystemTime(NOW));
  afterEach(() => jest.useRealTimers());

  it('gets the roles of the level, stored in either form', async () => {
    const { run, sent, prisma } = setup();
    await run();
    expect((prisma.jobOpening.findMany.mock.calls[0][0] as any).where.AND[0].AND).toEqual([
      { roleCategory: { in: ['Engineering'] } },
      BOTH_FORMS,
    ]);
    expect((sent.mock.calls[0][0] as any).filterState.seniority).toEqual(['Senior (L4)']);
  });

  const FULL = { ...SHORT, seniority: ['Senior (L4)'] };
  const BOTH = { ...SHORT, seniority: ['Senior', 'Senior (L4)'] };
  const [FULL_2, SHORT_3, FULL_20, SHORT_20] = ROLES.map(({ uid }) => uid);

  it.each([
    ['short, never sent', { filterState: SHORT }, [FULL_2, SHORT_3, SHORT_20]],
    ['short, sent long ago', { filterState: SHORT, lastSentAt: ago(60) }, [FULL_2, SHORT_3, SHORT_20]],
    ['short, sent lately', { filterState: SHORT, lastSentAt: ago(2.5) }, [FULL_2]],
    ['short, saved lately', { filterState: SHORT, createdAt: ago(2.5) }, [FULL_2]],
    ['full, sent 25 days ago', { filterState: FULL, lastSentAt: ago(25) }, [FULL_2, SHORT_3, FULL_20]],
    ['both forms', { filterState: BOTH }, [FULL_2, SHORT_3, FULL_20, SHORT_20]],
    ['no seniority', { filterState: { roleCategory: ['Engineering'] } }, [FULL_2, SHORT_3, FULL_20, SHORT_20]],
  ])('older than 14 days only with a value stored in the alert: %s', async (_what, fields, roles) => {
    expect(await setup(alertRow(fields)).run()).toEqual([['alert-1', roles]]);
  });

  it('sends nothing when only older roles with the other form are left', async () => {
    const { run, prisma } = setup(alertRow(), [], [ROLES[2]]);
    expect(await run()).toEqual([]);
    expect(prisma.jobAlert.update).not.toHaveBeenCalled();
  });

  it('a stopped alert gets no email, and the live one next to it does', async () => {
    const { run } = setup(alertRow({ uid: 'stopped', deletedAt: ago(1) }), [alertRow({ uid: 'live' })]);
    expect((await run()).map(([uid]) => uid)).toEqual(['live']);
  });

  it.each([{ q: 7 }, { seniority: 7 }])('a broken row (%j) does not stop the others', async (filterState) => {
    const { run } = setup(alertRow({ uid: 'broken', filterState }), [alertRow({ uid: 'good' })]);
    expect((await run()).map(([uid]) => uid)).toEqual(['good']);
  });

  it('comes out of the API with the value of the board, in the list and after a rename, and the row keeps its hash', async () => {
    const { alerts, prisma } = setup();
    const { items } = await alerts.list('m1');
    expect(items[0].filterState).toEqual({ ...SHORT, seniority: ['Senior (L4)'] });
    expect((await alerts.update('m1', 'alert-1', { name: 'Mine' })).filterState.seniority).toEqual(['Senior (L4)']);
    expect(prisma.jobAlert.update).toHaveBeenCalledWith({ where: { uid: 'alert-1' }, data: { name: 'Mine' } });
  });

  it('is saved with the value of the board, so both forms are one alert', async () => {
    const { alerts, prisma } = setup();
    await alerts.create('m1', { filterState: SHORT });
    const { filterState, filterStateHash } = prisma.jobAlert.create.mock.calls[0][0].data;
    expect(filterState.seniority).toEqual(['Senior (L4)']);
    expect(filterStateHash).toBe(
      hashFilterState(canonicalizeFilterState({ ...SHORT, seniority: ['Senior (L4)', 'Senior'] }))
    );
  });

  it.each(Object.entries(SENIORITY_DISPLAY))('%s is also known as %s', (value, short) => {
    expect(canonicalizeFilterState({ ...SHORT, seniority: [short] }).seniority).toEqual([value]);
  });

  it('a value that the board does not know stays as it is', () => {
    expect(canonicalizeFilterState({ ...SHORT, seniority: ['Wizard'] }).seniority).toEqual(['Wizard']);
  });

  it('on the board the filter takes both forms, and there is one option with the sum', async () => {
    const { query, prisma } = setup();
    prisma.jobOpening.groupBy.mockImplementation(async ({ by }: any) =>
      by[0] === 'seniority'
        ? [
            { seniority: 'Senior', _count: { _all: 2 } },
            { seniority: 'Senior (L4)', _count: { _all: 5 } },
            { seniority: 'Mid (L3)', _count: { _all: 1 } },
            { seniority: 'Unknown', _count: { _all: 9 } },
          ]
        : []
    );
    Object.assign(prisma, { teamFocusArea: { findMany: async () => [] } });
    prisma.jobOpening.findMany.mockResolvedValue([]);
    const facets = await query.getFilters(JobsListQueryParams.parse({ seniority: 'Senior' }));
    expect(facets.seniority).toEqual([
      { value: 'Mid (L3)', count: 1 },
      { value: 'Senior (L4)', count: 7 },
    ]);
    for (const seniority of ['Senior', 'Senior (L4)']) {
      expect((query as any).buildWhere(JobsListQueryParams.parse({ seniority })).AND).toEqual([BOTH_FORMS]);
    }
  });
});
