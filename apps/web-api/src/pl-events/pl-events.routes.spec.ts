// Loading the real services and guards makes ts-jest's type check overflow the stack (TS 4.7), so they are stubbed
// here, as in team-hiring.service.spec.ts. The controller and Nest's router are real.
const allow = () =>
  class {
    canActivate() {
      return true;
    }
  };
jest.mock('../guards/user-token-check.guard', () => ({
  UserTokenCheckGuard: allow(),
  OptionalUserTokenCheckGuard: allow(),
}));
jest.mock('../guards/user-token-validation.guard', () => ({ UserTokenValidation: allow() }));
jest.mock('../guards/user-auth-validate.guard', () => ({ UserAuthValidateGuard: allow() }));
jest.mock('../guards/admin-auth.guard', () => ({ AdminAuthGuard: allow() }));
jest.mock('../guards/auth.guard', () => ({ InternalAuthGuard: allow() }));
jest.mock('../rbac/rbac.guard', () => ({ RbacGuard: allow() }));
jest.mock('../members/members.service', () => ({ MembersService: class {} }));
jest.mock('../teams/teams.service', () => ({ TeamsService: class {} }));
jest.mock('./pl-events.service', () => ({ PLEventsService: class {} }));
jest.mock('./pl-event-sync.service', () => ({ PLEventSyncService: class {} }));
jest.mock('./pl-event-locations.service', () => ({ PLEventLocationsService: class {} }));
jest.mock('./pl-event-guests.service', () => ({ PLEventGuestsService: class {} }));
jest.mock('./pl-event-contributors.service', () => ({ PLEventContributorsService: class {} }));

import { INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { MembersService } from '../members/members.service';
import { TeamsService } from '../teams/teams.service';
import { PLEventGuestsService } from './pl-event-guests.service';
import { PLEventLocationsService } from './pl-event-locations.service';
import { PLEventSyncService } from './pl-event-sync.service';
import { PLEventsController } from './pl-events.controller';
import { ProfileActivityService } from '../activation-emails/profile-activity.service';
import { PLEventsService } from './pl-events.service';
import { PLEventContributorsController } from './pl-event-contributors.controller';
import { PLEventContributorsService } from './pl-event-contributors.service';

/**
 * LAB-3213: `GET /v1/irl/events/:uid` sits next to static `/v1/irl/events/*` paths. These requests go through Nest's
 * router, so they fail if the parameter route ever starts swallowing `upcoming` or `contributors`.
 */
describe('/v1/irl/events routes (LAB-3213)', () => {
  let app: INestApplication;
  const eventService = {
    listUpcomingPLEvents: jest.fn(async () => ({ items: [{ uid: 'up-1' }], total: 1 })),
    getPLEventDetail: jest.fn(async (uid: string) => ({ uid, from: 'detail' })),
    listPLEvents: jest.fn(async ({ page, limit }: { page: number; limit: number }) => ({
      page,
      limit,
      total: 0,
      items: [],
    })),
  };
  const teamService = { getAllPLEventContibutors: jest.fn(async () => [{ uid: 'team-1' }]) };
  const memberService = { findMemberByEmail: jest.fn(async () => null) };
  const contributorsService = { list: jest.fn(async () => ({ windowStart: 'w', people: [], teams: [] })) };

  beforeAll(async () => {
    // NestFactory, not @nestjs/testing: the installed @nestjs/testing (9.0) does not match @nestjs/core (9.4).
    @Module({
      // The module's order: the contributors controller sits before PLEventsController.
      controllers: [PLEventContributorsController, PLEventsController],
      providers: [
        { provide: MembersService, useValue: memberService },
        { provide: PLEventsService, useValue: eventService },
        { provide: PLEventLocationsService, useValue: {} },
        { provide: PLEventGuestsService, useValue: {} },
        { provide: PLEventSyncService, useValue: {} },
        { provide: TeamsService, useValue: teamService },
        { provide: PLEventContributorsService, useValue: contributorsService },
        {
          provide: ProfileActivityService,
          useValue: { memberEdited: jest.fn(), teamEdited: jest.fn(), seen: jest.fn() },
        },
      ],
    })
    class RoutesTestModule {}
    app = await NestFactory.create(RoutesTestModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => jest.clearAllMocks());

  it('/v1/irl/events/upcoming still reaches the upcoming handler', async () => {
    const res = await request(app.getHttpServer()).get('/v1/irl/events/upcoming').expect(200);
    expect(res.body).toEqual([{ uid: 'up-1' }]);
    expect(eventService.listUpcomingPLEvents).toHaveBeenCalledTimes(1);
    expect(eventService.getPLEventDetail).not.toHaveBeenCalled();
  });

  it('/v1/irl/events/contributors still reaches the contributors handler', async () => {
    const res = await request(app.getHttpServer()).get('/v1/irl/events/contributors').expect(200);
    expect(res.body).toEqual([{ uid: 'team-1' }]);
    expect(teamService.getAllPLEventContibutors).toHaveBeenCalledTimes(1);
    expect(eventService.getPLEventDetail).not.toHaveBeenCalled();
  });

  it('/v1/irl/contributors reaches the contributors list handler, with no user token (LAB-3645)', async () => {
    const res = await request(app.getHttpServer()).get('/v1/irl/contributors').expect(200);
    expect(res.body).toEqual({ windowStart: 'w', people: [], teams: [] });
    expect(contributorsService.list).toHaveBeenCalledTimes(1);
    expect(teamService.getAllPLEventContibutors).not.toHaveBeenCalled();
    expect(eventService.getPLEventDetail).not.toHaveBeenCalled();
  });

  it('/v1/irl/events reaches the list handler, not the event detail one (LAB-3281)', async () => {
    const res = await request(app.getHttpServer()).get('/v1/irl/events?city=Lisbon&city=Denver&limit=20').expect(200);
    expect(res.body).toEqual({ page: 1, limit: 20, total: 0, items: [] });
    expect(eventService.listPLEvents).toHaveBeenCalledWith({ page: 1, limit: 20, cities: ['Lisbon', 'Denver'] }, null);
    expect(eventService.getPLEventDetail).not.toHaveBeenCalled();
  });

  it('/v1/irl/events answers 400 for a limit over 100 and for an unknown filter value', async () => {
    await request(app.getHttpServer()).get('/v1/irl/events?limit=500').expect(400);
    await request(app.getHttpServer()).get('/v1/irl/events?format=ON_THE_MOON').expect(400);
    expect(eventService.listPLEvents).not.toHaveBeenCalled();
  });

  it('/v1/irl/events?going=true answers 401 with no signed-in member', async () => {
    await request(app.getHttpServer()).get('/v1/irl/events?going=true').expect(401);
    expect(eventService.listPLEvents).not.toHaveBeenCalled();
  });

  it('/v1/irl/events/:uid reaches the event detail handler', async () => {
    const res = await request(app.getHttpServer()).get('/v1/irl/events/ev-1').expect(200);
    expect(res.body).toEqual({ uid: 'ev-1', from: 'detail' });
    expect(eventService.getPLEventDetail).toHaveBeenCalledWith('ev-1', null);
  });
});
