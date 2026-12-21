import { BadRequestException, INestApplication, Module } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { CandidatesLaunchEmailServiceController } from './candidates-launch-email-service.controller';
import { CandidatesLaunchEmailRunner } from './candidates-launch-email.runner';

describe('POST v1/service/candidates-launch-email/run (LAB-3728)', () => {
  const RESPONSE = { mode: 'dry-run', audience: 0, recipients: [] };
  const runner = { run: jest.fn(async () => RESPONSE) };
  const controller = new CandidatesLaunchEmailServiceController(runner as never);
  beforeEach(() => runner.run.mockClear());

  it('needs service auth, and nothing else guards it', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, CandidatesLaunchEmailServiceController)).toEqual([ServiceAuthGuard]);
  });

  it.each([
    ['a misspelled dryRun', { dryrun: false }],
    ['a misspelled memberUids next to a real run', { dryRun: false, memberUid: ['m-1'] }],
    ['an empty memberUids', { dryRun: false, memberUids: [] }],
    ['a blank uid', { memberUids: [' '] }],
    ['a non-string uid', { memberUids: [1] }],
    ['201 uids', { memberUids: Array.from({ length: 201 }, (_, i) => `m-${i}`) }],
    ['memberUids not a list', { memberUids: 'm-1' }],
    ['a string dryRun', { dryRun: 'false' }],
    ['a null dryRun', { dryRun: null }],
    ['a non-object body', 'm-1'],
  ])('is 400 for %s', async (_label, body) => {
    await expect(controller.run(body)).rejects.toBeInstanceOf(BadRequestException);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('is a dry run unless dryRun is false', async () => {
    for (const body of [undefined, {}, { dryRun: true }]) await controller.run(body);
    await controller.run({ dryRun: false });
    expect(runner.run.mock.calls).toEqual(
      [true, true, true, false].map((dryRun) => [{ dryRun, memberUids: undefined }])
    );
  });

  it('takes up to 200 uids, trimmed', async () => {
    const memberUids = Array.from({ length: 200 }, (_, i) => `m-${i}`);
    await controller.run({ dryRun: false, memberUids: memberUids.map((uid) => ` ${uid} `) });
    expect(runner.run).toHaveBeenCalledWith({ dryRun: false, memberUids });
  });

  describe('over HTTP', () => {
    let app: INestApplication;
    const secret = process.env.INTERNAL_SERVICE_SECRET;
    const url = '/v1/service/candidates-launch-email/run';

    beforeAll(async () => {
      process.env.INTERNAL_SERVICE_SECRET = 'test-secret';
      @Module({
        controllers: [CandidatesLaunchEmailServiceController],
        providers: [{ provide: CandidatesLaunchEmailRunner, useValue: runner }],
      })
      class LaunchTestModule {}
      app = await NestFactory.create(LaunchTestModule, { logger: false });
      await app.init();
    });

    afterAll(async () => {
      await app?.close();
      if (secret === undefined) delete process.env.INTERNAL_SERVICE_SECRET;
      else process.env.INTERNAL_SERVICE_SECRET = secret;
    });

    it('refuses a request without the service secret, or with a wrong one', async () => {
      await request(app.getHttpServer()).post(url).send({}).expect(401);
      await request(app.getHttpServer()).post(url).set('Authorization', 'Basic wrong').send({}).expect(401);
      expect(runner.run).not.toHaveBeenCalled();
    });

    it('answers 400 with a text message for a bad body, 200 for a good one', async () => {
      const post = (body: Record<string, unknown>) =>
        request(app.getHttpServer()).post(url).set('Authorization', 'Basic test-secret').send(body);
      expect((await post({ memberUids: [] }).expect(400)).body.message).toContain('memberUids');
      expect(runner.run).not.toHaveBeenCalled();
      expect((await post({}).expect(200)).body).toEqual(RESPONSE);
      expect(runner.run).toHaveBeenCalledWith({ dryRun: true, memberUids: undefined });
    });
  });
});
