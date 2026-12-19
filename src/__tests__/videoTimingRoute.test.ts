import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

/** POST /api/photos/video-timing — member-only log sink that clamps and whitelists every field. */

const requireMember = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireMember: (r: Request) => requireMember(r),
}));

const { POST } = await import('@/app/api/photos/video-timing/route');

const post = (body: unknown, headers: Record<string, string> = {}, raw?: string) =>
  POST(new Request('http://x/api/photos/video-timing', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: raw ?? JSON.stringify(body),
  }));

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  requireMember.mockReset().mockResolvedValue(null);
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => log.mockRestore());

const logged = () => JSON.parse(String(log.mock.calls[0][1]));

describe('POST /api/photos/video-timing', () => {
  it('returns the gate response and logs nothing for a non-member', async () => {
    requireMember.mockResolvedValue(new Response(null, { status: 401 }));
    const res = await post({ event: 'start', id: 'abc' });
    expect(res.status).toBe(401);
    expect(log).not.toHaveBeenCalled();
  });

  it('400s on an unparseable body', async () => {
    const res = await post(null, {}, '{not json');
    expect(res.status).toBe(400);
    expect(log).not.toHaveBeenCalled();
  });

  it('400s when the event or id is missing or not allowed', async () => {
    expect((await post({ id: 'abc' })).status).toBe(400);
    expect((await post({ event: 'start' })).status).toBe(400);
    expect((await post({ event: 'explode', id: 'abc' })).status).toBe(400);
    expect((await post({ event: 'start', id: 42 })).status).toBe(400);
    expect(log).not.toHaveBeenCalled();
  });

  it('204s and logs one clamped, whitelisted line', async () => {
    const res = await post(
      {
        event: 'start', id: 'x'.repeat(100), how: 'swipe', path: 'copy', firstFrameMs: 999_999_999,
        preloaded: true, height: 1080.6, watchedS: -5, stalls: 'many', stallMs: 12.4, v: 'v'.repeat(40),
        email: 'someone@example.com',
      },
      { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)' },
    );
    expect(res.status).toBe(204);
    expect(log).toHaveBeenCalledTimes(1);
    const line = logged();
    expect(line).toEqual({
      event: 'start', id: 'x'.repeat(64), how: 'swipe', path: 'copy', firstFrameMs: 120_000,
      preloaded: true, height: 1081, watchedS: 0, stalls: null, stallMs: 12, phone: 'ios', v: 'v'.repeat(16),
    });
    expect(JSON.stringify(line)).not.toContain('example.com');
  });

  it('nulls unknown enum values and detects the phone from the user agent', async () => {
    await post({ event: 'leave', id: 'a', how: 'teleport', path: 'cdn', preloaded: 'yes' }, { 'user-agent': 'Mozilla/5.0 (Linux; Android 14)' });
    expect(logged()).toMatchObject({ event: 'leave', how: null, path: null, preloaded: null, phone: 'android' });
    log.mockClear();
    await post({ event: 'leave', id: 'a' });
    expect(logged().phone).toBe('other');
  });
});
