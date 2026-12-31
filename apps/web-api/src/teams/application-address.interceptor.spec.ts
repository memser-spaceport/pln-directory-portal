import { CacheModule, Controller, Get, INestApplication, UseGuards } from '@nestjs/common';
import { APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { MyCacheInterceptor } from '../interceptors/cache.interceptor';
import { ApplicationAddressInterceptor } from './application-address.interceptor';

const reads = jest.fn();
const TEAM = { uid: 'team-1', name: 'Acme', jobReferEmail: 'jobs@example.com', jobReferCcEmails: ['cc@example.com'] };

/** Stands in for the guards: a member token gives `userEmail`, a back office token gives `user`. */
const guard = {
  canActivate: (context) => {
    const req = context.switchToHttp().getRequest();
    if (req.headers.authorization === 'member') req.userEmail = 'ada@example.com';
    if (req.headers.authorization === 'admin') req.user = { email: 'admin@example.com' };
    return true;
  },
};

@Controller()
class TeamsStub {
  @Get('team')
  @UseGuards(guard)
  team() {
    reads();
    return TEAM;
  }

  @Get('nested')
  @UseGuards(guard)
  nested() {
    return { projects: [{ maintainingTeam: TEAM, contributors: [{ teamMemberRoles: [{ team: TEAM }] }] }] };
  }

  /** A route with no guard: nobody is signed in there. */
  @Get('open')
  open() {
    return { ask: { team: TEAM } };
  }

  @Get('empty')
  empty() {
    return { team: { uid: 'team-1', jobReferEmail: null, jobReferCcEmails: [], createdAt: new Date(0) }, none: null };
  }
}

describe('application addresses in a response (LAB-3818)', () => {
  let app: INestApplication;
  let server;

  beforeAll(async () => {
    const module = {
      module: class RootModule {},
      imports: [CacheModule.register({ ttl: 60 })],
      controllers: [TeamsStub],
      providers: [
        { provide: APP_INTERCEPTOR, useClass: ApplicationAddressInterceptor },
        { provide: APP_INTERCEPTOR, useClass: MyCacheInterceptor },
      ],
    };
    app = await NestFactory.create(module, { logger: false, abortOnError: false });
    await app.listen(0);
    server = app.getHttpServer();
  });
  afterAll(() => app.close());

  const get = async (path: string, as?: string) => {
    const call = request(server).get(path);
    return (await (as ? call.set('authorization', as) : call).expect(200)).body;
  };

  it('are left out for a signed-out visitor, also when the answer comes from the cache', async () => {
    reads.mockClear();
    const expected = { uid: 'team-1', name: 'Acme' };
    expect(await get('/team')).toEqual(expected);
    expect(await get('/team')).toEqual(expected);
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it.each(['member', 'admin'])('are there for a signed-in %s', async (who) => {
    expect(await get('/team', who)).toEqual(TEAM);
    expect(await get('/team', who)).toEqual(TEAM);
  });

  it('are left out at any depth, and the stored object is not changed', async () => {
    const team = { uid: 'team-1', name: 'Acme' };
    expect(await get('/nested')).toEqual({
      projects: [{ maintainingTeam: team, contributors: [{ teamMemberRoles: [{ team }] }] }],
    });
    expect(TEAM.jobReferEmail).toBe('jobs@example.com');
    expect(JSON.stringify(await get('/nested', 'member'))).toContain('cc@example.com');
  });

  it('are left out on a route with no guard', async () => {
    expect(await get('/open', 'member')).toEqual({ ask: { team: { uid: 'team-1', name: 'Acme' } } });
  });

  it('are left out when a caller only sends the internal token or the mark to a public route', async () => {
    process.env.INTERNAL_AUTH_TOKEN = 'internal-test-token';
    for (const path of ['/team', '/open']) {
      const response = await request(server)
        .get(`${path}?isInternalService=true`)
        .set({ authorization: 'Bearer internal-test-token', isInternalService: 'true' })
        .expect(200);
      expect(response.text).not.toContain('example.com');
    }
    delete process.env.INTERNAL_AUTH_TOKEN;
  });

  it('an empty value and the other fields stay as they are', async () => {
    expect(await get('/empty')).toEqual({
      team: { uid: 'team-1', jobReferEmail: null, jobReferCcEmails: [], createdAt: '1970-01-01T00:00:00.000Z' },
      none: null,
    });
  });

  it('the app registers the step before the cache, which can answer without the steps after it', () => {
    const source = readFileSync(join(__dirname, '../app.module.ts'), 'utf8');
    const step = source.indexOf('useClass: ApplicationAddressInterceptor');
    expect(step).toBeGreaterThan(0);
    expect(step).toBeLessThan(source.indexOf('useClass: MyCacheInterceptor'));
  });
});
