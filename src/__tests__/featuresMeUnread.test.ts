import { beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_DEFAULT_ON, CLUB_SCOPE_ID, type FeatureKey } from '@/lib/features/flags';

/** GET /api/features/me: `route_area_cut` is there only when the switches were really read. Every other key as before. */
const world = { on: false, broken: '' as '' | 'switches' | 'switchesThrow' | 'athlete' | 'noTable' };
const who = vi.hoisted(() => ({ caller: {} as Record<string, unknown> }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: who.caller }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const answer = async () => {
        if (table === 'athletes') return world.broken === 'athlete' ? { data: null, error: { code: '57014' } } : { data: { id: 'a1', group_id: null, role: 'runner', extra_roles: [], is_academy: false }, error: null };
        if (world.broken === 'switchesThrow') throw new Error('gone');
        if (world.broken === 'switches') return { data: null, error: { code: '57014' } };
        if (world.broken === 'noTable') return { data: null, error: { code: '42P01', message: 'relation does not exist' } };
        return { data: world.on ? [{ feature: 'route_area_cut', scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled: true, set_by: null, set_at: null }] : [], error: null };
      };
      const q = { select: () => q, eq: () => q, in: () => answer(), maybeSingle: () => answer() };
      return q;
    },
  }),
}));
const { GET } = await import('@/app/api/features/me/route');
const ask = async () => (await (await GET(new Request('http://x/api/features/me'))).json()) as { features: Record<string, boolean> };
const without = ({ route_area_cut: _x, ...rest }: Record<string, boolean>) => rest;

beforeEach(() => { world.on = false; world.broken = ''; who.caller = { athleteId: 'a1', isStaff: false, isSuperUser: false, role: 'runner', roles: [] }; });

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
