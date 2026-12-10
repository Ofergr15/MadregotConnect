import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VERCEL_CRON_FEATURE } from '@/lib/race-live/vercel-cron-gate';

/**
 * R12 follow-up: staff "pull now" (POST /api/admin/race-live/pull) — one raceLiveTick for one race,
 * behind race_live_vercel_cron (off → 404), staff only, errors returned as 500 with a code.
 */

const state: { enablements: unknown[]; enablementsError?: unknown } = { enablements: [] };
type TickOut = { races: number; polled: number; changed: number; pushed: number; errors: string[] };
const tick = vi.fn(async (_opts?: unknown): Promise<TickOut> => ({ races: 1, polled: 1, changed: 2, pushed: 1, errors: [] }));
let caller: { denied: Response | null; caller: { athleteId: string | null; email: string } };

function fakeDb() {
  return {
    from() {
      const result = () => ({ data: state.enablements, error: state.enablementsError ?? null });
      const q = { select: () => q, eq: async () => result(), in: async () => result() };
      return q;
    },
  };
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb() }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => caller }));
vi.mock('@/lib/race-live/server', async (orig) => ({
  ...(await orig<typeof import('@/lib/race-live/server')>()),
  raceLiveTick: (opts: unknown) => tick(opts),
}));

const { POST, resetPullCooldowns } = await import('@/app/api/admin/race-live/pull/route');

const req = (body: unknown) => new Request('http://localhost/api/admin/race-live/pull', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const flagOn = () => { state.enablements = [{ feature: VERCEL_CRON_FEATURE, scope_type: 'club', scope_id: '*', enabled: true }]; };
const staff = () => { caller = { denied: null, caller: { athleteId: 'coach-1', email: 'c@x' } }; };

beforeEach(() => {
  state.enablements = []; state.enablementsError = undefined;
  tick.mockClear();
  tick.mockImplementation(async () => ({ races: 1, polled: 1, changed: 2, pushed: 1, errors: [] }));
  resetPullCooldowns();
  staff();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

describe('POST /api/admin/race-live/pull — gate', () => {
  it('signed out → 401, the tick never runs', async () => {
    flagOn();
    caller = { denied: Response.json({ error: 'Unauthorized', code: 'unauthenticated' }, { status: 401 }), caller: { athleteId: null, email: '' } };
    const res = await POST(req({ eventId: 'valencia' }));
    expect(res.status).toBe(401);
    expect(tick).not.toHaveBeenCalled();
  });

  it('a member (not staff) → 403, the tick never runs', async () => {
    flagOn();
    caller = { denied: Response.json({ error: 'Staff access required', code: 'staff_required' }, { status: 403 }), caller: { athleteId: 'a1', email: 'a@x' } };
    const res = await POST(req({ eventId: 'valencia' }));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('staff_required');
    expect(tick).not.toHaveBeenCalled();
  });

  it('flag off → 404 with a code, the tick never runs', async () => {
    const res = await POST(req({ eventId: 'valencia' }));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('not_found');
    expect(tick).not.toHaveBeenCalled();
  });

  it('the flag read fails → 500 with a code (never treated as on or off)', async () => {
    state.enablementsError = { message: 'boom' };
    const res = await POST(req({ eventId: 'valencia' }));
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('flag_read_failed');
    expect(tick).not.toHaveBeenCalled();
  });

  it('no eventId → 400', async () => {
    flagOn();
    const res = await POST(req({}));
    expect(res.status).toBe(400);
    expect(tick).not.toHaveBeenCalled();
  });
});

describe('POST /api/admin/race-live/pull — the tick', () => {
  it('success → 200 with the tick result; the tick runs exactly once, for that event, forced', async () => {
    flagOn();
    const res = await POST(req({ eventId: 'valencia' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ races: 1, polled: 1, changed: 2, pushed: 1, errors: [] });
    expect(tick).toHaveBeenCalledTimes(1);
    expect(tick.mock.calls[0][0]).toMatchObject({ eventId: 'valencia', force: true });
  });

  it('the tick throws → 500 with a code and the error, logged', async () => {
    flagOn();
    tick.mockImplementation(async () => { throw new Error('feed down'); });
    const res = await POST(req({ eventId: 'valencia' }));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.code).toBe('race_live_tick_failed');
    expect(body.errors).toEqual(['feed down']);
    expect(console.error).toHaveBeenCalled();
  });

  it('the tick reports errors → 500 with a code and the errors (not swallowed)', async () => {
    flagOn();
    tick.mockImplementation(async () => ({ races: 1, polled: 0, changed: 0, pushed: 0, errors: ['feed_url missing'] }));
    const res = await POST(req({ eventId: 'valencia' }));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.code).toBe('race_live_tick_errors');
    expect(body.errors).toEqual(['feed_url missing']);
  });

  it('no active config for the event → 404 not_active', async () => {
    flagOn();
    tick.mockImplementation(async () => ({ races: 0, polled: 0, changed: 0, pushed: 0, errors: [] }));
    const res = await POST(req({ eventId: 'nope' }));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('not_active');
  });

  it('a second pull of the same event inside the cooldown → 429, the tick runs once', async () => {
    flagOn();
    expect((await POST(req({ eventId: 'valencia' }))).status).toBe(200);
    const again = await POST(req({ eventId: 'valencia' }));
    expect(again.status).toBe(429);
    expect((await again.json()).code).toBe('slow_down');
    expect(tick).toHaveBeenCalledTimes(1);
  });
});
