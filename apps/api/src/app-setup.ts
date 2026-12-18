import { HttpStatus, type INestApplication, StandardSchemaValidationPipe } from '@nestjs/common';
import type { Express } from 'express';

/** Every route lives under /api/v1 (ARCHITECTURE §6.1), except the readiness probe. */
export const API_PREFIX = 'api/v1';

/**
 * HTTP settings that must be the same in production and in tests: main.ts and the Supertest
 * suites both call this, so tests exercise the real URL layout.
 */
export function configureApp(app: INestApplication): void {
  // Load balancers probe /health/ready at the root, so it stays outside the prefix.
  app.setGlobalPrefix(API_PREFIX, { exclude: ['health/ready'] });
  // Express announces itself with `X-Powered-By: Express`; don't tell clients what we run.
  const express: Express = app.getHttpAdapter().getInstance();
  express.disable('x-powered-by');
}

/**
 * Validates every parameter that declares a Zod schema (`@Body({ schema })`, `@Param`, `@Query`).
 * Invalid input is 422, not Nest's default 400 (ARCHITECTURE §6.1: "invalid input or an invalid
 * transition returns 422"). Registered as APP_PIPE in AppModule so the testing module sees it.
 */
export function createValidationPipe(): StandardSchemaValidationPipe {
  return new StandardSchemaValidationPipe({ errorHttpStatusCode: HttpStatus.UNPROCESSABLE_ENTITY });
}
