jest.mock('./project-activity.service', () => ({ ProjectActivityService: class {} }));

import { RequestMethod, UnprocessableEntityException } from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { ZodValidationPipe } from '@abitia/zod-dto';
import { AdminAuthGuard } from '../guards/admin-auth.guard';
import { ListProjectActivityQueryDto, ProjectActivityDecisionBodyDto } from './dto/project-activity.dto';
import { ProjectActivityController } from './project-activity.controller';
import { PROJECT_ACTIVITY_DEFAULT_CRON, ProjectActivityJob } from './project-activity.job';

describe('ProjectActivityController', () => {
  const proto = ProjectActivityController.prototype as any;

  it('is for directory admins only, under its own prefix', () => {
    expect(Reflect.getMetadata(PATH_METADATA, ProjectActivityController)).toBe('v1/admin/project-activity');
    expect(Reflect.getMetadata(GUARDS_METADATA, ProjectActivityController)).toEqual([AdminAuthGuard]);
  });

  it.each([
    ['list', '/', RequestMethod.GET, undefined],
    ['run', 'run', RequestMethod.POST, 202],
    ['decide', ':projectUid/decision', RequestMethod.POST, 200],
  ])('routes %s', (handler, path, method, code) => {
    expect(Reflect.getMetadata(PATH_METADATA, proto[handler])).toBe(path);
    expect(Reflect.getMetadata(METHOD_METADATA, proto[handler])).toBe(method);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto[handler])).toBe(code);
  });

  it('passes the signed-in admin to a decision', async () => {
    const activity = { decide: jest.fn() };
    const body = { status: 'INACTIVE', note: 'x' } as any;
    await new ProjectActivityController(activity as any).decide('a', body, { user: { memberUid: 'm1' } });
    expect(activity.decide).toHaveBeenCalledWith('a', body, 'm1');
  });

  describe('validation', () => {
    const pipe = new ZodValidationPipe();
    const query = (value: unknown) =>
      pipe.transform(value, { type: 'query', metatype: ListProjectActivityQueryDto } as any);
    const body = (value: unknown) =>
      pipe.transform(value, { type: 'body', metatype: ProjectActivityDecisionBodyDto } as any);

    it('defaults to the projects that need review', () => {
      expect(query({})).toEqual({ view: 'needs_review', page: 1, pageSize: 20 });
    });

    it.each([{ view: 'open' }, { page: '0' }, { pageSize: '101' }])('refuses %p', (value) => {
      expect(() => query(value)).toThrow(UnprocessableEntityException);
    });

    it('takes a status and a note of up to 500 characters', () => {
      expect(body({ status: 'INACTIVE', note: 'a'.repeat(500) })).toMatchObject({ status: 'INACTIVE' });
      expect(() => body({ status: 'INACTIVE', note: 'a'.repeat(501) })).toThrow(UnprocessableEntityException);
      expect(() => body({ status: 'UNCLASSIFIED' })).toThrow(UnprocessableEntityException);
      expect(() => body({})).toThrow(UnprocessableEntityException);
    });
  });
});

describe('ProjectActivityJob', () => {
  const env = process.env;
  afterEach(() => {
    process.env = env;
  });

  it.each([undefined, '', 'false', 'False', '1'])('does nothing when the flag is %p', async (flag) => {
    process.env = { ...env, PROJECT_ACTIVITY_JOB_ENABLED: flag };
    const activity = { run: jest.fn() };
    await new ProjectActivityJob(activity as any).run();
    expect(activity.run).not.toHaveBeenCalled();
  });

  // The prod deploy passes the value as "True".
  it.each(['true', 'True', ' TRUE '])('runs when the flag is %p and swallows errors', async (flag) => {
    process.env = { ...env, PROJECT_ACTIVITY_JOB_ENABLED: flag };
    const activity = { run: jest.fn().mockRejectedValue(new Error('db down')) };
    await expect(new ProjectActivityJob(activity as any).run()).resolves.toBeUndefined();
    expect(activity.run).toHaveBeenCalledTimes(1);
  });

  it('is weekly by default', () => {
    expect(PROJECT_ACTIVITY_DEFAULT_CRON).toBe('0 7 * * 1');
    expect(Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, ProjectActivityJob.prototype.run)).toMatchObject({
      timeZone: 'UTC',
    });
  });
});
