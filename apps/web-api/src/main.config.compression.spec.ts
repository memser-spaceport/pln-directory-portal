import { Controller, Get, INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { mainConfig } from './main.config';

const ROWS = Array.from({ length: 2000 }, (_, id) => ({ id, name: `Row ${id}` }));

@Controller()
class RowsController {
  @Get('rows')
  rows() {
    return ROWS;
  }

  @Get('row')
  row() {
    return ROWS[0];
  }
}

@Module({ controllers: [RowsController] })
class RowsModule {}

describe('the API sends large JSON answers packed (LAB-3835)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    // The options of `main.ts`.
    app = await NestFactory.create(RowsModule, { logger: false, bodyParser: false });
    mainConfig(app);
    // One port for all tests: supertest opens a new one per request, which another program can hold.
    await app.listen(0, '127.0.0.1');
  });
  afterAll(() => app.close());

  it('packs a large answer of a controller', async () => {
    const { headers, body } = await request(app.getHttpServer()).get('/rows').set('Accept-Encoding', 'gzip');
    expect(headers['content-encoding']).toBe('gzip');
    expect(Number(headers['content-length'])).toBeLessThan(JSON.stringify(ROWS).length / 4);
    expect(body).toEqual(ROWS);
  });

  it('keeps the CORS part of Vary', async () => {
    const { headers } = await request(app.getHttpServer()).get('/rows').set('Origin', 'http://localhost:4200');
    expect(headers.vary).toContain('Origin');
    expect(headers.vary).toContain('Accept-Encoding');
  });

  it('leaves a small answer as it is', async () => {
    const { headers, body } = await request(app.getHttpServer()).get('/row').set('Accept-Encoding', 'gzip');
    expect(headers['content-encoding']).toBeUndefined();
    expect(body).toEqual(ROWS[0]);
  });
});
