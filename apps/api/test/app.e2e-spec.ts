import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import type { Database } from '@resolveai/database';
import { configureApp } from './../src/app-setup.js';
import { AppModule } from './../src/app.module.js';
import { DATABASE } from './../src/database/database.constants.js';

// The real provider needs DATABASE_URL and a running PostgreSQL. This test checks HTTP wiring,
// so it uses a fake database that never connects. The identity resolver is NOT overridden: this
// is the production wiring, where nobody can be signed in until M2-2.
const fakeDatabase: Database = {
  db: {} as Database['db'],
  ping: async () => {},
  close: async () => {},
};

describe('API wiring (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DATABASE)
      .useValue(fakeDatabase)
      .compile();

    app = moduleFixture.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves the readiness probe at the root, outside /api/v1', async () => {
    await request(app.getHttpServer()).get('/health/ready').expect(200, { status: 'ok' });
    await request(app.getHttpServer()).get('/api/v1/health/ready').expect(404);
  });

  it('an unknown path under /api/v1 is 404 in the standard JSON shape', async () => {
    const response = await request(app.getHttpServer()).get('/api/v1').expect(404);
    expect(response.body).toEqual({ statusCode: 404, error: 'Not Found', message: 'Cannot GET /api/v1' });
  });

  // Outside the prefix, Nest's not-found handler doesn't run and Express answers with its own
  // small HTML page. Only /api reaches the API through the dev proxy, so the shape doesn't matter
  // here; it must still be a 404 that reveals nothing about the server.
  it.each(['/', '/app/isolation-test-a/context', '/api/v2/app/isolation-test-a/context'])(
    '%s outside /api/v1 is 404 with no stack trace',
    async (path) => {
      const response = await request(app.getHttpServer()).get(path).expect(404);
      // Stack-trace markers: "    at fn (file.js:1:2)" lines and file paths.
      for (const leak of [' at ', 'node_modules', '.js:', '.ts:']) expect(response.text).not.toContain(leak);
    },
  );

  it.each(['/health/ready', '/api/v1/app/isolation-test-a/context', '/api/v1/nope', '/'])(
    '%s sends no X-Powered-By header',
    async (path) => {
      const response = await request(app.getHttpServer()).get(path);
      expect(response.headers['x-powered-by']).toBeUndefined();
    },
  );

  it.each(['/api/v1/app/isolation-test-a/context', '/api/v1/portal/isolation-test-b/context'])(
    '%s answers 401: the production identity resolver signs nobody in',
    async (path) => {
      await request(app.getHttpServer()).get(path).expect(401, { statusCode: 401, message: 'Unauthorized' });
    },
  );
});
