import { ViewedMemberEmailService, t2ViewDays } from './viewed-member-email.service';

describe('ViewedMemberEmailService (LAB-3600)', () => {
  it('reads views from 30 to 36 UTC dates ago', () => {
    expect(t2ViewDays(new Date('2026-12-12T09:00:00Z'))).toEqual({ from: '2026-11-06', to: '2026-11-12' });
    expect(t2ViewDays(new Date('2026-12-12T23:59:59Z'))).toEqual({ from: '2026-11-06', to: '2026-11-12' });
  });

  it('puts every view date into exactly one weekly run', () => {
    const first = t2ViewDays(new Date('2026-12-12T09:00:00Z'));
    const second = t2ViewDays(new Date('2026-12-19T09:00:00Z'));
    expect(second.from).toBe('2026-11-13');
    expect(new Date(second.from).getTime() - new Date(first.to).getTime()).toBe(24 * 60 * 60 * 1000);
  });

  it('queries the window, for the given viewers only, and nothing for an empty list', async () => {
    const rows = [{ memberUid: 'alex' }];
    const $queryRaw = jest.fn(async (..._args: unknown[]) => rows);
    const service = new ViewedMemberEmailService({ $queryRaw } as never);
    const now = new Date('2026-12-12T09:00:00Z');

    await expect(service.viewRows([], now)).resolves.toEqual([]);
    expect($queryRaw).not.toHaveBeenCalled();

    await expect(service.viewRows(['alex'], now)).resolves.toBe(rows);
    const [strings, ...values] = $queryRaw.mock.calls[0] as [string[], ...unknown[]];
    const at = (column: string) => strings.findIndex((part) => part.endsWith(column));
    expect(values[at('WHERE v."day" BETWEEN ')]).toBe('2026-11-06');
    expect(values[at('::date AND ')]).toBe('2026-11-12');
    expect(values).toContainEqual(expect.objectContaining({ values: ['alex'] }));
  });

  /** The semantics were checked on a real Postgres engine; Jest has none, so this pins the conditions by text. */
  it.each([
    ['one row per viewer and viewed member', 'SELECT DISTINCT ON (v."viewerUid", v."profileUid") v."viewerUid"'],
    ['the team page on the same UTC day', 'p."memberUid" = v."viewerUid" AND p."day" = v."day"'],
    [
      'a current member of that team',
      'r."teamUid" = p."teamUid" AND r."memberUid" = v."profileUid" AND (r."endDate" IS NULL OR r."endDate" > ?::timestamp)',
    ],
    ['a live team', `t."status" <> 'INACTIVE'`],
    [
      'a team that is not L0, null included',
      `JOIN "Team" t ON t."uid" = p."teamUid" AND t."status" <> 'INACTIVE' AND t."accessLevel" IS DISTINCT FROM ?`,
    ],
    ['not the own profile', 'v."viewerUid" <> v."profileUid"'],
    [
      'a later view of the same member',
      'later."profileUid" = v."profileUid" AND later."viewerUid" = v."viewerUid" AND later."day" > v."day" ) AS "viewedAgain"',
    ],
    [
      'a time request since the view',
      'q."requesterUid" = v."viewerUid" AND q."targetMemberUid" = v."profileUid" AND q."createdAt" >= v."day"',
    ],
    [
      'a booking since the view',
      'i."targetMemberUid" = v."profileUid" AND i."type" IN (?) AND i."createdAt" >= v."day"',
    ],
    [
      'either kind of Office Hours request',
      'q."createdAt" >= v."day" ) OR EXISTS ( SELECT 1 FROM "MemberInteraction" i',
    ],
    [
      'an intro request since the view',
      `EXISTS ( SELECT 1 FROM "IntroRequest" n WHERE n."requesterUid" = v."viewerUid" AND n."type" = 'MEMBER' AND n."targetUid" = v."profileUid" AND n."createdAt" >= v."day" ) AS "requestedIntro"`,
    ],
    [
      'a shared current team',
      'theirs."teamUid" = own."teamUid" AND theirs."memberUid" = v."profileUid" WHERE own."memberUid" = v."viewerUid" AND (own."endDate" IS NULL OR own."endDate" > ?::timestamp) AND (theirs."endDate" IS NULL OR theirs."endDate" > ?::timestamp)',
    ],
    [
      'T2 about this member before',
      `s."memberUid" = v."viewerUid" AND s."kind" = 'viewed-member' AND s."aboutMemberUid" = v."profileUid"`,
    ],
    [
      'the last view day, then the main team',
      'ORDER BY v."viewerUid", v."profileUid", v."day" DESC, r."mainTeam" DESC, p."lastViewedAt" DESC',
    ],
  ])('asks for %s', async (_label, condition) => {
    const $queryRaw = jest.fn(async (..._args: unknown[]) => []);
    await new ViewedMemberEmailService({ $queryRaw } as never).viewRows(null);
    const sql = ($queryRaw.mock.calls[0][0] as string[]).join('?').replace(/\s+/g, ' ');
    expect(sql).toContain(condition);
  });

  it('reads current roles at the time of the run, and hides L0 teams', async () => {
    const $queryRaw = jest.fn(async (..._args: unknown[]) => []);
    await new ViewedMemberEmailService({ $queryRaw } as never).viewRows(null, new Date('2026-12-12T09:00:00Z'));
    const [strings, ...values] = $queryRaw.mock.calls[0] as [string[], ...unknown[]];
    const after = (text: string) => values.filter((_value, index) => strings[index].endsWith(text));
    for (const role of ['own', 'theirs', 'r']) {
      expect(after(`${role}."endDate" > `)).toEqual(['2026-12-12T09:00:00.000Z']);
    }
    expect(after('t."accessLevel" IS DISTINCT FROM ')).toEqual(['L0']);
  });

  it('counts a booking and a booking on a broken link as Office Hours requests', async () => {
    const $queryRaw = jest.fn(async (..._args: unknown[]) => []);
    await new ViewedMemberEmailService({ $queryRaw } as never).viewRows(null);
    expect($queryRaw.mock.calls[0]).toContainEqual(
      expect.objectContaining({ values: ['SCHEDULE_MEETING', 'BROKEN_OH_BOOKING_ATTEMPT'] })
    );
  });
});
