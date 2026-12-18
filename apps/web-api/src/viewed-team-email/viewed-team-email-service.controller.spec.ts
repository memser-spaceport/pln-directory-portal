import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import { ScheduleModule, SchedulerRegistry } from '@nestjs/schedule';
import { ViewedTeamEmailRunResponseSchema } from 'libs/contracts/src/schema/viewed-team-email';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { isT2Enabled, T2_DEFAULT_CRON } from './viewed-team-email.constants';
import { ViewedTeamEmailJob } from './viewed-team-email.job';
import { ViewedTeamEmailRunner } from './viewed-team-email.runner';
import { ViewedTeamEmailServiceController } from './viewed-team-email-service.controller';

describe('POST v1/service/activation-emails/viewed-team/run (LAB-3625)', () => {
  const runner = { run: jest.fn(async () => ({ mode: 'render' as const, members: [] })) };
  const controller = new ViewedTeamEmailServiceController(runner as never);
  beforeEach(() => runner.run.mockClear());

  it('needs service auth', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ViewedTeamEmailServiceController)).toEqual([ServiceAuthGuard]);
  });

  it.each([
    ['an empty member list', { memberUids: [] }],
    ['a blank uid', { memberUids: [' '] }],
    ['21 members', { memberUids: Array.from({ length: 21 }, (_, i) => `m${i}`) }],
    ['a non-boolean renderOnly', { memberUids: ['alex'], renderOnly: 'yes' }],
    ['a misspelled member list', { memberUid: ['alex'] }],
    ['an unknown key next to valid ones', { memberUids: ['alex'], renderonly: true }],
    ['a non-object body', 'alex'],
    ['no body', undefined],
    ['an empty body', {}],
    ['renderOnly without members', { renderOnly: true }],
  ])('is 400 for %s', async (_label, body) => {
    await expect(controller.run(body)).rejects.toBeInstanceOf(BadRequestException);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('runs the given members, trimmed', async () => {
    const response = await controller.run({ memberUids: [' alex '], renderOnly: true });
    expect(runner.run).toHaveBeenCalledWith({ memberUids: ['alex'], renderOnly: true });
    expect(ViewedTeamEmailRunResponseSchema.parse(response)).toEqual(response);
  });

  it('sends by default', async () => {
    await controller.run({ memberUids: ['alex'] });
    expect(runner.run).toHaveBeenCalledWith({ memberUids: ['alex'], renderOnly: false });
  });
});

describe('the T2 cron (LAB-3625)', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it.each([undefined, '', 'false', 'False', 'yes'])('does nothing while ACTIVATION_T2_ENABLED is %p', async (value) => {
    if (value === undefined) delete process.env.ACTIVATION_T2_ENABLED;
    else process.env.ACTIVATION_T2_ENABLED = value;
    expect(isT2Enabled()).toBe(false);
    const runner = { run: jest.fn() };
    await new ViewedTeamEmailJob(runner as never).run();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it.each(['true', 'True', 'TRUE', ' true '])('is on when ACTIVATION_T2_ENABLED is %p (SSM may hold True)', (value) => {
    process.env.ACTIVATION_T2_ENABLED = value;
    expect(isT2Enabled()).toBe(true);
  });

  it('runs once when ACTIVATION_T2_ENABLED is true, and skips a tick while the previous run is going', async () => {
    process.env.ACTIVATION_T2_ENABLED = 'true';
    let finish!: () => void;
    const runner = {
      run: jest
        .fn()
        .mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
        .mockResolvedValue(undefined),
    };
    const job = new ViewedTeamEmailJob(runner as never);
    const first = job.run();
    await job.run();
    expect(runner.run).toHaveBeenCalledTimes(1);
    finish();
    await first;
    await job.run();
    expect(runner.run).toHaveBeenCalledTimes(2);
  });

  it('logs a failed run and does not throw', async () => {
    process.env.ACTIVATION_T2_ENABLED = 'true';
    const runner = { run: jest.fn().mockRejectedValue(new Error('db down')) };
    await expect(new ViewedTeamEmailJob(runner as never).run()).resolves.toBeUndefined();
  });

  async function registeredCron(job: unknown, runnerToken: unknown) {
    class CronTestModule {}
    const app = await NestFactory.createApplicationContext(
      {
        module: CronTestModule,
        imports: [ScheduleModule.forRoot()],
        providers: [job as never, { provide: runnerToken as never, useValue: { run: jest.fn() } }],
      },
      { logger: false, abortOnError: false }
    );
    try {
      const { cronTime } = app.get(SchedulerRegistry).getCronJob('activation-t2-viewed-team');
      return { source: cronTime.source, timeZone: cronTime.timeZone };
    } finally {
      await app.close();
    }
  }

  it('is registered for Thursday 09:00 UTC by default', async () => {
    expect(T2_DEFAULT_CRON).toBe('0 9 * * 4');
    await expect(registeredCron(ViewedTeamEmailJob, ViewedTeamEmailRunner)).resolves.toEqual({
      source: '0 9 * * 4',
      timeZone: 'UTC',
    });
  });

  it('takes ACTIVATION_T2_CRON when it is set at start', async () => {
    process.env.ACTIVATION_T2_CRON = '30 7 * * 5';
    let job: unknown;
    let runnerToken: unknown;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      job = require('./viewed-team-email.job').ViewedTeamEmailJob;
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      runnerToken = require('./viewed-team-email.runner').ViewedTeamEmailRunner;
    });
    await expect(registeredCron(job, runnerToken)).resolves.toEqual({ source: '30 7 * * 5', timeZone: 'UTC' });
  });
});
