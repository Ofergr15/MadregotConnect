import { describe, expect, it } from 'vitest';
import {
  apiError, CODE_SLUG, ERROR_CODES, errorBody, errorCodeForStatus, errorCodeOf,
  internalErrorBody, isErrorCode, type ErrorCode,
} from '@/lib/api-error';

/**
 * Behaviour of src/lib/api-error.ts itself. That the routes use it (and the catalogue's
 * stability) is errorCodeRatchet.test.ts's business.
 */

const CATALOGUE = Object.entries(ERROR_CODES) as [ErrorCode, number][];

describe('errorCodeForStatus', () => {
  it.each([
    [400, 'bad_request'], [422, 'bad_request'],
    [401, 'unauthenticated'],
    [403, 'forbidden'],
    [404, 'not_found'], [410, 'not_found'],
    [409, 'conflict'],
    [413, 'payload_too_large'],
    [429, 'rate_limited'],
    [500, 'internal'],
    [502, 'unavailable'], [503, 'unavailable'], [504, 'unavailable'],
  ])('%i → %s', (status, code) => {
    expect(errorCodeForStatus(status)).toBe(code);
  });

  it('puts an unlisted status in its class: 4xx is the caller, 5xx is the server', () => {
    expect(errorCodeForStatus(405)).toBe('bad_request');
    expect(errorCodeForStatus(499)).toBe('bad_request');
    expect(errorCodeForStatus(501)).toBe('internal');
    expect(errorCodeForStatus(599)).toBe('internal');
  });

  it('answers a generic code of the same status for every status in the catalogue', () => {
    for (const [, status] of CATALOGUE) {
      expect(ERROR_CODES[errorCodeForStatus(status)]).toBe(status);
    }
  });
});

describe('isErrorCode', () => {
  it('accepts every catalogue code', () => {
    for (const [code] of CATALOGUE) expect(isErrorCode(code)).toBe(true);
  });

  it.each(['no_plan', '', 'FORBIDDEN', ' forbidden', 'toString', 'constructor', '__proto__'])(
    'refuses the string %j', (v) => {
      expect(isErrorCode(v)).toBe(false);
    });

  it.each([null, undefined, 403, {}, ['forbidden']])('refuses the non-string %j', (v) => {
    expect(isErrorCode(v)).toBe(false);
  });
});

describe('errorBody', () => {
  it('derives the code from the status when none is given', () => {
    expect(errorBody(404, 'Run not found')).toEqual({ error: 'Run not found', code: 'not_found' });
  });

  it('keeps an explicit code over the status default', () => {
    expect(errorBody(403, 'Staff only', 'staff_required')).toEqual({ error: 'Staff only', code: 'staff_required' });
  });

  it('carries extra keys, falsy values included', () => {
    expect(errorBody(401, 'Wrong code', undefined, { left: 0, allowed: [] }))
      .toEqual({ error: 'Wrong code', code: 'unauthenticated', left: 0, allowed: [] });
  });

  it('never lets extra overwrite error or code, and does not mutate it', () => {
    const extra = { error: 'raw db text', code: 'spoofed', left: 1 };
    expect(errorBody(409, 'Changed', undefined, extra)).toEqual({ error: 'Changed', code: 'conflict', left: 1 });
    expect(extra).toEqual({ error: 'raw db text', code: 'spoofed', left: 1 });
  });
});

describe('apiError', () => {
  it('is a JSON response with the status and the body', async () => {
    const res = apiError(429, 'Slow down', undefined, { retryAfter: 30 });
    expect(res.status).toBe(429);
    expect(res.ok).toBe(false);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ error: 'Slow down', code: 'rate_limited', retryAfter: 30 });
  });

  it('keeps Hebrew text and an explicit code', async () => {
    const res = apiError(503, 'האפליקציה בתחזוקה', 'maintenance');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'האפליקציה בתחזוקה', code: 'maintenance' });
  });
});

describe('internalErrorBody', () => {
  it('has a fixed message by default and takes a fallback', () => {
    expect(internalErrorBody()).toEqual({ error: 'Internal error', code: 'internal' });
    expect(internalErrorBody('Could not load the week')).toEqual({ error: 'Could not load the week', code: 'internal' });
  });
});

describe('CODE_SLUG', () => {
  it('accepts every catalogue code and the route spellings clients already read', () => {
    for (const code of [...CATALOGUE.map(([c]) => c), 'no_plan', 'wrong-code', 'migration-pending', 'notFound', 'a1']) {
      expect(code).toMatch(CODE_SLUG);
    }
  });

  it.each(['', 'a', 'Forbidden', '42P01', '_x', 'not found', 'no.plan', 'no_plan\n'])('refuses %j', (v) => {
    expect(v).not.toMatch(CODE_SLUG);
  });

  it('is 2 to 41 characters long', () => {
    expect('a'.repeat(41)).toMatch(CODE_SLUG);
    expect('a'.repeat(42)).not.toMatch(CODE_SLUG);
  });
});

describe('errorCodeOf', () => {
  it("prefers the body's own code, catalogue or route-specific", () => {
    expect(errorCodeOf(403, { error: 'x', code: 'pending' })).toBe('pending');
    expect(errorCodeOf(404, { error: 'x', code: 'no_plan' })).toBe('no_plan');
  });

  it('falls back to the status when the body has no usable code', () => {
    expect(errorCodeOf(404, { error: 'gone' })).toBe('not_found');
    expect(errorCodeOf(500, { code: '42P01' })).toBe('internal');
    expect(errorCodeOf(401, { code: 401 })).toBe('unauthenticated');
    expect(errorCodeOf(409, { code: null })).toBe('conflict');
  });

  it.each([null, undefined, '', '<html>Bad gateway</html>', 0, []])('survives the non-object body %j', (body) => {
    expect(errorCodeOf(502, body)).toBe('unavailable');
  });

  it('round-trips what apiError sends', async () => {
    for (const [code, status] of CATALOGUE) {
      const res = apiError(status, 'x', code);
      expect(errorCodeOf(res.status, await res.json())).toBe(code);
    }
  });
});
