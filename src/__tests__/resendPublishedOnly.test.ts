// A coach's "send again" can ask for a given week only: `publishedOnly`, or the switch `resend_published_only` for an app that does not say it.
// The real routes, the real take-back, draft and sender, over a Garmin and a database in memory. Made-up people, nothing leaves here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FEATURES, isAdminOnlyFeature } from '@/lib/features/flags';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const told = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async (o: { athleteId: string }) => { told.push(o.athleteId); }), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/plans/cache', async (o) => ({ ...(await o<object>()), revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/academy/watch-failed-alert', () => ({ alertAcademyWatchFailed: async () => {} }));
const caller = { athleteId: 'coach', isStaff: true, isSuperUser: false, role: 'admin', roles: ['admin'] };
vi.mock('@/lib/auth-session', async (o) => ({ ...(await o<object>()), requireSession: async () => ({ ok: true, user: caller }) }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/academy/pairing-server', async (o) => ({ ...(await o<object>()), isAcademyManager: () => true, requireTraineeAccess: async (_r: unknown, id: string) => ({ denied: null, caller, pair: { athleteId: id, isAcademy: true, academyBandId: null, academyPaceOffsetSec: null } }) }));

const { POST } = await import('@/app/api/academy/dispatch/resend/route');
const { GET } = await import('@/app/api/academy/dispatch/route');
const { POST: SHOW } = await import('@/app/api/watch/preview/route');
const { saveDraft, unpublish } = await import('@/lib/plan-builder/server');
const { savePersonalWorkout } = await import('@/lib/plans/personal-week');

const db = () => w.client as never;
const turn = (on: boolean) => { w.tables.feature_enablements = [...(on ? ['resend_published_only'] : []), 'watch_send_preview'].map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true })); };
const press = async (athleteId: string, o: object = {}) => {
  const r = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId, weekStart: WEEK, ...o }) }));
  return { status: r.status, ...(await r.json()) } as Record<string, unknown>;
};
/** What the preview says of each: the name of the workout it shows, or why it shows none. */
const show = async (ids: string[], o: object = {}) => {
  const a = await (await SHOW(new Request('http://x', { method: 'POST', body: JSON.stringify({ kind: 'own-week', weekStart: WEEK, athleteIds: ids, ...o }) }))).json() as { copies: Array<{ athleteId: string; sessions: Array<{ name: string }> }>; missing?: Array<{ athleteId: string; reason: string }> };
  return Object.fromEntries([...a.copies.map((c) => [c.athleteId, c.sessions.map((x) => x.name).join()]), ...(a.missing ?? []).map((m) => [m.athleteId, m.reason])]) as Record<string, string>;
};
type Entry = { athleteId: string; planWorkouts: number | null; sendableWorkouts: number | null; unsentDays: unknown; weekNotGiven?: true };
const page = async (q = '') => (await (await GET(new Request(`http://x/api/academy/dispatch?weekStart=${WEEK}${q}`))).json()) as { roster: Entry[]; publishedOnly?: true };
const counts = (p: { roster: Entry[] }) => Object.fromEntries(p.roster.map((r) => [r.athleteId, r.weekNotGiven ? 'not given' : r.sendableWorkouts]));
const version = (who: string, plan: string | null, state: string, n = 1) => w.tables.weekly_plan_versions.push({ id: `v-${who}-${n}`, plan_id: plan, state, week_start: WEEK, athlete_id: who, version: n,
  body: { workouts: [w.workout(4, who)] }, published_at: state === 'draft' ? null : '2026-12-20T08:00:00Z', source: null, created_at: '2026-12-20T08:00:00Z' });
const read = (table: string) => { const from = w.client.from.bind(w.client); w.client.from = ((t: string) => { if (t === table) throw new Error('timeout'); return from(t); }) as never; };

