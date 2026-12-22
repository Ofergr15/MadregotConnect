import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildTimeline,
  israelDaysOf,
  parseWindow,
  routeSourceRegex,
  type DiagnosticRow,
  type ServerErrorRow,
  type TraceRow,
} from '@/lib/trace/timeline';

// TRACE-SPEC §4a: GET /api/admin/session-trace and its pure merge.

const ATHLETE = '11111111-2222-4333-8444-555555555555';
const L1 = 'aaaaaaaa-1111-4222-8333-444455556666';

const tr = (over: Partial<TraceRow>): TraceRow => ({
  id: Math.random().toString(36), kind: 'screen_view', route: 'feed', message: null, app_version: null,
  created_at: '2026-12-22T08:00:10.000Z', client_at: '2026-12-22T08:00:00.000Z', seq: 0, launch_id: L1,
  method: null, status: null, duration_ms: null, request_id: null, build: null, flags: null, ...over,
});
const group = (over: Partial<ServerErrorRow>): ServerErrorRow => ({
  fingerprint: 'fp1', day: '2026-12-22', source: '/api/athletes/[id]/prs', error_name: 'Error', message: 'boom',
  count: 3, first_seen: '2026-12-22T07:00:00.000Z', last_seen: '2026-12-22T09:00:00.000Z', sample_request_id: null, ...over,
});

describe('parseWindow', () => {
  const NOW = Date.parse('2026-12-22T10:00:00.000Z');
  it('defaults to the last 2 h', () => {
    expect(parseWindow(null, null, NOW)).toEqual({ ok: true, from: '2026-12-22T08:00:00.000Z', to: '2026-12-22T10:00:00.000Z' });
  });
  it('at most 24 h, from before to, parseable', () => {
    expect(parseWindow('2026-12-20T00:00:00Z', '2026-12-22T00:00:00Z', NOW)).toEqual({ ok: false, error: 'window-too-long' });
    expect(parseWindow('2026-12-22T09:00:00Z', '2026-12-22T08:00:00Z', NOW)).toEqual({ ok: false, error: 'bad-window' });
    expect(parseWindow('x', null, NOW)).toEqual({ ok: false, error: 'bad-from' });
    expect(parseWindow(null, 'y', NOW)).toEqual({ ok: false, error: 'bad-to' });
  });
  it('Israel days of a window crossing local midnight', () => {
    expect(israelDaysOf('2026-12-21T21:00:00.000Z', '2026-12-21T23:00:00.000Z')).toEqual(['2026-12-21', '2026-12-22']);
  });
});

describe('routeSourceRegex', () => {
  it('matches the Next pattern and a concrete path, not a longer one', () => {
    const re = routeSourceRegex('/api/athletes/:id/prs');
    expect(re.test('/api/athletes/[id]/prs')).toBe(true);
    expect(re.test('/api/athletes/123/prs')).toBe(true);
    expect(re.test('/api/athletes/123/prs/x')).toBe(false);
    expect(re.test('Error fetching plans')).toBe(false);
  });
});

