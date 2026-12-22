import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLIENT_EVENT_KINDS,
  CLIENT_EVENTS_MAX_BYTES,
  MAX_TRACE_BATCH,
  TRACE_EVENT_KINDS,
  TRACE_ROWS_PER_DAY,
  sanitiseEvents,
  sanitiseTraceEvents,
  templateApiRoute,
} from '@/lib/bugs/client-events';
import { FEATURES } from '@/lib/features/flags';

// TRACE-SPEC T1: the tester trace kinds on POST /api/client-events (flag native_trace).

const NOW = Date.parse('2026-12-22T10:00:00.000Z');
const LAUNCH = '7f3a1b2c-1111-4222-8333-444455556666';

describe('trace kinds are a separate allow-list', () => {
  it('detector kinds are unchanged and never overlap the trace kinds', () => {
    expect([...CLIENT_EVENT_KINDS]).toEqual(['error', 'api_error', 'blank', 'form_abandon', 'boot']);
    expect(TRACE_EVENT_KINDS.filter((k) => (CLIENT_EVENT_KINDS as readonly string[]).includes(k))).toEqual([]);
  });
  it('sanitiseEvents still ignores trace kinds, sanitiseTraceEvents ignores detector kinds', () => {
    const body = { events: [{ kind: 'screen_view', screen: 'feed' }, { kind: 'error', message: 'x', route: '/' }] };
    expect(sanitiseEvents(body).map((e) => e.kind)).toEqual(['error']);
    expect(sanitiseTraceEvents(body, NOW).map((e) => e.kind)).toEqual(['screen_view']);
  });
  it('native_trace is a flag row, default off', () => {
    expect(FEATURES.native_trace.defaultEnabled).toBe(false);
  });
});

describe('templateApiRoute: the server re-templates every path', () => {
  it.each([
    ['api/athletes/7f3a1b2c-1111-4222-8333-444455556666/prs', '/api/athletes/:id/prs'],
    ['/api/runs/12345?token=abc#x', '/api/runs/:id'],
    ['/api/plans/2026-12-22', '/api/plans/:id'],
    ['/api/people/dana@example.com', '/api/people/:id'],
    ['/api/people/דנה', '/api/people/:id'],
    ['/api/people/Dana', '/api/people/:id'],
    ['/api/admin/client-diagnostics', '/api/admin/client-diagnostics'],
    ['/api/athletes/:id/prs', '/api/athletes/:id/prs'],
  ])('%s → %s', (raw, out) => expect(templateApiRoute(raw)).toBe(out));
  it('only our api', () => {
    for (const raw of ['https://sentry.io/api/1', '/dashboard/x', 'apix/y', '/api/', '', null, 3]) {
      expect(templateApiRoute(raw)).toBeNull();
    }
  });
});

