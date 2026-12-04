import { RequestMethod, UnprocessableEntityException } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ZodValidationPipe } from '@abitia/zod-dto';
import { AdminAuthGuard } from '../guards/admin-auth.guard';
import { TeamClosureReviewController } from './team-closure-review.controller';
import { DismissClosureCandidateBodyDto, ListClosureCandidatesQueryDto } from './dto/team-closure-review.dto';

describe('TeamClosureReviewController', () => {
  const proto = TeamClosureReviewController.prototype;

  it('is admin-only under v1/admin/team-closure-candidates', () => {
    expect(Reflect.getMetadata(PATH_METADATA, TeamClosureReviewController)).toBe('v1/admin/team-closure-candidates');
    expect(Reflect.getMetadata(GUARDS_METADATA, TeamClosureReviewController)).toEqual([AdminAuthGuard]);
  });

  it.each([
    ['list', '/', RequestMethod.GET],
    ['run', 'run', RequestMethod.POST],
    ['confirm', ':uid/confirm', RequestMethod.POST],
    ['dismiss', ':uid/dismiss', RequestMethod.POST],
  ])('routes %s', (handler, path, method) => {
    expect(Reflect.getMetadata(PATH_METADATA, (proto as any)[handler])).toBe(path);
    expect(Reflect.getMetadata(METHOD_METADATA, (proto as any)[handler])).toBe(method);
  });

  it('sits outside v1/admin/teams, where GET :uid would capture a static segment', () => {
    expect(Reflect.getMetadata(PATH_METADATA, TeamClosureReviewController).startsWith('v1/admin/teams/')).toBe(false);
  });

  it('passes the admin memberUid and note to the service', async () => {
    const review = { confirm: jest.fn(), dismiss: jest.fn() };
    const controller = new TeamClosureReviewController(review as any);
    await controller.confirm('cand-1', { user: { memberUid: 'm-1' } });
    await controller.dismiss('cand-1', { note: 'still alive' }, { user: { memberUid: 'm-1' } });
    expect(review.confirm).toHaveBeenCalledWith('cand-1', 'm-1');
    expect(review.dismiss).toHaveBeenCalledWith('cand-1', 'm-1', 'still alive');
  });

  describe('validation', () => {
    const pipe = new ZodValidationPipe();
    const query = (value: unknown) =>
      pipe.transform(value, { type: 'query', metatype: ListClosureCandidatesQueryDto } as any);
    const body = (value: unknown) =>
      pipe.transform(value, { type: 'body', metatype: DismissClosureCandidateBodyDto } as any);

    it('defaults the list to open candidates, page 1, 20 per page', () => {
      expect(query({})).toEqual({ state: 'OPEN', page: 1, pageSize: 20 });
      expect(query({ state: 'DISMISSED', page: '2', pageSize: '50' })).toEqual({
        state: 'DISMISSED',
        page: 2,
        pageSize: 50,
      });
    });

    it('rejects a bad state or page size with 422', () => {
      expect(() => query({ state: 'NOPE' })).toThrow(UnprocessableEntityException);
      expect(() => query({ pageSize: '101' })).toThrow(UnprocessableEntityException);
    });

    it('rejects a note over 500 characters with 422', () => {
      expect(body({ note: 'ok' })).toEqual({ note: 'ok' });
      expect(() => body({ note: 'x'.repeat(501) })).toThrow(UnprocessableEntityException);
    });
  });
});
