import { ANON_VIEW_RETENTION_DAYS, hashVisitorId, isBotUserAgent, isValidVisitorId } from './anon-views.util';
import { AnonViewsCleanupService } from './anon-views-cleanup.service';

// LAB-3554: anonymous view rows use a hashed visitor id, skip bots and are deleted after 60 days.

describe('anon views helpers', () => {
  it('accepts a uuid and rejects anything else as a visitor id', () => {
    expect(isValidVisitorId('3f2b8c1e-5d4a-4b7e-9a10-2c6d8e0f1a23')).toBe(true);
    for (const bad of [undefined, '', 'abc', '3f2b8c1e5d4a4b7e9a102c6d8e0f1a23', "1' OR '1'='1", 42]) {
      expect(isValidVisitorId(bad)).toBe(false);
    }
  });

  it('hashes the id: stable, case-insensitive, not the raw id, and a different id gives a different hash', () => {
    const id = '3f2b8c1e-5d4a-4b7e-9a10-2c6d8e0f1a23';
    expect(hashVisitorId(id)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashVisitorId(id)).toBe(hashVisitorId(id.toUpperCase()));
    expect(hashVisitorId(id)).not.toContain(id);
    expect(hashVisitorId(id)).not.toBe(hashVisitorId('3f2b8c1e-5d4a-4b7e-9a10-2c6d8e0f1a24'));
  });

  it('treats a missing User-Agent and known crawlers and tools as bots, and a browser as a person', () => {
    for (const bot of [
      undefined,
      '',
      'Googlebot/2.1',
      'bingbot/2.0',
      'Slackbot-LinkExpanding 1.0',
      'curl/8.4.0',
      'HeadlessChrome/120',
    ]) {
      expect(isBotUserAgent(bot)).toBe(true);
    }
    expect(
      isBotUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
      )
    ).toBe(false);
  });
});

describe('AnonViewsCleanupService', () => {
  it('deletes member and team rows older than the retention days and reports the counts', async () => {
    const executeRaw = jest.fn().mockResolvedValueOnce(5).mockResolvedValueOnce(2);
    const service = new AnonViewsCleanupService({ $executeRaw: executeRaw } as never);

    await expect(service.deleteExpired()).resolves.toEqual({ members: 5, teams: 2 });

    expect(ANON_VIEW_RETENTION_DAYS).toBe(60);
    const [memberSql, ...memberValues] = executeRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const [teamSql, ...teamValues] = executeRaw.mock.calls[1] as [TemplateStringsArray, ...unknown[]];
    expect(memberSql.join('?')).toContain('DELETE FROM "MemberProfileAnonViewDay"');
    expect(teamSql.join('?')).toContain('DELETE FROM "TeamPageAnonViewDay"');
    expect(memberValues).toEqual([60]);
    expect(teamValues).toEqual([60]);
  });

  it('does not throw when the delete fails', async () => {
    const service = new AnonViewsCleanupService({ $executeRaw: jest.fn().mockRejectedValue(new Error('db')) } as never);
    await expect(service.scheduled()).resolves.toBeUndefined();
  });
});