const NOT = ['back', 'old', 'backStale'], GOES = ['out', 'partial', 'edited', 'webEdit', 'twoRows'], UNTOLD = ['before', 'beginning', 'replaced'];
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  told.length = 0;
  w = watchWorld({ schema: { athletes: ['has_garmin', 'notification_prefs', 'is_test_account'], academy_tests: ['athlete_id', 'status', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'id'], weekly_plan_versions: ['notes'] } });
  w.runner('coach', { role: 'admin', garmin_auth: null });
  for (const id of [...NOT, ...GOES, ...UNTOLD, 'none', 'race', 'emptied']) w.runner(id, { is_academy: true, has_garmin: true });
  // Taken back by the coach.
  const back = w.plan('back', [4], 'back', { status: 'pushed' }); version('back', back, 'published'); await unpublish(db(), WEEK, 'back');
  // A row that was saved as a draft and never went out.
  w.plan('old', [4], 'old', { status: 'draft' });
  // Taken back, with an older row of the week left beside it.
  w.plan('backStale', [4], 'stale', { status: 'pushed', created_at: '2026-12-10T00:00:00Z' });
  const stale = w.plan('backStale', [4], 'backStale', { status: 'pushed', created_at: '2026-12-11T00:00:00Z' }); version('backStale', stale, 'published'); await unpublish(db(), WEEK, 'backStale');
  version('out', w.plan('out', [4], 'out', { status: 'pushed' }), 'published');
  w.plan('partial', [4], 'partial', { status: 'partial' });
  // Out, and an edit waits in the plan builder.
  version('edited', w.plan('edited', [4], 'edited', { status: 'pushed' }), 'published');
  await saveDraft(db(), WEEK, { workouts: [w.workout(4, 'waiting')] } as never, 'coach', 'edited');
  // Sent before versions were kept: a draft row with a delivery.
  w.delivery('before', w.plan('before', [4], 'before', { status: 'draft' }), 5, { garmin_workout_id: 'g-before' });
  // Out, then saved again in the web planner: the row is a draft with other days, and what was published is in its version.
  version('webEdit', w.plan('webEdit', [4, 5], 'changed', { status: 'draft' }), 'published'); w.tables.weekly_plan_versions.at(-1)!.version = 2; version('webEdit', null, 'superseded'); w.tables.weekly_plan_versions.at(-1)!.body = { workouts: [w.workout(4, 'earlier')] };
  // The same, and which version is out can't be told: its publish did not finish; only a replaced one is there.
  version('beginning', w.plan('beginning', [4], 'changed', { status: 'draft' }), 'published'); w.tables.weekly_plan_versions.at(-1)!.published_at = null;
  version('replaced', w.plan('replaced', [4], 'changed', { status: 'draft' }), 'superseded');
  // Out, and no workout is left in its row (an easy week that ended).
  version('emptied', w.plan('emptied', [], '', { status: 'draft' }), 'published');
  // A draft that never went out, over an older row that did.
  w.plan('twoRows', [4], 'twoRows', { status: 'pushed', created_at: '2026-12-10T00:00:00Z' });
  w.plan('twoRows', [4], 'newest', { status: 'draft', created_at: '2026-12-11T00:00:00Z' });
  // Only in the plan builder, never published: no row at all.
  version('none', null, 'draft');
  await savePersonalWorkout(db(), 'race', dateOf(4), w.workout(0, 'race') as never);
  turn(false);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const names = () => onAccount().map((x) => x.split(' ')[1]).sort();

it('off by default, for an admin alone', () => {
  expect(FEATURES.resend_published_only.defaultEnabled).toBe(false); expect(isAdminOnlyFeature('resend_published_only')).toBe(true);
});

it('off and not asked: every saved week is counted and goes, as on the commit before this one', async () => {
  const before = await page();
  expect(before).not.toHaveProperty('publishedOnly');
  const all = [];
  const shown = await show([...NOT, ...GOES, ...UNTOLD, 'none', 'race', 'emptied']);
  expect(shown).toMatchObject({ back: 'back', old: 'old', webEdit: 'changed,changed', before: 'before', beginning: 'changed', emptied: 'no-plan', none: 'no-plan', race: 'no-plan' });
  for (const id of [...NOT, ...GOES, ...UNTOLD, 'none', 'race', 'emptied']) all.push(await press(id));
  expect(all.map((r) => r.status)).toEqual([...NOT, ...GOES, ...UNTOLD].map(() => 200).concat(409, 409, 409));
  const plain = JSON.stringify([before, shown, all, await page(), onAccount(), told, w.tables.workout_deliveries.map(({ id: _i, plan_id: _p, ...r }) => r)]);
  if (process.env.OFF_ANSWER) (await import('node:fs')).writeFileSync(process.env.OFF_ANSWER, plain);
});

