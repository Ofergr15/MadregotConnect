import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { eventsNeedingTick, VERCEL_CRON_FEATURE } from '@/lib/race-live/vercel-cron-gate';
import { FEATURES } from '@/lib/features/flags';

/**
 * R12: race-live polling moves from a GitHub Actions loop to a Vercel cron. A Vercel cron on a merged
 * branch runs in production, so the handler's gate is what keeps it off: GET (the Vercel cron) is a
 * no-op `{skipped}` unless `race_live_vercel_cron` is on club-wide AND a race window is open.
 */

type Rows = { enablements: unknown[]; configs: unknown[]; enablementsError?: unknown; configsError?: unknown };
const state: Rows = { enablements: [], configs: [] };
const tick = vi.fn(async () => ({ races: 1, polled: 1, changed: 0, pushed: 0, errors: [] as string[] }));

function fakeDb() {
  return {
    from(table: string) {
      const result = () => table === 'feature_enablements'
        ? { data: state.enablements, error: state.enablementsError ?? null }
        : { data: state.configs, error: state.configsError ?? null };
      const q = { select: () => q, eq: async () => result(), in: async () => result() };
      return q;
    },
  };
}

vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb() }));
vi.mock('@/lib/race-live/server', async (orig) => ({ ...(await orig<typeof import('@/lib/race-live/server')>()), raceLiveTick: () => tick() }));

const { GET, POST } = await import('@/app/api/cron/race-live/route');

const SECRET = 'test-cron-secret';
const req = (method: 'GET' | 'POST', auth?: string) =>
  new NextRequest('http://localhost/api/cron/race-live', { method, headers: auth ? { authorization: auth } : {} });
const flagOn = () => { state.enablements = [{ feature: VERCEL_CRON_FEATURE, scope_type: 'club', scope_id: '*', enabled: true }]; };
const iso = (ms: number) => new Date(ms).toISOString();
const openRace = () => { state.configs = [{ event_id: 'valencia', active: true, poll_from: iso(Date.now() - 3600e3), poll_to: iso(Date.now() + 3600e3) }]; };

beforeEach(() => {
  process.env.CRON_SECRET = SECRET;
  state.enablements = []; state.configs = []; state.enablementsError = undefined; state.configsError = undefined;
  tick.mockClear();
  tick.mockImplementation(async () => ({ races: 1, polled: 1, changed: 0, pushed: 0, errors: [] }));
});

describe('cron/race-live — auth', () => {
  it.each([
    ['missing', undefined],
    ['wrong', 'Bearer nope'],
    ['not a bearer', SECRET],
  ])('%s secret → 401 and nothing runs (GET and POST)', async (_n, auth) => {
    flagOn(); openRace();
    for (const handler of [GET, POST]) {
      const res = await handler(req(handler === GET ? 'GET' : 'POST', auth));
      expect(res.status).toBe(401);
      expect((await res.json()).code).toBe('unauthenticated');
    }
    expect(tick).not.toHaveBeenCalled();
  });

  it('CRON_SECRET unset on the server → 401 even with an empty bearer', async () => {
    delete process.env.CRON_SECRET;
    const res = await GET(req('GET', 'Bearer undefined'));
    expect(res.status).toBe(401);
    expect(tick).not.toHaveBeenCalled();
  });
});

