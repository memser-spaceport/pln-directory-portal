jest.mock('axios', () => ({ __esModule: true, default: { post: jest.fn() } }));
// The `ai` / `@ai-sdk/*` packages ship untranspiled ESM that this jest config can't parse.
jest.mock('ai', () => ({ generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  openai: Object.assign(jest.fn(), { responses: jest.fn(), tools: { webSearchPreview: jest.fn() } }),
}));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
// cheerio and open-graph-scraper load undici, which needs web globals the jest node environment lacks.
jest.mock('cheerio', () => ({}));
jest.mock('open-graph-scraper', () => jest.fn());
jest.mock('p-limit', () => ({ __esModule: true, default: () => (fn: () => unknown) => fn() }));

import { INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
// Members first: the contract schemas import each other in a cycle.
import { MembersService } from '../members/members.service';
import { APPROVED_CREATOR_WHERE } from './listed-project-where';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';

// GET /v1/projects and /v1/projects/filters through the real controller and service.

const prisma: any = {
  project: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
  team: { findMany: jest.fn(async () => []) },
  ask: { findMany: jest.fn(async () => []) },
  $transaction: jest.fn((queries) => Promise.all(queries)),
};

describe('the status query param of the project endpoints', () => {
  let app: INestApplication;
  let service: ProjectsService;
  const get = (path: string) => request(app.getHttpServer()).get(path);
  const where = () => prisma.project.findMany.mock.calls[0][0].where;

  beforeAll(async () => {
    const members = Object.create(MembersService.prototype);
    service = new ProjectsService(
      prisma,
      members,
      { error: jest.fn() } as never,
      {} as never,
      { formatAskFilterResponse: () => [] } as never,
      {} as never
    );
    @Module({ controllers: [ProjectsController], providers: [{ provide: ProjectsService, useValue: service }] })
    class ProjectsTestModule {}
    app = await NestFactory.create(ProjectsTestModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => jest.clearAllMocks());

  describe.each(['/v1/projects', '/v1/projects/filters'])('%s', (path) => {
    it.each([
      ['ACTIVE', 'ACTIVE'],
      ['inactive', 'INACTIVE'],
    ])('status=%s returns only those projects', async (value, status) => {
      await get(`${path}?status=${value}`).expect(200);
      expect(where().AND).toContainEqual({ status });
      expect(where().AND).toContainEqual({ isDeleted: false });
    });

    it.each(['', '?status=ALL'])('returns both statuses for "%s"', async (query) => {
      await get(`${path}${query}`).expect(200);
      expect(JSON.stringify(where())).not.toContain('"status"');
    });

    it('answers 400 for an unknown status', async () => {
      await get(`${path}?status=archived`).expect(400);
      expect(prisma.project.findMany).not.toHaveBeenCalled();
    });

    it('combines with the other filters', async () => {
      await get(`${path}?status=INACTIVE&tags=AI&lookingForFunding=true`).expect(200);
      expect(where().AND).toContainEqual({ status: 'INACTIVE' });
      expect(where().AND).toContainEqual({ lookingForFunding: true });
      expect(JSON.stringify(where())).toContain('"AI"');
    });
  });

  it('keeps projects of an unapproved creator out of the inactive list', async () => {
    await get('/v1/projects?status=INACTIVE').expect(200);
    expect(where()).toMatchObject(APPROVED_CREATOR_WHERE);
  });

  it('filters the focus-area counts and ignores an unknown value there', () => {
    expect(service.buildProjectFilter({ status: 'INACTIVE' }).AND).toContainEqual({ status: 'INACTIVE' });
    expect(JSON.stringify(service.buildProjectFilter({ status: 'archived' }))).not.toContain('archived');
  });
});
