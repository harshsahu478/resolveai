import { Controller, Get, type INestApplication, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HttpErrorFilter } from './http-error.filter.js';

const LEAKY_MESSAGE = 'connect failed for postgres://app:super-secret-password@db.internal:5432/resolveai';

@Controller('boom')
class BoomController {
  @Get('driver')
  driver(): never {
    throw Object.assign(new Error(LEAKY_MESSAGE), { code: 'ECONNREFUSED' });
  }

  @Get('string')
  string(): never {
    // oxlint-disable-next-line no-throw-literal -- testing a non-Error throw on purpose
    throw LEAKY_MESSAGE;
  }

  @Get('not-found')
  notFound(): never {
    throw new NotFoundException();
  }

  @Get('custom')
  custom(): never {
    throw new ServiceUnavailableException({ status: 'unavailable' });
  }
}

describe('HttpErrorFilter', () => {
  let app: INestApplication<App>;
  const logged: string[] = [];

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation((message: unknown) => {
      logged.push(String(message));
    });
    const moduleRef = await Test.createTestingModule({
      controllers: [BoomController],
      providers: [{ provide: APP_FILTER, useClass: HttpErrorFilter }],
    }).compile();
    app = moduleRef.createNestApplication<INestApplication<App>>({ logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    logged.length = 0;
  });

  it('turns an unexpected error into a generic 500 with a request ID, leaking nothing', async () => {
    const response = await request(app.getHttpServer()).get('/boom/driver').expect(500);

    expect(response.body).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Internal server error',
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    for (const secret of ['super-secret-password', 'db.internal', 'ECONNREFUSED', 'stack']) {
      expect(response.text).not.toContain(secret);
    }
  });

  it('logs only the error class, its code and the same request ID', async () => {
    const response = await request(app.getHttpServer()).get('/boom/driver').expect(500);

    expect(logged).toEqual([`Unhandled Error (ECONNREFUSED) requestId=${response.body.requestId}`]);
  });

  it('handles a thrown non-Error the same way', async () => {
    const response = await request(app.getHttpServer()).get('/boom/string').expect(500);

    expect(response.text).not.toContain('super-secret-password');
    expect(logged).toEqual([`Unhandled string (unknown) requestId=${response.body.requestId}`]);
  });

  it('gives each failure its own request ID', async () => {
    const first = await request(app.getHttpServer()).get('/boom/driver');
    const second = await request(app.getHttpServer()).get('/boom/driver');
    expect(first.body.requestId).not.toBe(second.body.requestId);
  });

  it("keeps an HttpException's status and Nest's body, and logs nothing", async () => {
    await request(app.getHttpServer())
      .get('/boom/not-found')
      .expect(404, { statusCode: 404, message: 'Not Found' });
    expect(logged).toEqual([]);
  });

  it('keeps a body passed to an HttpException on purpose', async () => {
    await request(app.getHttpServer()).get('/boom/custom').expect(503, { status: 'unavailable' });
  });
});
