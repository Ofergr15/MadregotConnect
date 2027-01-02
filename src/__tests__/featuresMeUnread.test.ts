import { beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_DEFAULT_ON, CLUB_SCOPE_ID, type FeatureKey } from '@/lib/features/flags';

/** GET /api/features/me: `route_area_cut` and `analytics_id_only` are there only when the switches were really read. Every other key as before. */
const world = { on: false, broken: '' as '' | 'switches' | 'switchesThrow' | 'athlete' | 'noAthlete' | 'noTable', many: 0 };
const who = vi.hoisted(() => ({ caller: {} as Record<string, unknown> }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: who.caller }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const answer = async () => {
        if (table === 'athletes' && world.broken !== 'noAthlete') return world.broken === 'athlete' ? { data: null, error: { code: '57014' } } : { data: { id: 'a1', group_id: null, role: 'runner', extra_roles: [], is_academy: false }, error: null };
        if (table === 'athletes' && world.broken === 'noAthlete') return { data: null, error: null };
        if (world.broken === 'switchesThrow') throw new Error('gone');
        if (world.broken === 'switches') return { data: null, error: { code: '57014' } };
        if (world.broken === 'noTable') return { data: null, error: { code: '42P01', message: 'relation does not exist' } };
        return { data: world.on ? [{ feature: 'route_area_cut', scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled: true, set_by: null, set_at: null }] : [], error: null };
      };
      // More rows than one answer holds: the last one, on a page of its own, is the club's.
      const all = () => [...Array.from({ length: world.many }, (_, i) => ({ feature: 'history', scope_type: 'athlete', scope_id: `p${i}`, enabled: true })),
        { feature: 'route_area_cut', scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled: true }];
      let window: [number, number] = [0, 999];
      const rows = async () => (world.many && table !== 'athletes' ? { data: all().slice(window[0], window[1] + 1), error: null } : answer());
      const q = {
        select: () => q, eq: () => q, in: () => q, or: () => q, order: () => q, maybeSingle: () => answer(),
        range: (from: number, to: number) => { window = [from, Math.min(to, from + 999)]; return q; },
        then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => rows().then(ok, bad),
      };
      return q;
    },
  }),
}));
const { GET } = await import('@/app/api/features/me/route');
const answer = () => GET(new Request('http://x/api/features/me'));
const ask = async () => (await (await GET(new Request('http://x/api/features/me'))).json()) as { features: Record<string, boolean> };
const without = ({ route_area_cut: _x, analytics_id_only: _y, ...rest }: Record<string, boolean>) => rest;

beforeEach(() => { world.on = false; world.broken = ''; world.many = 0; who.caller = { athleteId: 'a1', isStaff: false, isSuperUser: false, role: 'runner', roles: [] }; });

describe('GET /api/features/me and analytics_id_only', () => {
  it('read: said, off', async () => { expect((await ask()).features.analytics_id_only).toBe(false); });
  it.each(['switches', 'switchesThrow', 'athlete'] as const)('%s not read: the key is not there', async (broken) => {
    world.broken = broken;
    expect((await ask()).features).not.toHaveProperty('analytics_id_only');
  });
  it('a staff login with no athlete: not there', async () => {
    who.caller = { ...who.caller, athleteId: null, isStaff: true, role: 'admin', roles: ['admin'] };
    expect((await ask()).features).not.toHaveProperty('analytics_id_only');
  });
});

describe('GET /api/features/me and route_area_cut', () => {
  it('read: on or off is said', async () => {
    expect((await ask()).features.route_area_cut).toBe(false);
    world.on = true;
    expect((await ask()).features.route_area_cut).toBe(true);
  });
  it('no table yet is an answer too: off', async () => { world.broken = 'noTable'; expect((await ask()).features.route_area_cut).toBe(false); });
  it.each(['switches', 'switchesThrow', 'athlete'] as const)('%s not read: the key is not there, and no other key changes', async (broken) => {
    const read = (await ask()).features;
    world.broken = broken; world.on = true;
    const { features } = await ask();
    expect(features).not.toHaveProperty('route_area_cut');
    // With no athlete every key is off but the app's own kill switches, as before.
    const before = broken === 'athlete' ? Object.fromEntries(Object.keys(read).map((k) => [k, APP_DEFAULT_ON.includes(k as FeatureKey)])) : read;
    expect(features).toEqual(without(before));
  });
  it('an account with no athlete has nothing read for it: not said', async () => {
    who.caller = { ...who.caller, athleteId: null, isStaff: true, role: 'admin', roles: ['admin'] };
    const { features } = await ask();
    expect(features).not.toHaveProperty('route_area_cut');
    expect(features.web_feed_quiet).toBe(false);
  });
});

/** The app saves every 200 as this person's switches; after an error it keeps the ones it has. */
describe('GET /api/features/me: a failed read is an error by its status', () => {
  it.each(['switches', 'switchesThrow', 'athlete'] as const)('%s not read: 503 with error and code', async (broken) => {
    world.broken = broken;
    const res = await answer();
    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await res.json()).toMatchObject({ error: expect.any(String), code: 'unavailable', features: expect.any(Object) });
  });
  it.each(['', 'noTable', 'noAthlete'] as const)('"%s" is an answer: 200, with no error in it', async (broken) => {
    world.broken = broken;
    const res = await answer();
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty('error');
  });
  it('an account with no athlete is still answered', async () => {
    who.caller = { ...who.caller, athleteId: null };
    expect((await answer()).status).toBe(200);
  });
  it('more than 1,000 rows: the ones after the first page count too', async () => {
    world.many = 1000;
    expect((await ask()).features.route_area_cut).toBe(true);
  });
});
