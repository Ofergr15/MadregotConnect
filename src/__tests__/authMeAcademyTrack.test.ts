import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Item 152: GET /api/auth/me?setup=1 answers `academyTrack` — the CALLER's own athletes.academy_track (migration 411),
 * for the label on their own profile. Optional: absent when not in the academy, viewed by an admin, or not
 * read; null for under-21 (no label at all). The real requireSession + route run; only the JWT check and the DB are faked.
 */
const ME = '00000000-0000-4000-8000-0000000000c1';
const EMAIL = 'noa@example.com';
let row: Record<string, unknown>;
let trackRead: 'ok' | 'missing' | 'throws' = 'ok';
let byForm = false;
let asked: Array<{ cols: string; id: unknown }> = [];

vi.mock('@/lib/auth/local-jwt', async (orig) => ({
  ...(await orig<object>()),
  verifyAccessTokenLocally: async () => ({ kind: 'valid', email: EMAIL }),
}));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (k: string) => k === 'academy_track_from_form' && byForm }));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => undefined }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from() {
      let cols = '';
      let id: unknown;
      const chain: Record<string, unknown> = {};
      for (const m of ['order', 'limit', 'in', 'is', 'or', 'ilike', 'neq', 'update']) chain[m] = () => chain;
      chain.eq = (c: string, v: unknown) => { if (c === 'id') id = v; return chain; };
      chain.select = (c?: string) => { cols = c || ''; return chain; };
      const answer = async () => {
        if (/\bacademy_track\b/.test(cols)) {
          asked.push({ cols, id });
          if (trackRead === 'throws') throw new Error('connection lost');
          if (trackRead === 'missing') return { data: null, error: { code: '42703', message: 'column athletes.academy_track does not exist' } };
        }
        return { data: row, error: null };
      };
      chain.maybeSingle = answer;
      chain.single = answer;
      chain.then = (r: (v: unknown) => unknown) => Promise.resolve({ data: [row], error: null }).then(r);
      return chain;
    },
  }),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';

const { clearSessionCache } = await import('@/lib/auth-session');
const { GET } = await import('@/app/api/auth/me/route');

const b64 = (s: string) => Buffer.from(s).toString('base64url');
const token = () => `${b64(JSON.stringify({ alg: 'ES256', kid: 'k1' }))}.${b64(JSON.stringify({ email: EMAIL, exp: Math.floor(Date.now() / 1000) + 3600 }))}.sig`;
const me = async (query = '?setup=1') => {
  clearSessionCache();
  const res = await GET(new Request(`http://x/api/auth/me${query}`, { headers: { authorization: `Bearer ${token()}` } }));
  expect(res.status).toBe(200);
  return res.json() as Promise<Record<string, unknown>>;
};

beforeEach(() => {
  trackRead = 'ok';
  byForm = false;
  asked = [];
  row = {
    id: ME, name: 'Noa', email: EMAIL, role: 'runner', extra_roles: [], group_id: 'g1', status: 'active', approved: true,
    is_youth: false, is_academy: true, first_seen_at: '2026-12-01T00:00:00Z', is_story_editor: false, apple_sub: null,
    academy_track: 'online',
  };
});

describe('GET /api/auth/me academyTrack', () => {
  it("says the caller's own track, read from the caller's own row in a read of its own", async () => {
    expect((await me()).academyTrack).toBe('online');
    row = { ...row, academy_track: 'frontal' };
    expect((await me()).academyTrack).toBe('frontal');
    expect(asked.length).toBe(2);
    for (const a of asked) expect(a).toEqual({ cols: 'academy_track, is_youth', id: ME });
  });

  it('an academy member nobody marked is told the packs, as migration 411 reads an empty column', async () => {
    row = { ...row, academy_track: null };
    expect((await me()).academyTrack).toBe('frontal');
  });

  it('academy_track_from_form: nobody chose, so the form says it; no answer = no field, never a word the app can not read', async () => {
    byForm = true;
    for (const [focus, said] of [['רק תכנית אימון און ליין ומעקב', 'online'], ['שילוב של תכנית און ליין עם מפגשים פיזיים', 'frontal']]) {
      row = { ...row, academy_track: null, academy_intake: { focus } };
      expect((await me()).academyTrack).toBe(said);
    }
    for (const academy_intake of [null, {}, { focus: 'אחר' }]) {
      row = { ...row, academy_intake };
      expect(await me()).not.toHaveProperty('academyTrack');
    }
    // The staff's choice wins, and under-21 is not read by the form.
    row = { ...row, academy_track: 'frontal', academy_intake: { focus: 'רק תכנית' } };
    expect((await me()).academyTrack).toBe('frontal');
    row = { ...row, academy_track: null, is_youth: true };
    expect((await me()).academyTrack).toBeNull();
  });

  it('absent for an unknown value and outside the academy', async () => {
    for (const change of [{ academy_track: 'other' }, { is_academy: false }]) {
      row = { ...row, academy_track: 'online', is_academy: true, ...change };
      expect(await me()).not.toHaveProperty('academyTrack');
    }
  });

  it('a failed read or a missing column leaves the field out and the rest as it was', async () => {
    for (const how of ['missing', 'throws'] as const) {
      trackRead = how;
      const body = await me();
      expect(body).not.toHaveProperty('academyTrack');
      expect(body).toMatchObject({ role: 'runner', membership: 'active', isAcademy: true, firstName: 'Noa' });
    }
  });

  it('under-21 gets null, by role or by the row, and never the track', async () => {
    row = { ...row, role: 'u21' };
    expect((await me()).academyTrack).toBeNull();
    expect(asked).toEqual([]);
    row = { ...row, role: 'runner', is_youth: true };
    expect((await me()).academyTrack).toBeNull();
  });

  it('the website never pays for the read', async () => {
    expect(await me('')).not.toHaveProperty('academyTrack');
    expect(asked).toEqual([]);
  });
});