describe('sanitiseTraceEvents: rules 1–4', () => {
  const one = (e: Record<string, unknown>) => sanitiseTraceEvents({ events: [e] }, NOW);

  it('screen_view / action: a fixed code, message always null, identity keys never read', () => {
    const [s] = one({ kind: 'screen_view', screen: 'mgmt.people', at: '2026-12-22T09:59:00.000Z', seq: 4, launch: LAUNCH, athleteId: 'x', email: 'a@b.c', name: 'Dana', message: 'free text' });
    expect(s).toEqual({
      kind: 'screen_view', route: 'mgmt.people', message: null, app_version: null, client_at: '2026-12-22T09:59:00.000Z',
      seq: 4, launch_id: LAUNCH, method: null, status: null, duration_ms: null, request_id: null, build: null, flags: null,
    });
    expect(JSON.stringify(s)).not.toMatch(/Dana|a@b\.c|free text/);
    expect(one({ kind: 'action', action: 'academy-note-:id' })[0].route).toBe('academy-note-:id');
    expect(one({ kind: 'action', action: 'Free Text!' })).toEqual([]);
    expect(one({ kind: 'action', action: 'x'.repeat(65) })).toEqual([]);
    expect(one({ kind: 'screen_view' })).toEqual([]);
  });

  it('api_result: templated route, method enum, bounded ints, safe request id', () => {
    const [a] = one({ kind: 'api_result', route: 'api/athletes/123/prs?x=1', method: 'get', status: 503, ms: 812, rid: 'req_abc-123', body: { secret: 1 } });
    expect(a).toMatchObject({ route: '/api/athletes/:id/prs', method: 'GET', status: 503, duration_ms: 812, request_id: 'req_abc-123', message: null });
    expect(JSON.stringify(a)).not.toContain('secret');
    expect(one({ kind: 'api_result', route: '/api/x', method: 'TRACE', status: 200 })).toEqual([]);
    expect(one({ kind: 'api_result', route: '/api/x', method: 'GET', status: 600 })).toEqual([]);
    expect(one({ kind: 'api_result', route: '/dashboard', method: 'GET', status: 200 })).toEqual([]);
    const [b] = one({ kind: 'api_result', route: '/api/x', method: 'POST', status: 0, ms: 999_999, rid: 'bad id with spaces' });
    expect(b).toMatchObject({ status: 0, duration_ms: null, request_id: null });
  });

  it('flag_snapshot keeps only real feature keys, sorted, unique', () => {
    const [f] = one({ kind: 'flag_snapshot', on: ['native_trace', 'not_a_flag', 'club_v2', 'native_trace', 42] });
    expect(f.flags).toEqual(['club_v2', 'native_trace']);
    expect(one({ kind: 'flag_snapshot', on: 'native_trace' })).toEqual([]);
  });

  it('app_version: version shape-checked (required), build digits only', () => {
    expect(one({ kind: 'app_version', version: '2.45.1', build: '512' })[0]).toMatchObject({ app_version: '2.45.1', build: '512' });
    expect(one({ kind: 'app_version', version: '2.45.1', build: '512a' })[0].build).toBeNull();
    expect(one({ kind: 'app_version', version: 'latest' })).toEqual([]);
  });

  it('at is clamped to [now − 48 h, now + 5 min]; launch must be a uuid; seq a non-negative int', () => {
    const now = new Date(NOW).toISOString();
    expect(one({ kind: 'screen_view', screen: 'feed', at: '2026-12-19T10:00:00.000Z' })[0].client_at).toBe(now);
    expect(one({ kind: 'screen_view', screen: 'feed', at: '2026-12-22T10:10:00.000Z' })[0].client_at).toBe(now);
    expect(one({ kind: 'screen_view', screen: 'feed', at: 'yesterday' })[0].client_at).toBe(now);
    expect(one({ kind: 'screen_view', screen: 'feed', at: '2026-12-22T10:04:00.000Z' })[0].client_at).toBe('2026-12-22T10:04:00.000Z');
    expect(one({ kind: 'screen_view', screen: 'feed', launch: 'dana' })[0].launch_id).toBeNull();
    expect(one({ kind: 'screen_view', screen: 'feed', seq: -1 })[0].seq).toBeNull();
  });

  it('reads at most MAX_TRACE_BATCH events', () => {
    const events = Array.from({ length: 80 }, () => ({ kind: 'screen_view', screen: 'feed' }));
    expect(sanitiseTraceEvents({ events }, NOW)).toHaveLength(MAX_TRACE_BATCH);
    expect(MAX_TRACE_BATCH).toBe(50);
    expect(CLIENT_EVENTS_MAX_BYTES).toBe(64 * 1024);
  });
});

// ── the route ───────────────────────────────────────────────────────────────

const h = vi.hoisted(() => ({
  caller: { athleteId: 'a', isStaff: false, isSuperUser: false } as Record<string, unknown>,
  flagOn: true,
  flagCalls: 0,
  inserts: [] as Array<Array<Record<string, unknown>>>,
  insertError: null as unknown,
  count: 0,
  countError: null as unknown,
  countFilters: [] as unknown[][],
}));

vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }),
}));
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async (key: string, id: string) => {
    expect(key).toBe('native_trace');
    expect(id).toBe(h.caller.athleteId);
    h.flagCalls += 1;
    return h.flagOn;
  },
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      expect(table).toBe('client_events');
      const q: Record<string, unknown> = {
        insert: async (rows: Array<Record<string, unknown>>) => { h.inserts.push(rows); return { error: h.insertError }; },
        select: () => q,
        eq: (...a: unknown[]) => { h.countFilters.push(['eq', ...a]); return q; },
        in: (...a: unknown[]) => { h.countFilters.push(['in', ...a]); return q; },
        gte: (...a: unknown[]) => { h.countFilters.push(['gte', ...a]); return q; },
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ count: h.count, error: h.countError }).then(ok),
      };
      return q;
    },
  }),
}));

import { POST } from '@/app/api/client-events/route';

