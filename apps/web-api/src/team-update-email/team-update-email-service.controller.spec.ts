import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import { ScheduleModule, SchedulerRegistry } from '@nestjs/schedule';
import { TeamUpdateEmailRunResponseSchema } from 'libs/contracts/src/schema/team-update-email';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { TeamUpdateEmailJob } from './team-update-email.job';
import { TeamUpdateEmailRunner } from './team-update-email.runner';
import { TeamUpdateEmailServiceController } from './team-update-email-service.controller';

describe('POST v1/service/activation-emails/team-update/run (LAB-3606)', () => {
  const runner = { run: jest.fn(async () => ({ mode: 'render' as const, teams: [] })) };
  const controller = new TeamUpdateEmailServiceController(runner as never);
  beforeEach(() => runner.run.mockClear());

  it('needs service auth', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, TeamUpdateEmailServiceController)).toEqual([ServiceAuthGuard]);
  });

  it.each([
    ['an empty team list', { teamUids: [] }],
    ['a blank uid', { teamUids: [' '] }],
    ['21 teams', { teamUids: Array.from({ length: 21 }, (_, i) => `m${i}`) }],
    ['a non-boolean renderOnly', { teamUids: ['acme'], renderOnly: 'yes' }],
    ['a misspelled team list', { teamUid: ['acme'] }],
    ['an unknown key next to valid ones', { teamUids: ['acme'], renderonly: true }],
    ['a non-object body', 'acme'],
  ])('is 400 for %s', async (_label, body) => {
    await expect(controller.run(body)).rejects.toBeInstanceOf(BadRequestException);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('runs the given teams', async () => {
    const response = await controller.run({ teamUids: [' acme '], renderOnly: true });
    expect(runner.run).toHaveBeenCalledWith({ teamUids: ['acme'], renderOnly: true });
    expect(TeamUpdateEmailRunResponseSchema.parse(response)).toEqual(response);
  });

  it('reports the rows focus-areas, deal, events and post-news; office-hours is no longer a row (LAB-3640)', () => {
    const report = (rows: string[]) => ({
      mode: 'render',
      teams: [
        {
          teamUid: 't1',
          teamName: 'Acme',
          status: 'ran',
          viewerCount: 2,
          signedInViewerCount: 2,
          viewsBlock: true,
          recipients: [{ memberUid: 'm1', status: 'rendered', rows }],
        },
      ],
    });
    const parses = (rows: string[]) => TeamUpdateEmailRunResponseSchema.safeParse(report(rows)).success;
    expect(parses(['focus-areas', 'deal', 'events', 'post-news'])).toBe(true);
    expect(parses(['office-hours', 'events', 'post-news'])).toBe(false);
  });

  it('sends by default, and is 400 without teams', async () => {
    await controller.run({ teamUids: ['acme'] });
    expect(runner.run).toHaveBeenCalledWith({ teamUids: ['acme'], renderOnly: false });
    runner.run.mockClear();
    for (const body of [undefined, {}, { renderOnly: true }]) {
      await expect(controller.run(body)).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(runner.run).not.toHaveBeenCalled();
  });
});

describe('the team-update cron (LAB-3606)', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it.each([undefined, 'false'])('does nothing while ACTIVATION_TEAM_UPDATE_ENABLED is %s', async (value) => {
    if (value === undefined) delete process.env.ACTIVATION_TEAM_UPDATE_ENABLED;
    else process.env.ACTIVATION_TEAM_UPDATE_ENABLED = value;
    const runner = { run: jest.fn() };
    await new TeamUpdateEmailJob(runner as never).run();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it.each(['true', 'TRUE'])('runs when ACTIVATION_TEAM_UPDATE_ENABLED is %s', async (value) => {
    process.env.ACTIVATION_TEAM_UPDATE_ENABLED = value;
    const runner = { run: jest.fn().mockResolvedValue(undefined) };
    await new TeamUpdateEmailJob(runner as never).run();
    expect(runner.run).toHaveBeenCalledTimes(1);
  });

  it('runs once when on, and skips a tick while the previous run is going', async () => {
    process.env.ACTIVATION_TEAM_UPDATE_ENABLED = 'true';
    let finish!: () => void;
    const runner = {
      run: jest
        .fn()
        .mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
        .mockResolvedValue(undefined),
    };
    const job = new TeamUpdateEmailJob(runner as never);
    const first = job.run();
    await job.run();
    expect(runner.run).toHaveBeenCalledTimes(1);
    finish();
    await first;
    await job.run();
    expect(runner.run).toHaveBeenCalledTimes(2);
  });

  it('logs a failed run and does not throw', async () => {
    process.env.ACTIVATION_TEAM_UPDATE_ENABLED = 'true';
    const runner = { run: jest.fn().mockRejectedValue(new Error('db down')) };
    await expect(new TeamUpdateEmailJob(runner as never).run()).resolves.toBeUndefined();
  });

  it('is registered for Monday 09:00 US Eastern, F1’s slot', async () => {
    class CronTestModule {}
    const app = await NestFactory.createApplicationContext(
      {
        module: CronTestModule,
        imports: [ScheduleModule.forRoot()],
        providers: [TeamUpdateEmailJob, { provide: TeamUpdateEmailRunner, useValue: { run: jest.fn() } }],
      },
      { logger: false, abortOnError: false }
    );
    try {
      const { cronTime } = app.get(SchedulerRegistry).getCronJob('activation-team-update');
      expect(cronTime.source).toBe('0 9 * * 1');
      expect(cronTime.timeZone).toBe('America/New_York');
    } finally {
      await app.close();
    }
  });
});
