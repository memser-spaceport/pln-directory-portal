// The `ai` / `@ai-sdk/*` packages ship untranspiled ESM that this jest config can't parse.
jest.mock('ai', () => ({ generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  openai: Object.assign(jest.fn(), { responses: jest.fn(), tools: { webSearchPreview: jest.fn() } }),
}));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
// cheerio and open-graph-scraper load undici, which needs web globals the jest node environment lacks.
jest.mock('cheerio', () => ({}));
jest.mock('open-graph-scraper', () => jest.fn());
jest.mock('p-limit', () => ({ __esModule: true, default: () => (fn: () => unknown) => fn() }));

// Members first: the contract schemas import each other in a cycle.
import '../members/members.service';
import { MemberService } from './member.service';

/** LAB-3815: this edit writes the member's team rows again. */
describe('MemberService.updateMemberByAdmin, joinedAt', () => {
  it('reads the dates before the delete and puts them back after the write', async () => {
    const steps: string[] = [];
    const before = [
      { teamUid: 'known', joinedAt: new Date('2026-01-02T00:00:00Z') },
      { teamUid: 'unknown', joinedAt: null },
    ];
    const stop = new Error('stop after the write');
    const restored: unknown[][] = [];
    const tx = {
      member: {
        findUniqueOrThrow: jest.fn(async () => ({ uid: 'm1' })),
        update: jest.fn(async () => steps.push('write')),
      },
      teamMemberRole: { deleteMany: jest.fn(async () => steps.push('delete')) },
      $queryRaw: jest.fn(async () => {
        steps.push('read');
        return before;
      }),
      $executeRaw: jest.fn(async (_: unknown, ...values: unknown[]) => {
        steps.push('restore');
        restored.push(values);
        if (restored.length === before.length) throw stop;
      }),
    };
    const service: any = Object.create(MemberService.prototype);
    Object.assign(service, {
      prisma: { $transaction: (run: (db: unknown) => unknown) => run(tx) },
      logger: { info: jest.fn(), error: jest.fn() },
      syncMemberApprovalFromPayload: jest.fn(),
    });

    const teamMemberRoles = [{ teamUid: 'known', role: 'Dev' }];
    await expect(service.updateMemberByAdmin('m1', { teamMemberRoles } as any)).rejects.toBe(stop);
    expect(steps).toEqual(['read', 'delete', 'write', 'restore', 'restore']);
    expect(restored).toEqual(before.map(({ teamUid, joinedAt }) => [joinedAt, 'm1', teamUid]));
  });
});
