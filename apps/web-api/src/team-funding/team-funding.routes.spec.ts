jest.mock('../guards/user-token-check.guard', () => ({
  OptionalUserTokenCheckGuard: class {
    canActivate() {
      return true;
    }
  },
}));
jest.mock('./team-funding-query.service', () => ({ TeamFundingQueryService: class {} }));

import { BadRequestException, ForbiddenException, INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { TeamFundingController } from './team-funding.controller';
import { TeamFundingQueryService } from './team-funding-query.service';

describe('team funding routes', () => {
  let app: INestApplication;
  const query = {
    getTeamFunding: jest.fn(async (uid: string) => ({ isOpen: false, isRecent: false, rounds: [], uid })),
    getTeamInvestments: jest.fn(async () => ({ page: 1, limit: 20, total: 0, items: [] })),
  };

  beforeAll(async () => {
    @Module({
      controllers: [TeamFundingController],
      providers: [{ provide: TeamFundingQueryService, useValue: query }],
    })
    class RoutesTestModule {}
    app = await NestFactory.create(RoutesTestModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => jest.clearAllMocks());

  it('GET /v1/teams/:uid/funding returns rounds', async () => {
    const res = await request(app.getHttpServer()).get('/v1/teams/t1/funding').expect(200);
    expect(res.body.uid).toBe('t1');
    expect(query.getTeamFunding).toHaveBeenCalledWith('t1', undefined);
  });

  it('GET /v1/teams/:uid/investments paginates with page and limit', async () => {
    await request(app.getHttpServer()).get('/v1/teams/f1/investments?page=2&limit=10').expect(200);
    expect(query.getTeamInvestments).toHaveBeenCalledWith('f1', { page: 2, limit: 10 }, undefined);
  });

  it('passes 403 for an L0 team', async () => {
    query.getTeamFunding.mockRejectedValueOnce(new ForbiddenException('Team is inactive'));
    const res = await request(app.getHttpServer()).get('/v1/teams/t-l0/funding').expect(403);
    expect(res.body.message).toBe('Team is inactive');
  });

  it('passes 400 for investments on a team that is not a fund', async () => {
    query.getTeamInvestments.mockRejectedValueOnce(
      new BadRequestException('Investments are available for fund teams only')
    );
    await request(app.getHttpServer()).get('/v1/teams/t1/investments').expect(400);
  });
});
