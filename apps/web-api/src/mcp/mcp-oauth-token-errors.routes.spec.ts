jest.mock('axios', () => ({ __esModule: true, default: { isAxiosError: () => false } }));
jest.mock('./mcp-oauth.service', () => ({ McpOAuthService: class {} }));

import { BadRequestException, INestApplication, Module, UnauthorizedException } from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import request from 'supertest';
import { LogException } from '../filters/log-exception.filter';
import { McpOAuthController } from './mcp-oauth.controller';
import { McpOAuthService } from './mcp-oauth.service';

/**
 * LAB-3521: the global LogException rebuilds every error body as { statusCode, message } and drops `error`.
 * These requests go through the real filter chain, with LogException as the global filter as in app.module.ts.
 */
describe('MCP OAuth token error bodies (LAB-3521)', () => {
  let app: INestApplication;
  const oauth = { exchangeToken: jest.fn() };

  beforeAll(async () => {
    @Module({
      controllers: [McpOAuthController],
      providers: [
        { provide: McpOAuthService, useValue: oauth },
        { provide: APP_FILTER, useClass: LogException },
      ],
    })
    class TokenErrorsTestModule {}

    app = await NestFactory.create(TokenErrorsTestModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  it('returns HTTP 401 and error invalid_client', async () => {
    oauth.exchangeToken.mockRejectedValue(new UnauthorizedException({ error: 'invalid_client' }));
    const res = await request(app.getHttpServer())
      .post('/oauth/token')
      .send({ grant_type: 'refresh_token', refresh_token: 'mcp_rt_x', client_id: 'missing' })
      .expect(401);
    expect(res.body).toEqual({ error: 'invalid_client' });
  });

  it('returns HTTP 400 and error invalid_grant', async () => {
    oauth.exchangeToken.mockRejectedValue(new BadRequestException({ error: 'invalid_grant' }));
    const res = await request(app.getHttpServer())
      .post('/oauth/token')
      .send({ grant_type: 'refresh_token', refresh_token: 'mcp_rt_x', client_id: 'mcp_client_abc' })
      .expect(400);
    expect(res.body).toEqual({ error: 'invalid_grant' });
  });

  it('keeps the LogException body for other token errors', async () => {
    oauth.exchangeToken.mockRejectedValue(new BadRequestException('refresh_token is required'));
    const res = await request(app.getHttpServer())
      .post('/oauth/token')
      .send({ grant_type: 'refresh_token' })
      .expect(400);
    expect(res.body).toEqual({ statusCode: 400, message: 'refresh_token is required' });
  });
});
