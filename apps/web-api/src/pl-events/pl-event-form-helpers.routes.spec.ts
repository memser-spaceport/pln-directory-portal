// The controllers and Nest's router are real; guards and services are stubbed, as in pl-events.routes.spec.ts.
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
jest.mock('./pl-event-form-helpers.service', () => ({ PLEventFormHelpersService: class {} }));
jest.mock('../utils/location-transfer/location-transfer.service', () => ({ LocationTransferService: class {} }));
jest.mock('../shared/prisma.service', () => ({ PrismaService: class {} }));

import { INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { ProfileActivityService } from '../activation-emails/profile-activity.service';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { MembersService } from '../members/members.service';
import { TeamsService } from '../teams/teams.service';
import { LocationTransferService } from '../utils/location-transfer/location-transfer.service';
import { PLEventFormHelpersController } from './pl-event-form-helpers.controller';
import { PLEventFormHelpersService } from './pl-event-form-helpers.service';
import { PLEventGuestsService } from './pl-event-guests.service';
import { PLEventHostSuggestionsService } from './pl-event-host-suggestions.service';
import { PLEventLocationsService } from './pl-event-locations.service';
import { PLEventSyncService } from './pl-event-sync.service';
import { PLEventsController } from './pl-events.controller';
import { PLEventsService } from './pl-events.service';

/**
 * LAB-3655: `GET /v1/irl/events/hosts` sits next to `GET /v1/irl/events/:uid`. These requests go through Nest's
 * router with the controllers in the module's order, so they fail if `/:uid` ever takes `hosts`.
 */
describe('GET /v1/irl/events/hosts (LAB-3655)', () => {
  let app: INestApplication;
  let flag: string | undefined;
  const ITEMS = { items: [{ kind: 'team', uid: 't-1', name: 'Annex Labs', image: null, team: null }] };
  const eventService = { getPLEventDetail: jest.fn(async (uid: string) => ({ uid, from: 'detail' })) };
  const hostSuggestions = { suggest: jest.fn(async () => ITEMS) };

  beforeAll(async () => {
    flag = process.env.EVENTS_LOCAL_SUBMIT_ENABLED;
    @Module({
      // The module's order (pl-events.module.ts): the form lookups sit before PLEventsController.
      controllers: [PLEventFormHelpersController, PLEventsController],
      providers: [
        { provide: MembersService, useValue: { findMemberByEmail: jest.fn(async () => null) } },
        { provide: PLEventsService, useValue: eventService },
        { provide: PLEventLocationsService, useValue: {} },
        { provide: PLEventGuestsService, useValue: {} },
        { provide: PLEventSyncService, useValue: {} },
        { provide: TeamsService, useValue: {} },
        { provide: LocationTransferService, useValue: {} },
        { provide: PLEventFormHelpersService, useValue: {} },
        { provide: PLEventHostSuggestionsService, useValue: hostSuggestions },
        {
          provide: ProfileActivityService,
          useValue: { memberEdited: jest.fn(), teamEdited: jest.fn(), seen: jest.fn() },
        },
      ],
    })
    class HostRoutesTestModule {}
    app = await NestFactory.create(HostRoutesTestModule, { logger: false });
    // Listen once, on the address supertest connects to. Left to supertest, the server listens on `::`, and the port
    // it gets may already be taken on 127.0.0.1 by another local process, which then answers instead (a random 401).
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = flag;
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
  });

  it('reaches the host suggestions handler, not the event detail one', async () => {
    const res = await request(app.getHttpServer()).get('/v1/irl/events/hosts?query=%20Ann%20').expect(200);
    expect(res.body).toEqual(ITEMS);
    expect(hostSuggestions.suggest).toHaveBeenCalledWith('Ann');
    expect(eventService.getPLEventDetail).not.toHaveBeenCalled();
  });

  it('answers 400 for a missing or blank query and for one over 100 characters', async () => {
    for (const path of [
      '/v1/irl/events/hosts',
      '/v1/irl/events/hosts?query=%20%20',
      `/v1/irl/events/hosts?query=${'a'.repeat(101)}`,
    ]) {
      await request(app.getHttpServer()).get(path).expect(400);
    }
    expect(hostSuggestions.suggest).not.toHaveBeenCalled();
    expect(eventService.getPLEventDetail).not.toHaveBeenCalled();
  });

  it('answers 200 with no items, and no lookup, for one character', async () => {
    const res = await request(app.getHttpServer()).get('/v1/irl/events/hosts?query=a').expect(200);
    expect(res.body).toEqual({ items: [] });
    expect(hostSuggestions.suggest).not.toHaveBeenCalled();
  });

  it('answers 404 while the submit flag is off', async () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'false';
    await request(app.getHttpServer()).get('/v1/irl/events/hosts?query=Ann').expect(404);
    expect(hostSuggestions.suggest).not.toHaveBeenCalled();
    expect(eventService.getPLEventDetail).not.toHaveBeenCalled();
  });

  it('/v1/irl/events/:uid still reaches the event detail handler', async () => {
    await request(app.getHttpServer()).get('/v1/irl/events/ev-1').expect(200);
    expect(eventService.getPLEventDetail).toHaveBeenCalledWith('ev-1', null);
  });

  it('needs a user token (401 signed out) and is not cached', () => {
    // The guard is stubbed above to let requests through; the route still declares it.
    expect(Reflect.getMetadata('__guards__', PLEventFormHelpersController)).toEqual([UserTokenValidation]);
    expect(Reflect.getMetadata('ignoreCaching', PLEventFormHelpersController.prototype.searchHosts)).toBe(true);
  });
});
