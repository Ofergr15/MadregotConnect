import { describe, it, expect, vi, beforeEach } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { DEFAULT_ACADEMY_SETTINGS } from '@/lib/academy/settings';

/**
 * loadAcademySettings (src/lib/academy/settings-server.ts): the coach's stored blob merged
 * onto the defaults, and the defaults on every failure — no row, a query error, a throw.
 */

type Result = { data: unknown; error: unknown };
const state: { result: Result | Error; calls: Array<{ method: string; args: unknown[] }> } = { result: { data: null, error: null }, calls: [] };

/** Chainable stub: from → select → eq → maybeSingle, every call recorded. */
function client() {
  const rec = (method: string, ret: () => unknown) => (...args: unknown[]) => {
    state.calls.push({ method, args });
    return ret();
  };
  const c: Record<string, unknown> = {};
  c.select = rec('select', () => c);
  c.eq = rec('eq', () => c);
  c.maybeSingle = rec('maybeSingle', async () => {
    if (state.result instanceof Error) throw state.result;
    return state.result;
  });
  return { from: rec('from', () => c) };
}
const factory = { current: (): unknown => client() };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => factory.current() }));

const { loadAcademySettings } = await import('@/lib/academy/settings-server');

beforeEach(() => {
  state.calls = [];
  state.result = { data: null, error: null };
  factory.current = () => client();
});

describe('loadAcademySettings', () => {
  it("reads the club coach's row from academy_settings", async () => {
    state.result = { data: { settings: {} }, error: null };
    await loadAcademySettings();
    // And then the switch row, side by side with it.
    expect(state.calls.map(c => c.method)).toEqual(['from', 'select', 'eq', 'maybeSingle', 'from', 'select', 'eq']);
    expect(state.calls[4].args).toEqual(['feature_enablements']);
    expect(state.calls[0].args).toEqual(['academy_settings']);
    expect(state.calls[1].args).toEqual(['settings']);
    expect(state.calls[2].args).toEqual(['coach_id', COACH_ID]);
  });

  it('merges a partial stored blob onto the defaults', async () => {
    state.result = { data: { settings: { tests: ['5k', '2000m'], coachCapacity: 3 } }, error: null };
    const s = await loadAcademySettings();
    expect(s.tests).toEqual(['5k', '2000m']);
    expect(s.coachCapacity).toBe(3);
    expect(s.tolerances).toEqual(DEFAULT_ACADEMY_SETTINGS.tolerances);
    expect(s.packCapacity).toBe(DEFAULT_ACADEMY_SETTINGS.packCapacity);
  });

  it('returns the defaults when no row is stored', async () => {
    expect(await loadAcademySettings()).toEqual(DEFAULT_ACADEMY_SETTINGS);
  });

  it('returns the defaults on a query error (table not migrated)', async () => {
    state.result = { data: null, error: { code: '42P01', message: 'relation "academy_settings" does not exist' } };
    expect(await loadAcademySettings()).toEqual(DEFAULT_ACADEMY_SETTINGS);
  });

  it('returns the defaults, never throws, when the query rejects', async () => {
    state.result = new Error('network');
    await expect(loadAcademySettings()).resolves.toEqual(DEFAULT_ACADEMY_SETTINGS);
  });

  it('returns the defaults when the client cannot even be built', async () => {
    factory.current = () => { throw new Error('no env'); };
    await expect(loadAcademySettings()).resolves.toEqual(DEFAULT_ACADEMY_SETTINGS);
  });

  it('hands back a copy, so a caller mutating it cannot change the defaults', async () => {
    const s = await loadAcademySettings();
    expect(s).not.toBe(DEFAULT_ACADEMY_SETTINGS);
    s.coachCapacity = 999;
    expect(DEFAULT_ACADEMY_SETTINGS.coachCapacity).not.toBe(999);
  });

  it('no pace alerts unless they were turned on: nothing saved, a blob without the field, or a failed read', async () => {
    expect((await loadAcademySettings()).paceAlerts).toBe(false);
    state.result = { data: { settings: { coachCapacity: 3 } }, error: null };
    expect((await loadAcademySettings()).paceAlerts).toBe(false);
    state.result = new Error('network');
    expect((await loadAcademySettings()).paceAlerts).toBe(false);
    state.result = { data: { settings: { paceAlerts: true } }, error: null };
    expect((await loadAcademySettings()).paceAlerts).toBe(true);
  });

  it('treats a junk stored value as "nothing set"', async () => {
    state.result = { data: { settings: 'not an object' }, error: null };
    expect(await loadAcademySettings()).toEqual(DEFAULT_ACADEMY_SETTINGS);
  });

  describe('run_no_distance_half_time', () => {
    /** The settings row as above, and these rows (or this failure) for the switch. */
    const withSwitch = (answer: { data: unknown; error: unknown } | Error) => {
      factory.current = () => {
        const base = client();
        return { from: (table: string) => {
          if (table !== 'feature_enablements') return base.from(table);
          const q = { select: () => q, eq: async () => { if (answer instanceof Error) throw answer; return answer; } };
          return q;
        } };
      };
    };
    const row = (enabled: boolean, over = {}) => ({ data: [{ feature: 'run_no_distance_half_time', scope_type: 'club', scope_id: '*', enabled, ...over }], error: null });

    it('on for the club: the tolerances say so, the saved ones stay', async () => {
      state.result = { data: { settings: { tolerances: { paceSec: 9 } } }, error: null };
      withSwitch(row(true));
      expect((await loadAcademySettings()).tolerances).toEqual({ ...DEFAULT_ACADEMY_SETTINGS.tolerances, paceSec: 9, noKmByTime: true });
      expect(DEFAULT_ACADEMY_SETTINGS.tolerances).not.toHaveProperty('noKmByTime');
    });

    it.each([
      ['off', row(false)], ['no row', { data: [], error: null }], ['on for one person only', row(true, { scope_type: 'athlete', scope_id: 'a' })],
      ['not read', { data: null, error: { code: '08006', message: 'down' } }], ['a throw', new Error('network')],
    ])('%s: nothing is added', async (_n, answer) => {
      withSwitch(answer);
      const s = await loadAcademySettings();
      expect(s).toEqual(DEFAULT_ACADEMY_SETTINGS);
      expect(s.tolerances).not.toHaveProperty('noKmByTime');
    });
  });
});
