import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AI_APPS_APP_DOMAIN } from '../ai-apps/ai-apps.constants';
import { buildMcpToolAnalyticsProperties } from './mcp-analytics';
import { callAiAppTools } from './mcp-ai-app-call-tools';
import { McpActorContext } from './mcp-tools';

const TOKEN = 'app-session-token-secret';
const CTX: McpActorContext = {
  memberUid: 'member-1',
  name: 'Ada',
  email: 'ada@example.com',
  permissions: new Set(),
  authorizationUid: 'auth-1',
  clientName: 'Claude',
  agentAccess: 'write',
};

function httpResponse(
  status: number,
  body: string | Uint8Array,
  contentType = 'application/json',
  extra: Record<string, string> = {}
) {
  const bytes = typeof body === 'string' ? Buffer.from(body) : body;
  let sent = false;
  return {
    status,
    headers: {
      get: (name: string) => {
        const key = name.toLowerCase();
        if (key === 'content-type') return contentType;
        return extra[key] ?? null;
      },
    },
    body: {
      getReader: () => ({
        read: async () => {
          if (sent) return { done: true, value: undefined };
          sent = true;
          if (!bytes.byteLength) return { done: true, value: undefined };
          return { done: false, value: new Uint8Array(bytes) };
        },
        cancel: async () => undefined,
      }),
    },
  };
}

function build(agentAccess: 'read' | 'write' = 'write') {
  const sessions = {
    mintForActor: jest.fn().mockResolvedValue({ token: TOKEN, expiresAt: new Date('2026-12-09T00:00:00Z') }),
  };
  const analytics = { trackEvent: jest.fn().mockResolvedValue(undefined) };
  const tool = callAiAppTools(sessions as any, analytics as any)[0];
  return { tool, sessions, analytics, ctx: { ...CTX, agentAccess } };
}

describe('call_ai_app', () => {
  const fetchMock = jest.fn();
  const originalFetch = global.fetch;

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('refuses DELETE on a read connection and sends no request', async () => {
    const { tool, sessions, ctx } = build('read');
    await expect(tool.execute(ctx, { appId: 'standup', method: 'DELETE', path: '/api/standups' })).rejects.toThrow(
      'A read connection can only call GET and HEAD.'
    );
    expect(sessions.mintForActor).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts as the member and keeps the session out of the result', async () => {
    const { tool, sessions, analytics, ctx } = build('write');
    fetchMock.mockResolvedValue(httpResponse(201, '{"ok":true}', 'application/json'));
    const result = await tool.execute(ctx, {
      appId: 'standup',
      method: 'post',
      path: '/api/standups',
      body: { title: 'Monday' },
    });

    expect(sessions.mintForActor).toHaveBeenCalledWith(
      { memberUid: 'member-1', authorizationUid: 'auth-1', agentAccess: 'write' },
      'standup',
      'POST'
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://standup.${AI_APPS_APP_DOMAIN}/api/standups`);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('manual');
    expect(init.body).toBe(JSON.stringify({ title: 'Monday' }));
    expect(init.headers).toEqual({
      Accept: 'application/json, text/plain, text/markdown, */*',
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    });
    expect(result).toEqual({
      status: 201,
      contentType: 'application/json',
      body: '{"ok":true}',
      truncated: false,
    });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(analytics.trackEvent).toHaveBeenCalledWith({
      name: 'mcp-ai-app-called',
      distinctId: 'member-1',
      properties: { appId: 'standup', methodClass: 'write', statusClass: '2xx', memberUid: 'member-1' },
    });
  });

  it.each(['https://evil.example/api', '//evil.example/api', '/api/../secret', '/api/%2e%2e/secret'])(
    'refuses path %s and sends no request',
    async (path) => {
      const { tool, sessions, ctx } = build();
      await expect(tool.execute(ctx, { appId: 'standup', method: 'GET', path })).rejects.toBeInstanceOf(
        BadRequestException
      );
      expect(sessions.mintForActor).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it('refuses an unknown app and sends no request', async () => {
    const { tool, sessions, ctx } = build();
    sessions.mintForActor.mockRejectedValue(new NotFoundException('Unknown app'));
    await expect(tool.execute(ctx, { appId: 'missing', method: 'GET', path: '/api' })).rejects.toBeInstanceOf(
      NotFoundException
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a member who cannot open the app and sends no request', async () => {
    const { tool, sessions, ctx } = build();
    sessions.mintForActor.mockRejectedValue(new ForbiddenException('private'));
    await expect(tool.execute(ctx, { appId: 'standup', method: 'GET', path: '/api' })).rejects.toThrow(
      'You cannot open this app.'
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns an app 404 as a normal result', async () => {
    const { tool, ctx } = build('read');
    fetchMock.mockResolvedValue(httpResponse(404, 'missing', 'text/plain'));
    await expect(tool.execute(ctx, { appId: 'standup', method: 'GET', path: '/api' })).resolves.toEqual({
      status: 404,
      contentType: 'text/plain',
      body: 'missing',
      truncated: false,
    });
  });

  it('returns a timeout message', async () => {
    const { tool, analytics, ctx } = build();
    fetchMock.mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    await expect(tool.execute(ctx, { appId: 'standup', method: 'GET', path: '/api' })).resolves.toEqual({
      timedOut: true,
      message: 'The app did not answer in time.',
    });
    expect(analytics.trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        properties: expect.objectContaining({ statusClass: 'timeout', appId: 'standup', methodClass: 'read' }),
      })
    );
    const properties = analytics.trackEvent.mock.calls[0][0].properties;
    expect(properties).not.toHaveProperty('path');
    expect(properties).not.toHaveProperty('body');
    expect(JSON.stringify(properties)).not.toContain(TOKEN);
  });

  it('returns a redirect and does not request the next URL', async () => {
    const { tool, ctx } = build();
    fetchMock.mockResolvedValue(httpResponse(302, '', 'text/plain', { location: 'https://evil.example/steal' }));
    const result = await tool.execute(ctx, { appId: 'standup', method: 'GET', path: '/api/standups' });
    expect(result).toMatchObject({ status: 302, truncated: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain('evil.example');
  });

  it('says when the response body was cut', async () => {
    const { tool, ctx } = build();
    fetchMock.mockResolvedValue(httpResponse(200, new Uint8Array(256 * 1024 + 8).fill(97)));
    const result = await tool.execute(ctx, { appId: 'standup', method: 'GET', path: '/api' });
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(String(result.body))).toBe(256 * 1024);
  });

  it('keeps path, body and the session token out of analytics properties', () => {
    const props = buildMcpToolAnalyticsProperties(
      'call_ai_app',
      { appId: 'standup', method: 'POST', path: '/api/standups', body: { secret: TOKEN } },
      { status: 201, contentType: 'application/json', body: TOKEN, truncated: false }
    );
    expect(props).toEqual({ appId: 'standup', methodClass: 'write', statusClass: '2xx' });
    expect(JSON.stringify(props)).not.toContain(TOKEN);
    expect(JSON.stringify(props)).not.toContain('/api/standups');
  });
});
