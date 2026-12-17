import { readConfig } from './config.js';

const SECRET = 'super-secret-password';
const VALID_URL = `postgres://app:${SECRET}@localhost:5432/resolveai`;

describe('readConfig', () => {
  it('accepts a postgres URL and defaults PORT to 3000', () => {
    expect(readConfig({ DATABASE_URL: VALID_URL })).toEqual({ port: 3000, databaseUrl: VALID_URL });
  });

  it('accepts the postgresql:// scheme and an explicit PORT', () => {
    const url = 'postgresql://app:pw@localhost/resolveai';
    expect(readConfig({ DATABASE_URL: url, PORT: '4000' })).toEqual({ port: 4000, databaseUrl: url });
  });

  it('requires DATABASE_URL', () => {
    expect(() => readConfig({})).toThrow('DATABASE_URL is required');
    expect(() => readConfig({ DATABASE_URL: '' })).toThrow('DATABASE_URL is required');
  });

  it('rejects a non-postgres URL without echoing it', () => {
    const url = `mysql://app:${SECRET}@localhost/resolveai`;
    expect(() => readConfig({ DATABASE_URL: url })).toThrow('DATABASE_URL must start with postgres://');
    expect(() => readConfig({ DATABASE_URL: url })).not.toThrow(SECRET);
  });

  it('rejects an unparseable URL without echoing it', () => {
    const raw = `not a url ${SECRET}`;
    expect(() => readConfig({ DATABASE_URL: raw })).toThrow('DATABASE_URL is not a valid URL');
    expect(() => readConfig({ DATABASE_URL: raw })).not.toThrow(SECRET);
  });

  it.each(['0', '65536', '3.5', 'abc'])('rejects PORT=%s', (port) => {
    expect(() => readConfig({ DATABASE_URL: VALID_URL, PORT: port })).toThrow('PORT must be an integer');
  });
});
