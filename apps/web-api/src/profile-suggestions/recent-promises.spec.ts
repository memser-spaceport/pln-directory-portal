import { RecentPromises } from './recent-promises';

describe('RecentPromises', () => {
  const at = (ms: number) => jest.setSystemTime(ms);
  const work = (value: string) => jest.fn(async () => value);

  beforeEach(() => {
    jest.useFakeTimers('modern').setSystemTime(0);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('runs once for calls at the same time and until the time is up, counted from the start', async () => {
    const recent = new RecentPromises<string>(1000, 10);
    let finish: (value: string) => void = () => undefined;
    const slow = jest.fn(() => new Promise<string>((resolve) => (finish = resolve)));
    const first = recent.get('a', slow);
    at(900);
    const second = recent.get('a', slow);
    finish('one');
    expect(await Promise.all([first, second])).toEqual(['one', 'one']);
    at(999);
    expect(await recent.get('a', work('two'))).toBe('one');
    at(1000);
    expect(await recent.get('a', work('two'))).toBe('two');
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it('drops the oldest when full, and counts a renewed one as new', async () => {
    const recent = new RecentPromises<string>(1000, 2);
    await recent.get('a', work('a1'));
    at(500);
    await recent.get('b', work('b1'));
    at(1000);
    await recent.get('a', work('a2'));
    await recent.get('c', work('c1'));
    expect(await recent.get('a', work('a3'))).toBe('a2');
    expect(await recent.get('c', work('c2'))).toBe('c1');
    expect(await recent.get('b', work('b2'))).toBe('b2');
  });

  it('fails for every caller of failed work, and runs again for the next one', async () => {
    const recent = new RecentPromises<string>(1000, 10);
    const failing = async () => Promise.reject(new Error('down'));
    const both = [recent.get('a', failing), recent.get('a', failing)];
    await expect(both[0]).rejects.toThrow('down');
    await expect(both[1]).rejects.toThrow('down');
    expect(await recent.get('a', work('up'))).toBe('up');
  });

  it('keeps the newer result when older work of the same key fails late', async () => {
    const recent = new RecentPromises<string>(1000, 10);
    let fail: (error: Error) => void = () => undefined;
    const old = recent.get('a', () => new Promise<string>((_resolve, reject) => (fail = reject)));
    at(1000);
    await recent.get('a', work('new'));
    fail(new Error('late'));
    await expect(old).rejects.toThrow('late');
    expect(await recent.get('a', work('newer'))).toBe('new');
  });
});
