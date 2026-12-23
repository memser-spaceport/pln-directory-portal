jest.mock('dns/promises', () => ({ lookup: jest.fn() }));

import { lookup } from 'dns/promises';
import { DAY_IN_MS } from '../constants/time';
import { NonPublicAddressError, createPublicFetch, isPublicAddress } from './public-fetch';
import { checkWebsite } from './website-check';

const NOW = new Date('2026-12-22T12:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const NONE = { failures: 0, failedAt: null };
const resolves = (hosts: Record<string, string>) =>
  (lookup as jest.Mock).mockImplementation(async (host: string) => {
    if (!hosts[host]) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
    return [{ address: hosts[host], family: 4 }];
  });

const response = (url: string, { status = 200, html = '<p>Hello</p>', location = '' } = {}) => ({
  status,
  url,
  headers: { get: (name: string) => (({ 'content-type': 'text/html', location } as any)[name] || null) },
  body: null,
  text: async () => html,
});
const web = (pages: Record<string, Parameters<typeof response>[1]>) =>
  jest.fn(async (url: string) => response(url, pages[url])) as any;

beforeEach(() =>
  resolves({ 'atlas.example': '93.184.216.34', 'other.example': '93.184.216.35', 'inside.example': '10.0.0.5' })
);

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fd00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    'not-an-ip',
  ])('refuses %s', (address) => expect(isPublicAddress(address)).toBe(false));

  it.each(['93.184.216.34', '172.32.0.1', '2606:4700::1111'])('allows %s', (address) =>
    expect(isPublicAddress(address)).toBe(true)
  );
});

describe('createPublicFetch', () => {
  it.each(['http://inside.example/', 'http://127.0.0.1:3000/', 'http://[::1]/', 'http://2130706433/'])(
    'sends nothing to %s',
    async (url) => {
      const fetchImpl = web({});
      await expect(createPublicFetch(fetchImpl)(url)).rejects.toBeInstanceOf(NonPublicAddressError);
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  );

  it('refuses a redirect to a private address', async () => {
    const fetchImpl = web({ 'https://atlas.example/': { status: 302, location: 'http://169.254.169.254/latest' } });
    await expect(createPublicFetch(fetchImpl)('https://atlas.example/')).rejects.toBeInstanceOf(NonPublicAddressError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('follows a public redirect and stops a loop', async () => {
    const follow = web({ 'https://atlas.example/': { status: 301, location: 'https://other.example/' } });
    expect((await createPublicFetch(follow)('https://atlas.example/')).url).toBe('https://other.example/');
    const loop = web({ 'https://atlas.example/': { status: 301, location: '/' } });
    await expect(createPublicFetch(loop)('https://atlas.example/')).rejects.toThrow('Too many redirects');
    expect(loop).toHaveBeenCalledTimes(6);
  });
});

describe('checkWebsite', () => {
  const check = (url: string | null, previous: { failures: number; failedAt: Date | null } = NONE, pages = {}) =>
    checkWebsite(url, previous, NOW, web(pages));
  const DOWN = { 'https://atlas.example/': { status: 503 } };

  it('counts a first failure without calling the site dead', async () => {
    expect(await check('https://atlas.example/', NONE, DOWN)).toMatchObject({
      failures: 1,
      failedAt: NOW,
      signal: { state: 'FAILED_ONCE' },
    });
  });

  it('does not count a second failure within 24 hours', async () => {
    const failedAt = ago(60 * 60 * 1000);
    expect(await check('https://atlas.example/', { failures: 1, failedAt }, DOWN)).toMatchObject({
      failures: 1,
      failedAt,
      signal: { state: 'FAILED_ONCE' },
    });
  });

  it('is dead on the second failure a day later, also when the domain is gone', async () => {
    const previous = { failures: 1, failedAt: ago(DAY_IN_MS) };
    expect((await check('https://atlas.example/', previous, DOWN)).signal.state).toBe('DEAD');
    expect((await check('https://gone.example/', previous)).signal).toMatchObject({ state: 'DEAD' });
  });

  it('starts over when the site is back', async () => {
    expect(await check('https://atlas.example/', { failures: 1, failedAt: ago(DAY_IN_MS) })).toMatchObject({
      failures: 0,
      failedAt: null,
      signal: { state: 'OK' },
    });
  });

  it('is dead at once on a parked domain or a shutdown notice', async () => {
    const page = (html: string) => ({ 'https://atlas.example/': { html } });
    const parked = await check('https://atlas.example/', NONE, page('<h1>This domain is for sale</h1>'));
    expect(parked.signal.state).toBe('DEAD');
    const closed = await check('https://atlas.example/', NONE, page('<p>We have shut down.</p>'));
    expect(closed.signal.state).toBe('DEAD');
  });

  it('shows a redirect to another domain and a block without counting them', async () => {
    const moved = await check('https://atlas.example/', NONE, {
      'https://atlas.example/': { status: 301, location: 'https://other.example/' },
    });
    expect(moved).toMatchObject({ failures: 0, outcome: 'FOREIGN_REDIRECT', signal: { state: 'UNCLEAR' } });
    const blocked = await check('https://atlas.example/', NONE, { 'https://atlas.example/': { status: 403 } });
    expect(blocked).toMatchObject({ failures: 0, signal: { state: 'UNCLEAR' } });
  });

  it('does not check a private address, and says so', async () => {
    expect(await check('http://inside.example/')).toMatchObject({ failures: 0, signal: { state: 'NOT_CHECKED' } });
  });

  it('handles a project with no website', async () => {
    expect((await check(null)).signal.state).toBe('NONE');
  });
});
