import { Body, Controller, type INestApplication, Post } from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { type OrganizationSlug, organizationSlugSchema } from '@resolveai/validation';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { configureApp, createValidationPipe } from './app-setup.js';

@Controller('echo')
class EchoController {
  @Post()
  echo(@Body('slug', { schema: organizationSlugSchema }) slug: OrganizationSlug) {
    return { slug };
  }
}

describe('configureApp and the validation pipe', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [EchoController],
      providers: [{ provide: APP_PIPE, useFactory: createValidationPipe }],
    }).compile();
    app = moduleRef.createNestApplication<INestApplication<App>>({ logger: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves routes under /api/v1 only', async () => {
    await request(app.getHttpServer()).post('/api/v1/echo').send({ slug: 'acme' }).expect(201, { slug: 'acme' });
    await request(app.getHttpServer()).post('/echo').send({ slug: 'acme' }).expect(404);
  });

  it('answers 422, not 400, for invalid input, with a message per problem', async () => {
    const response = await request(app.getHttpServer()).post('/api/v1/echo').send({ slug: 'A' }).expect(422);

    expect(response.body.statusCode).toBe(422);
    expect(response.body.error).toBe('Unprocessable Entity');
    expect(response.body.message).toEqual(expect.arrayContaining([expect.stringContaining('at least 3 characters')]));
  });

  it('answers 422 for a missing field', async () => {
    await request(app.getHttpServer()).post('/api/v1/echo').send({}).expect(422);
  });
});
