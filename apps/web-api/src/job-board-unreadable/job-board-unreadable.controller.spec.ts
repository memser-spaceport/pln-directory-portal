import { RequestMethod, UnprocessableEntityException } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ZodValidationPipe } from '@abitia/zod-dto';
import { AdminAuthGuard } from '../guards/admin-auth.guard';
import { JobBoardUnreadableController } from './job-board-unreadable.controller';
import { ListUnreadableBoardsQueryDto } from './dto/job-board-unreadable.dto';

describe('JobBoardUnreadableController', () => {
  it('is admin-only under v1/admin/job-boards/unreadable, outside v1/admin/teams', () => {
    const path = Reflect.getMetadata(PATH_METADATA, JobBoardUnreadableController);
    expect(path).toBe('v1/admin/job-boards/unreadable');
    expect(path.startsWith('v1/admin/teams/')).toBe(false);
    expect(Reflect.getMetadata(GUARDS_METADATA, JobBoardUnreadableController)).toEqual([AdminAuthGuard]);
    const list = JobBoardUnreadableController.prototype.list;
    expect(Reflect.getMetadata(PATH_METADATA, list)).toBe('/');
    expect(Reflect.getMetadata(METHOD_METADATA, list)).toBe(RequestMethod.GET);
  });

  describe('validation', () => {
    const pipe = new ZodValidationPipe();
    const query = (value: unknown) =>
      pipe.transform(value, { type: 'query', metatype: ListUnreadableBoardsQueryDto } as any);

    it('defaults to 28 days, page 1, 50 per page', () => {
      expect(query({})).toEqual({ days: 28, page: 1, pageSize: 50 });
      expect(query({ days: '14', page: '2', pageSize: '' })).toEqual({ days: 14, page: 2, pageSize: 50 });
    });

    it('rejects bad values with 422', () => {
      expect(() => query({ days: '0' })).toThrow(UnprocessableEntityException);
      expect(() => query({ days: 'abc' })).toThrow(UnprocessableEntityException);
      expect(() => query({ pageSize: '101' })).toThrow(UnprocessableEntityException);
    });
  });
});
