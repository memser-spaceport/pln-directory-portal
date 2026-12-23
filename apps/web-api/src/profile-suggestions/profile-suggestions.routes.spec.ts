// The real services and guards pull in ES-module-only dependencies that this Jest setup cannot load. The controllers,
// the cache interceptor and Nest's router are real.
jest.mock('../members/members.service', () => ({ MembersService: class {} }));
jest.mock('../members/investor-profile.service', () => ({ InvestorProfileService: class {} }));
jest.mock('../teams/teams.service', () => ({ TeamsService: class {} }));
jest.mock('../team-enrichment/team-enrichment.service', () => ({ TeamEnrichmentService: class {} }));
jest.mock('../guards/user-token-validation.guard', () => ({ UserTokenValidation: class {} }));
jest.mock('../guards/auth.guard', () => ({ AuthGuard: class {} }));
jest.mock('../guards/admin-auth.guard', () => ({
  AdminAuthGuard: class {},
  TeamMembershipSourceReadAuthGuard: class {},
}));
jest.mock('../guards/user-access-token-validate.guard', () => ({ UserAccessTokenValidateGuard: class {} }));
jest.mock('../guards/user-token-check.guard', () => ({ OptionalUserTokenCheckGuard: class {} }));
jest.mock('../guards/service-auth.guard', () => ({ ServiceAuthGuard: class {} }));
jest.mock('../interceptors/verified-member.interceptor', () => ({ IsVerifiedMemberInterceptor: class {} }));

import { CacheModule, INestApplication, Module } from '@nestjs/common';
import { APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import request from 'supertest';
import { MemberController } from '../members/members.controller';
import { ProfileSuggestionsResponseSchema } from 'libs/contracts/src/schema/profile-suggestions';
import { ProfileActivityService } from '../activation-emails/profile-activity.service';
import { FollowsService } from '../follows/follows.service';
import { MyCacheInterceptor } from '../interceptors/cache.interceptor';
import { InvestorProfileService } from '../members/investor-profile.service';
import { MemberJobAspirantFlagsService } from '../members/member-job-aspirant-flags.service';
import { MembersService } from '../members/members.service';
import { LogService } from '../shared/log.service';
import { TeamEnrichmentService } from '../team-enrichment/team-enrichment.service';
import { TeamsController } from '../teams/teams.controller';
import { TeamsService } from '../teams/teams.service';
import { ProfileSuggestionsController } from './profile-suggestions.controller';
import { ProfileSuggestionsService } from './profile-suggestions.service';

const item = (uid: string) => ({ uid, name: `Name ${uid}`, image: null, subtitle: '' });

describe('suggestions routes (LAB-3730)', () => {
  let app: INestApplication;
  const suggestions = { forMember: jest.fn(), forTeam: jest.fn() };

  beforeAll(async () => {
    // The members and teams controllers come first, as in app.module.ts, so `/:uid` gets the first chance to match.
    @Module({
      imports: [CacheModule.register({ isGlobal: true, ttl: 86400 })],
      controllers: [MemberController, TeamsController, ProfileSuggestionsController],
      providers: [
        ...[
          MembersService,
          InvestorProfileService,
          LogService,
          MemberJobAspirantFlagsService,
          ProfileActivityService,
          TeamsService,
          TeamEnrichmentService,
          FollowsService,
          EventEmitter2,
        ].map((provide) => ({ provide, useValue: {} })),
        { provide: ProfileSuggestionsService, useValue: suggestions },
        { provide: APP_INTERCEPTOR, useClass: MyCacheInterceptor },
      ],
    })
    class RoutesTestModule {}
    app = await NestFactory.create(RoutesTestModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it.each([
    ['/v1/members/m1/suggestions', 'forMember', 'm1'],
    ['/v1/teams/t1/suggestions', 'forTeam', 't1'],
  ] as const)('GET %s answers a signed-out visitor, and is not cached as a response', async (path, method, uid) => {
    suggestions[method].mockResolvedValueOnce([item('a'), item('b')]).mockResolvedValueOnce([item('b')]);
    const first = await request(app.getHttpServer()).get(path).expect(200);
    expect(first.body).toEqual({ items: [item('a'), item('b')] });
    expect(ProfileSuggestionsResponseSchema.safeParse(first.body).success).toBe(true);
    expect(suggestions[method]).toHaveBeenCalledWith(uid);
    const second = await request(app.getHttpServer()).get(path).expect(200);
    expect(second.body).toEqual({ items: [item('b')] });
  });
});
