// The controller, Nest's router and the guards are real; the introspection call and the services are stubbed.
jest.mock('axios');
jest.mock('../members/members.service', () => ({ MembersService: class {} }));
jest.mock('./pl-event-calendars.service', () => ({ PLEventCalendarsService: class {} }));

import { INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import axios from 'axios';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { MembersService } from '../members/members.service';
import { PLEventCalendarsController } from './pl-event-calendars.controller';
import { PLEventCalendarsService } from './pl-event-calendars.service';

const IN_APP = 'EVENT_CALENDAR_IN_APP_ENABLED';
const EMAIL = 'EVENT_CALENDAR_EMAIL_ENABLED';
const DRY_RUN = 'EVENT_CALENDAR_EMAIL_DRY_RUN';

/** LAB-3751: the switches the pages read before they promise a notification. */
describe('GET /v1/irl/calendar-notifications (LAB-3751)', () => {
  let app: INestApplication;
  let url: string;
  const saved = { [IN_APP]: process.env[IN_APP], [EMAIL]: process.env[EMAIL], [DRY_RUN]: process.env[DRY_RUN] };

  const setEnv = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  const get = () => request(url).get('/v1/irl/calendar-notifications');

  beforeAll(async () => {
    @Module({
      controllers: [PLEventCalendarsController],
      providers: [
        { provide: MembersService, useValue: {} },
        { provide: PLEventCalendarsService, useValue: {} },
      ],
    })
    class CalendarNotificationsTestModule {}
    app = await NestFactory.create(CalendarNotificationsTestModule, { logger: false });
    app.use(cookieParser());
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });

  afterAll(async () => {
    Object.entries(saved).forEach(([key, value]) => setEnv(key, value));
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    setEnv(IN_APP, undefined);
    setEnv(EMAIL, undefined);
    setEnv(DRY_RUN, undefined);
  });

  it('is off by default, for a visitor who is not signed in', async () => {
    const res = await get().expect(200);
    expect(res.body).toEqual({ inApp: false, email: false });
    expect(axios.post).not.toHaveBeenCalled();
  });

  // [in-app, email, email dry run] as the env holds them, then the answer. SSM booleans arrive as "True". Email is
  // true only when emails really go: switched on and the dry run off.
  it.each<[string | undefined, string | undefined, string | undefined, boolean, boolean]>([
    ['true', undefined, 'false', true, false],
    ['True', undefined, 'false', true, false],
    ['TRUE', 'false', 'false', true, false],
    [' true ', 'True', 'false', true, true],
    ['true', 'true', 'False', true, true],
    ['true', 'true', ' false ', true, true],
    ['true', 'true', undefined, true, false],
    ['true', 'true', 'true', true, false],
    ['true', 'true', '', true, false],
    ['true', 'true', '0', true, false],
    ['false', 'true', 'false', false, false],
    ['False', 'True', 'false', false, false],
    [undefined, 'true', 'false', false, false],
    ['', 'true', 'false', false, false],
    ['1', 'true', 'false', false, false],
    ['true', '1', 'false', true, false],
    ['true', '', 'false', true, false],
  ])('in-app "%s", email "%s", dry run "%s"', async (inAppEnv, emailEnv, dryRunEnv, inApp, email) => {
    setEnv(IN_APP, inAppEnv);
    setEnv(EMAIL, emailEnv);
    setEnv(DRY_RUN, dryRunEnv);
    const res = await get().expect(200);
    expect(res.body).toEqual({ inApp, email });
  });

  it('is stored by no cache: not the API one, not a browser or a CDN', async () => {
    const res = await get().expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(Reflect.getMetadata('ignoreCaching', PLEventCalendarsController.prototype.getNotificationSwitches)).toBe(
      true
    );
  });

  it('answers a caller with an expired token too, and checks no token', async () => {
    (axios.post as jest.Mock).mockResolvedValue({ data: { active: false } });
    await get().set('Authorization', 'Bearer old').expect(200);
    expect(axios.post).not.toHaveBeenCalled();
  });
});
