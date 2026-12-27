// S90: copying weeks to many trainees took longer than the app waits (60 s), and could be cut. It stops
// in time, says for each week whether it was copied, tells who got one, and the same copy sent again
// goes on from there: nothing is written or sent twice.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const h = vi.hoisted(() => ({ ms: 0, told: [] as string[], failedWatch: [] as string[] }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => true }));
vi.mock('@/lib/academy/loop-notify', () => ({ notifyPlanSaved: async (o: { athleteId: string; failedWatch?: boolean }) => { h.told.push(o.athleteId); if (o.failedWatch) h.failedWatch.push(o.athleteId); } }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: 'c', isSuperUser: false } }) }));
vi.mock('@/lib/academy/book-server', async (orig) => ({
  ...(await orig<object>()),
  loadTrainees: async (_s: unknown, ids: string[]) => ids.map((id) => ({ id, name: `שם ${id}`, isAcademy: true, active: true, bandNumber: 4, bandThresholdSec: null, hasGarmin: true })),
}));
vi.mock('@/lib/academy/coach-tools-server', async (orig) => {
  const real = await orig<typeof import('@/lib/academy/coach-tools-server')>();
  return {
    ...real,
    loadTestBasis: async (_s: unknown, ids: string[]) => Object.fromEntries(ids.map((id) => [id, { thresholdSec: 247, testDate: '2026-10-01', source: 'test' }])),
    loadDecisions: async () => ({ stored: true, rows: [] }), recordDecision: async () => true,
    // The real writer, taking `h.ms` of the clock.
    writeWeek: async (...a: Parameters<typeof real.writeWeek>) => { const out = await real.writeWeek(...a); await new Promise((r) => setTimeout(r, h.ms)); return out; },
  };
});

const { POST } = await import('@/app/api/academy/copy-week/route');
type R = { athleteId: string; weekStart: string; status: string; stage?: string; detail?: string; name: string };
const RECIPIENTS = Array.from({ length: 10 }, (_, i) => `t${i}`);
/** Pressing "copy": the rows, and how long the answer took. */
async function copy(o: Record<string, unknown> = {}) {
  const at = Date.now();
  const run = POST(new Request('http://x/api/academy/copy-week', { method: 'POST', body: JSON.stringify({ sourceAthleteId: 'src', sourceWeek: WEEK, weeks: 2, recipients: RECIPIENTS, mode: 'plus5', send: true, ...o }) })).then(async (r) => ({ took: Date.now() - at, rows: (await r.json()).results as R[] }));
  await vi.advanceTimersByTimeAsync(300_000);
  return run;
}
const left = (rows: R[]) => rows.filter((r) => r.status === 'failed');

beforeEach(() => {
  vi.useFakeTimers({ now: NOW }); w = watchWorld(); h.ms = 10_000; h.told = []; h.failedWatch = [];
  for (const id of ['src', ...RECIPIENTS]) w.runner(id, { is_academy: true });
  w.plan('src', [2, 4], 'טמפו');
});
afterEach(() => vi.useRealTimers());

describe('ten trainees, two weeks each, ten seconds a week', () => {
  it('the answer comes while the app still waits, with a row for every week', async () => {
    const { took, rows } = await copy();
    expect(took).toBeLessThan(55_000);
    expect(rows).toHaveLength(20);
    expect(rows.filter((r) => r.status === 'sent').length).toBeGreaterThanOrEqual(12);
    expect(left(rows).length).toBeGreaterThan(0);
    // The words the app has for a week that was not stored: "לא הועתק", with the name.
    for (const r of left(rows)) expect(r).toMatchObject({ stage: 'save', detail: 'no-time-left', name: `שם ${r.athleteId}` });
    const stored = w.tables.weekly_plans.filter((p) => p.athlete_id !== 'src').length;
    expect(stored).toBe(rows.length - left(rows).length);
  });

  it('the same copy again goes on from there, and each week is written and sent once', async () => {
    await copy();
    const creates = garmin.creates;
    const { rows } = await copy();
    expect(left(rows)).toEqual([]);
    expect(garmin.creates).toBe(20 * 2);
    expect(creates).toBeLessThan(40);
    expect(onAccount()).toHaveLength(40);
    expect(w.tables.weekly_plans.filter((p) => p.athlete_id !== 'src')).toHaveLength(20);
    await copy();
    expect(garmin.creates).toBe(40);
  });

  it('who got a week with no watch to say so is told, once', async () => {
    for (const a of w.tables.athletes) a.garmin_auth = null;
    const first = await copy();
    const got = [...new Set(first.rows.filter((r) => r.status === 'saved').map((r) => r.athleteId))];
    expect(left(first.rows).length).toBeGreaterThan(0);
    expect([...h.told].sort()).toEqual(got.sort());
    // No watch, and maybe one week with no time left: nothing failed on the way to a watch.
    expect(h.failedWatch).toEqual([]);
    h.told = [];
    await copy(); await copy();
    const rest = RECIPIENTS.filter((id) => !got.includes(id));
    expect(h.told.filter((id) => rest.includes(id)).sort()).toEqual(rest);
  });
});

