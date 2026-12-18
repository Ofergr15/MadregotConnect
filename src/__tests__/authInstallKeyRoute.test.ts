import { beforeEach, describe, expect, it, vi } from 'vitest';

/** POST /api/auth/install-key — parks the caller's own login; only the hash is stored. Synthetic data. */

const s = {
  auth: { ok: true } as any,
  inserts: [] as Record<string, any>[],
  insertError: null as unknown,
};

vi.mock('@/lib/auth-session', () => ({
  requireSession: vi.fn(async () => s.auth),
  authError: (r: { status: number; error: string }) =>
    new Response(JSON.stringify({ error: r.error }), { status: r.status }),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => ({
      insert: async (row: Record<string, any>) => {
        s.inserts.push({ table, ...row });
        return { error: s.insertError };
      },
    }),
  }),
}));

import { POST } from '@/app/api/auth/install-key/route';
import { challengeFor } from '@/lib/auth/login-handoff';
import { INSTALL_KEY_TTL_MS } from '@/lib/auth/install-key';

const call = () => POST(new Request('http://x/api/auth/install-key', { method: 'POST' }));

beforeEach(() => {
  s.auth = { ok: true, user: { email: 'member@example.test', athleteId: 'a-1' } };
  s.inserts = [];
  s.insertError = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('install-key route', () => {
  it('refuses a request without a session', async () => {
    s.auth = { ok: false, status: 401, error: 'unauthorized' };
    expect((await call()).status).toBe(401);
    expect(s.inserts).toHaveLength(0);
  });

  it('answers 400 when the session has no athlete or email', async () => {
    s.auth = { ok: true, user: { email: 'member@example.test', athleteId: null } };
    expect((await call()).status).toBe(400);
    s.auth = { ok: true, user: { email: '', athleteId: 'a-1' } };
    expect((await call()).status).toBe(400);
    expect(s.inserts).toHaveLength(0);
  });

  it('stores only the challenge hash, for the caller, with the TTL, and returns the verifier', async () => {
    const before = Date.now();
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { verifier } = await res.json();
    expect(typeof verifier).toBe('string');
    const row = s.inserts[0];
    expect(row.table).toBe('login_handoffs');
    expect(row.auth_email).toBe('member@example.test');
    expect(row.challenge).toBe(await challengeFor(verifier));
    expect(JSON.stringify(row)).not.toContain(verifier);
    const expires = Date.parse(row.expires_at);
    expect(expires).toBeGreaterThanOrEqual(before + INSTALL_KEY_TTL_MS - 1000);
    expect(expires).toBeLessThanOrEqual(Date.now() + INSTALL_KEY_TTL_MS + 1000);
  });

  it('issues a fresh verifier every call', async () => {
    const a = (await (await call()).json()).verifier;
    const b = (await (await call()).json()).verifier;
    expect(a).not.toBe(b);
  });

  it('answers 503 and no verifier when the insert fails', async () => {
    s.insertError = { message: 'down' };
    const res = await call();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'unavailable' });
  });
});
