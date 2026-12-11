jest.mock('./team-activity-scorecard.service', () => ({ TeamActivityScorecardService: class {} }));

import { RequestMethod, UnprocessableEntityException } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ZodValidationPipe } from '@abitia/zod-dto';
import { AdminAuthGuard } from '../guards/admin-auth.guard';
import { TeamActivityScorecardController } from './team-activity-scorecard.controller';
import { ListScorecardsQueryDto, RunScorecardBodyDto } from './dto/team-activity-scorecard.dto';

describe('TeamActivityScorecardController', () => {
  const proto = TeamActivityScorecardController.prototype;

  it('is admin-only under its own prefix, outside v1/admin/teams', () => {
    const prefix = Reflect.getMetadata(PATH_METADATA, TeamActivityScorecardController);
    expect(prefix).toBe('v1/admin/team-activity-scorecards');
    expect(prefix.startsWith('v1/admin/teams/')).toBe(false);
    expect(Reflect.getMetadata(GUARDS_METADATA, TeamActivityScorecardController)).toEqual([AdminAuthGuard]);
  });

  it.each([
    ['list', '/', RequestMethod.GET],
    ['run', 'run', RequestMethod.POST],
  ])('routes %s', (handler, path, method) => {
    expect(Reflect.getMetadata(PATH_METADATA, (proto as any)[handler])).toBe(path);
    expect(Reflect.getMetadata(METHOD_METADATA, (proto as any)[handler])).toBe(method);
  });

  it('runs one team and returns its result with 200', async () => {
    const scorecard = { run: jest.fn().mockResolvedValue({ claimed: 1 }), startFullRun: jest.fn() };
    const res = { status: jest.fn() };
    const result = await new TeamActivityScorecardController(scorecard as any).run({ teamUid: 't1' }, res as any);
    expect(scorecard.run).toHaveBeenCalledWith({ teamUid: 't1' });
    expect(scorecard.startFullRun).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(result).toEqual({ claimed: 1 });
  });

  it('starts a full run in the background with 202', async () => {
    const scorecard = { run: jest.fn(), startFullRun: jest.fn().mockReturnValue({ started: true }) };
    const res = { status: jest.fn() };
    const result = await new TeamActivityScorecardController(scorecard as any).run({}, res as any);
    expect(scorecard.run).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(202);
    expect(result).toEqual({ started: true });
  });

  describe('validation', () => {
    const pipe = new ZodValidationPipe();
    const query = (value: unknown) => pipe.transform(value, { type: 'query', metatype: ListScorecardsQueryDto } as any);
    const body = (value: unknown) => pipe.transform(value, { type: 'body', metatype: RunScorecardBodyDto } as any);

    it('defaults to score order, page 1, 20 per page', () => {
      expect(query({})).toEqual({ sort: 'score', page: 1, pageSize: 20 });
      expect(query({ q: ' acme ', minScore: '50', sort: 'checkedAt', page: '2', pageSize: '100' })).toEqual({
        q: 'acme',
        minScore: 50,
        sort: 'checkedAt',
        page: 2,
        pageSize: 100,
      });
    });

    it('rejects bad input with 422', () => {
      expect(() => query({ sort: 'name' })).toThrow(UnprocessableEntityException);
      expect(() => query({ minScore: '101' })).toThrow(UnprocessableEntityException);
      expect(() => query({ pageSize: '101' })).toThrow(UnprocessableEntityException);
      expect(() => body({ teamUid: '' })).toThrow(UnprocessableEntityException);
    });

    it('accepts an empty run body', () => {
      expect(body({})).toEqual({});
    });
  });
});
