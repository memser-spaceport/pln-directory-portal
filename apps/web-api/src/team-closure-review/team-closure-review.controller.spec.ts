import { RequestMethod, UnprocessableEntityException } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ZodValidationPipe } from '@abitia/zod-dto';
import { AdminAuthGuard } from '../guards/admin-auth.guard';
import { TeamClosureReviewController } from './team-closure-review.controller';
import {
  DismissClosureCandidateBodyDto,
  ListClosureCandidatesQueryDto,
  ReactivateClosureCandidateBodyDto,
} from './dto/team-closure-review.dto';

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
    ['stats', 'stats', RequestMethod.GET],
    ['reactivate', ':uid/reactivate', RequestMethod.POST],
  ])('routes %s', (handler, path, method) => {
    expect(Reflect.getMetadata(PATH_METADATA, (proto as any)[handler])).toBe(path);
    expect(Reflect.getMetadata(METHOD_METADATA, (proto as any)[handler])).toBe(method);
  });

  it('sits outside v1/admin/teams, where GET :uid would capture a static segment', () => {
    expect(Reflect.getMetadata(PATH_METADATA, TeamClosureReviewController).startsWith('v1/admin/teams/')).toBe(false);
  });

  it('declares static routes before :uid routes', () => {
    const names = Object.getOwnPropertyNames(proto);
    const lastStatic = Math.max(names.indexOf('stats'), names.indexOf('run'));
    const firstParam = Math.min(...['confirm', 'dismiss', 'reactivate'].map((name) => names.indexOf(name)));
    expect(lastStatic).toBeLessThan(firstParam);
  });

  it('passes the admin memberUid and note to the service', async () => {
    const review = { confirm: jest.fn(), dismiss: jest.fn(), reactivate: jest.fn() };
    const controller = new TeamClosureReviewController(review as any);
    await controller.confirm('cand-1', { user: { memberUid: 'm-1' } });
    await controller.dismiss('cand-1', { note: 'still alive' }, { user: { memberUid: 'm-1' } });
    await controller.reactivate('cand-1', { note: 'relaunched' }, { user: { memberUid: 'm-1' } });
    expect(review.confirm).toHaveBeenCalledWith('cand-1', 'm-1');
    expect(review.dismiss).toHaveBeenCalledWith('cand-1', 'm-1', 'still alive');
    expect(review.reactivate).toHaveBeenCalledWith('cand-1', 'm-1', 'relaunched');
  });

  describe('validation', () => {
    const pipe = new ZodValidationPipe();
    const query = (value: unknown) =>
      pipe.transform(value, { type: 'query', metatype: ListClosureCandidatesQueryDto } as any);
    const body = (value: unknown) =>
      pipe.transform(value, { type: 'body', metatype: DismissClosureCandidateBodyDto } as any);

    it('defaults the list to open candidates, page 1, 20 per page', () => {
      expect(query({})).toEqual({ state: 'OPEN', sort: 'detectedAt', page: 1, pageSize: 20 });
      expect(query({ state: 'DISMISSED', page: '2', pageSize: '50' })).toEqual({
        state: 'DISMISSED',
        sort: 'detectedAt',
        page: 2,
        pageSize: 50,
      });
    });

    it('accepts a source filter and the REACTIVATED state', () => {
      expect(query({ state: 'REACTIVATED', source: 'ACTIVITY_SCORECARD' })).toEqual({
        state: 'REACTIVATED',
        source: 'ACTIVITY_SCORECARD',
        sort: 'detectedAt',
        page: 1,
        pageSize: 20,
      });
    });

    it('accepts a team name search and a sort, and rejects an unknown sort with 422', () => {
      expect(query({ q: ' mosaia ', sort: 'score' })).toMatchObject({ q: 'mosaia', sort: 'score' });
      expect(() => query({ sort: 'name' })).toThrow(UnprocessableEntityException);
    });

    it('accepts the priority sort and a priority filter, and rejects a bad priority with 422', () => {
      expect(query({ sort: 'priority', priority: '3' })).toMatchObject({ sort: 'priority', priority: 3 });
      expect(query({ priority: '' })).not.toHaveProperty('priority', expect.anything());
      expect(query({ priority: '99' })).toMatchObject({ priority: 99 });
      expect(() => query({ priority: '0' })).toThrow(UnprocessableEntityException);
      expect(() => query({ priority: '100' })).toThrow(UnprocessableEntityException);
      expect(() => query({ priority: 'high' })).toThrow(UnprocessableEntityException);
      expect(() => query({ priority: '2.5' })).toThrow(UnprocessableEntityException);
    });

    it('rejects a bad source with 422', () => {
      expect(() => query({ source: 'LINKEDIN' })).toThrow(UnprocessableEntityException);
    });

    it('rejects a reactivate note over 500 characters with 422', () => {
      const reactivate = (value: unknown) =>
        pipe.transform(value, { type: 'body', metatype: ReactivateClosureCandidateBodyDto } as any);
      expect(reactivate({})).toEqual({});
      expect(() => reactivate({ note: 'x'.repeat(501) })).toThrow(UnprocessableEntityException);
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
