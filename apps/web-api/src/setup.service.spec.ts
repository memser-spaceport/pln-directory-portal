import * as winston from 'winston';
import WinstonCloudWatch from 'winston-cloudwatch';
import { SetupService } from './setup.service';

jest.mock('winston-cloudwatch', () => {
  const Transport = jest.requireActual('winston-transport');
  return jest.fn().mockImplementation((options) => {
    const transport = new Transport();
    (transport as any).options = options;
    (transport as any).log = (_info, callback) => callback();
    return transport;
  });
});

const CLOUDWATCH_ENV = ['NODE_ENV', 'CLOUDWATCH_GROUP_NAME', 'DEPLOYMENT_ENVIRONMENT', 'CLOUDWATCH_REGION'];

describe('SetupService.setupLog', () => {
  const savedEnv = { ...process.env };
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    (WinstonCloudWatch as unknown as jest.Mock).mockClear();
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    process.env.NODE_ENV = 'production';
    process.env.CLOUDWATCH_GROUP_NAME = 'pl-directory-service';
    process.env.DEPLOYMENT_ENVIRONMENT = 'prod';
    process.env.CLOUDWATCH_REGION = 'us-west-1';
  });

  afterEach(() => {
    CLOUDWATCH_ENV.forEach((name) => {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    });
    warn.mockRestore();
    error.mockRestore();
  });

  const cloudwatchOptions = () => (WinstonCloudWatch as unknown as jest.Mock).mock.calls[0]?.[0];

  it('adds the CloudWatch transport with the resolved group when all settings are set', () => {
    const logger = new SetupService().setupLog();

    expect(logger.transports).toHaveLength(2);
    expect(cloudwatchOptions()).toMatchObject({ logGroupName: 'pl-directory-service-prod', awsRegion: 'us-west-1' });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['CLOUDWATCH_GROUP_NAME', 'DEPLOYMENT_ENVIRONMENT', 'CLOUDWATCH_REGION'])(
    'keeps console only and warns when %s is missing',
    (name) => {
      delete process.env[name];

      const logger = new SetupService().setupLog();

      expect(WinstonCloudWatch).not.toHaveBeenCalled();
      expect(logger.transports).toHaveLength(1);
      expect(logger.transports[0]).toBeInstanceOf(winston.transports.Console);
      expect(warn).toHaveBeenCalledWith(`CloudWatch logging disabled: missing ${name}`);
    }
  );

  it('does not add CloudWatch outside production', () => {
    process.env.NODE_ENV = 'dev';

    const logger = new SetupService().setupLog();

    expect(WinstonCloudWatch).not.toHaveBeenCalled();
    expect(logger.transports).toHaveLength(1);
  });

  it('reports delivery errors on the console with the group name', () => {
    new SetupService().setupLog();
    const accessDenied = Object.assign(new Error('not authorized to perform logs:PutLogEvents'), {
      name: 'AccessDeniedException',
    });

    cloudwatchOptions().errorHandler(accessDenied);

    expect(error).toHaveBeenCalledWith(
      'CloudWatch log delivery failed: group=pl-directory-service-prod AccessDeniedException: not authorized to perform logs:PutLogEvents'
    );
  });
});