describe.each([['asked with publishedOnly', { publishedOnly: true }, '&publishedOnly=1'], ['the switch, an app that does not ask', {}, '']] as const)('%s', (_n, ask, q) => {
  beforeEach(() => turn(!('publishedOnly' in ask)));

  it.each(NOT)('%s: refused, nothing goes and nobody is told', async (id) => {
    const rows = w.tables.workout_deliveries.length;
    expect(await press(id, ask)).toMatchObject({ status: 409, error: 'week-not-given', code: 'week-not-given', message: expect.stringContaining('לא פורסם') });
    expect(onAccount()).toEqual([]); expect(told).toEqual([]); expect(w.tables.workout_deliveries).toHaveLength(rows);
  });
  it.each(GOES)('%s: the week that is out goes', async (id) => {
    expect(await press(id, ask)).toMatchObject({ status: 200, success: true });
    expect(names()).toEqual([id]); expect(told).toEqual([id]);
  });
  it.each(UNTOLD)('%s: what was published is not kept, so nothing goes and nobody is told', async (id) => {
    const rows = w.tables.workout_deliveries.length;
    expect(await press(id, ask)).toMatchObject({ status: 409, error: 'week-published-unknown', code: 'week-published-unknown', message: expect.stringContaining('לא ידוע מה פורסם') });
    expect(onAccount()).toEqual([]); expect(told).toEqual([]); expect(w.tables.workout_deliveries).toHaveLength(rows);
  });
  it('saved again after it was published: the published days alone go, on the same row, which stays the draft it was', async () => {
    const row = w.tables.weekly_plans.find((p) => p.athlete_id === 'webEdit')!, was = JSON.stringify(row);
    await press('webEdit', ask);
    expect(onAccount()).toEqual([`${dateOf(4)} webEdit`]);
    expect(w.tables.workout_deliveries.filter((d) => d.athlete_id === 'webEdit').map((d) => [d.plan_id, d.workout_date])).toEqual([[row.id, dateOf(4)]]);
    expect(JSON.stringify(w.tables.weekly_plans.find((p) => p.athlete_id === 'webEdit'))).toBe(was);
  });
  it('two versions that both say they are out: not told apart, so nothing goes', async () => {
    version('webEdit', null, 'published', 3);
    expect(await press('webEdit', ask)).toMatchObject({ status: 409, code: 'week-published-unknown' }); expect(onAccount()).toEqual([]);
  });
  it('the published version is of an older row that is still out: that row goes', async () => {
    version('twoRows', w.tables.weekly_plans.find((p) => p.athlete_id === 'twoRows' && p.status === 'pushed')!.id as string, 'published');
    expect((await press('twoRows', ask)).status).toBe(200); expect(names()).toEqual(['twoRows']);
  });
  it('no saved week, a race alone, or a row with no workout left: "no plan", as before', async () => {
    for (const id of ['none', 'race', 'emptied']) expect(await press(id, ask)).toMatchObject({ status: 409, error: 'no-plan' });
  });
  it('a week that was published again after it was taken back goes', async () => {
    const row = w.tables.weekly_plans.find((p) => p.athlete_id === 'back')!; row.status = 'pushed';
    expect((await press('back', ask)).status).toBe(200);
  });
  it('the page counts the same weeks, and says that it does', async () => {
    const p = await page(q);
    expect(p.publishedOnly).toBe(true);
    expect(counts(p)).toEqual({ ...Object.fromEntries(NOT.map((id) => [id, 'not given'])), ...Object.fromEntries(GOES.map((id) => [id, 1])), ...Object.fromEntries(UNTOLD.map((id) => [id, null])), none: 0, race: 0, emptied: 0 });
    expect(p.roster.find((r) => r.athleteId === 'webEdit')).toMatchObject({ planWorkouts: 1, unsentDays: [dateOf(4)] });
    for (const r of p.roster.filter((x) => NOT.includes(x.athleteId))) expect(r).toMatchObject({ planWorkouts: 0, sendableWorkouts: 0 });
  });
  it('not read: a draft row is not known and is not sent; one whose row says it is out still goes', async () => {
    read('weekly_plan_versions');
    const p = await page(q);
    expect(p.roster.find((r) => r.athleteId === 'back')).toMatchObject({ planWorkouts: null, sendableWorkouts: null, unsentDays: null });
    expect(p.roster.find((r) => r.athleteId === 'back')).not.toHaveProperty('weekNotGiven');
    expect(counts(p)).toMatchObject({ out: 1, edited: 1, twoRows: null });
    for (const id of ['back', 'old', 'twoRows']) expect(await press(id, ask)).toMatchObject({ status: 409, error: 'week-not-read', code: 'week-not-read' });
    expect(onAccount()).toEqual([]); expect(told).toEqual([]);
    expect((await press('out', ask)).status).toBe(200);
  });
});

it('publishedOnly that is neither true nor false is refused before anything is sent', async () => {
  expect((await press('out', { publishedOnly: 'yes' })).status).toBe(400); expect(onAccount()).toEqual([]);
});

describe('the preview of a saved week, with the switch', () => {
  it('shows what the send takes, and says why there is nothing', async () => {
    turn(true);
    expect(await show([...NOT, ...GOES, ...UNTOLD, 'none', 'race', 'emptied'])).toEqual({ ...Object.fromEntries(NOT.map((id) => [id, 'week-not-given'])), ...Object.fromEntries(GOES.map((id) => [id, id])),
      ...Object.fromEntries(UNTOLD.map((id) => [id, 'week-published-unknown'])), none: 'no-plan', race: 'no-plan', emptied: 'no-plan' });
  });
  it('a week as it is in the plan builder is shown as it is there', async () => {
    turn(true);
    for (const id of ['back', 'before']) expect(await show([id], { workouts: [w.workout(5, 'screen')] })).toEqual({ [id]: 'screen' });
  });
  it('not read: a draft row says so, one that is out is shown', async () => {
    turn(true); read('weekly_plan_versions');
    expect(await show(['back', 'webEdit', 'out'])).toEqual({ back: 'week-not-read', webEdit: 'week-not-read', out: 'out' });
  });
});
