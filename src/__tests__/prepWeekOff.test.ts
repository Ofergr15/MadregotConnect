import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb } from './helpers/memory-db';

/**
 * 153b with `native_prep_week_dates` off, not read, or on for one person alone: as the server was before there were dates, also when dates are
 * stored. This file imports nothing that is new, so it runs the same on the commit that is live (33056ea96).
 */
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
const KEY = 'native_prep_week_dates', W = '2026-12-27', PLAIN = 'השבוע שמתחיל ב-27.12';
let unread = false;
const open = () => createMemoryDb({
  schema: SCHEMA, unique: { app_settings: [['key']], scheduled_notifications: [['id']] },
  fail: (q) => (unread && q.table === 'feature_enablements' ? { code: '57014', message: 'timeout' } : null),
});
let db = open();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/plan-builder/route-helpers', async (orig) => ({ ...(await orig<object>()), staff: async () => ({ denied: null, me: 'me', caller: {} }) }));
const notes = vi.hoisted(() => [] as { athleteId: string; copy: (l: string) => { title: string; body: string } }[]);
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: async (l: never[]) => { notes.push(...l); return []; } }));

const { tellWeek } = await import('@/lib/plan-builder/week-told');
const { weekState } = await import('@/lib/plan-builder/server');
const { planBuilderConfig } = await import('@/lib/plan-builder/constants');
const route = (await import('@/app/api/plan-builder/config/route')) as unknown as Record<'GET' | 'PUT', ((r: Request) => Promise<Response>) | undefined>;

/** A method that a route file does not have is answered by the framework: 405, no body. */
const call = async (method: 'GET' | 'PUT', body?: object) => {
  const r = route[method] ? await route[method]!(new Request('http://x', { method, ...(body ? { body: JSON.stringify(body) } : {}) })) : new Response(null, { status: 405 });
  return [r.status, await r.text()];
};
const tell = async (who: string | null, door: 'saturday' | 'publish', prepWeek?: number) => {
  db.tables.scheduled_notifications = []; notes.length = 0;
  await tellWeek(db.client as never, { week: W, who, workouts: [], door, prepWeek }, [who ?? 'p1']);
  return (['he', 'en'] as const).map((l) => notes[0].copy(l).body);
};

beforeEach(() => {
  unread = false; db = open(); notes.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db.tables.athletes.push({ id: 'front', is_academy: true, academy_track: 'frontal', status: 'active' }, { id: 'online', is_academy: true, academy_track: 'online', status: 'active' }, { id: 'p1', is_academy: false, status: 'active' });
  db.tables.app_settings.push({ key: 'club_preparation', value: JSON.stringify({ startDate: '2026-11-04', raceDate: '2027-01-08' }) });
});
afterEach(() => vi.restoreAllMocks());

const row = (scope_type: string, scope_id: string, enabled: boolean) => () => { db.tables.feature_enablements.push({ feature: KEY, scope_type, scope_id, enabled }); };
describe.each([
  ['no row', () => {}],
  ['the club’s row is off', row('club', '*', false)],
  ['on for one person alone', row('athlete', 'front', true)],
  ['on, and not read', () => { row('club', '*', true)(); unread = true; }],
])('%s', (_n, set) => {
  beforeEach(set);
  it('a save is answered 405 with no body, and what is stored stays', async () => {
    const before = structuredClone(db.tables.app_settings);
    for (const body of [{ prep: { startDate: '2026-12-01', raceDate: null } }, { prep: { startDate: 'x' } }, {}]) expect(await call('PUT', body)).toEqual([405, '']);
    expect(db.tables.app_settings).toEqual(before);
  });
  it('the settings are the fixed ones alone', async () => {
    expect(await call('GET')).toEqual([200, JSON.stringify(planBuilderConfig())]);
  });
  it('the messages say no week by the dates, at every door; the number that a coach typed is said', async () => {
    for (const door of ['saturday', 'publish'] as const) {
      expect((await tell('front', door))[0]).toBe(PLAIN);
      expect((await tell('online', door)).join()).not.toMatch(/הכנה|preparation/);
      expect((await tell(null, door))[0]).toBe(PLAIN);
    }
    expect((await tell('front', 'publish', 3))[0]).toBe(`שבוע 3 של ההכנה · ${PLAIN}`);
  });
  it('the planner’s week has no number', async () => {
    for (const who of [null, 'front']) expect(await weekState(db.client as never, W, 'me', who)).not.toHaveProperty('prepWeek');
  });
});
