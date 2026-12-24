jest.mock('axios', () => jest.requireActual('axios/dist/node/axios.cjs'));
jest.mock('../partner-sign-up/partner-sign-up.service', () => ({ PartnerSignUpService: class {} }));
jest.mock('../integration-keys/member-sign-in.service', () => ({ MemberSignInService: class {} }));
jest.mock('winston-cloudwatch', () => {
  const Actual = jest.requireActual('winston-cloudwatch');
  return jest.fn((options) => new Actual({ ...options, cloudWatchLogs: mockCloudwatch, uploadRate: 5 }));
});

import { Logger, NotFoundException } from '@nestjs/common';
import { APICallError } from '@ai-sdk/provider';
import { errors as openSearchErrors } from '@opensearch-project/opensearch';
import axios from 'axios';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { formatWithOptions } from 'util';
import * as winston from 'winston';
import { AuthOtpService } from '../auth/auth-otp.service';
import { LogException } from '../filters/log-exception.filter';
import { LabosAgentExceptionFilter } from '../labos-agent/labos-agent-exception.filter';
import { EmailCodesClient } from '../partner-sign-in/email-codes.client';
import { OAuthSignInService } from '../partner-sign-in/oauth-sign-in.service';
import { SetupService } from '../setup.service';
import { ForestAdminService } from '../utils/forest-admin/forest-admin.service';
import { SlackService } from '../utils/slack/slack.service';
import { LogService } from './log.service';
import { forConsole, requestErrorFields, safeJson } from './request-error-log';

// Made up for this test.
const SECRETS = {
  bearer: 'made-up-bearer-1',
  apiKey: 'made-up-api-key-2',
  requestBody: 'made-up-request-body-3',
  responseBody: 'made-up-response-body-4',
  query: 'made-up-query-5',
  user: 'made-up-user-6',
  telegram: 'made-up-telegram-7',
};
const ENV = {
  NODE_ENV: 'production',
  ENVIRONMENT: 'production',
  CLOUDWATCH_GROUP_NAME: 'group',
  DEPLOYMENT_ENVIRONMENT: 'test',
  CLOUDWATCH_REGION: 'us-west-1',
  HIGHTOUCH_API_KEY: SECRETS.bearer,
  SLACK_BOT_TOKEN: SECRETS.bearer,
  CHANNEL_ID: SECRETS.requestBody,
  AUTH_API_URL: 'http://auth.test',
  AUTH_APP_CLIENT_ID: SECRETS.requestBody,
  AUTH_APP_CLIENT_SECRET: SECRETS.requestBody,
};

const mockCloudwatch = {
  describeLogStreams: (params, done) => done(null, { logStreams: [{ logStreamName: params.logStreamNamePrefix }] }),
  putLogEvents: (params, done) => {
    cloudwatchLines.push(...params.logEvents.map((event) => event.message));
    done(null, {});
  },
};
let consoleLines: string[] = [];
let cloudwatchLines: string[] = [];

