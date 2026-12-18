import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import type { Database } from '@resolveai/database';
import { AppModule } from './../src/app.module.js';
import { DATABASE } from './../src/database/database.constants.js';

// The real provider needs DATABASE_URL and a running PostgreSQL. This test checks HTTP wiring,
// so it uses a fake database that never connects.
const fakeDatabase: Database = {
  db: {} as Database['db'],
  ping: async () => {},
  close: async () => {},
};

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DATABASE)
      .useValue(fakeDatabase)
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Hello World!');
  });

  afterEach(async () => {
    await app.close();
  });
});