describe('buildTimeline', () => {
  it('orders by time then seq, and groups launches with version + build', () => {
    const t = buildTimeline({
      trace: [
        tr({ kind: 'action', route: 'feed-like', client_at: '2026-12-22T08:00:01.000Z', seq: 2 }),
        tr({ kind: 'app_version', route: null, app_version: '2.45.1', build: '512', seq: 0 }),
        tr({ kind: 'screen_view', route: 'feed', seq: 1 }),
      ],
      web: [], diagnostics: [], serverErrors: [],
    });
    expect(t.items.map((i) => i.kind)).toEqual(['app_version', 'screen_view', 'action']);
    expect(t.launches).toEqual([{ launchId: L1, appVersion: '2.45.1', build: '512', firstAt: '2026-12-22T08:00:00.000Z' }]);
    expect(t.items.every((i) => i.message === null)).toBe(true);
  });

  it('merges web errors and diagnostics (diagnostics marked approximate)', () => {
    const web: TraceRow[] = [tr({ kind: 'error', route: '/dashboard', message: 'TypeError', created_at: '2026-12-22T08:30:00.000Z', client_at: null, seq: null, launch_id: null })];
    const diagnostics: DiagnosticRow[] = [{ id: 1, received_at: '2026-12-22T08:10:00.000Z', day: '2026-12-21', type: 'crash', app_version: '2.45.1', build: '512', exception: 'EXC_BAD_ACCESS', signal: 'SIGSEGV', termination_reason: null }];
    const t = buildTimeline({ trace: [tr({})], web, diagnostics, serverErrors: [] });
    expect(t.items.map((i) => [i.source, i.kind, i.approx])).toEqual([
      ['trace', 'screen_view', false], ['diagnostic', 'crash', true], ['web', 'error', false],
    ]);
    expect(t.items[1].message).toBe('EXC_BAD_ACCESS · SIGSEGV');
  });

  it('attaches server error groups to a failed call: exact by request id, else route + Israel day + time span', () => {
    const t = buildTimeline({
      trace: [
        tr({ kind: 'api_result', route: '/api/athletes/:id/prs', method: 'GET', status: 500, request_id: 'req-123456' }),
        tr({ kind: 'api_result', route: '/api/athletes/:id/prs', method: 'GET', status: 200, seq: 1 }),
      ],
      web: [], diagnostics: [],
      serverErrors: [
        group({ fingerprint: 'exact', source: 'something else', sample_request_id: 'req-123456', count: 1 }),
        group({ fingerprint: 'route' }),
        group({ fingerprint: 'other-day', day: '2026-12-21' }),
        group({ fingerprint: 'too-late', first_seen: '2026-12-22T09:30:00.000Z', last_seen: '2026-12-22T09:40:00.000Z' }),
      ],
    });
    expect(t.items[0].serverErrors?.map((m) => [m.fingerprint, m.match])).toEqual([['exact', 'exact'], ['route', 'route_day']]);
    expect(t.items[1].serverErrors).toBeUndefined();
  });

  it('minStatus keeps only failed calls of the trace (plus web errors and diagnostics); kinds filters; limit truncates', () => {
    const trace = [
      tr({}), tr({ kind: 'api_result', route: '/api/x', method: 'GET', status: 200, seq: 1 }),
      tr({ kind: 'api_result', route: '/api/x', method: 'GET', status: 404, seq: 2 }),
    ];
    const web = [tr({ kind: 'blank', route: '/', client_at: null, seq: null, launch_id: null })];
    expect(buildTimeline({ trace, web, diagnostics: [], serverErrors: [], minStatus: 400 }).items.map((i) => i.status ?? i.kind))
      .toEqual([404, 'blank']);
    expect(buildTimeline({ trace, web, diagnostics: [], serverErrors: [], kinds: ['screen_view'] }).items).toHaveLength(1);
    const cut = buildTimeline({ trace, web, diagnostics: [], serverErrors: [], limit: 2 });
    expect(cut.items).toHaveLength(2);
    expect(cut.truncated).toBe(true);
  });
});

// ── the route ───────────────────────────────────────────────────────────────

const h = vi.hoisted(() => ({
  caller: { athleteId: 'me', isStaff: true, isSuperUser: false, roles: ['admin'] } as Record<string, unknown>,
  admin: true,
  answers: {} as Record<string, { data: unknown; error: unknown }>,
  calls: [] as Array<{ table: string; ops: unknown[][] }>,
}));

vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }),
}));
vi.mock('@/lib/auth/roles', () => ({ hasRole: (_c: unknown, role: string) => role === 'admin' && h.admin }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const call = { table, ops: [] as unknown[][] };
      h.calls.push(call);
      const key = () => (table === 'client_events'
        ? (call.ops.find((o) => o[0] === 'in')?.[2] as string[]).includes('screen_view') ? 'trace' : 'web'
        : table);
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in', 'gte', 'lte', 'order', 'range']) q[m] = (...a: unknown[]) => { call.ops.push([m, ...a]); return q; };
      q.maybeSingle = async () => h.answers[table] ?? { data: null, error: null };
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve(h.answers[key()] ?? { data: [], error: null }).then(ok);
      return q;
    },
  }),
}));

