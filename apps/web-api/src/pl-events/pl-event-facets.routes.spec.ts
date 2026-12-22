// The controllers, Nest's router and UserTokenValidation are real; the other guards and the services are stubbed, as
// in pl-events.routes.spec.ts.
const allow = () =>
  class {
    canActivate() {
      return true;
    }
  };
jest.mock('axios');
jest.mock('../guards/user-token-check.guard', () => ({
  UserTokenCheckGuard: allow(),
  OptionalUserTokenCheckGuard: allow(),
}));
jest.mock('../guards/user-auth-validate.guard', () => ({ UserAuthValidateGuard: allow() }));
jest.mock('../guards/admin-auth.guard', () => ({ AdminAuthGuard: allow() }));
jest.mock('../guards/auth.guard', () => ({ InternalAuthGuard: allow() }));
jest.mock('../guards/integration-key.guard', () => ({ IntegrationKeyGuard: allow() }));
jest.mock('../rbac/rbac.guard', () => ({ RbacGuard: allow() }));
jest.mock('../members/members.service', () => ({ MembersService: class {} }));
jest.mock('../teams/teams.service', () => ({ TeamsService: class {} }));
jest.mock('../images/images.service', () => ({ ImagesService: class {} }));
jest.mock('./pl-events.service', () => ({ PLEventsService: class {} }));
jest.mock('./pl-event-write.service', () => ({ PLEventWriteService: class {} }));
jest.mock('./pl-event-curation.service', () => ({ PLEventCurationService: class {} }));
jest.mock('./pl-event-sync.service', () => ({ PLEventSyncService: class {} }));
jest.mock('./pl-event-locations.service', () => ({ PLEventLocationsService: class {} }));
jest.mock('./pl-event-guests.service', () => ({ PLEventGuestsService: class {} }));
jest.mock('./pl-event-contributors.service', () => ({ PLEventContributorsService: class {} }));
jest.mock('./pl-event-form-helpers.service', () => ({ PLEventFormHelpersService: class {} }));
jest.mock('./pl-event-host-suggestions.service', () => ({ PLEventHostSuggestionsService: class {} }));
jest.mock('./pl-event-calendars.service', () => ({ PLEventCalendarsService: class {} }));
jest.mock('../utils/location-transfer/location-transfer.service', () => ({ LocationTransferService: class {} }));

import { INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import axios from 'axios';
import cookieParser from 'cookie-parser';
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { ProfileActivityService } from '../activation-emails/profile-activity.service';
import { ImagesService } from '../images/images.service';
import { MembersService } from '../members/members.service';
import { TeamsService } from '../teams/teams.service';
import { LocationTransferService } from '../utils/location-transfer/location-transfer.service';
import { PLEventCalendarsController } from './pl-event-calendars.controller';
import { PLEventCalendarsService } from './pl-event-calendars.service';
import { PLEventContributorsController } from './pl-event-contributors.controller';
import { PLEventContributorsService } from './pl-event-contributors.service';
import { PLEventCurationController } from './pl-event-curation.controller';
import { PLEventCurationService } from './pl-event-curation.service';
import { PLEventFormHelpersController } from './pl-event-form-helpers.controller';
import { PLEventFormHelpersService } from './pl-event-form-helpers.service';
import { PLEventGuestsService } from './pl-event-guests.service';
import { PLEventHostSuggestionsService } from './pl-event-host-suggestions.service';
import { PLEventLocationsService } from './pl-event-locations.service';
import { PLEventSubmissionsController } from './pl-event-submissions.controller';
import { PLEventSyncService } from './pl-event-sync.service';
import { PLEventWriteService } from './pl-event-write.service';
import { PLEventsController } from './pl-events.controller';
import { PLEventsService } from './pl-events.service';

const CONTROLLERS = {
  PLEventSubmissionsController,
  PLEventFormHelpersController,
  PLEventCurationController,
  PLEventContributorsController,
  PLEventCalendarsController,
  PLEventsController,
};

/**
 * The controllers above in the order pl-events.module.ts lists them. Read from its source, because importing the
 * module loads the whole app graph. A controller listed before the calendars one must be in CONTROLLERS.
 */
function controllersInModuleOrder() {
  const source = readFileSync(join(__dirname, 'pl-events.module.ts'), 'utf8');
  const list = source.slice(source.indexOf('controllers: ['), source.indexOf('providers: ['));
  const names = [...list.matchAll(/^\s+(\w+Controller),$/gm)].map((match) => match[1]);
  const known = Object.keys(CONTROLLERS);
  expect(names.filter((name) => known.includes(name))).toHaveLength(known.length);
  const earlier = names.slice(0, names.indexOf('PLEventCalendarsController'));
  expect(earlier.filter((name) => !known.includes(name))).toEqual([]);
  return names.filter((name) => known.includes(name)).map((name) => CONTROLLERS[name as keyof typeof CONTROLLERS]);
}

/** LAB-3712: `GET /v1/irl/events/facets` sits next to `GET /v1/irl/events/:uid`. */
describe('GET /v1/irl/events/facets (LAB-3712)', () => {
  let app: INestApplication;
  let flag: string | undefined;
  const FACETS = { cities: [{ name: 'Lisbon', count: 2 }], hosts: [{ name: 'Annex Labs', count: 1 }] };
  const eventService = { getPLEventDetail: jest.fn(async (uid: string) => ({ uid, from: 'detail' })) };
  const calendars = { facets: jest.fn(async () => FACETS) };
  const members = { findMemberByEmail: jest.fn(async () => null) };
  const introspect = axios.post as jest.Mock;

  const get = (path: string) => request(app.getHttpServer()).get(path);

  beforeAll(async () => {
    flag = process.env.EVENTS_LOCAL_SUBMIT_ENABLED;
    @Module({
      controllers: controllersInModuleOrder(),
      providers: [
        { provide: MembersService, useValue: members },
        { provide: PLEventsService, useValue: eventService },
        { provide: PLEventCalendarsService, useValue: calendars },
        ...[
          TeamsService,
          ImagesService,
          LocationTransferService,
          PLEventWriteService,
          PLEventCurationService,
          PLEventSyncService,
          PLEventLocationsService,
          PLEventGuestsService,
          PLEventContributorsService,
          PLEventFormHelpersService,
          PLEventHostSuggestionsService,
          ProfileActivityService,
        ].map((provide) => ({ provide, useValue: {} })),
      ],
    })
    class FacetRoutesTestModule {}
    app = await NestFactory.create(FacetRoutesTestModule, { logger: false });
    // As main.config.ts does: UserTokenValidation reads the token from the header or a cookie.
    app.use(cookieParser());
    // Listen once, on the address supertest connects to (see pl-event-form-helpers.routes.spec.ts).
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    if (flag === undefined) delete process.env.EVENTS_LOCAL_SUBMIT_ENABLED;
    else process.env.EVENTS_LOCAL_SUBMIT_ENABLED = flag;
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    introspect.mockResolvedValue({ data: { active: true, email: 'ann@x.io' } });
  });

  it.each(['true', 'false'])(
    'reaches the facets handler, not the event detail one, with the submit flag "%s"',
    async (submitFlag) => {
      process.env.EVENTS_LOCAL_SUBMIT_ENABLED = submitFlag;
      const res = await get('/v1/irl/events/facets').set('Authorization', 'Bearer t').expect(200);
      expect(res.body).toEqual(FACETS);
      expect(calendars.facets).toHaveBeenCalledTimes(1);
      expect(eventService.getPLEventDetail).not.toHaveBeenCalled();
      // The answer is the same for everyone, so no member is looked up.
      expect(members.findMemberByEmail).not.toHaveBeenCalled();
    }
  );

  it('answers 401 without a token and with a token that is not active, and reads nothing', async () => {
    await get('/v1/irl/events/facets').expect(401);
    expect(introspect).not.toHaveBeenCalled();
    introspect.mockResolvedValue({ data: { active: false } });
    await get('/v1/irl/events/facets').set('Authorization', 'Bearer old').expect(401);
    expect(calendars.facets).not.toHaveBeenCalled();
    expect(eventService.getPLEventDetail).not.toHaveBeenCalled();
  });

  it('is not cached', () => {
    expect(Reflect.getMetadata('ignoreCaching', PLEventCalendarsController.prototype.getFacets)).toBe(true);
  });

  it('/v1/irl/events/:uid still reaches the event detail handler', async () => {
    await get('/v1/irl/events/ev-1').expect(200);
    expect(eventService.getPLEventDetail).toHaveBeenCalledWith('ev-1', null);
  });
});
