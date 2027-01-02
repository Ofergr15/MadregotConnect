import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CLUB_SCOPE_ID, FEATURE_KEYS } from '@/lib/features/flags';
import { MIN_APP_BUILD, callingAppBuild, heldForBuild } from '@/lib/features/app-build';

/** GET /api/features/me: a club row of a screen that is whole only from build 64 is told to build 64 and up. */
const world = { rows: [] as Array<Record<string, unknown>> };
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'a1', isStaff: false, isSuperUser: false, role: 'runner', roles: [] } }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const q = {
        select: () => q, eq: () => q, in: () => q, or: () => q, order: () => q, range: () => q,
        maybeSingle: async () => ({ data: { id: 'a1', group_id: null, role: 'runner', extra_roles: [], is_academy: false }, error: null }),
        then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve({ data: table === 'athletes' ? [] : world.rows, error: null }).then(ok, bad),
      };
      return q;
    },
  }),
}));
const { GET } = await import('@/app/api/features/me/route');
const row = (feature: string, scope_type: string, scope_id: string, enabled = true) => ({ feature, scope_type, scope_id, enabled, set_by: null, set_at: null });
const ask = async (ua?: string) => {
  const r = await GET(new Request('http://x/api/features/me', { headers: ua ? { 'user-agent': ua } : {} }));
  return ((await r.json()) as { features: Record<string, boolean> }).features;
};
const app = (build: string) => `Madregot/${build} CFNetwork/3860.1 Darwin/25.6.0`;

beforeEach(() => { world.rows = [row('native_new_look', 'club', CLUB_SCOPE_ID), row('run_chat', 'club', CLUB_SCOPE_ID)]; });

describe('GET /api/features/me by the build of the app', () => {
  it('57 keeps the old look; 64 and later get the new one', async () => {
    expect((await ask(app('57'))).native_new_look).toBe(false);
    expect((await ask(app('63'))).native_new_look).toBe(false);
    expect((await ask(app('64'))).native_new_look).toBe(true);
    expect((await ask(app('100'))).native_new_look).toBe(true);
  });
  it('a switch that is not on the list is the same in every build', async () => { expect((await ask(app('57'))).run_chat).toBe(true); });
  it('an app that does not say its build waits; the website is not asked', async () => {
    expect((await ask('%D7%9E CFNetwork/3860.1 Darwin/25.6.0')).native_new_look).toBe(false);
    expect((await ask('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)')).native_new_look).toBe(true);
    expect((await ask()).native_new_look).toBe(true);
  });
  it("a person's own row is not held back", async () => {
    world.rows = [row('native_new_look', 'athlete', 'a1')];
    expect((await ask(app('58'))).native_new_look).toBe(true);
  });
  it('a row for a role is held back like the club', async () => {
    world.rows = [row('native_new_look', 'role', 'runner')];
    expect((await ask(app('57'))).native_new_look).toBe(false);
    expect((await ask(app('64'))).native_new_look).toBe(true);
  });
  it('only what is held changes: every other key is as without a build', async () => {
    const all = await ask();
    const old = await ask(app('57'));
    expect(Object.keys(all).filter((k) => all[k] !== old[k])).toEqual(['native_new_look']);
  });
});

it('the list holds real switches, each once, and the default is never held', () => {
  for (const k of MIN_APP_BUILD.keys()) expect(FEATURE_KEYS).toContain(k);
  expect(heldForBuild('native_new_look', null, 1)).toBe(false);
  expect([callingAppBuild('Madregot/64'), callingAppBuild('Madregot/64.1 CFNetwork/1'), callingAppBuild(null), callingAppBuild('vercel-cron/1.0')]).toEqual([64, 64, null, null]);
});
