// The pack's card (`pack_pace_view`, lib/packs/pace-view.ts) asks the feed's loader strictly and for more than a card has;
// `score_one_truth` changes what that loader answers. Here the two meet.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { loadFeedPlanVerdicts, type PackRead } from '@/lib/feed/plan-verdicts';
import * as g from './helpers/graded-run';
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
vi.mock('@/lib/plan-execution/grade-dates', () => ({ DAY_LATE_FROM: null, MAIN_PARTS_FROM: '2026-12-27', NO_WARMUP_FROM: '2026-12-27', ONE_TRUTH_FROM: '2026-12-27' }));
vi.mock('@/lib/supabase/server', async () => (await import('./helpers/graded-run')).dbMock);
const read = vi.hoisted(() => ({ fails: false }));
vi.mock('@/lib/features/server', async (orig) => {
  const real = await orig<typeof import('@/lib/features/server')>();
  return { ...real, readEnablementRows: async (...a: Parameters<typeof real.readEnablementRows>) => (read.fails && (a[0] as string[]).includes('score_one_truth') ? { rows: null, failed: true } : real.readEnablementRows(...a)) };
});
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-04T09:00:00+02:00') }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { g.reset(); read.fails = false; });
const { km, times, workout, ran, set, byStep, byKm, plan, run, tables } = g;

const TUE = '2026-12-29';
const on = () => tables().feature_enablements.push({ feature: 'score_one_truth', scope_type: 'club', scope_id: '*', enabled: true, set_at: '2026-12-20T09:00:00Z' });
const tempo = () => plan([workout(2, 'טמפו', [km('warmup', 3, [320, 340]), km('active', 8, [250, 255]), km('cooldown', 2, [320, 340])])]);
const reps = () => plan([workout(2, '6×1000', [km('warmup', 2, [330, 350]), times(6, km('interval', 1, [230, 236]), km('recovery', 0.4)), km('cooldown', 2, [330, 350])], { distanceMinKm: 12.4 })]);
const six = [ran(2, 338), ...set(6, ran(1, 233), ran(0.4, 410)), ran(2, 342)];
/** As the pack's card asks. `copies` unset: the loader looks for the other recording itself. */
const ask = async (id: string, copies?: Map<string, string>) => {
  const pack: PackRead = new Map();
  const cards = await loadFeedPlanVerdicts(g.dbMock.createServerClient() as never, tables().athlete_activities.filter((r) => r.id === id) as never, { athleteId: null, isStaff: true }, undefined, copies, true, pack);
  return { card: cards.get(id), read: pack.get(id) };
};
const lanes = () => tables().activity_plan_matches.map((m) => [m.resolved_lane, m.lane_source]);

it('a tempo: the same main part with the switch off and on, and no lane is written', async () => {
  tempo(); const id = run(`${TUE}T06:10`, byKm([ran(3, 330), ran(8, 280), ran(2, 332)]));
  await g.sync();
  const before = lanes(), off = await ask(id, new Map());
  expect(off.read?.main).toMatchObject({ min: 250, max: 255 });
  on();
  expect((await ask(id, new Map())).read?.main).toEqual(off.read?.main);
  expect(lanes()).toEqual(before);
});

it('repeats by the lap button: the same steps with the switch off and on', async () => {
  reps(); const lapped = run(`${TUE}T06:10`, byStep(six));
  await g.sync();
  const off = (await ask(lapped, new Map())).read?.steps;
  expect(off?.filter((s) => s.plannedPaceMax === 236)).toHaveLength(6);
  on();
  expect((await ask(lapped, new Map())).read?.steps).toEqual(off);
});

it('a dropped copy has what the kept recording has', async () => {
  reps(); const watch = run(`${TUE}T06:10`, byStep(six)), phone = run(`${TUE}T06:11`, byKm([ran(12.3, 293)]), { source: 'strava' });
  await g.sync(); on();
  const kept = await ask(watch), copy = await ask(phone);
  expect(kept.read?.steps?.length).toBeGreaterThan(6);
  expect(copy.read).toEqual(kept.read);
  expect(copy.card).toEqual({ ...kept.card, activityId: phone });
});

it('switches that could not be read: the card throws, the feed keeps the old score', async () => {
  tempo(); const id = run(`${TUE}T06:10`, byKm([ran(3, 330), ran(8, 253), ran(2, 332)]));
  await g.sync();
  read.fails = true;
  await expect(ask(id, new Map())).rejects.toThrow('the score switches were not read');
  expect((await g.feedOf(id))?.score).toBe(100);
});
