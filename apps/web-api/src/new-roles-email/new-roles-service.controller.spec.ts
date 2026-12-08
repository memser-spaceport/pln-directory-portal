import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NewRolesEmailRunResponseSchema } from 'libs/contracts/src/schema/new-roles-email';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { NewRolesEmailJob } from './new-roles-email.job';
import { NewRolesServiceController } from './new-roles-service.controller';

describe('POST v1/service/activation-emails/new-roles/run (LAB-3505)', () => {
  const runner = { run: jest.fn(async () => ({ mode: 'render' as const, members: [] })) };
  const controller = new NewRolesServiceController(runner as never);
  beforeEach(() => runner.run.mockClear());

  it('needs service auth', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, NewRolesServiceController)).toEqual([ServiceAuthGuard]);
  });

  it.each([
    ['an empty member list', { memberUids: [] }],
    ['a blank uid', { memberUids: [' '] }],
    ['21 members', { memberUids: Array.from({ length: 21 }, (_, i) => `m${i}`) }],
    ['a non-boolean renderOnly', { memberUids: ['ada'], renderOnly: 'yes' }],
    ['a non-object body', 'ada'],
  ])('is 400 for %s', async (_label, body) => {
    await expect(controller.run(body)).rejects.toBeInstanceOf(BadRequestException);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('runs the given members', async () => {
    const response = await controller.run({ memberUids: [' ada '], renderOnly: true });
    expect(runner.run).toHaveBeenCalledWith({ memberUids: ['ada'], renderOnly: true });
    expect(NewRolesEmailRunResponseSchema.parse(response)).toEqual(response);
  });

  it('runs the cron’s selection without member uids, sending by default', async () => {
    await controller.run(undefined);
    expect(runner.run).toHaveBeenCalledWith({ memberUids: undefined, renderOnly: false });
  });
});

describe('J3 cron (LAB-3505)', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it.each([undefined, 'false'])('does nothing while ACTIVATION_J3_ENABLED is %s', async (value) => {
    if (value === undefined) delete process.env.ACTIVATION_J3_ENABLED;
    else process.env.ACTIVATION_J3_ENABLED = value;
    const runner = { run: jest.fn() };
    await new NewRolesEmailJob(runner as never).run();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it.each(['true', 'True'])('runs when ACTIVATION_J3_ENABLED is %s', async (value) => {
    process.env.ACTIVATION_J3_ENABLED = value;
    const runner = { run: jest.fn().mockResolvedValue(undefined) };
    await new NewRolesEmailJob(runner as never).run();
    expect(runner.run).toHaveBeenCalledTimes(1);
  });

  it('runs once when on, and skips a tick while the previous run is going', async () => {
    process.env.ACTIVATION_J3_ENABLED = 'true';
    let finish!: () => void;
    const runner = {
      run: jest
        .fn()
        .mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
        .mockResolvedValue(undefined),
    };
    const job = new NewRolesEmailJob(runner as never);
    const first = job.run();
    await job.run();
    expect(runner.run).toHaveBeenCalledTimes(1);
    finish();
    await first;
    await job.run();
    expect(runner.run).toHaveBeenCalledTimes(2);
  });

  it('logs a failed run and does not throw', async () => {
    process.env.ACTIVATION_J3_ENABLED = 'true';
    const runner = { run: jest.fn().mockRejectedValue(new Error('db down')) };
    await expect(new NewRolesEmailJob(runner as never).run()).resolves.toBeUndefined();
  });

  it('runs on Tuesday 09:00 UTC by default', () => {
    const { J3_DEFAULT_CRON } = jest.requireActual('./new-roles-email.constants');
    expect(J3_DEFAULT_CRON).toBe('0 9 * * 2');
  });
});
