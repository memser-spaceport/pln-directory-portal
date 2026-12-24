import { Logger } from '@nestjs/common';
import { HuskyDataIngestionService } from './husky-data-ingestion.service';
import { LogService } from './log.service';
import { PrismaService } from './prisma.service';

type Middleware = (params: Record<string, unknown>, next: (params: unknown) => Promise<unknown>) => Promise<unknown>;

const ENV = ['ENABLE_DB_EVENT_TRACKING', 'TRACKED_DB_ENTITIES', 'DB_EVENTS_DYNAMODB_TABLE'];

describe('PrismaService database event tracking', () => {
  const savedEnv = { ...process.env };
  const updateRecordInDynamoDB = jest.fn();
  const logService = { info: jest.fn(), error: jest.fn() };
  let ingestRecord: jest.SpyInstance;
  let ingestionError: jest.SpyInstance;
  let middleware: Middleware;

  beforeEach(async () => {
    process.env.ENABLE_DB_EVENT_TRACKING = 'true';
    process.env.DB_EVENTS_DYNAMODB_TABLE = 'events-table';
    delete process.env.TRACKED_DB_ENTITIES;
    updateRecordInDynamoDB.mockReset().mockResolvedValue({});
    logService.info.mockReset();
    logService.error.mockReset();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    ingestionError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);

    const ingestion = new HuskyDataIngestionService({ updateRecordInDynamoDB } as never);
    ingestRecord = jest.spyOn(ingestion, 'ingestRecord');
    const prisma = new PrismaService(ingestion, logService as unknown as LogService);
    jest.spyOn(prisma, '$connect').mockResolvedValue(undefined);
    const use = jest.spyOn(prisma, '$use').mockImplementation(() => undefined);
    await prisma.onModuleInit();
    middleware = use.mock.calls[0][0] as unknown as Middleware;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    ENV.forEach((name) => {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    });
  });

  const run = (model: string | undefined, action: string, result: unknown) =>
    middleware({ model, action, args: {} }, async () => result);

  it.each([
    ['findFirst', 'Member', null],
    ['findUnique', 'Team', null],
    ['findMany', 'Member', []],
    ['findUnique', 'Member', { uid: 'member-1' }],
    ['count', 'Member', 0],
    ['updateMany', 'Member', { count: 2 }],
    ['update', 'IntroRequest', null],
    ['update', 'IntroRequest', { uid: 'intro-1' }],
    ['queryRaw', undefined, null],
    ['executeRaw', undefined, undefined],
  ])('sends and logs nothing for %s on %s with the result %j', async (action, model, result) => {
    await expect(run(model, action, result)).resolves.toBe(result);

    expect(ingestRecord).not.toHaveBeenCalled();
    expect(logService.error).not.toHaveBeenCalled();
  });

  it.each(
    ['Member', 'Team', 'PLEvent', 'Project'].flatMap((model) =>
      ['create', 'update', 'delete'].map((action) => [action, model])
    )
  )('sends one event for %s on %s', async (action, model) => {
    const result = { uid: 'row-1', name: 'Row' };

    await expect(run(model, action, result)).resolves.toBe(result);

    expect(ingestRecord.mock.calls).toEqual([
      [{ entity: model, action, data: { uid: 'row-1' }, options: { timestamp: expect.any(String) } }],
    ]);
    expect(updateRecordInDynamoDB).toHaveBeenCalledTimes(1);
    expect(logService.error).not.toHaveBeenCalled();
  });

  it('tracks the models of TRACKED_DB_ENTITIES instead of the default ones', async () => {
    process.env.TRACKED_DB_ENTITIES = 'Deal, Team';

    await run('Deal', 'create', { uid: 'deal-1' });
    await run('Team', 'update', { uid: 'team-1' });
    await run('Member', 'update', { uid: 'member-1' });

    expect(ingestRecord.mock.calls.map(([event]) => event.data.uid)).toEqual(['deal-1', 'team-1']);
  });

  it.each([[{ name: 'Row' }], [null]])(
    'sends and logs nothing for a tracked write with the result %j',
    async (result) => {
      await expect(run('Member', 'update', result)).resolves.toBe(result);

      expect(ingestRecord).not.toHaveBeenCalled();
      expect(logService.error).not.toHaveBeenCalled();
    }
  );

  it('logs a failed event with its reason and still returns the database result', async () => {
    const reason = new Error('made-up table failure');
    updateRecordInDynamoDB.mockRejectedValue(reason);
    const result = { uid: 'member-1' };

    await expect(run('Member', 'update', result)).resolves.toBe(result);

    expect(ingestionError.mock.calls).toEqual([
      ['Failed to write ingestion event to DynamoDB: Member - update - member-1', reason],
    ]);
    expect(logService.error.mock.calls).toEqual([
      ['Error occurred in emitting CUD events to Queue', reason.stack, 'PrismaService'],
    ]);
  });

  it('sends nothing while tracking is switched off', async () => {
    process.env.ENABLE_DB_EVENT_TRACKING = 'false';

    await expect(run('Member', 'update', { uid: 'member-1' })).resolves.toEqual({ uid: 'member-1' });
    await expect(run('Member', 'findFirst', null)).resolves.toBeNull();

    expect(ingestRecord).not.toHaveBeenCalled();
    expect(logService.error).not.toHaveBeenCalled();
  });
});
