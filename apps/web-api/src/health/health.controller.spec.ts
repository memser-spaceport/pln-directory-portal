import { CACHE_MANAGER, CacheModule, Global, INestApplication, Logger, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import supertest from 'supertest';
import { InternalServiceThrottlerGuard } from '../guards/internal-service-throttler.guard';
import { MyCacheInterceptor } from '../interceptors/cache.interceptor';
import { mainConfig } from '../main.config';
import { PrismaService } from '../shared/prisma.service';
import { HealthModule } from './health.module';

const LIMIT = 2;
const prisma = { $queryRaw: jest.fn() };

@Global()
@Module({ providers: [{ provide: PrismaService, useValue: prisma }], exports: [PrismaService] })
class DatabaseModule {}

/** The app-wide limit and cache as AppModule adds them. */
@Module({
  imports: [
    DatabaseModule,
    HealthModule,
    CacheModule.register({ isGlobal: true, ttl: 60 }),
    ThrottlerModule.forRoot({ ttl: 60, limit: LIMIT }),
  ],
  providers: [
    { provide: APP_GUARD, useClass: InternalServiceThrottlerGuard },
    { provide: APP_INTERCEPTOR, useClass: MyCacheInterceptor },
  ],
})
class ProbeModule {}

describe('health routes (LAB-3824)', () => {
  let app: INestApplication;

  beforeEach(async () => {
    prisma.$queryRaw.mockReset().mockResolvedValue([{ '?column?': 1 }]);
    app = await NestFactory.create(ProbeModule, { logger: false });
    mainConfig(app);
    await app.listen(0, '127.0.0.1');
  });

  afterEach(() => app.close());

  const get = (path: string) => supertest(app.getHttpServer()).get(path);

  it('GET /health/live answers 200 with a constant body and no sign-in', async () => {
    const response = await get('/health/live');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
    expect(response.headers['cache-control']).toContain('no-store');
  });

  it('GET /health/live does not ask the database, so it answers while the database hangs', async () => {
    prisma.$queryRaw.mockReturnValue(new Promise(() => undefined));
    expect((await get('/health/live')).status).toBe(200);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('GET /health/live does not ask the cache, which is Redis on a pod', async () => {
    const cache = app.get(CACHE_MANAGER, { strict: false });
    const read = jest.spyOn(cache, 'get');
    const write = jest.spyOn(cache, 'set');
    await get('/health/live');
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('GET /health/live is not throttled', async () => {
    for (let call = 0; call < LIMIT + 3; call++) expect((await get('/health/live')).status).toBe(200);
  });

  it('GET /health/live writes no log line', async () => {
    const spies = [
      jest.spyOn(console, 'log'),
      jest.spyOn(console, 'error'),
      jest.spyOn(Logger.prototype, 'log'),
      jest.spyOn(Logger.prototype, 'warn'),
      jest.spyOn(Logger.prototype, 'error'),
    ];
    await get('/health/live');
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it('GET /health still asks the database, on every call', async () => {
    const first = await get('/health');
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      status: 'ok',
      info: { prisma: { status: 'up' } },
      error: {},
      details: { prisma: { status: 'up' } },
    });
    await get('/health');
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('GET /health is 503 when the database fails', async () => {
    prisma.$queryRaw.mockRejectedValue(new Error('down'));
    expect((await get('/health')).status).toBe(503);
  });
});
