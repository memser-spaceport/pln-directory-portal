import { BadRequestException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AI_APPS_APP_DOMAIN } from '../ai-apps/ai-apps.constants';
import { AnalyticsService } from '../analytics/service/analytics.service';
import { ANALYTICS_EVENTS } from '../utils/constants';
import { AiAppSessionGrant } from '../ai-apps/ai-apps-session.service';
import { McpAppSessionService } from './mcp-app-session.service';
import { McpActorContext, McpToolDef } from './mcp-tools';

const logger = new Logger('McpAiAppCall');

const APP_ID = /^[a-z0-9][a-z0-9-]*$/;
const READ_METHODS = new Set(['GET', 'HEAD']);
const WRITE_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const BODY_MAX_BYTES = 64 * 1024;
const RESPONSE_MAX_BYTES = 256 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const PLAIN_PATH = 'path must be a plain path on the app.';

type CallResult = Record<string, unknown>;

function methodClass(method: string): 'read' | 'write' {
  return method === 'GET' || method === 'HEAD' ? 'read' : 'write';
}

function httpStatusClass(status: number): string {
  if (status >= 200 && status < 300) return '2xx';
  if (status >= 300 && status < 400) return '3xx';
  if (status >= 400 && status < 500) return '4xx';
  if (status >= 500 && status < 600) return '5xx';
  return 'error';
}

function assertMethod(method: unknown, access: 'read' | 'write'): string {
  const normalized = typeof method === 'string' ? method.trim().toUpperCase() : '';
  const allowed = access === 'write' ? WRITE_METHODS : READ_METHODS;
  if (!allowed.has(normalized)) {
    throw new BadRequestException(
      access === 'read'
        ? 'A read connection can only call GET and HEAD.'
        : 'method must be GET, HEAD, POST, PUT, PATCH or DELETE.'
    );
  }
  return normalized;
}

function assertAppId(appId: unknown): string {
  const id = typeof appId === 'string' ? appId.trim() : '';
  if (!id || id.length > 100 || !APP_ID.test(id)) {
    throw new BadRequestException('appId must be lowercase letters, numbers and hyphens.');
  }
  return id;
}

function assertPath(path: unknown): string {
  const raw = typeof path === 'string' ? path.trim() : '';
  if (!raw.startsWith('/') || raw.includes('#') || /[\u0000-\u001f\u007f]/.test(raw)) {
    throw new BadRequestException(PLAIN_PATH);
  }
  const queryAt = raw.indexOf('?');
  const pathname = queryAt === -1 ? raw : raw.slice(0, queryAt);
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new BadRequestException(PLAIN_PATH);
  }
  if (
    !decoded.startsWith('/') ||
    decoded.includes('//') ||
    decoded.includes('..') ||
    decoded.includes('\\') ||
    decoded.includes('://') ||
    /[\u0000-\u001f\u007f]/.test(decoded)
  ) {
    throw new BadRequestException(PLAIN_PATH);
  }
  return raw;
}

function jsonBody(method: string, body: unknown): string | undefined {
  if (body === undefined) return undefined;
  if (!BODY_METHODS.has(method)) {
    throw new BadRequestException('GET and HEAD take no body.');
  }
  let encoded: string;
  try {
    encoded = JSON.stringify(body);
  } catch {
    throw new BadRequestException('body must be JSON.');
  }
  if (typeof encoded !== 'string') {
    throw new BadRequestException('body must be JSON.');
  }
  if (Buffer.byteLength(encoded) > BODY_MAX_BYTES) {
    throw new BadRequestException('body is too large (max 64 KB).');
  }
  return encoded;
}

function capText(text: string): { body: string; truncated: boolean } {
  const bytes = Buffer.from(text);
  if (bytes.length <= RESPONSE_MAX_BYTES) return { body: text, truncated: false };
  return { body: bytes.subarray(0, RESPONSE_MAX_BYTES).toString('utf8'), truncated: true };
}

