import { CacheModule, INestApplication } from '@nestjs/common';
import { APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import request from 'supertest';

// The guard's own code runs. Only the modules it is built from are left out: they load the whole app.
jest.mock('../auth/auth.service', () => ({
  AuthService: class {
    checkIfTokenAttached(req) {
      return req.headers.authorization?.replace('Bearer ', '');
    }
  },
}));
jest.mock('../members/members.service', () => ({ MembersService: class {} }));
jest.mock('./internals.service', () => ({ InternalsService: class {} }));

import { AuthService } from '../auth/auth.service';
import { InternalAuthGuard } from '../guards/auth.guard';
import { MyCacheInterceptor } from '../interceptors/cache.interceptor';
import { MembersService } from '../members/members.service';
import { ApplicationAddressInterceptor } from '../teams/application-address.interceptor';
import { InternalsService } from './internals.service';
import { MembersController } from './members.controller';
import { ProjectsInternalController } from './projects.controller';
import { TeamsInternalController } from './teams.controller';

const TOKEN = 'internal-test-token';
const TEAM = { uid: 'team-1', name: 'Acme', jobReferEmail: 'jobs@example.com', jobReferCcEmails: ['cc@example.com'] };
const BODIES = {
  teams: TEAM,
  members: { uid: 'm1', teamMemberRoles: [{ role: 'Engineer', team: TEAM }] },
  projects: { uid: 'p1', maintainingTeam: TEAM, contributingTeams: [TEAM] },
};

describe('application addresses on the internal routes (LAB-3818)', () => {
  const stored = process.env.INTERNAL_AUTH_TOKEN;
  let app: INestApplication;

  beforeAll(async () => {
    process.env.INTERNAL_AUTH_TOKEN = TOKEN;
    const internals = {
      getTeamDetails: async () => BODIES.teams,
      getMemberDetails: async () => BODIES.members,
      getProjectDetails: async () => BODIES.projects,
    };
    const module = {
      module: class RootModule {},
      imports: [CacheModule.register({ ttl: 60 })],
      controllers: [TeamsInternalController, MembersController, ProjectsInternalController],
      providers: [
        AuthService,
        InternalAuthGuard,
        MembersService,
        { provide: InternalsService, useValue: internals },
        { provide: APP_INTERCEPTOR, useClass: ApplicationAddressInterceptor },
        { provide: APP_INTERCEPTOR, useClass: MyCacheInterceptor },
      ],
    };
    app = await NestFactory.create(module, { logger: false, abortOnError: false });
    await app.listen(0);
  });

  afterAll(async () => {
    if (stored === undefined) delete process.env.INTERNAL_AUTH_TOKEN;
    else process.env.INTERNAL_AUTH_TOKEN = stored;
    await app.close();
  });

  const get = (path: string, token?: string) => {
    const call = request(app.getHttpServer()).get(path);
    return token ? call.set('authorization', `Bearer ${token}`) : call;
  };

  it.each(Object.entries(BODIES))('GET /v1/internals/%s/:uid gives them to an internal service', async (path, body) => {
    for (const answer of ['fresh', 'cached']) {
      const response = await get(`/v1/internals/${path}/x`, TOKEN);
      expect([answer, response.status, response.body]).toEqual([answer, 200, body]);
    }
  });

  it.each(Object.keys(BODIES))(
    'GET /v1/internals/%s/:uid refuses another token, also after a cached answer',
    async (path) => {
      await get(`/v1/internals/${path}/x`, TOKEN).expect(200);
      for (const token of ['another-token', undefined]) {
        const response = await get(`/v1/internals/${path}/x`, token);
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(response.text).not.toContain('example.com');
      }
    }
  );

  it('only the guard marks a request, and only after it checked the token', () => {
    const guard = new InternalAuthGuard(app.get(AuthService));
    const run = (authorization?: string) => {
      const req: Record<string, unknown> = { headers: { authorization } };
      const context = { switchToHttp: () => ({ getRequest: () => req }) };
      try {
        guard.canActivate(context as never);
      } catch {
        // Refused. The mark is what counts.
      }
      return req.isInternalService;
    };
    expect(run(`Bearer ${TOKEN}`)).toBe(true);
    expect(run('Bearer another-token')).toBeUndefined();
    expect(run()).toBeUndefined();
  });
});