it('no Garmin, one week saved and no time for the other: not told that it missed the watch', async () => {
  for (const a of w.tables.athletes) a.garmin_auth = null;
  h.ms = 15_000;
  const { rows } = await copy();
  const half = RECIPIENTS.filter((id) => ['failed', 'saved'].every((s) => rows.some((r) => r.athleteId === id && r.status === s)));
  expect(half.length).toBeGreaterThan(0);
  expect(h.told).toEqual(expect.arrayContaining(half));
  expect(h.failedWatch).toEqual([]);
});

it('31 asked and the time runs out: a row for everybody, the late ones and the 31st each with their own reason', async () => {
  const asked = Array.from({ length: 31 }, (_, i) => `t${i}`);
  for (const id of asked.slice(RECIPIENTS.length)) w.runner(id, { is_academy: true });
  const { rows } = await copy({ recipients: asked, weeks: 1 });
  expect(rows.map((r) => r.athleteId)).toEqual(asked);
  expect(rows[30]).toMatchObject({ status: 'failed', stage: 'save', reason: 'too-many', name: 'שם t30' });
  const late = left(rows.slice(0, 30));
  expect(late.length).toBeGreaterThan(0);
  for (const r of late) expect(r).toMatchObject({ stage: 'save', detail: 'no-time-left' });
  expect(rows.filter((r) => r.status === 'sent').length).toBe(30 - late.length);
  expect(w.tables.weekly_plans.some((p) => p.athlete_id === 't30')).toBe(false);
  expect(h.failedWatch).toEqual([]);
});

describe('the same copy again, when something changed since', () => {
  const one = { recipients: ['t0'], weeks: 1 };
  it('a week somebody edited is written again', async () => {
    await copy(one);
    const row = w.tables.weekly_plans.find((p) => p.athlete_id === 't0')!;
    (row.parsed_workouts as { workouts: Array<{ name: string }> }).workouts[0].name = 'אחר';
    const n = garmin.creates;
    expect((await copy(one)).rows[0].status).toBe('sent');
    expect(garmin.creates).toBe(n + 2);
  });

  it('a week that did not reach the watch is sent again', async () => {
    garmin.fail = 'Garmin (500)';
    expect((await copy(one)).rows[0]).toMatchObject({ status: 'failed', stage: 'push' });
    expect(h.failedWatch).toEqual(['t0']);
    garmin.fail = null;
    expect((await copy(one)).rows[0].status).toBe('sent');
    expect(onAccount()).toHaveLength(2);
  });

  it('a week that was sent before the watch words changed is not sent again for them', async () => {
    await copy(one);
    const rows = w.tables.workout_deliveries.filter((r) => r.athlete_id === 't0' && r.garmin_workout_id);
    for (const r of rows) { const { watchText, ...sent } = r.workout_data as Record<string, unknown>; expect(watchText).toBe(3); r.workout_data = sent; }
    const n = garmin.creates;
    await copy(one);
    expect(garmin.creates).toBe(n);
  });

  it('other paces for the watch are sent again', async () => {
    await copy(one);
    w.tables.workout_deliveries.find((r) => r.athlete_id === 't0')!.workout_data = { workoutName: 'ישן' };
    const n = garmin.creates;
    await copy(one);
    expect(garmin.creates).toBe(n + 2);
  });
});
