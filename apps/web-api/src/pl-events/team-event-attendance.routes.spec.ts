// The real services and guards overflow ts-jest's type check (TS 4.7); they are stubbed, as in pl-events.routes.spec.ts.
// The controller, its body parsing and Nest's router are real. The guard stands in for UserTokenValidation: 401 without
// a token.
jest.mock('../guards/user-token-validation.guard', () => {
  const { UnauthorizedException } = jest.requireActual('@nestjs/common');
  return {
    UserTokenValidation: class {
      canActivate(context: any) {
        const req = context.switchToHttp().getRequest();
        const email = req.headers['x-test-email'];
        if (!email) throw new UnauthorizedException();
        req.userEmail = email;
        return true;
      }
    },
  };
});
jest.mock('../members/members.service', () => ({ MembersService: class {} }));
jest.mock('./team-event-attendance.service', () => ({ TeamEventAttendanceService: class {} }));

import { ForbiddenException, INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { MembersService } from '../members/members.service';
import { TeamEventAttendanceController } from './team-event-attendance.controller';
import { TeamEventAttendanceService } from './team-event-attendance.service';

const PATH = '/v1/teams/t1/events/ev/attendance';

/** LAB-3488: `GET` and `PUT /v1/teams/:uid/events/:eventUid/attendance` through Nest's router. */
describe('team event attendance routes (LAB-3488)', () => {
  let app: INestApplication;
  const attendance = {
    getAttendance: jest.fn(async () => ({
      members: [{ uid: 'm1', name: 'Max', imageUrl: null }],
      memberUids: ['m1'],
      lockedUids: [],
    })),
    saveAttendance: jest.fn(async ({ memberUids }) => ({ memberUids, added: memberUids, removed: [] })),
  };
  const members = {
    findMemberByEmail: jest.fn(async (email: string) => {
      const known: Record<string, { uid: string; name: string }> = {
        'lead@x.io': { uid: 'lead', name: 'Lena Lead' },
        'admin@x.io': { uid: 'admin', name: 'Ada Admin' },
      };
      return known[email] ?? null;
    }),
    checkIfAdminUser: jest.fn((member: { uid: string }) => member.uid === 'admin'),
  };
  const lead = { uid: 'lead', name: 'Lena Lead', email: 'lead@x.io', isAdmin: false };

  beforeAll(async () => {
    @Module({
      controllers: [TeamEventAttendanceController],
      providers: [
        { provide: TeamEventAttendanceService, useValue: attendance },
        { provide: MembersService, useValue: members },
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

  it('GET reaches the service with the team, the event and the requester', async () => {
    const res = await request(app.getHttpServer()).get(PATH).set('x-test-email', 'lead@x.io').expect(200);
    expect(res.body).toEqual({
      members: [{ uid: 'm1', name: 'Max', imageUrl: null }],
      memberUids: ['m1'],
      lockedUids: [],
    });
    expect(attendance.getAttendance).toHaveBeenCalledWith({ teamUid: 't1', eventUid: 'ev', requester: lead });
  });

  it('PUT saves the parsed body', async () => {
    const res = await request(app.getHttpServer())
      .put(PATH)
      .set('x-test-email', 'lead@x.io')
      .send({ memberUids: ['m1', 'm2'] })
      .expect(200);
    expect(res.body).toEqual({ memberUids: ['m1', 'm2'], added: ['m1', 'm2'], removed: [] });
    expect(attendance.saveAttendance).toHaveBeenCalledWith({
      teamUid: 't1',
      eventUid: 'ev',
      requester: lead,
      memberUids: ['m1', 'm2'],
    });
  });

  it('PUT accepts an empty selection', async () => {
    await request(app.getHttpServer()).put(PATH).set('x-test-email', 'lead@x.io').send({ memberUids: [] }).expect(200);
  });

  it('passes a directory admin on as an admin requester, for a read and a save', async () => {
    const admin = { uid: 'admin', name: 'Ada Admin', email: 'admin@x.io', isAdmin: true };
    await request(app.getHttpServer()).get(PATH).set('x-test-email', 'admin@x.io').expect(200);
    expect(attendance.getAttendance).toHaveBeenCalledWith({ teamUid: 't1', eventUid: 'ev', requester: admin });
    await request(app.getHttpServer())
      .put(PATH)
      .set('x-test-email', 'admin@x.io')
      .send({ memberUids: ['m1'] })
      .expect(200);
    expect(attendance.saveAttendance).toHaveBeenCalledWith({
      teamUid: 't1',
      eventUid: 'ev',
      requester: admin,
      memberUids: ['m1'],
    });
  });

  it('answers 401 without a token', async () => {
    await request(app.getHttpServer()).get(PATH).expect(401);
    await request(app.getHttpServer()).put(PATH).send({ memberUids: [] }).expect(401);
    expect(attendance.getAttendance).not.toHaveBeenCalled();
  });

  it('answers 403 for a token whose email is not a member', async () => {
    await request(app.getHttpServer()).get(PATH).set('x-test-email', 'stranger@x.io').expect(403);
  });

  it('passes the service 403 through', async () => {
    attendance.saveAttendance.mockRejectedValueOnce(new ForbiddenException('not a lead'));
    await request(app.getHttpServer()).put(PATH).set('x-test-email', 'lead@x.io').send({ memberUids: [] }).expect(403);
  });

  it('refuses a missing, duplicated or oversized memberUids with 400 before any save', async () => {
    const tooMany = Array.from({ length: 201 }, (_, i) => `m${i}`);
    for (const body of [{}, { memberUids: ['m1', 'm1'] }, { memberUids: tooMany }, { memberUids: [''] }]) {
      await request(app.getHttpServer()).put(PATH).set('x-test-email', 'lead@x.io').send(body).expect(400);
    }
    expect(attendance.saveAttendance).not.toHaveBeenCalled();
  });
});