describe('SetupService.setupLog with an entry JSON.stringify refuses', () => {
  const TOKEN = 'made-up-token-123';
  const ENV = {
    NODE_ENV: 'production',
    CLOUDWATCH_GROUP_NAME: 'group',
    DEPLOYMENT_ENVIRONMENT: 'test',
    CLOUDWATCH_REGION: 'us-west-1',
  };
  const savedEnv = { ...process.env };
  let logger: winston.Logger;
  let consoleLines: string[];
  let cloudwatchLines: string[];
  let consoleError: jest.SpyInstance;

  // The real winston-cloudwatch, with a client that answers in memory.
  const client = {
    describeLogStreams: (params, done) => done(null, { logStreams: [{ logStreamName: params.logStreamNamePrefix }] }),
    putLogEvents: (params, done) => {
      // The library reverses events of the same millisecond, so the order here says nothing.
      cloudwatchLines.push(...params.logEvents.map((event) => event.message));
      done(null, {});
    },
  };

  beforeEach(() => {
    Object.assign(process.env, ENV);
    consoleLines = [];
    cloudwatchLines = [];
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const Actual = jest.requireActual('winston-cloudwatch');
    (WinstonCloudWatch as unknown as jest.Mock).mockImplementationOnce(
      (options) => new Actual({ ...options, cloudWatchLogs: client, uploadRate: 5 })
    );
    logger = new SetupService().setupLog();
    // What the console transport is about to print, after its own format.
    const consoleTransport = logger.transports[0];
    consoleTransport.log = (info, callback) => {
      consoleLines.push(info[Symbol.for('message') as unknown as string]);
      callback();
    };
  });

  afterEach(() => {
    clearInterval((logger.transports[1] as unknown as { intervalId: NodeJS.Timeout }).intervalId);
    consoleError.mockRestore();
    Object.keys(ENV).forEach((name) => {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    });
  });

  const delivered = () => new Promise((resolve) => setTimeout(resolve, 60));
  const consoleEntries = () => consoleLines.map((line) => JSON.parse(line));
  const cloudwatchEntries = () => cloudwatchLines.map((line) => JSON.parse(line.replace(/^\[\w+\] : /, '')));

  const circular = () => {
    const value: Record<string, unknown> = { token: TOKEN };
    value.self = value;
    return value;
  };

  /** Shaped as axios makes it: `request` is circular, `config` has the headers and the body. */
  const axiosError = () => {
    const config = { headers: { Authorization: `Bearer ${TOKEN}` }, data: `body ${TOKEN}` };
    return Object.assign(new Error('Request failed with status code 401'), {
      name: 'AxiosError',
      code: 'ERR_BAD_REQUEST',
      config,
      request: circular(),
      response: { status: 401, data: { secret: TOKEN }, config },
    });
  };

  const REFUSED: [string, () => unknown][] = [
    ['a circular object', circular],
    ['an axios error', axiosError],
    ['a BigInt', () => ({ big: BigInt(1) })],
    [
      'a throwing toJSON',
      () => ({
        toJSON: () => {
          throw new Error('no json');
        },
      }),
    ],
    [
      'a throwing getter',
      () => ({
        inner: {
          get broken() {
            throw new Error('no value');
          },
        },
      }),
    ],
  ];

  it.each(REFUSED)('writes the entry and the next 50 lines to both outputs after %s', async (_name, value) => {
    let thrown: unknown;
    try {
      logger.error('It failed.', value(), 'SomeService');
    } catch (error) {
      thrown = error; // checked last, so that a failure shows the missing lines first
    }
    for (let i = 0; i < 50; i++) logger.info(`line ${i}`);
    await delivered();

    const count = (written: string[]) => written.filter((line) => /"line \d+"/.test(line)).length;
    expect({ console: count(consoleLines), cloudwatch: count(cloudwatchLines) }).toEqual({
      console: 50,
      cloudwatch: 50,
    });

    const messages = (entries: { message: string }[]) => entries.map((entry) => entry.message).sort();
    const expected = [
      expect.stringMatching(/^It failed\./),
      ...Array.from({ length: 50 }, (_, i) => `line ${i}`).sort(),
    ];
    expect(messages(consoleEntries())).toEqual(expected);
    expect(messages(cloudwatchEntries())).toEqual(expected);
    expect(thrown).toBeUndefined();
  });

  it.each([
    ['after the message', (error: Error) => logger.error('It failed.', error, 'SomeService'), 'It failed. '],
    ['as the message', (error: Error) => logger.error(error as never, 'SomeService'), ''],
    ['alone', (error: Error) => logger.error(error), ''],
    ['inside an object', (error: Error) => logger.error('It failed.', { error }, 'SomeService'), 'It failed.'],
  ])('keeps the short form of an error logged %s, without headers or bodies', async (where, log, prefix) => {
    log(axiosError());
    await delivered();

    const message = 'Request failed with status code 401';
    const error = { name: 'AxiosError', message, code: 'ERR_BAD_REQUEST', status: 401, stack: expect.any(String) };
    const expected = { level: 'error', message: where === 'inside an object' ? prefix : `${prefix}${message}`, error };
    expect(cloudwatchEntries()).toEqual([expected]);
    expect(consoleEntries()).toEqual([{ ...expected, timestamp: expect.any(String), ms: expect.any(String) }]);
    expect([...consoleLines, ...cloudwatchLines].join()).not.toContain(TOKEN);
  });

  it('keeps logging after a message that cannot become a string', async () => {
    logger.error(Object.assign(Object.create(null), { a: 1 }), 'SomeService');
    for (let i = 0; i < 50; i++) logger.info(`line ${i}`);
    await delivered();

    expect(consoleLines).toHaveLength(51);
    expect(cloudwatchLines).toHaveLength(51);
    expect(cloudwatchLines).toContain('[error] : {"level":"error","message":{"a":1}}');
  });

  it('prints an entry JSON.stringify accepts exactly as before', async () => {
    logger.warn('Slow.', { took: 12, nested: { list: [1, null] } }, 'SomeService');
    await delivered();

    const { timestamp, ms } = consoleEntries()[0];
    const start = '{"took":12,"nested":{"list":[1,null]},"level":"warn","message":"Slow."';
    expect(cloudwatchLines).toEqual([`[warn] : ${start}}`]);
    expect(consoleLines).toEqual([`${start},"timestamp":"${timestamp}","ms":"${ms}"}`]);
  });
});
