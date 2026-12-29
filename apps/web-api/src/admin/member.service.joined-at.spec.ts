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
  it('keeps the date on a team that stays, unknown included; a new team gets the default', async () => {
    const joinedAt = new Date('2026-01-02T00:00:00Z');
    const roles = [
      { teamUid: 'known', joinedAt },
      { teamUid: 'unknown', joinedAt: null },
      { teamUid: 'left', joinedAt },
    ];
    const stop = new Error('stop after the write');
    const tx = {
      member: { findUniqueOrThrow: jest.fn(async () => ({ uid: 'm1' })), update: jest.fn().mockRejectedValue(stop) },
      teamMemberRole: {
        findMany: jest.fn(async () => (tx.teamMemberRole.deleteMany.mock.calls.length ? [] : roles)),
        deleteMany: jest.fn(),
      },
    };
    const service: any = Object.create(MemberService.prototype);
    Object.assign(service, {
      prisma: { $transaction: (run: (db: unknown) => unknown) => run(tx) },
      logger: { info: jest.fn(), error: jest.fn() },
      syncMemberApprovalFromPayload: jest.fn(),
    });

    const teamMemberRoles = ['known', 'unknown', 'new'].map((teamUid) => ({ teamUid, role: 'Dev' }));
    await expect(service.updateMemberByAdmin('m1', { teamMemberRoles } as any)).rejects.toBe(stop);

    const created = tx.member.update.mock.calls[0][0].data.teamMemberRoles.create;
    expect(created.map((row) => [row.team.connect.uid, row.joinedAt])).toEqual([
      ['known', joinedAt],
      ['unknown', null],
      ['new', undefined],
    ]);
  });
});