describe('the logs of a failed outgoing request', () => {
  const savedEnv = { ...process.env };
  let server: Server;
  let base: string;
  let redirect: number;
  let logger: winston.Logger;
  let spies: jest.SpyInstance[];

  beforeAll(async () => {
    server = createServer((_request, response) => {
      response.statusCode = 401;
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ secret: SECRETS.responseBody, error: SECRETS.responseBody }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // Requests to other hosts go to this server too, with their own path, headers and body.
    redirect = axios.interceptors.request.use((config) => ({
      ...config,
      url: String(config.url).replace(/^https?:\/\/[^/]+/, base),
    }));
  });

  afterAll(async () => {
    axios.interceptors.request.eject(redirect);
    (server as unknown as { closeAllConnections(): void }).closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    Object.assign(process.env, ENV);
    consoleLines = [];
    cloudwatchLines = [];
    spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      jest
        .spyOn(console, method)
        .mockImplementation((...args) => void consoleLines.push(formatWithOptions({ depth: 10 }, ...args)))
    );
    logger = new SetupService().setupLog();
    logger.transports[0].log = (info, callback) => {
      consoleLines.push(info[Symbol.for('message') as unknown as string]);
      callback();
    };
    Logger.overrideLogger(logger as never);
  });

  afterEach(() => {
    clearInterval((logger.transports[1] as unknown as { intervalId: NodeJS.Timeout }).intervalId);
    Logger.overrideLogger(new Logger());
    spies.forEach((spy) => spy.mockRestore());
    Object.keys(ENV).forEach((name) => {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    });
  });

  const failedRequest = (): Promise<any> =>
    axios
      .post(
        `${base}/v1/things?token=${SECRETS.query}`,
        { note: SECRETS.requestBody },
        { headers: { Authorization: `Bearer ${SECRETS.bearer}`, 'X-API-KEY': SECRETS.apiKey } }
      )
      .then(
        () => Promise.reject(new Error('the request did not fail')),
        (error) => error
      );

  const logService = () => {
    const service = new LogService();
    Object.assign(service, { logger: new Logger('LogService') });
    return service;
  };

  /** Runs `log` and gives what each output got. */
  const outputs = async (log: () => unknown) => {
    await log();
    await new Promise((resolve) => setTimeout(resolve, 40));
    return { console: consoleLines.join('\n'), cloudwatch: cloudwatchLines.join('\n') };
  };

  const expectSafe = (text: string, path = '/v1/things') => {
    Object.values(SECRETS).forEach((secret) => expect(text).not.toContain(secret));
    expect(text).toContain('401');
    expect(text).toContain(path);
  };

  const nest = () => new Logger('SomeService');
  const WINSTON: [string, (error: any) => void][] = [
    ['alone', (error) => nest().error(error)],
    ['alone, straight to winston', (error) => logger.error(error)],
    ['after the message', (error) => nest().error('It failed.', error)],
    ['inside an object', (error) => nest().error('It failed.', { error } as never)],
    ['in an array', (error) => nest().error('It failed.', { errors: [1, error] } as never)],
    ['as an object message', (error) => nest().error({ step: 'a', error })],
    ['as an enumerable cause', (error) => nest().error('It failed.', { cause: error } as never)],
    ['a few levels down', (error) => nest().error('It failed.', { a: { b: [{ c: { error } }] } } as never)],
    ['as a copy of its fields', (error) => nest().error('It failed.', { inner: { ...error } } as never)],
    ['as its response', (error) => nest().error('It failed.', error.response)],
    [
      'next to a circular object',
      (error) => {
        const other: Record<string, unknown> = { error };
        other.self = other;
        nest().error('It failed.', other as never);
      },
    ],
    ['through LogService', (error) => logService().error(error)],
    ['through LogService as the second argument', (error) => logService().error('It failed.', error)],
    ['inside an object through LogService', (error) => logService().error({ error })],
  ];

  it.each(WINSTON)('have the status and the path, and no secret, when it is logged %s', async (_where, log) => {
    const error = await failedRequest();
    const { console: printed, cloudwatch } = await outputs(() => log(error));
    expectSafe(printed);
    expectSafe(cloudwatch);
  });

  it('have the name, message, code, status, method, address and stack', async () => {
    const error = await failedRequest();
    const { cloudwatch } = await outputs(() => nest().error('It failed.', error));
    expect(JSON.parse(cloudwatch.replace('[error] : ', ''))).toEqual({
      level: 'error',
      message: 'It failed. Request failed with status code 401',
      error: {
        name: 'AxiosError',
        message: 'Request failed with status code 401',
        code: 'ERR_BAD_REQUEST',
        status: 401,
        method: 'post',
        url: `${base}/v1/things`,
        stack: expect.stringContaining('AxiosError: Request failed with status code 401\n    at '),
      },
    });
  });

  it.each([
    ['as a cause', (error: Error) => Object.assign(new Error('outer'), { step: 1 }, { cause: error })],
    ['as a hidden cause', (error: Error) => Object.defineProperty(new Error('outer'), 'cause', { value: error })],
    [
      'in a circular error',
      (error: Error) => {
        const outer: any = Object.assign(new Error('outer'), { error });
        return Object.assign(outer, { self: outer, list: [outer] });
      },
    ],
  ])('keep the outer error on the console when the request is inside it %s', async (_where, wrap) => {
    const outer = wrap(await failedRequest());
    const text = formatWithOptions({ depth: 10 }, forConsole(outer));
    expectSafe(text);
    expect(text).toContain('Error: outer\n    at ');
  });

  const PATHS: [string, string, () => unknown][] = [
    ['ForestAdminService', '/api/v1/syncs/trigger', () => new ForestAdminService({} as never).triggerAirtableSync()],
    [
      'SlackService',
      '/api/chat.postMessage',
      () => new SlackService().notifyToChannel({ requestLabel: 'a', url: 'b', name: SECRETS.requestBody }),
    ],
    ['EmailCodesClient', '/auth/token', () => new EmailCodesClient().send(SECRETS.requestBody).catch(() => null)],
    [
      'AuthOtpService',
      '/auth/token',
      () => new AuthOtpService({} as never, {} as never, {} as never)['getClientToken']().catch(() => null),
    ],
    [
      'OAuthSignInService',
      '/token',
      () => {
        const pending = { provider: 'google', callback: 'https://partner.test/', appState: 'x', codeVerifier: 'y' };
        const cache = { get: async () => pending, del: async () => undefined };
        const service = Object.assign(Object.create(OAuthSignInService.prototype), { cache, logger: nest() });
        return service.callback('google', { code: SECRETS.requestBody, state: 's' }, 's');
      },
    ],
  ];

  it.each(PATHS)('are safe in %s', async (_name, path, run) => {
    const { console: printed } = await outputs(run);
    expectSafe(printed, path);
  });

  const answer = (filter: LogException, exception: unknown) => {
    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    const host = { switchToHttp: () => ({ getResponse: () => ({ status }) }) };
    filter.catch(exception as never, host as never);
    return [status.mock.calls[0][0], json.mock.calls[0][0]];
  };

  it('are safe in the global filter, and the client gets the same answer', async () => {
    const error = await failedRequest();
    let sent: unknown;
    const { console: printed, cloudwatch } = await outputs(() => (sent = answer(new LogException(), error)));
    expect(sent).toEqual([401, { statusCode: 401, message: 'Unexpected error. Please try again.' }]);
    expect(printed).toContain('global exception filter');
    expectSafe(printed);
    expectSafe(cloudwatch);
  });

  it('are safe in the LabOS agent filter, and the client gets the same answer', async () => {
    const body = { code: 'GONE', message: 'Not here' };
    const exception = Object.defineProperty(new NotFoundException(body), 'cause', { value: await failedRequest() });
    let sent: unknown;
    const { console: printed } = await outputs(() => (sent = answer(new LabosAgentExceptionFilter(), exception)));
    expect(sent).toEqual([404, body]);
    expectSafe(printed);
  });

  it('are safe for errors of the AI SDK and the OpenSearch client', async () => {
    const ai = new APICallError({
      message: 'Overloaded',
      url: `https://ai.test/v1/things?key=${SECRETS.query}`,
      requestBodyValues: { prompt: SECRETS.requestBody },
      statusCode: 401,
      responseHeaders: { cookie: SECRETS.apiKey },
      responseBody: SECRETS.responseBody,
    });
    const search = new openSearchErrors.ResponseError({
      body: { hits: SECRETS.responseBody },
      statusCode: 401,
      headers: {},
      warnings: null,
      meta: {
        request: {
          params: { method: 'POST', path: '/v1/things', body: SECRETS.requestBody, headers: { a: SECRETS.bearer } },
        },
      },
    } as never);
    for (const error of [ai, search]) {
      consoleLines = [];
      cloudwatchLines = [];
      const { console: printed, cloudwatch } = await outputs(() => {
        nest().error('It failed.', error as never);
        logService().error({ error });
      });
      expectSafe(printed);
      expectSafe(cloudwatch);
    }
  });

  it.each([
    ['http://h.test/a?token=x#y', undefined, 'http://h.test/a'],
    ['/a/b?x=1', 'http://h.test/api/', 'http://h.test/api/a/b'],
    ['https://h.test/a', 'http://other.test', 'https://h.test/a'],
    [`https://${SECRETS.user}:pw@h.test/a`, undefined, 'https://h.test/a'],
    [
      `https://api.telegram.org/bot12:${SECRETS.telegram}/sendMessage`,
      undefined,
      'https://api.telegram.org/bot***/sendMessage',
    ],
  ])('write the address %s without secrets', (url, baseURL, expected) => {
    expect(requestErrorFields({ isAxiosError: true, config: { url, baseURL } }).url).toBe(expected);
  });

  it('are safe for an axios error whose config has no headers', () => {
    const config = { url: `http://h.test/v1/things?token=${SECRETS.query}` };
    const error = new axios.AxiosError('failed', '401', config as never, { sent: SECRETS.requestBody });
    expectSafe(safeJson({ error }));
    expectSafe(formatWithOptions({ depth: 10 }, forConsole({ error })));
  });

  it('leave every other value as it is', () => {
    const prisma = Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta: { target: ['uid'] } });
    const values = [prisma, { error: prisma, config: { retries: 2 } }, [1, 'a', null, new Date(0)], 'text', undefined];
    values.forEach((value) => {
      expect(forConsole(value)).toBe(value);
      expect(safeJson(value)).toBe(JSON.stringify(value));
    });
  });
});
