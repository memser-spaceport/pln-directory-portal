jest.mock('../../shared/prisma.service', () => ({ PrismaService: jest.fn() }));
jest.mock('../../member-approvals/member-approvals.service', () => ({ MemberApprovalsService: jest.fn() }));

import { Logger } from '@nestjs/common';
import { AccessControlV2Service } from './access-control-v2.service';

// LAB-3803: the cached access check reads the database when the cache fails.
describe('AccessControlV2Service.getCachedMemberAccess while the cache is away', () => {
  const down = () =>
    Promise.reject(Object.assign(new Error("GET can't be processed. Stream not writeable."), { code: 'NR_CLOSED' }));
  const access = { memberUid: 'm1', policies: [], permissions: ['mcp.connect'] };
  let warn: jest.SpyInstance;
  let info: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    info = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    warn.mockRestore();
    info.mockRestore();
  });

  function build(cache: { get: jest.Mock; set: jest.Mock }) {
    const service = new AccessControlV2Service({} as never, {} as never, cache as never);
    const fromDatabase = jest.spyOn(service, 'getMemberAccessByEmail').mockResolvedValue(access as never);
    return { service, fromDatabase };
  }

  it('answers from the database when the cache cannot be read or written, with one line per outage', async () => {
    const cache = { get: jest.fn<Promise<unknown>, []>(down), set: jest.fn(down) };
    const { service, fromDatabase } = build(cache);

    await expect(service.getCachedMemberAccess('token-1', 'jane@example.com')).resolves.toEqual(access);
    await expect(service.getCachedMemberAccess('token-1', 'jane@example.com')).resolves.toEqual(access);

    expect(fromDatabase).toHaveBeenCalledTimes(2);
    expect(fromDatabase).toHaveBeenCalledWith('jane@example.com');
    expect(cache.set).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/^Cache calls of "member access" fail/);

    cache.get.mockResolvedValue(access);
    await expect(service.getCachedMemberAccess('token-1', 'jane@example.com')).resolves.toEqual(access);
    expect(fromDatabase).toHaveBeenCalledTimes(2);
    expect(info.mock.calls.map(([, line]) => line)).toEqual([
      'Cache calls of "member access" work again after 4 failed calls',
    ]);
  });

  it('a cached access still comes from the cache', async () => {
    const cache = { get: jest.fn().mockResolvedValue(access), set: jest.fn() };
    const { service, fromDatabase } = build(cache);
    await expect(service.getCachedMemberAccess('token-1', 'jane@example.com')).resolves.toEqual(access);
    expect(fromDatabase).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});
