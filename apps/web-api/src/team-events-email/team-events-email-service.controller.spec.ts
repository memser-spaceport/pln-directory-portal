import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import { ScheduleModule, SchedulerRegistry } from '@nestjs/schedule';
import { TeamEventsEmailRunResponseSchema } from 'libs/contracts/src/schema/team-events-email';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { TeamEventsEmailJob } from './team-events-email.job';
import { TeamEventsEmailRunner } from './team-events-email.runner';
import { TeamEventsEmailServiceController } from './team-events-email-service.controller';

describe('POST v1/service/activation-emails/team-events/run (LAB-3599)', () => {
  const runner = { run: jest.fn(async () => ({ mode: 'render' as const, teams: [] })) };
  const controller = new TeamEventsEmailServiceController(runner as never);
  beforeEach(() => runner.run.mockClear());

  it('needs service auth', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, TeamEventsEmailServiceController)).toEqual([ServiceAuthGuard]);
  });

  it.each([
    ['no body, so it never runs every team', undefined],
    ['an empty team list', { teamUids: [] }],
    ['a blank uid', { teamUids: [' '] }],
    ['21 teams', { teamUids: Array.from({ length: 21 }, (_, i) => `t${i}`) }],
    ['a non-boolean renderOnly', { teamUids: ['acme'], renderOnly: 'yes' }],
    ['a misspelled renderOnly, so it never becomes a real run', { teamUids: ['acme'], renderonly: true }],
    ['a non-object body', 'acme'],
  ])('is 400 for %s', async (_label, body) => {
    await expect(controller.run(body)).rejects.toBeInstanceOf(BadRequestException);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('runs the given teams', async () => {
    const response = await controller.run({ teamUids: [' acme '], renderOnly: true });
    expect(runner.run).toHaveBeenCalledWith({ teamUids: ['acme'], renderOnly: true });
    expect(TeamEventsEmailRunResponseSchema.parse(response)).toEqual(response);
  });

  it('sends by default', async () => {
    await controller.run({ teamUids: ['acme'] });
    expect(runner.run).toHaveBeenCalledWith({ teamUids: ['acme'], renderOnly: false });
  });
});

describe('F3 cron (LAB-3599)', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it.each([undefined, 'false'])('does nothing while ACTIVATION_F3_ENABLED is %s', async (value) => {
    if (value === undefined) delete process.env.ACTIVATION_F3_ENABLED;
    else process.env.ACTIVATION_F3_ENABLED = value;
    const runner = { run: jest.fn() };
    await new TeamEventsEmailJob(runner as never).run();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it.each(['true', 'True'])('runs when ACTIVATION_F3_ENABLED is %s', async (value) => {
    process.env.ACTIVATION_F3_ENABLED = value;
    const runner = { run: jest.fn().mockResolvedValue(undefined) };
    await new TeamEventsEmailJob(runner as never).run();
    expect(runner.run).toHaveBeenCalledTimes(1);
  });

  it('runs once when on, and skips a tick while the previous run is going', async () => {
    process.env.ACTIVATION_F3_ENABLED = 'true';
    let finish!: () => void;
    const runner = {
      run: jest
        .fn()
        .mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
        .mockResolvedValue(undefined),
    };
    const job = new TeamEventsEmailJob(runner as never);
    const first = job.run();
    await job.run();
    expect(runner.run).toHaveBeenCalledTimes(1);
    finish();
    await first;
    await job.run();
    expect(runner.run).toHaveBeenCalledTimes(2);
  });

  it('logs a failed run and does not throw', async () => {
    process.env.ACTIVATION_F3_ENABLED = 'true';
    const runner = { run: jest.fn().mockRejectedValue(new Error('db down')) };
    await expect(new TeamEventsEmailJob(runner as never).run()).resolves.toBeUndefined();
  });

  it('is registered for Friday 09:00 UTC', async () => {
    const app = await NestFactory.createApplicationContext(
      {
        module: class CronTestModule {},
        imports: [ScheduleModule.forRoot()],
        providers: [TeamEventsEmailJob, { provide: TeamEventsEmailRunner, useValue: { run: jest.fn() } }],
      },
      { logger: false, abortOnError: false }
    );
    const { cronTime } = app.get(SchedulerRegistry).getCronJob('activation-f3-team-events') as unknown as {
      cronTime: { source: string; zone?: string; timeZone?: string };
    };
    await app.close();
    expect(cronTime.source).toBe('0 9 * * 5');
    expect(cronTime.timeZone ?? cronTime.zone).toBe('UTC');
  });
});
