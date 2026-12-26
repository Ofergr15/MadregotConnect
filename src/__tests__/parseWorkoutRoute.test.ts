import { beforeEach, describe, expect, it, vi } from 'vitest';

const requireSession = vi.fn();
const parseWorkoutPlan = vi.fn();

vi.mock('@/lib/auth-session', () => ({
  requireSession: (...a: unknown[]) => requireSession(...a),
  authError: (r: { status: number; error: string }) => Response.json({ error: r.error }, { status: r.status }),
}));

vi.mock('@/lib/ai/parser', () => {
  class EmptyParseError extends Error {
    readonly code = 'empty_parse';
  }
  class ParseTimeoutError extends Error {
    readonly code = 'parse_timeout';
  }
  return { EmptyParseError, ParseTimeoutError, parseWorkoutPlan: (...a: unknown[]) => parseWorkoutPlan(...a) };
});

import { POST } from '@/app/api/parse-workout/route';
import { EmptyParseError, ParseTimeoutError } from '@/lib/ai/parser';

const post = (body: unknown) =>
  POST(new Request('http://localhost/api/parse-workout', { method: 'POST', body: JSON.stringify(body) }) as never);

beforeEach(() => {
  requireSession.mockReset();
  parseWorkoutPlan.mockReset();
  requireSession.mockResolvedValue({ ok: true, user: { isStaff: true } });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('POST /api/parse-workout', () => {
  it('passes the auth failure through without parsing', async () => {
    requireSession.mockResolvedValue({ ok: false, status: 401, error: 'Missing bearer token' });
    const res = await post({ text: 'x' });
    expect(res.status).toBe(401);
    expect(parseWorkoutPlan).not.toHaveBeenCalled();
  });

  it('refuses a non-staff member before spending model credits', async () => {
    requireSession.mockResolvedValue({ ok: true, user: { isStaff: false } });
    const res = await post({ text: 'x' });
    expect(res.status).toBe(403);
    expect(parseWorkoutPlan).not.toHaveBeenCalled();
  });

  it('400 when neither text nor image is sent', async () => {
    const res = await post({});
    expect(res.status).toBe(400);
    expect(parseWorkoutPlan).not.toHaveBeenCalled();
  });

  it('defaults the image media type to png and omits it for text', async () => {
    parseWorkoutPlan.mockResolvedValue({ workouts: [] });
    await post({ image: 'AAAA' });
    expect(parseWorkoutPlan).toHaveBeenLastCalledWith({ text: undefined, imageBase64: 'AAAA', imageMediaType: 'image/png' });
    await post({ text: 'run' });
    expect(parseWorkoutPlan).toHaveBeenLastCalledWith({ text: 'run', imageBase64: undefined, imageMediaType: undefined });
  });

  it('returns the parser result on success', async () => {
    parseWorkoutPlan.mockResolvedValue({ workouts: [{ id: 1 }] });
    const res = await post({ text: 'run' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ workouts: [{ id: 1 }] });
  });

  it.each([
    ['timeout', () => new ParseTimeoutError(), 504, 'parse_timeout'],
    ['empty', () => new EmptyParseError(), 422, 'empty_parse'],
    ['credits', () => Object.assign(new Error('Your credit balance is too low'), { status: 400 }), 402, 'insufficient_credits'],
    ['bad key', () => Object.assign(new Error('x'), { status: 401 }), 502, 'auth_error'],
    ['rate limit', () => Object.assign(new Error('x'), { status: 429 }), 503, 'rate_limited'],
    ['overloaded', () => Object.assign(new Error('x'), { status: 529 }), 503, 'rate_limited'],
  ])('maps %s to a coded status', async (_n, make, status, code) => {
    parseWorkoutPlan.mockRejectedValue(make());
    const res = await post({ text: 'run' });
    expect(res.status).toBe(status);
    expect((await res.json()).code).toBe(code);
  });

  it('a body that was cut is a 400 that quotes nothing of it', async () => {
    const res = await POST(new Request('http://localhost/api/parse-workout', { method: 'POST', body: '{"image":"SECRETPIECE' }) as never);
    expect(res.status).toBe(400);
    const said = await res.text();
    expect(JSON.parse(said).code).toBe('bad_body');
    expect(said).not.toContain('SECRET');
    expect(parseWorkoutPlan).not.toHaveBeenCalled();
  });

  it.each([['The PDF specified is password protected.', 'locked'], ['The PDF specified was not valid.', 'damaged']])('%s: the coach is told which', async (message, why) => {
    parseWorkoutPlan.mockRejectedValue(Object.assign(new Error(message), { status: 400 }));
    const res = await post({ image: 'AAAA' });
    expect([res.status, await res.json()]).toMatchObject([415, { code: 'unsupported_file', why }]);
  });

  it('falls back to 500 for anything else', async () => {
    parseWorkoutPlan.mockRejectedValue(new Error('boom'));
    const res = await post({ text: 'run' });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('boom');
  });
});
