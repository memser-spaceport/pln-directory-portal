import { readGithubActivity } from './github-activity';

type Stub = { status?: number; body?: unknown } | Error;

/** Answers by path without the query; anything not listed is a 404. */
const github = (routes: Record<string, Stub>) =>
  jest.fn(async (url: string) => {
    const stub = routes[new URL(url).pathname] ?? { status: 404 };
    if (stub instanceof Error) throw stub;
    const status = stub.status ?? 200;
    return { status, ok: status < 400, json: async () => stub.body };
  });

const repo = (name: string, rest = {}) => ({
  full_name: name,
  html_url: `https://github.com/${name}`,
  archived: false,
  fork: false,
  ...rest,
});
const commit = (date: string, author: { login?: string; type?: string } | null = { login: 'ana', type: 'User' }) => ({
  author,
  commit: { author: { name: author?.login ?? 'Ana' }, committer: { date } },
});
const BOT = { login: 'dependabot[bot]', type: 'Bot' };
const read = (links: { owner: string; repo: string | null }[], stub: any) => readGithubActivity(links, stub);

describe('readGithubActivity', () => {
  it('takes the newest commit of several repositories', async () => {
    const stub = github({
      '/repos/acme/old': { body: repo('acme/old') },
      '/repos/acme/old/commits': { body: [commit('2023-01-01T00:00:00Z')] },
      '/repos/acme/new': { body: repo('acme/new') },
      '/repos/acme/new/commits': { body: [commit('2026-12-15T00:00:00Z')] },
    });
    const result = await read(
      [
        { owner: 'acme', repo: 'old' },
        { owner: 'acme', repo: 'new' },
      ],
      stub
    );
    expect(result).toMatchObject({ outcome: 'FOUND', error: null, allArchived: false, missing: [] });
    expect(result.lastActivityAt?.toISOString()).toBe('2026-12-15T00:00:00.000Z');
  });

  it('skips bot commits, also when GitHub knows the author only by name', async () => {
    const byName = {
      author: null,
      commit: { author: { name: 'renovate[bot]' }, committer: { date: '2026-12-21T00:00:00Z' } },
    };
    const stub = github({
      '/repos/acme/a': { body: repo('acme/a') },
      '/repos/acme/a/commits': { body: [commit('2026-12-20T00:00:00Z', BOT), byName, commit('2024-02-01T00:00:00Z')] },
    });
    const result = await read([{ owner: 'acme', repo: 'a' }], stub);
    expect(result.lastActivityAt?.toISOString()).toBe('2024-02-01T00:00:00.000Z');
  });

  it('gives no evidence when only bots commit', async () => {
    const stub = github({
      '/repos/acme/a': { body: repo('acme/a') },
      '/repos/acme/a/commits': { body: [commit('2026-12-20T00:00:00Z', BOT)] },
    });
    expect(await read([{ owner: 'acme', repo: 'a' }], stub)).toMatchObject({
      outcome: 'BOT_ONLY',
      lastActivityAt: null,
    });
  });

  it('reads the live, own repositories of an organization', async () => {
    const stub = github({
      '/orgs/acme/repos': {
        body: [repo('acme/fork', { fork: true }), repo('acme/done', { archived: true }), repo('acme/live')],
      },
      '/repos/acme/live/commits': { body: [commit('2026-11-01T00:00:00Z')] },
    });
    const result = await read([{ owner: 'acme', repo: null }], stub);
    expect(result.repos.map(({ name }) => name)).toEqual(['acme/live']);
    expect(result.outcome).toBe('FOUND');
  });

  it('falls back to a user account', async () => {
    const stub = github({
      '/users/ana/repos': { body: [repo('ana/site')] },
      '/repos/ana/site/commits': { body: [commit('2026-11-01T00:00:00Z')] },
    });
    expect((await read([{ owner: 'ana', repo: null }], stub)).outcome).toBe('FOUND');
  });

  it('reports archived only when every repository is archived', async () => {
    const routes = {
      '/repos/acme/a': { body: repo('acme/a', { archived: true }) },
      '/repos/acme/a/commits': { body: [commit('2022-01-01T00:00:00Z')] },
      '/repos/acme/b': { body: repo('acme/b') },
      '/repos/acme/b/commits': { body: [commit('2022-01-01T00:00:00Z')] },
    };
    expect((await read([{ owner: 'acme', repo: 'a' }], github(routes))).allArchived).toBe(true);
    const both = [
      { owner: 'acme', repo: 'a' },
      { owner: 'acme', repo: 'b' },
    ];
    expect((await read(both, github(routes))).allArchived).toBe(false);
  });

  it('counts a missing and an empty repository as no evidence', async () => {
    expect(await read([{ owner: 'acme', repo: 'gone' }], github({}))).toMatchObject({
      outcome: 'NOT_FOUND',
      missing: ['acme/gone'],
      error: null,
    });
    const empty = github({ '/repos/acme/a': { body: repo('acme/a') }, '/repos/acme/a/commits': { status: 409 } });
    expect(await read([{ owner: 'acme', repo: 'a' }], empty)).toMatchObject({
      outcome: 'NOT_FOUND',
      missing: [],
      error: null,
    });
  });

  it.each<[string, Stub, string]>([
    ['a rate limit', { status: 403 }, 'GitHub answered 403'],
    ['too many requests', { status: 429 }, 'GitHub answered 429'],
    ['a rejected key', { status: 401 }, 'GitHub answered 401'],
    ['a server error', { status: 502 }, 'GitHub answered 502'],
    ['a network failure', new Error('socket hang up'), 'GitHub could not be reached'],
  ])('reports %s as an error, never as silence', async (_name, stub, message) => {
    const result = await read([{ owner: 'acme', repo: 'a' }], github({ '/repos/acme/a': stub }));
    expect(result.error).toBe(message);
    expect(result.missing).toEqual([]);
  });

  it('reports a timeout', async () => {
    jest.useFakeTimers();
    try {
      const hanging = jest.fn(
        (_url: string, init: any) =>
          new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))
      );
      const pending = read([{ owner: 'acme', repo: 'a' }], hanging);
      jest.advanceTimersByTime(10_000);
      expect((await pending).error).toBe('GitHub timed out');
    } finally {
      jest.useRealTimers();
    }
  });

  it('makes no request without a link', async () => {
    const stub = github({});
    expect(await read([], stub)).toMatchObject({ outcome: 'NO_LINK', error: null });
    expect(stub).not.toHaveBeenCalled();
  });
});