const post = (body: unknown) =>
  POST(new Request('http://x/api/client-events', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }));
const screens = (n: number) => ({ events: Array.from({ length: n }, (_, i) => ({ kind: 'screen_view', screen: 'feed', seq: i, launch: LAUNCH })) });

let n = 0;
beforeEach(() => {
  n += 1; // a fresh athlete per test: the limiter and the flag cache never carry over
  h.caller = { athleteId: `11111111-2222-4333-8444-${String(n).padStart(12, '0')}`, isStaff: false, isSuperUser: false };
  h.flagOn = true;
  h.flagCalls = 0;
  h.inserts = [];
  h.insertError = null;
  h.count = 0;
  h.countError = null;
  h.countFilters = [];
});

describe('POST /api/client-events, trace kinds', () => {
  it('flag on: stores trace rows stamped with the SESSION athlete, message null', async () => {
    const res = await post({ events: [
      { kind: 'screen_view', screen: 'feed', athleteId: 'someone-else' },
      { kind: 'api_result', route: '/api/runs/42', method: 'GET', status: 500, ms: 10 },
    ] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stored: 2, dropped: 0 });
    expect(h.inserts).toHaveLength(1);
    for (const r of h.inserts[0]) {
      expect(r.athlete_id).toBe(h.caller.athleteId);
      expect(r.message).toBeNull();
    }
    expect(h.inserts[0][1].route).toBe('/api/runs/:id');
  });

  it('flag off: trace rows are dropped silently; detector kinds behave as before', async () => {
    h.flagOn = false;
    const res = await post({ events: [{ kind: 'screen_view', screen: 'feed' }, { kind: 'error', message: 'boom', route: '/x?t=1' }] });
    expect(await res.json()).toEqual({ stored: 1, dropped: 1 });
    expect(h.inserts).toHaveLength(1);
    expect(h.inserts[0]).toEqual([{ kind: 'error', route: '/x', message: 'boom', app_version: null, athlete_id: h.caller.athleteId }]);
  });

  it('a detector-only batch never asks for the flag', async () => {
    await post({ events: [{ kind: 'boot', appVersion: '2.45.0' }] });
    expect(h.flagCalls).toBe(0);
  });

  it('the flag answer is cached per athlete (one resolution for many POSTs)', async () => {
    await post(screens(1));
    await post(screens(1));
    await post(screens(1));
    expect(h.flagCalls).toBe(1);
  });

  it('over 64 KB → 413 payload_too_large, nothing stored', async () => {
    const res = await post({ events: [{ kind: 'screen_view', screen: 'feed', pad: 'x'.repeat(CLIENT_EVENTS_MAX_BYTES) }] });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ stored: 0, error: 'payload_too_large' });
    expect(h.inserts).toEqual([]);
  });

  it('bad JSON is still a quiet 200', async () => {
    const res = await post('{nope');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stored: 0 });
  });

  it('20 trace POSTs a minute per athlete; the 21st is {stored:0, limited:true} with 200', async () => {
    for (let i = 0; i < 20; i += 1) expect((await (await post(screens(1))).json()).stored).toBe(1);
    const res = await post(screens(1));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stored: 0, dropped: 1, limited: true });
  });

  it('5,000 trace rows a day per athlete: the count is per athlete, trace kinds, last 24 h; trims to the room left', async () => {
    h.count = TRACE_ROWS_PER_DAY - 3;
    const res = await post(screens(10));
    expect(await res.json()).toEqual({ stored: 3, dropped: 7, limited: true });
    expect(h.inserts[0]).toHaveLength(3);
    expect(h.countFilters).toContainEqual(['eq', 'athlete_id', h.caller.athleteId]);
    expect(h.countFilters).toContainEqual(['in', 'kind', [...TRACE_EVENT_KINDS]]);
    expect(h.countFilters.some((f) => f[0] === 'gte' && f[1] === 'created_at')).toBe(true);
  });

  it('a failed count is treated as full, not as unlimited', async () => {
    h.countError = { message: 'timeout' };
    expect(await (await post(screens(2))).json()).toEqual({ stored: 0, dropped: 2, limited: true });
    expect(h.inserts).toEqual([]);
  });

  it('migration 459 unapplied: {stored:0, storageMissing:true}, still 200', async () => {
    h.insertError = { code: '42703', message: 'column "client_at" does not exist' };
    const res = await post(screens(2));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stored: 0, dropped: 2, storageMissing: true });
  });
});