import { GET } from '@/app/api/admin/session-trace/route';

const get = (qs: string) => GET(new Request(`http://x/api/admin/session-trace?${qs}`));

beforeEach(() => {
  h.caller = { athleteId: 'me', isStaff: true, isSuperUser: false };
  h.admin = true;
  h.calls = [];
  h.answers = {
    athletes: { data: { id: ATHLETE, name: 'Synthetic Tester' }, error: null },
    trace: { data: [tr({ client_at: '2026-12-22T08:00:00.000Z' }), tr({ kind: 'api_result', route: '/api/athletes/:id/prs', method: 'GET', status: 503, seq: 1, client_at: '2026-12-22T08:00:05.000Z' })], error: null },
    web: { data: [], error: null },
    client_diagnostics: { data: [], error: null },
    server_error_groups: { data: [group({})], error: null },
  };
});

const W = `athleteId=${ATHLETE}&from=2026-12-22T07:30:00.000Z&to=2026-12-22T09:00:00.000Z`;

describe('GET /api/admin/session-trace', () => {
  it('owner + admin only: a coach (staff, not admin) gets 403', async () => {
    h.admin = false;
    const res = await get(W);
    expect(res.status).toBe(403);
    expect(h.calls).toEqual([]);
  });

  it('the owner (super user) without the admin role is allowed', async () => {
    h.admin = false;
    h.caller = { athleteId: 'me', isStaff: true, isSuperUser: true };
    expect((await get(W)).status).toBe(200);
  });

  it('answers the merged timeline, no-store, and reads only this athlete', async () => {
    const res = await get(W);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body.ready).toEqual({ trace: true, web: true, diagnostics: true, serverErrors: true });
    expect(body.athlete).toEqual({ id: ATHLETE, name: 'Synthetic Tester' });
    expect(body.window).toEqual({ from: '2026-12-22T07:30:00.000Z', to: '2026-12-22T09:00:00.000Z' });
    expect(body.items.map((i: { kind: string }) => i.kind)).toEqual(['screen_view', 'api_result']);
    expect(body.items[1].serverErrors[0]).toMatchObject({ match: 'route_day', source: '/api/athletes/[id]/prs' });
    expect(body.launches).toHaveLength(1);
    for (const c of h.calls.filter((c) => c.table === 'client_events' || c.table === 'client_diagnostics')) {
      expect(c.ops).toContainEqual(['eq', 'athlete_id', ATHLETE]);
    }
    expect(h.calls.find((c) => c.table === 'server_error_groups')?.ops).toContainEqual(['in', 'day', ['2026-12-22']]);
  });

  it('graceful when migration 459 is not applied: ready.trace false, the rest still answers', async () => {
    h.answers.trace = { data: null, error: { code: '42703', message: 'column client_events.client_at does not exist' } };
    h.answers.web = { data: [tr({ kind: 'error', route: '/x', message: 'boom', created_at: '2026-12-22T08:00:00.000Z', client_at: null })], error: null };
    const res = await get(W);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ready.trace).toBe(false);
    expect(body.ready.web).toBe(true);
    expect(body.items.map((i: { kind: string }) => i.kind)).toEqual(['error']);
  });

  it('bad params are 400s; an unknown athlete is a 404', async () => {
    expect((await get('athleteId=nope')).status).toBe(400);
    expect((await get(`${W}&minStatus=abc`)).status).toBe(400);
    expect((await get(`${W}&kinds=screen_view,secret`)).status).toBe(400);
    expect((await get(`athleteId=${ATHLETE}&from=2026-12-20T00:00:00Z&to=2026-12-22T00:00:00Z`)).status).toBe(400);
    h.answers.athletes = { data: null, error: null };
    expect((await get(W)).status).toBe(404);
  });

  it('minStatus=400 keeps only the failed call', async () => {
    const body = await (await get(`${W}&minStatus=400`)).json();
    expect(body.items.map((i: { status: number }) => i.status)).toEqual([503]);
  });
});
