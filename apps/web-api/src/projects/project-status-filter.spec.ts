import { BadRequestException } from '@nestjs/common';
import { lenientProjectStatusFilter, parseProjectStatusFilter } from './project-status-filter';

describe('parseProjectStatusFilter', () => {
  it.each([
    ['ACTIVE', { status: 'ACTIVE' }],
    ['inactive', { status: 'INACTIVE' }],
    ['ALL', {}],
    ['', {}],
    [undefined, {}],
  ])('reads %p', (value, where) => expect(parseProjectStatusFilter(value)).toEqual(where));

  it.each(['archived', 'toString', ['ACTIVE', 'INACTIVE'], { not: 'ACTIVE' }])('answers 400 for %p', (value) =>
    expect(() => parseProjectStatusFilter(value)).toThrow(BadRequestException)
  );
});

describe('lenientProjectStatusFilter', () => {
  it('filters by a known status and ignores anything else', () => {
    expect(lenientProjectStatusFilter('inactive')).toEqual({ status: 'INACTIVE' });
    for (const value of ['ALL', 'archived', undefined, ['ACTIVE']])
      expect(lenientProjectStatusFilter(value)).toEqual({});
  });
});
