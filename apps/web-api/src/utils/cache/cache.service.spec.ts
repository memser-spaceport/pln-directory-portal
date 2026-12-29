// Jest 27 does not read axios's "exports", and its "main" is an ES module.
jest.mock('axios', () => jest.requireActual('axios/dist/node/axios.cjs'));

import { createServer, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { Logger } from '@nestjs/common';
import { CacheService } from './cache.service';

describe('CacheService: revalidateTags and warmPages', () => {
  const env = { ...process.env };
  let server: Server;
  let respond: (response: ServerResponse) => void;
  let bodies: string[];
  let store: { reset: jest.Mock };
  let log: { info: jest.Mock; error: jest.Mock };
  let service: CacheService;

  beforeEach(async () => {
    bodies = [];
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (part) => (body += part));
      request.on('end', () => {
        bodies.push(body);
        respond(response);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    process.env.WEB_UI_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.REVALIDATE_API_TOKEN = 'secret-token';
    store = { reset: jest.fn() };
    log = { info: jest.fn(), error: jest.fn() };
    service = new CacheService(store as any, log as any);
  });
  afterEach(async () => {
    for (const key of ['WEB_UI_BASE_URL', 'REVALIDATE_API_TOKEN']) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    // Also the sockets still open, or Jest would wait for them.
    (server as any).closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('sends the given tags and leaves the API cache alone', async () => {
    respond = (response) => response.end('{}');
    expect(await service.revalidateTags(['a', 'b'], 1000)).toBe(true);
    expect(bodies).toEqual(['{"tags":["a","b"]}']);
    expect(store.reset).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  it('the limit is for the whole call: an answer that keeps trickling in is cut off', async () => {
    let timer: NodeJS.Timeout | undefined;
    respond = (response) => {
      timer = setInterval(() => response.write(' '), 50);
      response.on('close', () => timer && clearInterval(timer));
    };
    const start = Date.now();
    await service.revalidateTags(['a'], 300);
    expect(Date.now() - start).toBeLessThan(1500);
    expect(log.error.mock.calls).toEqual([['Error calling revalidate API: no answer within 300 ms']]);
  });

  it.each(['WEB_UI_BASE_URL', 'REVALIDATE_API_TOKEN'])('without %s it calls nothing and says so once', async (key) => {
    delete process.env[key];
    expect(await service.revalidateTags(['a'], 1000)).toBe(false);
    expect(bodies).toEqual([]);
    expect(log.error).toHaveBeenCalledTimes(1);
  });

  it('opens the pages at the same time, each with its own limit; a slow and a broken one do not stop the others', async () => {
    const opened: (string | undefined)[] = [];
    server.removeAllListeners('request');
    server.on('request', (request, response) => {
      opened.push(request.url);
      if (request.url === '/broken') response.writeHead(500).end();
      if (request.url === '/good') response.end('<html></html>');
    });
    const start = Date.now();
    await service.warmPages(['/slow', '/slow?past=1', '/broken', '/good'], 500);
    const took = Date.now() - start;
    expect(took).toBeGreaterThanOrEqual(450);
    expect(took).toBeLessThan(950);
    expect(opened.sort()).toEqual(['/broken', '/good', '/slow', '/slow?past=1']);
    expect(log.error.mock.calls).toEqual([['Error warming /broken: Request failed with status code 500']]);
    // Expected while the web app's cache is cold, so no error.
    expect(log.info.mock.calls.map(([line]) => line).sort()).toEqual([
      'Warming /slow: no answer within 500 ms',
      'Warming /slow?past=1: no answer within 500 ms',
    ]);
  });

  it('a page that cannot be reached is an error', async () => {
    process.env.WEB_UI_BASE_URL = 'http://127.0.0.1:9';
    await service.warmPages(['/page'], 1000);
    expect(log.error.mock.calls).toEqual([[expect.stringMatching(/^Error warming \/page: .*ECONNREFUSED/)]]);
    expect(log.info).not.toHaveBeenCalled();
  });

  it('warms a page, and without WEB_UI_BASE_URL calls nothing and says so once', async () => {
    respond = (response) => response.end('<html></html>');
    await service.warmPages(['/page'], 1000);
    expect(bodies).toHaveLength(1);
    expect(log.error).not.toHaveBeenCalled();
    delete process.env.WEB_UI_BASE_URL;
    await service.warmPages(['/page'], 1000);
    expect(bodies).toHaveLength(1);
    expect(log.error).toHaveBeenCalledTimes(1);
  });
});

describe('CacheService.reset', () => {
  const env = { ...process.env };
  afterEach(() => {
    for (const key of ['WEB_UI_BASE_URL', 'REVALIDATE_API_TOKEN']) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
  });

  it("empties the API's cache, then drops the web app's tags of the service; a service without tags drops none", async () => {
    const order: string[] = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (part) => (body += part));
      request.on('end', () => {
        order.push(`${request.method} ${request.url} ${request.headers.authorization} ${body}`);
        response.end('{}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    process.env.WEB_UI_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.REVALIDATE_API_TOKEN = 'secret-token';
    const store = { reset: jest.fn(async () => order.push('flush')) };
    const log = { info: jest.fn(), error: jest.fn() };
    const service = new CacheService(store as any, log as any);
    try {
      await service.reset({ service: 'member-subscription' });
      expect(order).toEqual(['flush', 'POST /api/revalidate Bearer secret-token {"tags":["featured"]}']);
      await service.reset({ service: 'unknown' });
      expect(order.slice(2)).toEqual(['flush']);
      expect(log.error).not.toHaveBeenCalled();
    } finally {
      (server as any).closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('CacheService.reset while the cache is away (LAB-3803)', () => {
  const env = { ...process.env };
  let warn: jest.SpyInstance;
  let info: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    info = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.env = { ...env };
    warn.mockRestore();
    info.mockRestore();
  });

  it('does not throw, still drops the web app tags, and logs one line per outage', async () => {
    const bodies: string[] = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (part) => (body += part));
      request.on('end', () => {
        bodies.push(body);
        response.end('{}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    process.env.WEB_UI_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.REVALIDATE_API_TOKEN = 'secret-token';
    const failure = Object.assign(new Error("FLUSHDB can't be processed. Stream not writeable."), {
      code: 'NR_CLOSED',
    });
    const store = { reset: jest.fn().mockRejectedValue(failure) };
    const service = new CacheService(store as any, { info: jest.fn(), error: jest.fn() } as any);
    try {
      await expect(service.reset({ service: 'member-subscription' })).resolves.toBeUndefined();
      await expect(service.reset({ service: 'member-subscription' })).resolves.toBeUndefined();
      expect(bodies).toEqual(['{"tags":["featured"]}', '{"tags":["featured"]}']);
      expect(warn.mock.calls.map(([line]) => line)).toEqual([
        `Cache calls of "cache reset" fail, going on without the cache: {"name":"Error","message":"FLUSHDB can't be processed. Stream not writeable.","code":"NR_CLOSED"}`,
      ]);

      store.reset.mockResolvedValue(undefined);
      await service.reset({ service: 'unknown' });
      expect(info.mock.calls.map(([, line]) => line)).toEqual([
        'Cache calls of "cache reset" work again after 2 failed calls',
      ]);
    } finally {
      (server as any).closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('a caller that does not wait for it gets no unhandled rejection', async () => {
    delete process.env.WEB_UI_BASE_URL;
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', listener);
    try {
      const store = { reset: jest.fn().mockRejectedValue(new Error('Stream not writeable.')) };
      const service = new CacheService(store as any, { info: jest.fn(), error: jest.fn() } as any);
      service.reset({ service: 'PLEventGuest' });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(store.reset).toHaveBeenCalled();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });
});
