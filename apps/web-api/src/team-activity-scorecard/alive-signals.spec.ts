import { ALIVE_SIGNAL_WINDOW_DAYS, findAliveSignals } from './alive-signals';

const NOW = new Date('2026-12-10T00:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

function db() {
  return {
    teamNewsItem: { groupBy: jest.fn().mockResolvedValue([]) },
    jobOpening: { groupBy: jest.fn().mockResolvedValue([]) },
    teamActivity: { findMany: jest.fn().mockResolvedValue([]) },
    pLEventGuest: { groupBy: jest.fn().mockResolvedValue([]) },
    affinityCompany: { findMany: jest.fn().mockResolvedValue([]) },
  };
}

describe('findAliveSignals', () => {
  it('makes no query for an empty list', async () => {
    const client = db();
    expect((await findAliveSignals(client as any, [], NOW)).size).toBe(0);
    expect(client.teamNewsItem.groupBy).not.toHaveBeenCalled();
  });

  it.each([
    [
      'news',
      (c: ReturnType<typeof db>) =>
        c.teamNewsItem.groupBy.mockResolvedValue([{ teamUid: 't1', _max: { eventDate: daysAgo(20) } }]),
    ],
    [
      'job',
      (c: ReturnType<typeof db>) =>
        c.jobOpening.groupBy.mockResolvedValue([{ teamUid: 't1', _max: { lastSeenLive: daysAgo(3) } }]),
    ],
    [
      'profileEdit',
      (c: ReturnType<typeof db>) =>
        c.teamActivity.findMany.mockResolvedValue([{ teamUid: 't1', profileUpdatedAt: daysAgo(10) }]),
    ],
    [
      'eventGuest',
      (c: ReturnType<typeof db>) =>
        c.pLEventGuest.groupBy.mockResolvedValue([{ teamUid: 't1', _max: { createdAt: daysAgo(100) } }]),
    ],
    [
      'affinityContact',
      (c: ReturnType<typeof db>) =>
        c.affinityCompany.findMany.mockResolvedValue([{ teamUid: 't1', lastContactAt: daysAgo(50) }]),
    ],
  ])('settles a team on a %s signal alone', async (kind, arrange) => {
    const client = db();
    arrange(client);
    const signals = await findAliveSignals(client as any, ['t1', 't2'], NOW);
    expect(signals.get('t1')?.kind).toBe(kind);
    expect(signals.has('t2')).toBe(false);
  });

  it('queries each signal type with its window', async () => {
    const client = db();
    await findAliveSignals(client as any, ['t1'], NOW);
    expect(client.teamNewsItem.groupBy.mock.calls[0][0].where.eventDate.gte).toEqual(
      daysAgo(ALIVE_SIGNAL_WINDOW_DAYS.news)
    );
    expect(client.jobOpening.groupBy.mock.calls[0][0].where.lastSeenLive.gte).toEqual(
      daysAgo(ALIVE_SIGNAL_WINDOW_DAYS.job)
    );
    expect(client.teamActivity.findMany.mock.calls[0][0].where.profileUpdatedAt.gte).toEqual(
      daysAgo(ALIVE_SIGNAL_WINDOW_DAYS.profileEdit)
    );
    expect(client.pLEventGuest.groupBy.mock.calls[0][0].where.createdAt.gte).toEqual(
      daysAgo(ALIVE_SIGNAL_WINDOW_DAYS.eventGuest)
    );
    expect(client.affinityCompany.findMany.mock.calls[0][0].where.lastContactAt.gte).toEqual(
      daysAgo(ALIVE_SIGNAL_WINDOW_DAYS.affinityContact)
    );
    expect(client.teamNewsItem.groupBy.mock.calls[0][0].where.teamUid).toEqual({ in: ['t1'] });
  });

  it('uses one window for every signal type when windowDays is given', async () => {
    const client = db();
    client.teamNewsItem.groupBy.mockResolvedValue([{ teamUid: 't1', _max: { eventDate: daysAgo(300) } }]);
    client.jobOpening.groupBy.mockResolvedValue([{ teamUid: 't2', _max: { lastSeenLive: daysAgo(300) } }]);

    const signals = await findAliveSignals(client as any, ['t1', 't2'], NOW, 365);

    const year = daysAgo(365);
    expect(client.teamNewsItem.groupBy.mock.calls[0][0].where.eventDate.gte).toEqual(year);
    expect(client.jobOpening.groupBy.mock.calls[0][0].where.lastSeenLive.gte).toEqual(year);
    expect(client.teamActivity.findMany.mock.calls[0][0].where.profileUpdatedAt.gte).toEqual(year);
    expect(client.pLEventGuest.groupBy.mock.calls[0][0].where.createdAt.gte).toEqual(year);
    expect(client.affinityCompany.findMany.mock.calls[0][0].where.lastContactAt.gte).toEqual(year);
    expect(signals.get('t1')?.kind).toBe('news');
    expect(signals.get('t2')?.kind).toBe('job');
  });

  it('keeps the newest signal per team and ignores null rows', async () => {
    const client = db();
    client.teamNewsItem.groupBy.mockResolvedValue([{ teamUid: 't1', _max: { eventDate: daysAgo(90) } }]);
    client.jobOpening.groupBy.mockResolvedValue([
      { teamUid: 't1', _max: { lastSeenLive: daysAgo(2) } },
      { teamUid: null, _max: { lastSeenLive: daysAgo(1) } },
    ]);
    client.teamActivity.findMany.mockResolvedValue([{ teamUid: 't1', profileUpdatedAt: null }]);

    const signals = await findAliveSignals(client as any, ['t1'], NOW);

    expect(signals.get('t1')).toEqual({ kind: 'job', at: daysAgo(2) });
    expect(signals.size).toBe(1);
  });
});
