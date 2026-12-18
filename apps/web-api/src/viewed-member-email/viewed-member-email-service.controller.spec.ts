import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import { ScheduleModule, SchedulerRegistry } from '@nestjs/schedule';
import { ViewedMemberEmailRunResponseSchema } from 'libs/contracts/src/schema/viewed-member-email';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { ViewedMemberEmailJob } from './viewed-member-email.job';
import { ViewedMemberEmailRunner } from './viewed-member-email.runner';
import { ViewedMemberEmailServiceController } from './viewed-member-email-service.controller';

describe('POST v1/service/activation-emails/viewed-member/run (LAB-3626)', () => {
  const runner = { run: jest.fn(async () => ({ mode: 'render' as const, members: [] })) };
  const controller = new ViewedMemberEmailServiceController(runner as never);
  beforeEach(() => runner.run.mockClear());

  it('needs service auth', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ViewedMemberEmailServiceController)).toEqual([ServiceAuthGuard]);
  });

  it.each([
    ['an empty member list', { memberUids: [] }],
    ['a blank uid', { memberUids: [' '] }],
    ['21 members', { memberUids: Array.from({ length: 21 }, (_, i) => `m${i}`) }],
    ['a non-boolean renderOnly', { memberUids: ['ada'], renderOnly: 'yes' }],
    ['a misspelled member list', { memberUid: ['ada'] }],
    ['an unknown key next to valid ones', { memberUids: ['ada'], renderonly: true }],
    ['a non-object body', 'ada'],
    ['no body', undefined],
    ['an empty body', {}],
    ['renderOnly without members', { renderOnly: true }],
  ])('is 400 for %s', async (_label, body) => {
    await expect(controller.run(body)).rejects.toBeInstanceOf(BadRequestException);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('runs the given members', async () => {
    const response = await controller.run({ memberUids: [' ada '], renderOnly: true });
    expect(runner.run).toHaveBeenCalledWith({ memberUids: ['ada'], renderOnly: true });
    expect(ViewedMemberEmailRunResponseSchema.parse(response)).toEqual(response);
  });

  it('sends by default', async () => {
    await controller.run({ memberUids: ['ada'] });
    expect(runner.run).toHaveBeenCalledWith({ memberUids: ['ada'], renderOnly: false });
  });
});

describe('T3 cron (LAB-3626)', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it.each([undefined, 'false', 'False'])('does nothing while ACTIVATION_T3_ENABLED is %s', async (value) => {
    if (value === undefined) delete process.env.ACTIVATION_T3_ENABLED;
    else process.env.ACTIVATION_T3_ENABLED = value;
    const runner = { run: jest.fn() };
    await new ViewedMemberEmailJob(runner as never).run();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it.each(['true', 'True', 'TRUE'])('runs when ACTIVATION_T3_ENABLED is %s', async (value) => {
    process.env.ACTIVATION_T3_ENABLED = value;
    const runner = { run: jest.fn().mockResolvedValue(undefined) };
    await new ViewedMemberEmailJob(runner as never).run();
    expect(runner.run).toHaveBeenCalledTimes(1);
  });

  it('runs once when on, and skips a tick while the previous run is going', async () => {
    process.env.ACTIVATION_T3_ENABLED = 'true';
    let finish!: () => void;
    const runner = {
      run: jest
        .fn()
        .mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
        .mockResolvedValue(undefined),
    };
    const job = new ViewedMemberEmailJob(runner as never);
    const first = job.run();
    await job.run();
    expect(runner.run).toHaveBeenCalledTimes(1);
    finish();
    await first;
    await job.run();
    expect(runner.run).toHaveBeenCalledTimes(2);
  });

  it('logs a failed run and does not throw', async () => {
    process.env.ACTIVATION_T3_ENABLED = 'true';
    const runner = { run: jest.fn().mockRejectedValue(new Error('db down')) };
    await expect(new ViewedMemberEmailJob(runner as never).run()).resolves.toBeUndefined();
  });

  /** The cron of a job class as Nest registers it. */
  async function registeredCron(job: typeof ViewedMemberEmailJob, runnerToken: unknown = ViewedMemberEmailRunner) {
    class CronTestModule {}
    const app = await NestFactory.createApplicationContext(
      {
        module: CronTestModule,
        imports: [ScheduleModule.forRoot()],
        providers: [job, { provide: runnerToken as never, useValue: { run: jest.fn() } }],
      },
      { logger: false, abortOnError: false }
    );
    try {
      const { cronTime } = app.get(SchedulerRegistry).getCronJob('activation-t3-viewed-member');
      return { source: cronTime.source, timeZone: cronTime.timeZone };
    } finally {
      await app.close();
    }
  }

  it('is registered for Friday 09:00 UTC', async () => {
    delete process.env.ACTIVATION_T3_CRON;
    await expect(registeredCron(ViewedMemberEmailJob)).resolves.toEqual({ source: '0 9 * * 5', timeZone: 'UTC' });
  });

  it('takes its schedule from ACTIVATION_T3_CRON when set', async () => {
    process.env.ACTIVATION_T3_CRON = '30 10 * * 2';
    // The decorator reads the variable when the class is loaded, so load a fresh copy (with its own runner class).
    let job!: typeof ViewedMemberEmailJob;
    let runnerToken: unknown;
    jest.isolateModules(() => {
      job = require('./viewed-member-email.job').ViewedMemberEmailJob;
      runnerToken = require('./viewed-member-email.runner').ViewedMemberEmailRunner;
    });
    await expect(registeredCron(job, runnerToken)).resolves.toEqual({ source: '30 10 * * 2', timeZone: 'UTC' });
  });
});
