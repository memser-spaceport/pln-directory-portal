import { findPhrase, probeWebsite, registrableDomain, SHUTDOWN_PHRASES } from './website-probe';

const html = (body: string, title = 'Acme') => `<html><head><title>${title}</title></head><body>${body}</body></html>`;

/** A minimal fetch Response: the jest node environment has no web globals. */
function respond(body: string, init: { status?: number; url?: string; headers?: Record<string, string> } = {}) {
  const headers = new Map(
    Object.entries({ 'content-type': 'text/html; charset=utf-8', ...(init.headers ?? {}) }).map(([k, v]) => [
      k.toLowerCase(),
      v,
    ])
  );
  const status = init.status ?? 200;
  const response = {
    status,
    ok: status >= 200 && status < 300,
    url: init.url ?? 'https://acme.io/',
    headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
    body: null,
    text: async () => body,
  };
  return jest.fn().mockResolvedValue(response) as unknown as typeof fetch;
}

const fail = (code: string) =>
  jest
    .fn()
    .mockRejectedValue(Object.assign(new TypeError('fetch failed'), { cause: { code } })) as unknown as typeof fetch;

describe('probeWebsite', () => {
  it('reports a live site as OK and sends browser headers', async () => {
    const fetchImpl = respond(html('<h1>We build things</h1>'));
    const res = await probeWebsite('acme.io', fetchImpl);
    expect(res).toEqual({ outcome: 'OK', httpStatus: 200, finalUrl: 'https://acme.io/', matchedPhrase: null });
    const [url, init] = (fetchImpl as unknown as jest.Mock).mock.calls[0];
    expect(url).toBe('https://acme.io');
    expect(init.headers['User-Agent']).toMatch(/Chrome/);
  });

  it('classifies a DNS failure', async () => {
    expect((await probeWebsite('https://gone.io', fail('ENOTFOUND'))).outcome).toBe('DNS_FAILURE');
  });

  it('classifies a connection error', async () => {
    expect((await probeWebsite('https://down.io', fail('ECONNREFUSED'))).outcome).toBe('CONNECTION_ERROR');
  });

  it.each([404, 410])('classifies HTTP %s as gone', async (status) => {
    expect((await probeWebsite('https://acme.io', respond(html('Not found'), { status }))).outcome).toBe('HTTP_GONE');
  });

  it('classifies a 5xx as an HTTP error', async () => {
    expect((await probeWebsite('https://acme.io', respond(html('Oops'), { status: 502 }))).outcome).toBe('HTTP_ERROR');
  });

  it.each([403, 429])('treats HTTP %s as blocked, never a failure', async (status) => {
    expect((await probeWebsite('https://acme.io', respond(html('no'), { status }))).outcome).toBe('BLOCKED');
  });

  it('treats a Cloudflare challenge page as blocked, even on 503', async () => {
    const page = html('<div id="challenge-platform">Checking</div>', 'Just a moment...');
    expect((await probeWebsite('https://acme.io', respond(page, { status: 503 }))).outcome).toBe('BLOCKED');
    expect(
      (
        await probeWebsite(
          'https://acme.io',
          respond(html('x'), { status: 503, headers: { 'cf-mitigated': 'challenge' } })
        )
      ).outcome
    ).toBe('BLOCKED');
  });

  it('classifies a for-sale page as parked', async () => {
    const res = await probeWebsite('https://acme.io', respond(html('<p>This domain is for sale! Make an offer.</p>')));
    expect(res).toMatchObject({ outcome: 'PARKED', matchedPhrase: 'this domain is for sale' });
  });

  it('classifies a redirect to a parking host as parked', async () => {
    const res = await probeWebsite(
      'https://acme.io',
      respond(html('Welcome'), { url: 'https://www.hugedomains.com/domain_profile.cfm?d=acme.io' })
    );
    expect(res.outcome).toBe('PARKED');
  });

  it('classifies a redirect to another company domain', async () => {
    const res = await probeWebsite(
      'https://acme.io',
      respond(html('Welcome to BigCo'), { url: 'https://bigco.com/acme' })
    );
    expect(res).toMatchObject({ outcome: 'FOREIGN_REDIRECT', matchedPhrase: 'bigco.com' });
  });

  it.each(['https://www.acme.io/', 'https://app.acme.io/home', 'https://acme.io/en'])(
    'treats a redirect within the same registrable domain (%s) as OK',
    async (url) => {
      expect((await probeWebsite('https://acme.io', respond(html('Hi'), { url }))).outcome).toBe('OK');
    }
  );

  it('treats a redirect to a hosting platform as OK', async () => {
    const res = await probeWebsite('https://acme.io', respond(html('Hi'), { url: 'https://acme.notion.site/' }));
    expect(res.outcome).toBe('OK');
  });

  it('finds shutdown wording on visible text, not in scripts', async () => {
    const res = await probeWebsite('https://acme.io', respond(html('<h1>Acme has shut down</h1><p>Thanks!</p>')));
    expect(res).toMatchObject({ outcome: 'SHUTDOWN_COPY', matchedPhrase: 'has shut down' });

    const hidden = await probeWebsite(
      'https://acme.io',
      respond(html('<script>var s = "we are shutting down";</script><p>Live</p>'))
    );
    expect(hidden.outcome).toBe('OK');
  });

  it('finds an acquisition notice', async () => {
    const res = await probeWebsite('https://acme.io', respond(html('<p>Acme has been acquired by BigCo.</p>')));
    expect(res).toMatchObject({ outcome: 'SHUTDOWN_COPY', matchedPhrase: 'has been acquired by' });
  });

  it('does not match a phrase inside a longer word', async () => {
    expect(findPhrase('Our sunsettings app helps photographers', SHUTDOWN_PHRASES)).toBeNull();
    expect(findPhrase('We are sunsetting the beta.', SHUTDOWN_PHRASES)).toBe('sunsetting');
    expect(findPhrase('We’re shutting down', SHUTDOWN_PHRASES)).toBe("we're shutting down");
  });

  it('reads at most the body cap', async () => {
    const big = html(`<p>${'a '.repeat(400_000)}</p><p>has shut down</p>`);
    const res = await probeWebsite('https://acme.io', respond(big));
    expect(res.outcome).toBe('OK');
  });
});

describe('registrableDomain', () => {
  it.each([
    ['blog.acme.io', 'acme.io'],
    ['acme.io', 'acme.io'],
    ['www.acme.co.uk', 'acme.co.uk'],
    ['shop.acme.com.au', 'acme.com.au'],
  ])('%s → %s', (host, expected) => {
    expect(registrableDomain(host)).toBe(expected);
  });
});
