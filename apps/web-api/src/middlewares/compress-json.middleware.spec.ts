import express, { Request, Response } from 'express';
import http, { IncomingHttpHeaders } from 'http';
import { AddressInfo } from 'net';
import { gunzipSync } from 'zlib';
import { COMPRESS_MIN_BYTES, compressJson } from './compress-json.middleware';

type Chunk = { at: number; text: string };
type Answer = { status: number; headers: IncomingHttpHeaders; body: Buffer; chunks: Chunk[]; endedAt: number };

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** A JSON text of exactly this many bytes. */
const jsonOf = (bytes: number) => ({ text: 'a'.repeat(bytes - '{"text":""}'.length) });
const LARGE = jsonOf(COMPRESS_MIN_BYTES);
const STREAM_GAP_MS = 150;

/** The headers and the loop of the AI search and LabOS agent controllers. */
async function streamJson(res: Response, cacheControl?: string) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Transfer-Encoding', 'chunked');
  if (cacheControl) res.setHeader('Cache-Control', cacheControl);
  res.flushHeaders();
  for (const part of ['first', 'second', 'third']) {
    res.write(part.repeat(COMPRESS_MIN_BYTES));
    await wait(STREAM_GAP_MS);
  }
  res.end();
}

describe('compressJson', () => {
  let server: http.Server;
  let port: number;
  /** What the callbacks given to `res.end` and the late calls reported. */
  let seen: string[] = [];

  beforeAll((done) => {
    const app = express();
    app.use(compressJson);
    app.get('/large', (_req, res) => res.json(LARGE));
    app.get('/just-below', (_req, res) => res.json(jsonOf(COMPRESS_MIN_BYTES - 1)));
    app.get('/unicode', (_req, res) => res.json({ text: 'Žluťoučký 🚀'.repeat(3000) }));
    app.get('/problem', (_req, res) => res.status(400).type('application/problem+json').send(JSON.stringify(LARGE)));
    app.get('/image', (_req, res) => res.type('image/png').send(Buffer.alloc(COMPRESS_MIN_BYTES * 2)));
    app.get('/zip', (_req, res) => res.type('application/zip').send(Buffer.alloc(COMPRESS_MIN_BYTES * 2)));
    app.get('/html', (_req, res) => res.type('html').send('x'.repeat(COMPRESS_MIN_BYTES * 2)));
    app.get('/packed', (_req, res) => res.set('Content-Encoding', 'br').json(LARGE));
    app.get('/no-transform', (_req, res) => res.set('Cache-Control', 'no-cache, no-transform').json(LARGE));
    app.get('/no-store', (_req, res) => res.set('Cache-Control', 'no-store').json(LARGE));
    app.get('/empty', (_req, res) => res.status(204).end());
    app.get('/stream', (_req, res) => void streamJson(res));
    app.get('/stream-no-transform', (_req, res) => void streamJson(res, 'no-cache, no-transform'));
    app.get('/sse', async (_req, res) => {
      res.setHeader('Content-Type', 'text/event-stream');
      for (const part of ['first', 'second', 'third']) {
        res.write(`data: ${part}\n\n`);
        await wait(STREAM_GAP_MS);
      }
      res.end();
    });
    app.get('/ended-twice', (_req, res) => {
      res.json(LARGE);
      res.end();
      res.end('late');
    });
    app.get('/end-callback', (_req, res) => {
      res.set({ 'Content-Type': 'application/json', 'Content-Length': String(COMPRESS_MIN_BYTES) });
      res.end(JSON.stringify(LARGE), () => seen.push('end-callback'));
    });
    app.get('/end-encoding-callback', (_req, res) => {
      res.set({ 'Content-Type': 'application/json', 'Content-Length': String(COMPRESS_MIN_BYTES) });
      res.end(JSON.stringify(LARGE), 'utf8', () => seen.push('end-encoding-callback'));
    });
    app.get('/sent-meanwhile', (_req, res) => {
      res.json(LARGE);
      res.removeHeader('Content-Length');
      res.write('other');
      // The real end, past the middleware.
      setTimeout(() => http.ServerResponse.prototype.end.call(res), 100);
    });
    app.get('/client-gone', (_req, res) => {
      const setHeader = res.setHeader.bind(res);
      res.json(LARGE);
      res.setHeader = (name, value) => {
        seen.push(`header ${name}`);
        return setHeader(name, value);
      };
      res.destroy();
      setTimeout(() => seen.push('waited'), 100);
    });
    const mounted = express();
    mounted.use((_req, res) => res.json(LARGE));
    app.use('/forest', mounted);
    app.use('/plain-mount', mounted);
    app.use((_req: Request, res: Response) => res.json(LARGE));
    server = app.listen(0, '127.0.0.1', () => {
      port = (server.address() as AddressInfo).port;
      done();
    });
  });
  afterAll((done) => void server.close(done));

  const ask = (path: string, headers: Record<string, string> = { 'Accept-Encoding': 'gzip, br' }, method = 'GET') =>
    new Promise<Answer>((resolve, reject) => {
      const start = Date.now();
      http
        .request({ port, host: '127.0.0.1', path, method, headers, agent: false }, (res) => {
          const chunks: Chunk[] = [];
          const parts: Buffer[] = [];
          res.on('data', (part: Buffer) => {
            parts.push(part);
            chunks.push({ at: Date.now() - start, text: part.toString() });
          });
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(parts),
              chunks,
              endedAt: Date.now() - start,
            })
          );
        })
        .on('error', reject)
        .end();
    });

  it('packs a large JSON answer, and the text stays the same', async () => {
    const { headers, body } = await ask('/large');
    expect(headers['content-encoding']).toBe('gzip');
    expect(headers['content-length']).toBe(String(body.length));
    expect(headers.vary).toContain('Accept-Encoding');
    expect(body.length).toBeLessThan(COMPRESS_MIN_BYTES / 10);
    expect(JSON.parse(gunzipSync(body).toString())).toEqual(LARGE);
  });

  it('keeps text outside ASCII', async () => {
    const { body } = await ask('/unicode');
    expect(JSON.parse(gunzipSync(body).toString())).toEqual({ text: 'Žluťoučký 🚀'.repeat(3000) });
  });

  it('packs an error answer too and keeps its status', async () => {
    const { status, headers } = await ask('/problem');
    expect(status).toBe(400);
    expect(headers['content-encoding']).toBe('gzip');
  });

  it.each([
    ['no Accept-Encoding', {}],
    ['only br', { 'Accept-Encoding': 'br' }],
    ['gzip refused', { 'Accept-Encoding': 'gzip;q=0' }],
  ])('sends plain JSON to a client with %s, and tells caches that it depends on the client', async (_name, headers) => {
    const answer = await ask('/large', headers as Record<string, string>);
    expect(answer.headers['content-encoding']).toBeUndefined();
    expect(answer.headers.vary).toContain('Accept-Encoding');
    expect(JSON.parse(answer.body.toString())).toEqual(LARGE);
  });

  it.each(['/just-below', '/image', '/zip', '/html', '/no-transform', '/no-store'])(
    'leaves %s as it is',
    async (path) => {
      const { headers, body } = await ask(path);
      expect(headers['content-encoding']).toBeUndefined();
      expect(headers['content-length']).toBe(String(body.length));
    }
  );

  it('does not pack an answer that is packed already', async () => {
    const { headers, body } = await ask('/packed');
    expect(headers['content-encoding']).toBe('br');
    expect(JSON.parse(body.toString())).toEqual(LARGE);
  });

  it.each([
    '/v1/auth/token',
    '/v1/admin/auth/otp/verify',
    '/oauth/token',
    '/register',
    '/token',
    '/mcp',
    '/v1/mcp/app-sessions',
    '/v1/admin/integration-keys',
    '/v1/integrations/sign-in/email/verify',
    '/v1/partner-sign-in/google/callback',
    '/v1/members/uid-1/email/otp',
    '/v1/members/uid-1/email',
    '/v1/ai-apps/app-1/testing-users',
    '/v1/ai-apps/app-1/deploy-keys',
    '/v1/ai-apps/connect/poll',
    '/v1/ai-apps/sessions/redeem',
    '/forest/authentication',
    '/V1/AUTH/Me',
  ])('does not pack %s, which can hold a secret', async (path) => {
    const { headers, body } = await ask(path);
    expect(headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(body.toString())).toEqual(LARGE);
  });

  it.each(['/v1/members', '/v1/global-search/all?q=token', '/v1/authors', '/v1/teams/oauth-labs'])(
    'packs %s: a word of the list inside another word or in the query is no secret route',
    async (path) => {
      expect((await ask(path)).headers['content-encoding']).toBe('gzip');
    }
  );

  it.each([
    '/v1/member-sign-in/codes',
    '/v1/admin/spv-spotlights/uid-1/login-links',
    '/v1/members/uid-1/cv-imports/latest',
    '/v1/service/activation-emails/team-update/run',
    '/v1/service/calendar-emails/preview',
  ])('leaves %s as it is', async (path) => {
    expect((await ask(path)).headers['content-encoding']).toBeUndefined();
  });

  it('knows the whole path inside a mounted app', async () => {
    expect((await ask('/forest/some/list?page=1')).headers['content-encoding']).toBeUndefined();
    expect((await ask('/plain-mount/some/list?next=/forest/')).headers['content-encoding']).toBe('gzip');
  });

  it('ignores a second end while the answer is being packed', async () => {
    const { headers, body } = await ask('/ended-twice');
    expect(headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(gunzipSync(body).toString())).toEqual(LARGE);
  });

  it.each(['end-callback', 'end-encoding-callback'])('/%s: calls the callback given to end, once', async (name) => {
    seen = [];
    const { headers, body } = await ask(`/${name}`);
    await wait(50);
    expect(headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(gunzipSync(body).toString())).toEqual(LARGE);
    expect(seen).toEqual([name]);
  });

  it('does nothing more when something else was sent while packing', async () => {
    const { headers, body } = await ask('/sent-meanwhile');
    expect(headers['content-encoding']).toBeUndefined();
    expect(body.toString()).toBe('other');
  });

  it('does nothing more when the client is gone', async () => {
    seen = [];
    await expect(ask('/client-gone')).rejects.toThrow();
    await wait(200);
    expect(seen).toEqual(['waited']);
  });

  it('gives HEAD and 304 the Vary of the 200', async () => {
    const { headers } = await ask('/large');
    const head = await ask('/large', { 'Accept-Encoding': 'gzip' }, 'HEAD');
    const again = await ask('/large', { 'Accept-Encoding': 'gzip', 'If-None-Match': String(headers.etag) });
    expect([head.status, again.status]).toEqual([200, 304]);
    expect([headers.vary, head.headers.vary, again.headers.vary]).toEqual(Array(3).fill('Accept-Encoding'));
    expect((await ask('/just-below', undefined, 'HEAD')).headers.vary).toBeUndefined();
  });

  it('answers HEAD, 204 and 304 with no body', async () => {
    const head = await ask('/large', { 'Accept-Encoding': 'gzip' }, 'HEAD');
    expect([head.status, head.body.length]).toEqual([200, 0]);
    expect((await ask('/empty')).status).toBe(204);
    const { headers } = await ask('/large');
    const again = await ask('/large', { 'Accept-Encoding': 'gzip', 'If-None-Match': String(headers.etag) });
    expect([again.status, again.body.length]).toEqual([304, 0]);
    expect(again.headers['content-encoding']).toBeUndefined();
  });

  it.each(['/stream', '/stream-no-transform', '/sse'])(
    '%s: the first chunk arrives long before the end',
    async (path) => {
      const { headers, chunks, endedAt } = await ask(path);
      expect(headers['content-encoding']).toBeUndefined();
      expect(chunks[0].text).toContain('first');
      expect(chunks[0].text).not.toContain('third');
      expect(endedAt - chunks[0].at).toBeGreaterThan(STREAM_GAP_MS * 2);
    }
  );
});
