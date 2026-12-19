import { readConfig } from './config.js';

const SECRET = 'super-secret-password';
const VALID_URL = `postgres://app:${SECRET}@localhost:5432/resolveai`;
const CSRF_HEX = 'ab'.repeat(32);
const BASE = { DATABASE_URL: VALID_URL, WEB_ORIGIN: 'http://localhost:5173', CSRF_SECRET: CSRF_HEX };

describe('readConfig', () => {
  it('accepts a postgres URL and defaults PORT to 3000', () => {
    expect(readConfig(BASE)).toEqual({
      port: 3000,
      databaseUrl: VALID_URL,
      webOrigin: 'http://localhost:5173',
      csrfSecret: Buffer.from(CSRF_HEX, 'hex'),
    });
  });

  it('accepts the postgresql:// scheme and an explicit PORT', () => {
    const url = 'postgresql://app:pw@localhost/resolveai';
    expect(readConfig({ ...BASE, DATABASE_URL: url, PORT: '4000' })).toMatchObject({ port: 4000, databaseUrl: url });
  });

  it('requires DATABASE_URL', () => {
    expect(() => readConfig({ ...BASE, DATABASE_URL: undefined })).toThrow('DATABASE_URL is required');
    expect(() => readConfig({ ...BASE, DATABASE_URL: '' })).toThrow('DATABASE_URL is required');
  });

  it('rejects a non-postgres URL without echoing it', () => {
    const url = `mysql://app:${SECRET}@localhost/resolveai`;
    expect(() => readConfig({ ...BASE, DATABASE_URL: url })).toThrow('DATABASE_URL must start with postgres://');
    expect(() => readConfig({ ...BASE, DATABASE_URL: url })).not.toThrow(SECRET);
  });

  it('rejects an unparseable URL without echoing it', () => {
    const raw = `not a url ${SECRET}`;
    expect(() => readConfig({ ...BASE, DATABASE_URL: raw })).toThrow('DATABASE_URL is not a valid URL');
    expect(() => readConfig({ ...BASE, DATABASE_URL: raw })).not.toThrow(SECRET);
  });

  it.each(['0', '65536', '3.5', 'abc'])('rejects PORT=%s', (port) => {
    expect(() => readConfig({ ...BASE, PORT: port })).toThrow('PORT must be an integer');
  });

  it('accepts an https origin with a port', () => {
    expect(readConfig({ ...BASE, WEB_ORIGIN: 'https://app.example.com:8443' }).webOrigin).toBe(
      'https://app.example.com:8443',
    );
  });

  it('requires WEB_ORIGIN', () => {
    expect(() => readConfig({ ...BASE, WEB_ORIGIN: undefined })).toThrow('WEB_ORIGIN is required');
  });

  it.each([
    ['a trailing slash', 'http://localhost:5173/', 'must be an origin only'],
    ['a path', 'http://localhost:5173/app', 'must be an origin only'],
    ['uppercase letters (browsers send lowercase)', 'http://LOCALHOST:5173', 'must be an origin only'],
    ['another scheme', 'ftp://localhost', 'must start with http://'],
    ['no scheme', 'localhost:5173', 'must start with http://'],
    ['garbage', 'not a url', 'not a valid URL'],
  ])('rejects a WEB_ORIGIN with %s', (_reason, origin, message) => {
    expect(() => readConfig({ ...BASE, WEB_ORIGIN: origin })).toThrow(message);
  });

  it('requires CSRF_SECRET', () => {
    expect(() => readConfig({ ...BASE, CSRF_SECRET: undefined })).toThrow('CSRF_SECRET is required');
  });

  it.each([
    ['31 bytes', 'ab'.repeat(31)],
    ['non-hex characters', 'zz'.repeat(32)],
    ['an odd number of hex digits', `${'ab'.repeat(32)}a`],
  ])('rejects a CSRF_SECRET with %s, without echoing it', (_reason, secret) => {
    expect(() => readConfig({ ...BASE, CSRF_SECRET: secret })).toThrow('CSRF_SECRET must be at least 32 bytes');
    expect(() => readConfig({ ...BASE, CSRF_SECRET: secret })).not.toThrow(secret);
  });
});
