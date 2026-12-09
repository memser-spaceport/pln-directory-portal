jest.mock('axios', () => ({ post: jest.fn() }));

import { INestApplication, MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import axios from 'axios';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { ANON_NEW_VISITORS_PER_PROFILE_PER_DAY, hashVisitorId } from '../anon-views/anon-views.util';
import { OptionalUserTokenCheckGuard } from '../guards/user-token-check.guard';
import { ContentTypeMiddleware } from '../middlewares/content-type.middleware';
import { DUPLICATE_WINDOW_SECONDS } from '../scripts/backfill-member-profile-views.util';
import { MemberProfileViewsController } from './member-profile-views.controller';
import { MemberProfileViewsService } from './member-profile-views.service';

// LAB-3546: POST /v1/members/:uid/views records one view per call in MemberProfileViewDay (profile, viewer, UTC day).

const MEMBERS: Record<string, { uid: string; deletedAt: Date | null; accessLevel: string | null }> = {
  'ada@example.com': { uid: 'ada', deletedAt: null, accessLevel: 'L4' },
  'gone@example.com': { uid: 'gone', deletedAt: new Date('2026-01-01'), accessLevel: 'L4' },
  'rejected@example.com': { uid: 'rejected', deletedAt: null, accessLevel: 'Rejected' },
};

const prisma = {
  member: {
    findUnique: jest.fn(async ({ where }: { where: { email: string } }) => MEMBERS[where.email] ?? null),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
  $executeRaw: jest.fn<Promise<number>, unknown[]>(async () => 1),
};
(prisma.member as Record<string, unknown>).count = jest.fn(async () => 1);

/** The SQL text of the last `$executeRaw` call, with its values in order. */
const lastRaw = () => {
  const [strings, ...values] = prisma.$executeRaw.mock.calls[prisma.$executeRaw.mock.calls.length - 1] as [
    TemplateStringsArray,
    ...unknown[]
  ];
  return { sql: strings.join('?').replace(/\s+/g, ' ').trim(), values };
};

const signIn = (email: string) => (axios.post as jest.Mock).mockResolvedValue({ data: { active: true, email } });

describe('POST /v1/members/:uid/views (LAB-3546)', () => {
  let app: INestApplication;
  const post = (uid = 'member-1') => request(app.getHttpServer()).post(`/v1/members/${uid}/views`);

  beforeAll(async () => {
    @Module({
      controllers: [MemberProfileViewsController],
      providers: [{ provide: MemberProfileViewsService, useValue: new MemberProfileViewsService(prisma as never) }],
    })
    class MemberProfileViewsTestModule {}

    app = await NestFactory.create(MemberProfileViewsTestModule, { logger: false });
    app.use(cookieParser());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$executeRaw.mockResolvedValue(1);
  });

  it('is a POST behind the optional session guard that answers 204 and is never cached', () => {
    const handler = MemberProfileViewsController.prototype.recordView;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('v1/members/:uid/views');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(204);
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([OptionalUserTokenCheckGuard]);
    expect(Reflect.getMetadata('ignoreCaching', handler)).toBe(true);
  });

  it('answers 401 without a session or a visitor id and stores nothing', async () => {
    await post().expect(401);
    expect(axios.post).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('records the view of the session member with one upsert and answers 204 with no body', async () => {
    signIn('Ada@Example.com ');
    const response = await post('member-1').set('Authorization', 'Bearer t').expect(204);

    expect(response.text).toBe('');
    expect(prisma.member.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: 'ada@example.com' } })
    );
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const { sql, values } = lastRaw();
    expect(values).toEqual(['ada', 'member-1']);
    expect(sql).toContain(
      'INSERT INTO "MemberProfileViewDay" ("profileUid", "viewerUid", "day", "views", "lastViewedAt")'
    );
    expect(sql).toContain(`(now() AT TIME ZONE 'UTC')::date, 1, now() AT TIME ZONE 'UTC'`);
    expect(sql).toContain(`FROM "Member" m WHERE m.uid = ? AND m."deletedAt" IS NULL`);
    expect(sql).toContain('ON CONFLICT ("profileUid", "viewerUid", "day")');
    expect(sql).toContain('"lastViewedAt" = EXCLUDED."lastViewedAt"');
  });

  it('adds a view only when the row was last viewed at least 10 seconds ago, so a loop cannot inflate it', async () => {
    signIn('ada@example.com');
    await post().set('Authorization', 'Bearer t').expect(204);

    const { sql } = lastRaw();
    expect(sql).toContain(
      `DO UPDATE SET "views" = CASE WHEN "MemberProfileViewDay"."lastViewedAt" <= EXCLUDED."lastViewedAt" - interval '${DUPLICATE_WINDOW_SECONDS} seconds' THEN "MemberProfileViewDay"."views" + 1 ELSE "MemberProfileViewDay"."views" END, "lastViewedAt" = EXCLUDED."lastViewedAt"`
    );
    // The same window as the PostHog backfill.
    expect(DUPLICATE_WINDOW_SECONDS).toBe(10);
  });

  it('never touches the member row', async () => {
    signIn('ada@example.com');
    await post().set('Authorization', 'Bearer t').expect(204);
    expect(prisma.member.update).not.toHaveBeenCalled();
    expect(prisma.member.updateMany).not.toHaveBeenCalled();
    expect(lastRaw().sql).not.toMatch(/UPDATE "Member"/);
  });

  it('answers 404 when no row was written: the profile is unknown or deleted', async () => {
    signIn('ada@example.com');
    prisma.$executeRaw.mockResolvedValue(0);
    await post('missing').set('Authorization', 'Bearer t').expect(404);
  });

  it("answers 204 and stores nothing for the viewer's own profile", async () => {
    signIn('ada@example.com');
    await post('ada').set('Authorization', 'Bearer t').expect(204);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it.each(['nobody@example.com', 'gone@example.com', 'rejected@example.com'])(
    'answers 403 and stores nothing for %s (no member, deleted or Rejected)',
    async (email) => {
      signIn(email);
      await post().set('Authorization', 'Bearer t').expect(403);
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
    }
  );

  it('sends each call to the upsert, which applies the 10-second rule', async () => {
    signIn('ada@example.com');
    await post().set('Authorization', 'Bearer t').expect(204);
    await post().set('Authorization', 'Bearer t').expect(204);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
  });
});

describe('POST /v1/members/:uid/views behind the JSON-only middleware (LAB-3546)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    // The same middleware app.module.ts applies to every route this one is not excluded from.
    @Module({
      controllers: [MemberProfileViewsController],
      providers: [{ provide: MemberProfileViewsService, useValue: new MemberProfileViewsService(prisma as never) }],
    })
    class JsonOnlyTestModule implements NestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(ContentTypeMiddleware).forRoutes('*');
      }
    }

    app = await NestFactory.create(JsonOnlyTestModule, { logger: false });
    app.use(cookieParser());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$executeRaw.mockResolvedValue(1);
    signIn('ada@example.com');
  });

  it('accepts the frontend call: Content-Type application/json with no body (Content-Length 0)', async () => {
    await request(app.getHttpServer())
      .post('/v1/members/member-1/views')
      .set('Authorization', 'Bearer t')
      .set('Content-Type', 'application/json')
      .set('Content-Length', '0')
      .expect(204);
    expect(lastRaw().values).toEqual(['ada', 'member-1']);
  });

  it('answers 415 without the JSON Content-Type, so the frontend must send it', async () => {
    await request(app.getHttpServer()).post('/v1/members/member-1/views').set('Authorization', 'Bearer t').expect(415);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('member views by visitors who are not signed in (LAB-3554)', () => {
  let app: INestApplication;
  const VISITOR = '3f2b8c1e-5d4a-4b7e-9a10-2c6d8e0f1a23';
  const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0 Safari/537.36';
  const post = (uid = 'member-1') => request(app.getHttpServer()).post(`/v1/members/${uid}/views`);

  beforeAll(async () => {
    @Module({
      controllers: [MemberProfileViewsController],
      providers: [{ provide: MemberProfileViewsService, useValue: new MemberProfileViewsService(prisma as never) }],
    })
    class AnonTestModule {}

    app = await NestFactory.create(AnonTestModule, { logger: false });
    app.use(cookieParser());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$executeRaw.mockResolvedValue(1);
  });

  it('writes one row into MemberProfileAnonViewDay keyed by the hashed visitor id, never the raw id', async () => {
    await post().set('X-Visitor-Id', VISITOR).set('User-Agent', BROWSER).expect(204);

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const { sql, values } = lastRaw();
    expect(sql).toContain(
      'INSERT INTO "MemberProfileAnonViewDay" ("profileUid", "visitorHash", "day", "views", "lastViewedAt")'
    );
    expect(sql).toContain('ON CONFLICT ("profileUid", "visitorHash", "day")');
    expect(values).toEqual([
      hashVisitorId(VISITOR),
      'member-1',
      hashVisitorId(VISITOR),
      ANON_NEW_VISITORS_PER_PROFILE_PER_DAY,
    ]);
    expect(JSON.stringify(values)).not.toContain(VISITOR);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('adds a view only when the row was last viewed at least 10 seconds ago', async () => {
    await post().set('X-Visitor-Id', VISITOR).set('User-Agent', BROWSER).expect(204);
    expect(lastRaw().sql).toContain(
      `DO UPDATE SET "views" = CASE WHEN "MemberProfileAnonViewDay"."lastViewedAt" <= EXCLUDED."lastViewedAt" - interval '10 seconds' THEN "MemberProfileAnonViewDay"."views" + 1 ELSE "MemberProfileAnonViewDay"."views" END`
    );
  });

  it('answers 401 with no session and no visitor id, and with a malformed visitor id', async () => {
    await post().set('User-Agent', BROWSER).expect(401);
    await post().set('X-Visitor-Id', 'not-a-uuid').set('User-Agent', BROWSER).expect(401);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it.each(['Googlebot/2.1 (+http://www.google.com/bot.html)', 'curl/8.4.0', 'HeadlessChrome/120.0', ''])(
    'answers 204 and stores nothing for the bot User-Agent "%s"',
    async (agent) => {
      await post().set('X-Visitor-Id', VISITOR).set('User-Agent', agent).expect(204);
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
    }
  );

  it('caps the new visitors of one profile per day: over the cap it answers 204 and stores nothing more', async () => {
    prisma.$executeRaw.mockResolvedValue(0);
    (prisma.member as unknown as { count: jest.Mock }).count.mockResolvedValueOnce(1);
    await post().set('X-Visitor-Id', VISITOR).set('User-Agent', BROWSER).expect(204);

    const { sql } = lastRaw();
    expect(ANON_NEW_VISITORS_PER_PROFILE_PER_DAY).toBe(100);
    expect(sql).toContain(') OR ( SELECT COUNT(*) FROM "MemberProfileAnonViewDay" c');
    expect(sql).toContain('< ?');
    // A visitor already recorded today is exempt from the cap.
    expect(sql).toContain('EXISTS ( SELECT 1 FROM "MemberProfileAnonViewDay" e');
  });

  it('answers 404 when no row was written: unknown or deleted', async () => {
    prisma.$executeRaw.mockResolvedValue(0);
    (prisma.member as unknown as { count: jest.Mock }).count.mockResolvedValueOnce(0);
    await post('missing').set('X-Visitor-Id', VISITOR).set('User-Agent', BROWSER).expect(404);
  });

  it('writes a signed-in view to the member table only, even when a visitor id is sent', async () => {
    signIn('ada@example.com');
    await post().set('Authorization', 'Bearer t').set('X-Visitor-Id', VISITOR).set('User-Agent', BROWSER).expect(204);
    expect(lastRaw().sql).not.toContain('AnonViewDay');
  });
});

describe('MemberProfileViewsService.recordViews', () => {
  const service = new MemberProfileViewsService(prisma as never);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$executeRaw.mockResolvedValue(1);
  });

  it('resolves the viewer once and upserts each other profile with the same statement', async () => {
    await service.recordViews('Ada@Example.com ', ['bea', 'cy', 'bea']);

    expect(prisma.member.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
    expect(lastRaw().sql).toContain('INSERT INTO "MemberProfileViewDay"');
    expect(lastRaw().values).toEqual(['ada', 'cy']);
  });

  it("stores nothing for the viewer's own profile or an empty list", async () => {
    await service.recordViews('ada@example.com', ['ada']);
    await service.recordViews('ada@example.com', []);

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.member.findUnique).toHaveBeenCalledTimes(1);
  });

  it('skips a profile that was not written and does not throw', async () => {
    prisma.$executeRaw.mockResolvedValueOnce(0).mockResolvedValueOnce(1);

    await expect(service.recordViews('ada@example.com', ['missing', 'bea'])).resolves.toBeUndefined();
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
  });
});
