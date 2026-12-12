import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';
import { diagnosticRows, MAX_FRAMES } from '@/lib/client-diagnostics/payload';

// r17 item 9: POST /api/client-diagnostics (member) + GET /api/admin/client-diagnostics (staff).

const ATHLETE = '11111111-2222-4333-8444-555555555555';

const h = vi.hoisted(() => ({
  denied: null as Response | null,
  caller: { athleteId: '11111111-2222-4333-8444-555555555555', isStaff: false, isSuperUser: false } as Record<string, unknown>,
  staffDenied: null as Response | null,
  flagOn: true,
  inserts: [] as unknown[],
  insertError: null as unknown,
  listRows: [] as Array<Record<string, unknown>>,
  listCalls: [] as Array<[string, ...unknown[]]>,
}));

vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: h.denied, caller: h.caller }),
  requireStaffCaller: async () => ({ denied: h.staffDenied, caller: h.caller }),
}));
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async (key: string, id: string) => {
    expect(key).toBe('native_crash_reports');
    expect(id).toBe(h.caller.athleteId);
    return h.flagOn;
  },
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      expect(table).toBe('client_diagnostics');
      const q: Record<string, unknown> = {
        insert: async (rows: unknown) => { h.inserts.push(rows); return { error: h.insertError }; },
        select: (cols: string) => { h.listCalls.push(['select', cols]); return q; },
        order: (col: string) => { h.listCalls.push(['order', col]); return q; },
        eq: (col: string, v: unknown) => { h.listCalls.push(['eq', col, v]); return q; },
        range: async (from: number, to: number) => { h.listCalls.push(['range', from, to]); return { data: h.listRows.slice(from, to + 1), error: null }; },
      };
      return q;
    },
  }),
}));

import { POST } from '@/app/api/client-diagnostics/route';
import { GET } from '@/app/api/admin/client-diagnostics/route';

const crash = {
  v: 1, kind: 'diagnostic', app: '2.42.0', build: '512', os: '26.1', device: 'iPhone15,2', day: '2026-12-01',
  diagnostics: [{
    type: 'crash', exception: 'EXC_BAD_ACCESS', signal: 'SIGSEGV', terminationReason: 'Namespace SIGNAL: Code 11',
    binaryUUID: 'a1b2c3d4-e5f6-4789-abcd-ef0123456789', frames: [['Madregot', 123456], ['UIKitCore', 0]],
  }],
};
const post = (body: unknown) =>
  POST(new Request('http://x/api/client-diagnostics', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }));

let n = 0;
beforeEach(() => {
  // A fresh athlete per test so the per-athlete limiter never carries over.
  n += 1;
  h.caller = { athleteId: `11111111-2222-4333-8444-${String(n).padStart(12, '0')}`, isStaff: false, isSuperUser: false };
  h.denied = null;
  h.staffDenied = null;
  h.flagOn = true;
  h.inserts = [];
  h.insertError = null;
  h.listRows = [];
  h.listCalls = [];
});

describe('POST /api/client-diagnostics', () => {
  it('stores one row per diagnostic, stamped with the SESSION athlete, and matches the iOS contract', async () => {
    const res = await post({ ...crash, athleteId: 'someone-else', email: 'a@b.c' });
    expect(res.status).toBe(202);
    const body = await res.json();
    expectIosContract('client-diagnostics.post', body);
    expect(body).toEqual({ accepted: 1 });
    const [rows] = h.inserts as Array<Array<Record<string, unknown>>>;
    expect(rows).toEqual([{
      athlete_id: h.caller.athleteId, day: '2026-12-01', type: 'crash', app_version: '2.42.0', build: '512', os: '26.1',
      device: 'iPhone15,2', exception: 'EXC_BAD_ACCESS', signal: 'SIGSEGV', termination_reason: 'Namespace SIGNAL: Code 11',
      binary_uuid: 'A1B2C3D4-E5F6-4789-ABCD-EF0123456789', frames: [['Madregot', 123456], ['UIKitCore', 0]],
    }]);
    expect(JSON.stringify(rows)).not.toMatch(/someone-else|a@b\.c/);
  });

  it('no session → the session denial; view-as and no athlete row → 403; nothing stored', async () => {
    h.denied = new Response('unauthorized', { status: 401 });
    expect((await post(crash)).status).toBe(401);
    h.denied = null;
    h.caller = { ...h.caller, viewingAsBy: 'staff@x' };
    expect((await post(crash)).status).toBe(403);
    h.caller = { athleteId: null };
    expect((await post(crash)).status).toBe(403);
    expect(h.inserts).toEqual([]);
  });

  it('flag off → 404 before the body is read', async () => {
    h.flagOn = false;
    expect((await post('not json')).status).toBe(404);
    expect(h.inserts).toEqual([]);
  });

  it('size, shape and kind limits', async () => {
    expect((await post('x'.repeat(33 * 1024))).status).toBe(413);
    expect(await (await post('not json')).json()).toEqual({ error: 'bad-body' });
    expect(await (await post({ ...crash, v: 2 })).json()).toEqual({ error: 'bad-shape' });
    expect(await (await post({ ...crash, kind: 'metrics' })).json()).toEqual({ error: 'unsupported-kind' });
    expect(await (await post({ ...crash, diagnostics: [{ type: 'oops' }] })).json()).toEqual({ error: 'no-diagnostics' });
    expect(h.inserts).toEqual([]);
  });

  it('rate limit: 20 posts an hour per athlete', async () => {
    for (let i = 0; i < 20; i++) expect((await post(crash)).status).toBe(202);
    expect((await post(crash)).status).toBe(429);
  });

  it('table missing → 503 not-ready', async () => {
    h.insertError = { code: '42P01', message: 'relation does not exist' };
    expect((await post(crash)).status).toBe(503);
  });
});

