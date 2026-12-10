import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import { ScheduleModule, SchedulerRegistry } from '@nestjs/schedule';
import { OfficeHoursEmailRunResponseSchema } from 'libs/contracts/src/schema/office-hours-email';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { OfficeHoursEmailJob } from './office-hours-email.job';
import { OfficeHoursEmailRunner } from './office-hours-email.runner';
import { OfficeHoursEmailServiceController } from './office-hours-email-service.controller';

describe('POST v1/service/activation-emails/office-hours/run (LAB-3596)', () => {
  const runner = { run: jest.fn(async () => ({ mode: 'render' as const, members: [] })) };
  const controller = new OfficeHoursEmailServiceController(runner as never);
  beforeEach(() => runner.run.mockClear());

  it('needs service auth', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, OfficeHoursEmailServiceController)).toEqual([ServiceAuthGuard]);
  });

  it.each([
    ['an empty member list', { memberUids: [] }],
    ['a blank uid', { memberUids: [' '] }],
    ['21 members', { memberUids: Array.from({ length: 21 }, (_, i) => `m${i}`) }],
    ['a non-boolean renderOnly', { memberUids: ['ada'], renderOnly: 'yes' }],
    ['a misspelled member list', { memberUid: ['ada'] }],
    ['an unknown key next to valid ones', { memberUids: ['ada'], renderonly: true }],
    ['a non-object body', 'ada'],
  ])('is 400 for %s', async (_label, body) => {
    await expect(controller.run(body)).rejects.toBeInstanceOf(BadRequestException);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('runs the given members', async () => {
    const response = await controller.run({ memberUids: [' ada '], renderOnly: true });
    expect(runner.run).toHaveBeenCalledWith({ memberUids: ['ada'], renderOnly: true });
    expect(OfficeHoursEmailRunResponseSchema.parse(response)).toEqual(response);
  });

  it('runs the cron’s selection without member uids, sending by default', async () => {
    await controller.run(undefined);
    expect(runner.run).toHaveBeenCalledWith({ memberUids: undefined, renderOnly: false });
  });
});

describe('F4 cron (LAB-3596)', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it.each([undefined, 'false'])('does nothing while ACTIVATION_F4_ENABLED is %s', async (value) => {
    if (value === undefined) delete process.env.ACTIVATION_F4_ENABLED;
    else process.env.ACTIVATION_F4_ENABLED = value;
    const runner = { run: jest.fn() };
    await new OfficeHoursEmailJob(runner as never).run();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it.each(['true'])('runs when ACTIVATION_F4_ENABLED is %s', async (value) => {
    process.env.ACTIVATION_F4_ENABLED = value;
    const runner = { run: jest.fn().mockResolvedValue(undefined) };
    await new OfficeHoursEmailJob(runner as never).run();
    expect(runner.run).toHaveBeenCalledTimes(1);
  });

  it('runs once when on, and skips a tick while the previous run is going', async () => {
    process.env.ACTIVATION_F4_ENABLED = 'true';
    let finish!: () => void;
    const runner = {
      run: jest
        .fn()
        .mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
        .mockResolvedValue(undefined),
    };
    const job = new OfficeHoursEmailJob(runner as never);
    const first = job.run();
    await job.run();
    expect(runner.run).toHaveBeenCalledTimes(1);
    finish();
    await first;
    await job.run();
    expect(runner.run).toHaveBeenCalledTimes(2);
  });

  it('logs a failed run and does not throw', async () => {
    process.env.ACTIVATION_F4_ENABLED = 'true';
    const runner = { run: jest.fn().mockRejectedValue(new Error('db down')) };
    await expect(new OfficeHoursEmailJob(runner as never).run()).resolves.toBeUndefined();
  });

  it('is registered for Thursday 09:00 UTC', async () => {
    class CronTestModule {}
    const app = await NestFactory.createApplicationContext(
      {
        module: CronTestModule,
        imports: [ScheduleModule.forRoot()],
        providers: [OfficeHoursEmailJob, { provide: OfficeHoursEmailRunner, useValue: { run: jest.fn() } }],
      },
      { logger: false, abortOnError: false }
    );
    try {
      const { cronTime } = app.get(SchedulerRegistry).getCronJob('activation-f4-office-hours');
      expect(cronTime.source).toBe('0 9 * * 4');
      expect(cronTime.timeZone).toBe('UTC');
    } finally {
      await app.close();
    }
  });
});
