import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Database } from '@resolveai/database';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DATABASE } from './database.constants.js';
import { HealthController } from './health.controller.js';

const LEAKY_MESSAGE = 'connect failed for postgres://app:super-secret-password@db.internal:5432/resolveai';

function fakeDatabase(ping: Database['ping']): Database {
  return { db: {} as Database['db'], ping, close: vi.fn(async () => {}) };
}

async function startApp(database: Database): Promise<INestApplication<App>> {
  const moduleRef = await Test.createTestingModule({
    controllers: [HealthController],
    providers: [{ provide: DATABASE, useValue: database }],
  }).compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>({ logger: false });
  await app.init();
  return app;
}

describe('GET /health/ready', () => {
  let app: INestApplication<App> | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('returns 200 when the database answers', async () => {
    app = await startApp(fakeDatabase(async () => {}));
    await request(app.getHttpServer()).get('/health/ready').expect(200, { status: 'ok' });
  });

  it('returns 503 with no error details when the database fails', async () => {
    const error = Object.assign(new Error(LEAKY_MESSAGE), { code: 'ECONNREFUSED' });
    app = await startApp(fakeDatabase(async () => { throw error; }));

    const response = await request(app.getHttpServer()).get('/health/ready').expect(503);

    expect(response.body).toEqual({ status: 'unavailable' });
    expect(response.text).not.toContain('super-secret-password');
    expect(response.text).not.toContain('db.internal');
    expect(response.text).not.toContain('ECONNREFUSED');
  });
});
