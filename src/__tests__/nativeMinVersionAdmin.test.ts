import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseNativeMinVersion, safeAppleUpdateUrl, serializeNativeMinVersion } from '@/lib/native/min-version';

// r17: GET / PUT /api/admin/native-min-version — the update gate's row, admin only.

const h = vi.hoisted(() => ({
  caller: { isSuperUser: false, role: 'runner', roles: ['runner'] as string[], isStaff: false, athleteId: 'a1', email: 'x' },
  denied: null as Response | null,
  row: null as { value: string; updated_at: string } | null,
  upserts: [] as Array<Record<string, unknown>>,
  upsertError: null as unknown,
}));

vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: h.denied, caller: h.caller }),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      expect(table).toBe('app_settings');
      const q = {
        select: () => q,
        eq: (_c: string, key: string) => { expect(key).toBe('native_min_version'); return q; },
        maybeSingle: async () => ({ data: h.row, error: null }),
        upsert: async (row: Record<string, unknown>, opts: { onConflict: string }) => {
          expect(opts.onConflict).toBe('key');
          h.upserts.push(row);
          return { error: h.upsertError };
        },
      };
      return q;
    },
  }),
}));

import { GET, PUT } from '@/app/api/admin/native-min-version/route';

const put = (body: unknown) =>
  PUT(new Request('http://x/api/admin/native-min-version', { method: 'PUT', body: typeof body === 'string' ? body : JSON.stringify(body) }));
const get = () => GET(new Request('http://x/api/admin/native-min-version'));
const asAdmin = () => { h.caller = { ...h.caller, role: 'admin', roles: ['admin'] }; };

beforeEach(() => {
  h.caller = { isSuperUser: false, role: 'runner', roles: ['runner'], isStaff: false, athleteId: 'a1', email: 'x' };
  h.denied = null;
  h.row = null;
  h.upserts = [];
  h.upsertError = null;
});

describe('admin native-min-version', () => {
  it('no session → the session denial; a runner or a coach → 403, nothing written', async () => {
    h.denied = new Response('unauthorized', { status: 401 });
    expect((await get()).status).toBe(401);
    expect((await put({ min: '2.0' })).status).toBe(401);
    h.denied = null;
    for (const role of ['runner', 'coach']) {
      h.caller = { ...h.caller, role, roles: [role], isStaff: role === 'coach' };
      expect((await get()).status).toBe(403);
      expect((await put({ min: '2.0' })).status).toBe(403);
    }
    expect(h.upserts).toEqual([]);
  });

  it('admin role or super user writes the validated row', async () => {
    asAdmin();
    const res = await put({ min: ' 2.42.0 ', soft: '2.43', updateUrl: 'https://testflight.apple.com/join/AbC' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ gate: { minAppVersion: '2.42.0', softAppVersion: '2.43', updateUrl: 'https://testflight.apple.com/join/AbC' } });
    expect(h.upserts).toHaveLength(1);
    expect(h.upserts[0].key).toBe('native_min_version');
    expect(JSON.parse(String(h.upserts[0].value))).toEqual({ min: '2.42.0', soft: '2.43', updateUrl: 'https://testflight.apple.com/join/AbC' });

    h.caller = { ...h.caller, role: 'runner', roles: ['runner'], isSuperUser: true };
    expect((await put({ min: '2.50' })).status).toBe(200);
  });

  it('refuses junk and a soft version at or below the minimum', async () => {
    asAdmin();
    expect(await (await put({ min: 'latest' })).json()).toEqual({ error: 'bad-min' });
    expect(await (await put({ soft: '2.x' })).json()).toEqual({ error: 'bad-soft' });
    expect(await (await put({ updateUrl: 'https://evil.example/x' })).json()).toEqual({ error: 'bad-url' });
    expect(await (await put({ min: '2.42.0', soft: '2.42' })).json()).toEqual({ error: 'soft-below-min' });
    expect(await (await put({ min: '2.42.0', soft: '2.41.9' })).json()).toEqual({ error: 'soft-below-min' });
    expect((await put('not json')).status).toBe(400);
    expect((await put({ min: 'x'.repeat(4000) })).status).toBe(413);
    expect(h.upserts).toEqual([]);
  });

  it('all empty clears the row (the env applies again)', async () => {
    asAdmin();
    const res = await put({ min: '', soft: null });
    expect(await res.json()).toEqual({ gate: null });
    expect(h.upserts[0].value).toBe('{}');
  });

  it('GET answers the parsed row', async () => {
    asAdmin();
    h.row = { value: JSON.stringify({ min: '2.42.0', updateUrl: 'javascript:alert(1)' }), updated_at: '2026-12-01T10:00:00Z' };
    expect(await (await get()).json()).toEqual({ gate: { minAppVersion: '2.42.0' }, updatedAt: '2026-12-01T10:00:00Z' });
  });
});

describe('min-version rules', () => {
  it('only Apple https links', () => {
    expect(safeAppleUpdateUrl('https://apps.apple.com/app/id1')).toBe('https://apps.apple.com/app/id1');
    for (const bad of ['http://apps.apple.com/x', 'https://apps.apple.com.evil.example/x', 'https://u:p@apps.apple.com/x',
      'https://apps.apple.com:444/x', 'itms-beta://x', '', 42]) {
      expect(safeAppleUpdateUrl(bad)).toBeNull();
    }
  });

  it('parse and serialize agree', () => {
    const s = serializeNativeMinVersion({ min: '3.0', soft: '3.1', updateUrl: 'https://apps.apple.com/app/id9' });
    expect(s.ok && parseNativeMinVersion(s.value)).toEqual({ minAppVersion: '3.0', softAppVersion: '3.1', updateUrl: 'https://apps.apple.com/app/id9' });
    expect(parseNativeMinVersion('{}')).toBeNull();
    expect(parseNativeMinVersion(null)).toBeNull();
  });
});