describe('diagnosticRows — the allowlist', () => {
  it('drops free text and anything outside the patterns instead of storing it', () => {
    const r = diagnosticRows({
      v: 1, kind: 'diagnostic', app: 'Ofer’s build', build: 'abc', os: 'iPhone OS 26.1', device: 'Ofer’s iPhone', day: '2026-02-31',
      diagnostics: [{
        type: 'hang', exception: 'rm -rf', signal: 'SIGSEGV; drop', terminationReason: 'user ofer@example.com said <x>',
        binaryUUID: 'not-a-uuid', frames: [['/var/mobile/Containers/Data/Ofer/Madregot', 1], ['Madregot', -1], ['Madregot', 1.5], 'x', ['Madregot', 7]],
        note: 'free text',
      }],
    }, ATHLETE);
    expect(r).toEqual({ ok: true, rows: [{
      athlete_id: ATHLETE, day: null, type: 'hang', app_version: '', build: '', os: '', device: '',
      exception: null, signal: null, termination_reason: null, binary_uuid: null, frames: [['Madregot', 7]],
    }] });
  });

  it('caps at 5 diagnostics and 30 frames', () => {
    const many = Array.from({ length: 9 }, () => ({ type: 'cpu', frames: Array.from({ length: 50 }, (_, i) => ['Madregot', i]) }));
    const r = diagnosticRows({ ...crash, diagnostics: many }, ATHLETE);
    expect(r.ok && r.rows).toHaveLength(5);
    expect(r.ok && r.rows[0].frames).toHaveLength(MAX_FRAMES);
  });
});

describe('GET /api/admin/client-diagnostics', () => {
  const get = (qs = '') => GET(new Request(`http://x/api/admin/client-diagnostics${qs}`));
  const row = (id: number) => ({
    id, athlete_id: ATHLETE, received_at: `2026-12-01T10:00:${String(id).padStart(2, '0')}Z`, day: '2026-12-01', type: 'crash',
    app_version: '2.42.0', build: '512', os: '26.1', device: 'iPhone15,2', exception: null, signal: 'SIGABRT',
    termination_reason: null, binary_uuid: null, frames: [['Madregot', 1]],
  });

  it('staff only', async () => {
    h.staffDenied = new Response('forbidden', { status: 403 });
    expect((await get()).status).toBe(403);
    expect(h.listCalls).toEqual([]);
  });

  it('pages newest first with hasMore, filters validated', async () => {
    h.listRows = Array.from({ length: 5 }, (_, i) => row(i + 1));
    const body = await (await get('?limit=2&page=1&type=crash&app=2.42.0')).json();
    expect(body.page).toBe(1);
    expect(body.limit).toBe(2);
    expect(body.hasMore).toBe(true);
    expect(body.items.map((i: { id: number }) => i.id)).toEqual([3, 4]);
    expect(body.items[0]).toMatchObject({ athleteId: ATHLETE, appVersion: '2.42.0', signal: 'SIGABRT', frames: [['Madregot', 1]] });
    expect(h.listCalls).toContainEqual(['order', 'received_at']);
    expect(h.listCalls).toContainEqual(['eq', 'type', 'crash']);
    expect(h.listCalls).toContainEqual(['eq', 'app_version', '2.42.0']);
    expect(h.listCalls).toContainEqual(['range', 2, 4]);

    expect((await get('?type=drop')).status).toBe(400);
    expect((await get('?app=latest')).status).toBe(400);
    expect((await get('?athleteId=x')).status).toBe(400);
  });

  it('limit is clamped to 100', async () => {
    await get('?limit=5000');
    expect(h.listCalls).toContainEqual(['range', 0, 100]);
  });
});
