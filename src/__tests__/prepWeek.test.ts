import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb } from './helpers/memory-db';

/** 153b: "week X of the preparation", by two dates the club sets. Hidden while the start is empty. With the switch on; off is in prepWeekOff.test.ts. */
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let failing: string | null = null;
const open = () => createMemoryDb({ schema: SCHEMA, unique: { app_settings: [['key']], scheduled_notifications: [['id']] }, fail: (q) => (failing === q.table ? { code: '57014', message: 'timeout' } : null) });
let db = open();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let staffOnly: Response | null = null;
vi.mock('@/lib/plan-builder/route-helpers', async (orig) => ({ ...(await orig<object>()), staff: async () => ({ denied: staffOnly, me: 'me', caller: {} }) }));
const notes = vi.hoisted(() => [] as { athleteId: string; copy: (l: string) => { title: string; body: string } }[]);
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: async (l: never[]) => { notes.push(...l); return []; } }));

const { prepWeekOf, PREP_KEY } = await import('@/lib/plan-builder/prep');
const { tellWeek } = await import('@/lib/plan-builder/week-told');
const { weekState } = await import('@/lib/plan-builder/server');
const { GET, PUT } = await import('@/app/api/plan-builder/config/route');

const put = async (prep: unknown) => { const r = await PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify({ prep }) }) as never); return { status: r.status, body: await r.json() }; };
const get = async () => (await GET(new Request('http://x') as never)).json();
const c = () => db.client as never;

beforeEach(() => {
  failing = null; staffOnly = null; db = open(); notes.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db.tables.feature_enablements.push({ feature: 'native_prep_week_dates', scope_type: 'club', scope_id: '*', enabled: true });
  db.tables.athletes.push({ id: 'front', is_academy: true, academy_track: 'frontal', status: 'active' }, { id: 'p1', is_academy: false, status: 'active' });
});
afterEach(() => vi.restoreAllMocks());

describe('the number', () => {
  // 2026-11-04 is a Wednesday, 2027-01-08 a Friday.
  const prep = { startDate: '2026-11-04', raceDate: '2027-01-08' };
  it.each([['2026-10-25', null], ['2026-11-01', 1], ['2026-11-08', 2], ['2026-12-27', 9], ['2027-01-03', 10], ['2027-01-10', null]])('week of %s: %s', (week, n) => {
    expect(prepWeekOf(prep, week)).toBe(n);
  });
  it('a start on a Saturday is still that week, and on a Sunday the week it begins', () => {
    expect(prepWeekOf({ ...prep, startDate: '2026-11-07' }, '2026-11-01')).toBe(1);
    expect(prepWeekOf({ ...prep, startDate: '2026-11-08' }, '2026-11-01')).toBeNull();
    expect(prepWeekOf({ ...prep, startDate: '2026-11-08' }, '2026-11-08')).toBe(1);
  });
  it('no start = nothing, with a race date too; no race date = it goes on, up to 60', () => {
    expect(prepWeekOf({ startDate: null, raceDate: '2027-01-08' }, '2026-11-08')).toBeNull();
    expect(prepWeekOf({ startDate: '2026-11-04', raceDate: null }, '2027-02-07')).toBe(15);
    expect(prepWeekOf({ startDate: '2020-01-01', raceDate: null }, '2026-11-08')).toBeNull();
  });
});

describe('the setting', () => {
  it('empty at first; saved, read and emptied, in one settings row', async () => {
    expect(await get()).toMatchObject({ prep: { startDate: null, raceDate: null } });
    expect(await put({ startDate: '2026-11-04', raceDate: '2027-01-08' })).toEqual({ status: 200, body: { prep: { startDate: '2026-11-04', raceDate: '2027-01-08' } } });
    expect(await get()).toMatchObject({ prep: { startDate: '2026-11-04', raceDate: '2027-01-08' }, defaultPublishMode: expect.any(String) });
    await put({ startDate: '' });
    expect(await get()).toMatchObject({ prep: { startDate: null, raceDate: null } });
    expect(db.tables.app_settings.map((r) => r.key)).toEqual([PREP_KEY]);
  });
  it.each([[{ startDate: '2026-02-30' }, 'startDate'], [{ startDate: 5 }, 'startDate'], [{ startDate: '2026-11-04', raceDate: '2026-11-03' }, 'raceDate']])('%j is refused', async (prep, field) => {
    expect(await put(prep)).toMatchObject({ status: 400, body: { code: 'bad_request', field } });
    expect(db.tables.app_settings).toEqual([]);
  });
  it('staff only', async () => {
    staffOnly = Response.json({}, { status: 403 });
    expect((await put({ startDate: '2026-11-04' })).status).toBe(403);
    expect(db.tables.app_settings).toEqual([]);
  });
  it('turned off again: the dates stay as they are, and are not said; on again, they are', async () => {
    await put({ startDate: '2026-11-04' });
    db.tables.feature_enablements[0].enabled = false;
    expect(await get()).not.toHaveProperty('prep');
    expect(await weekState(c(), '2026-12-27', 'me')).not.toHaveProperty('prepWeek');
    db.tables.feature_enablements[0].enabled = true;
    expect(await get()).toMatchObject({ prep: { startDate: '2026-11-04', raceDate: null } });
  });
  it('not read: the other settings are there, and it does not say "empty"', async () => {
    failing = 'app_settings';
    expect(await get()).not.toHaveProperty('prep');
  });
});

describe('where it is said', () => {
  const W = '2026-12-27';
  const tell = async (who: string | null, prepWeek?: number) => {
    await tellWeek(c(), { week: W, who, workouts: [], door: 'saturday', prepWeek }, [who ?? 'p1']);
    return notes.at(-1)!.copy('he').body;
  };
  it('Saturday’s message of a trainee’s own week; the number a coach typed comes first', async () => {
    await put({ startDate: '2026-11-04' });
    expect(await tell('front')).toBe('שבוע 9 של ההכנה · השבוע שמתחיל ב-27.12');
    db.tables.scheduled_notifications = [];
    expect(await tell('front', 3)).toMatch(/^שבוע 3 של ההכנה/);
  });
  it('not with no start date, not after the race, not when it was not read, and not in the packs’ message', async () => {
    const plain = 'השבוע שמתחיל ב-27.12';
    expect(await tell('front')).toBe(plain);
    db.tables.scheduled_notifications = [];
    await put({ startDate: '2026-11-04', raceDate: '2026-12-26' });
    expect(await tell('front')).toBe(plain);
    db.tables.scheduled_notifications = [];
    await put({ startDate: '2026-11-04' });
    expect(await tell(null)).toBe(plain);
    failing = 'app_settings';
    expect(await tell('front')).toBe(plain);
  });
  it('the planner’s week', async () => {
    expect(await weekState(c(), W, 'me')).not.toHaveProperty('prepWeek');
    await put({ startDate: '2026-11-04' });
    expect(await weekState(c(), W, 'me')).toMatchObject({ prepWeek: 9 });
  });
});
