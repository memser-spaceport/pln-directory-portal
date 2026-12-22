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

/** LAB-3751: the switches the pages read before they promise a notification. */
describe('GET /v1/irl/calendar-notifications (LAB-3751)', () => {
  let app: INestApplication;
  let url: string;
  const saved = { [IN_APP]: process.env[IN_APP], [EMAIL]: process.env[EMAIL] };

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
  });

  it('is off by default, for a visitor who is not signed in', async () => {
    const res = await get().expect(200);
    expect(res.body).toEqual({ inApp: false, email: false });
    expect(axios.post).not.toHaveBeenCalled();
  });

  // [in-app, email] as the env holds them, then the answer. SSM booleans arrive as "True".
  it.each<[string | undefined, string | undefined, boolean, boolean]>([
    ['true', undefined, true, false],
    ['True', undefined, true, false],
    ['TRUE', 'false', true, false],
    [' true ', 'True', true, true],
    ['true', 'true', true, true],
    ['false', 'true', false, false],
    ['False', 'True', false, false],
    [undefined, 'true', false, false],
    ['', 'true', false, false],
    ['1', 'true', false, false],
    ['true', '1', true, false],
    ['true', '', true, false],
  ])('in-app "%s" and email "%s"', async (inAppEnv, emailEnv, inApp, email) => {
    setEnv(IN_APP, inAppEnv);
    setEnv(EMAIL, emailEnv);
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