describe('cron/race-live — the Vercel cron (GET) gate', () => {
  it('flag off (no row) → 200 {skipped: flag_off}, the poller is not called — even mid-race', async () => {
    openRace();
    const res = await GET(req('GET', `Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ skipped: 'flag_off' });
    expect(tick).not.toHaveBeenCalled();
  });

  it('flag explicitly off → skipped', async () => {
    state.enablements = [{ feature: VERCEL_CRON_FEATURE, scope_type: 'club', scope_id: '*', enabled: false }];
    openRace();
    expect(await (await GET(req('GET', `Bearer ${SECRET}`))).json()).toEqual({ skipped: 'flag_off' });
    expect(tick).not.toHaveBeenCalled();
  });

  it('an athlete-scope row does not turn the cron on (club scope only)', async () => {
    state.enablements = [{ feature: VERCEL_CRON_FEATURE, scope_type: 'athlete', scope_id: 'a1', enabled: true }];
    openRace();
    expect(await (await GET(req('GET', `Bearer ${SECRET}`))).json()).toEqual({ skipped: 'flag_off' });
  });

  it('flag on, no race window → 200 {skipped: no_race_window}', async () => {
    flagOn();
    state.configs = [{ event_id: 'later', active: true, poll_from: iso(Date.now() + 86400e3), poll_to: iso(Date.now() + 90000e3) }];
    const res = await GET(req('GET', `Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ skipped: 'no_race_window' });
    expect(tick).not.toHaveBeenCalled();
  });

  it('flag on + race window open → calls the poller and returns its result', async () => {
    flagOn(); openRace();
    const res = await GET(req('GET', `Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ races: 1, polled: 1, changed: 0, pushed: 0, errors: [], resultsFeed: [] });
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it('a tick that reports errors answers 500 (failures surface in the Vercel cron log)', async () => {
    flagOn(); openRace();
    tick.mockImplementation(async () => ({ races: 1, polled: 0, changed: 0, pushed: 0, errors: ['feed refused (429)'] }));
    const res = await GET(req('GET', `Bearer ${SECRET}`));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.code).toBe('race_live_tick_errors');
    expect(body.errors).toEqual(['feed refused (429)']);
  });

  it('a failed flag read is a 500, not a silent "off" and not a poll', async () => {
    state.enablementsError = { message: 'timeout', code: '57014' };
    const res = await GET(req('GET', `Bearer ${SECRET}`));
    expect(res.status).toBe(500);
    expect(tick).not.toHaveBeenCalled();
  });

  it('a failed config read is a 500', async () => {
    flagOn();
    state.configsError = { message: 'timeout', code: '57014' };
    const res = await GET(req('GET', `Bearer ${SECRET}`));
    expect(res.status).toBe(500);
    expect(tick).not.toHaveBeenCalled();
  });
});

describe('cron/race-live — POST (manual / GitHub dispatch) is unchanged', () => {
  it('runs the poller with the flag off', async () => {
    const res = await POST(req('POST', `Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    expect(tick).toHaveBeenCalledTimes(1);
  });
});

describe('eventsNeedingTick', () => {
  const now = Date.parse('2026-12-06T09:00:00Z');
  const cfg = (o: Partial<{ active: boolean; poll_from: string | null; poll_to: string | null }>) =>
    ({ event_id: 'e', active: true, poll_from: '2026-12-06T06:45:00Z', poll_to: '2026-12-06T14:00:00Z', ...o });
  it('inside the poll window', () => expect(eventsNeedingTick([cfg({})], now)).toEqual(['e']));
  it('inactive config never', () => expect(eventsNeedingTick([cfg({ active: false })], now)).toEqual([]));
  it('before the window', () => expect(eventsNeedingTick([cfg({ poll_from: '2026-12-06T10:00:00Z' })], now)).toEqual([]));
  it('after the window, before the purge deadline', () => expect(eventsNeedingTick([cfg({})], Date.parse('2026-12-07T10:00:00Z'))).toEqual([]));
  it('the day after the purge deadline (so LiveTrack links are deleted)', () => expect(eventsNeedingTick([cfg({})], Date.parse('2026-12-07T15:00:00Z'))).toEqual(['e']));
  it('long after the purge day', () => expect(eventsNeedingTick([cfg({})], Date.parse('2026-12-09T15:00:00Z'))).toEqual([]));
});

describe('wiring', () => {
  it('the flag is default off', () => expect(FEATURES[VERCEL_CRON_FEATURE].defaultEnabled).toBe(false));
  it('vercel.json schedules the route every minute', () => {
    const cfg = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8')) as { crons: Array<{ path: string; schedule: string }> };
    expect(cfg.crons).toContainEqual({ path: '/api/cron/race-live', schedule: '* * * * *' });
  });
  it('the GitHub workflow has no schedule and swallows no failure', () => {
    const wf = readFileSync(new URL('../../.github/workflows/race-live.yml', import.meta.url), 'utf8');
    expect(wf).not.toMatch(/^\s*schedule:/m);
    expect(wf).not.toContain('|| true');
    expect(wf).toContain('$APP_URL/api/cron/race-live');
  });
});
