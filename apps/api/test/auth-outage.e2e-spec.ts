// The auth provider cannot verify tokens (M2-5; ARCHITECTURE §6.3): authenticated requests answer
// 503, not 401 or 500, and nothing that does not need the provider is affected. The provider is a
// stub that never checks real tokens. No token, cookie or key appears in any assertion or message.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Database } from '@resolveai/database';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { configureApp } from './../src/app-setup.js';
import { AppModule } from './../src/app.module.js';
import { AUTH_CONFIG } from './../src/auth/auth-config.js';
import { AUTH_PROVIDER, type AuthProvider, AuthUnavailableError } from './../src/auth/auth-provider.js';
import { DATABASE } from './../src/database/database.constants.js';

const fakeDatabase: Database = {
  db: {} as Database['db'],
  ping: async () => {},
  close: async () => {},
};

const WEB_ORIGIN = 'http://localhost:5173';
const STALE_COOKIE = '__Host-ra_access=stale-cookie-value';
const UNAVAILABLE = { statusCode: 503, error: 'Service Unavailable', message: 'Authentication is not available' };

describe('auth provider outage (e2e)', () => {
  let app: INestApplication<App>;
  const verifyAccessToken = vi.fn<AuthProvider['verifyAccessToken']>();
  const signIn = vi.fn<AuthProvider['signIn']>(async () => 'invalid_credentials');
  const provider = { verifyAccessToken, signIn } as unknown as AuthProvider;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(fakeDatabase)
      .overrideProvider(AUTH_PROVIDER)
      .useValue(provider)
      .overrideProvider(AUTH_CONFIG)
      .useValue({ webOrigin: WEB_ORIGIN, csrfSecret: Buffer.alloc(32, 9) })
      .compile();
    app = moduleFixture.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  describe('while the provider is down', () => {
    beforeEach(() => {
      verifyAccessToken.mockReset().mockRejectedValue(new AuthUnavailableError());
    });

    it.each([
      '/api/v1/auth/session',
      '/api/v1/organizations',
      '/api/v1/app/isolation-test-a/context',
      '/api/v1/portal/isolation-test-b/context',
    ])('GET %s with an access cookie is 503, not 401 or 500', async (path) => {
      await http().get(path).set('Cookie', STALE_COOKIE).expect(503, UNAVAILABLE);
    });

    it('requests with no access cookie are still 401: the provider is never asked', async () => {
      await http().get('/api/v1/auth/session').expect(401);
      await http().get('/api/v1/app/isolation-test-a/context').expect(401);
      expect(verifyAccessToken).not.toHaveBeenCalled();
    });

    it('the CSRF Origin check still comes first: a wrong Origin is 403, without asking the provider', async () => {
      await http()
        .post('/api/v1/auth/sign-out')
        .set('Origin', 'http://evil.localhost:5173')
        .set('Cookie', STALE_COOKIE)
        .expect(403);
      expect(verifyAccessToken).not.toHaveBeenCalled();
    });

    it('GET /health/ready does not depend on the provider', async () => {
      await http().get('/health/ready').set('Cookie', STALE_COOKIE).expect(200, { status: 'ok' });
      expect(verifyAccessToken).not.toHaveBeenCalled();
    });

    it('POST sign-in with a stale access cookie does not resolve the cookie: it is 401 from the credentials, not 503', async () => {
      await http()
        .post('/api/v1/auth/sign-in')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', STALE_COOKIE)
        .send({ email: 'person@example.test', password: 'a wrong password' })
        .expect(401);
      expect(verifyAccessToken).not.toHaveBeenCalled();
    });

    it('sign-out with an access cookie is 503: CsrfGuard cannot tell whether a session exists', async () => {
      // The guard fails before the controller runs, so the cookies are not cleared in this case
      // (the user can retry). Not asserted either way: this only pins the status.
      await http().post('/api/v1/auth/sign-out').set('Origin', WEB_ORIGIN).set('Cookie', STALE_COOKIE).expect(503, UNAVAILABLE);
    });
  });

  describe('when the provider answers normally', () => {
    it('an invalid token is still 401, not 503', async () => {
      verifyAccessToken.mockReset().mockResolvedValue(null);
      await http().get('/api/v1/auth/session').set('Cookie', STALE_COOKIE).expect(401);
      await http().get('/api/v1/app/isolation-test-a/context').set('Cookie', STALE_COOKIE).expect(401);
      expect(verifyAccessToken).toHaveBeenCalled();
    });
  });
});