async function readBody(response: Response): Promise<{ body: string; truncated: boolean }> {
  if (!response.body) {
    const text = typeof response.text === 'function' ? await response.text() : '';
    return capText(text);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (size + value.byteLength > RESPONSE_MAX_BYTES) {
        const room = RESPONSE_MAX_BYTES - size;
        if (room > 0) chunks.push(value.subarray(0, room));
        truncated = true;
        break;
      }
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    reader.cancel().catch(() => undefined);
  }
  return { body: Buffer.concat(chunks).toString('utf8'), truncated };
}

function isAbort(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof Error && error.name === 'AbortError');
}

export function callAiAppTools(sessions: McpAppSessionService, analytics: AnalyticsService): McpToolDef[] {
  return [
    {
      name: 'call_ai_app',
      description:
        'Call an AI App the member can open, as the member. appId is the app slug. method is GET, HEAD, POST, PUT, ' +
        'PATCH or DELETE. path is a plain path on that app, such as /api or /api/standups. Read GET /api first to ' +
        'learn the endpoints. A read connection can send only GET and HEAD. body is JSON, at most 64 KB, and only ' +
        'for POST, PUT, PATCH and DELETE. Returns status, contentType and body. A 404 is the app answer.',
      visibility: 'always',
      inputSchema: {
        appId: z.string().trim().min(1).max(100).describe('App id, such as standup-notes'),
        method: z.string().trim().min(1).max(16).describe('GET, HEAD, POST, PUT, PATCH or DELETE'),
        path: z.string().trim().min(1).max(2000).describe('Plain path on the app, such as /api or /api/standups'),
        body: z.unknown().optional().describe('JSON body for POST, PUT, PATCH or DELETE. Max 64 KB.'),
      },
      execute: (ctx, args) => callAiApp(sessions, analytics, ctx, args ?? {}),
    },
  ];
}

async function callAiApp(
  sessions: McpAppSessionService,
  analytics: AnalyticsService,
  ctx: McpActorContext,
  args: Record<string, unknown>
): Promise<CallResult> {
  const method = assertMethod(args.method, ctx.agentAccess);
  const appId = assertAppId(args.appId);
  const path = assertPath(args.path);
  const body = jsonBody(method, args.body);
  let grant: AiAppSessionGrant;
  try {
    grant = await sessions.mintForActor(
      { memberUid: ctx.memberUid, authorizationUid: ctx.authorizationUid, agentAccess: ctx.agentAccess },
      appId,
      method
    );
  } catch (error) {
    if (error instanceof NotFoundException) throw error;
    if (error instanceof ForbiddenException) {
      throw new BadRequestException('You cannot open this app.');
    }
    throw error;
  }

  const track = (statusClass: string) => {
    void analytics.trackEvent({
      name: ANALYTICS_EVENTS.MCP.AI_APP_CALLED,
      distinctId: ctx.memberUid,
      properties: {
        appId,
        methodClass: methodClass(method),
        statusClass,
        memberUid: ctx.memberUid,
      },
    });
  };

  // The app gate accepts an app-session JWT on Authorization and forwards it to the app.
  const headers: Record<string, string> = {
    Accept: 'application/json, text/plain, text/markdown, */*',
    Authorization: `Bearer ${grant.token}`,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(`https://${appId}.${AI_APPS_APP_DOMAIN}${path}`, {
      method,
      redirect: 'manual',
      signal: abort.signal,
      headers,
      body,
    });
    const read = await readBody(response);
    const result: CallResult = {
      status: response.status,
      contentType: response.headers.get('content-type') ?? '',
      body: read.body,
      truncated: read.truncated,
    };
    track(httpStatusClass(response.status));
    return result;
  } catch (error) {
    if (isAbort(error, abort.signal)) {
      track('timeout');
      return { timedOut: true, message: 'The app did not answer in time.' };
    }
    logger.warn(`AI app call failed for ${appId}`);
    track('error');
    return { message: 'The app could not be reached.' };
  } finally {
    clearTimeout(timer);
  }
}
