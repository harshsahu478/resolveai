import { errorCode } from './error-code.js';

describe('errorCode', () => {
  it('reads the code from the error itself', () => {
    expect(errorCode(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBe('ECONNREFUSED');
  });

  it('reads the code from the cause when the error is wrapped (as Drizzle does)', () => {
    const cause = Object.assign(new Error('connect failed'), { code: '28P01' });
    expect(errorCode(new Error('Failed query: select 1', { cause }))).toBe('28P01');
  });

  it.each([undefined, null, 'text', new Error('no code'), { code: '' }, { code: 42 }])(
    'returns "unknown" when there is no string code (%s)',
    (error) => {
      expect(errorCode(error)).toBe('unknown');
    },
  );
});
