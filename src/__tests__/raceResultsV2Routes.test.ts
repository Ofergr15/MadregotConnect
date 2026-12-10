import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import he from '../../messages/he.json';

// S4 routes: GET …/results-v2 (member, flag), POST …/official-backfill and PUT …/watch-link (staff, flag).

const EVENT = uid();
const DANA = uid(), AVI = uid(), NOA = uid(), HIDDEN = uid(), OTHER = uid();
const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));
let flagOn = true;
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => k === 'race_results_v2' && flagOn }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET } = await import('@/app/api/race-live/[eventId]/results-v2/route');
const { POST } = await import('@/app/api/race-live/[eventId]/official-backfill/route');
const { PUT } = await import('@/app/api/race-live/[eventId]/watch-link/route');

const ctx = { params: Promise.resolve({ eventId: EVENT }) };
const asStaff = () => resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: uid(), isStaff: true, isSuperUser: false, role: 'coach' } });
const asMember = (id = uid()) => resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: id, isStaff: false, isSuperUser: false, role: 'runner' } });
const asAnon = () => resolveVerifiedCaller.mockResolvedValue({ denied: Response.json({ error: 'Unauthorized', code: 'unauthorized' }, { status: 401 }), caller: {} });

const get = () => GET(new Request('http://x/api/race-live/e/results-v2') as never, ctx);
const post = (body: unknown) => POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as never, ctx);
const put = (body: unknown) => PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify(body) }) as never, ctx);

function seed({ links = true, name = 'Valencia Marathon' } = {}) {
  db = createMemoryDb({
    schema: {
      events: ['id', 'name', 'location', 'date', 'race_class', 'distances'],
      race_live_config: ['event_id', 'race_start_at'],
      race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out'],
      athletes: ['id', 'name', 'is_test_account'],
      race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source', 'recorded_at'],
      athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'elapsed_duration', 'garmin_activity_id', 'strava_activity_id', 'apple_workout_uuid', 'has_polyline', 'activity_type'],
      race_results: ['id', 'athlete_id', 'distance', 'seconds', 'race_name', 'race_date', 'activity_id', 'created_by', 'deleted_at'],
      ...(links ? { race_result_links: ['event_id', 'athlete_id', 'decision', 'activity_id', 'decided_by', 'decided_at'] } : {}),
    },
    unique: { race_splits: [['event_id', 'athlete_id', 'point']], race_result_links: [['event_id', 'athlete_id']] },
    defaults: { race_results: () => ({ id: uid(), deleted_at: null }) },
  });
  db.tables.events.push({ id: EVENT, name, location: 'Valencia', date: '2026-12-06', race_class: 'marathon', distances: ['42.2K'] });
  db.tables.race_live_config.push({ event_id: EVENT, race_start_at: '2026-12-06T07:15:00.000Z' });
  db.tables.race_entries.push(
    { event_id: EVENT, athlete_id: DANA, bib: '8123', live_opt_out: false },
    { event_id: EVENT, athlete_id: AVI, bib: '8124', live_opt_out: false },
    { event_id: EVENT, athlete_id: NOA, bib: null, live_opt_out: false },
    { event_id: EVENT, athlete_id: HIDDEN, bib: '9', live_opt_out: true },
  );
  db.tables.athletes.push(
    { id: DANA, name: 'Dana Levi', is_test_account: false }, { id: AVI, name: 'Avi Cohen', is_test_account: false },
    { id: NOA, name: 'Noa Bar', is_test_account: false }, { id: HIDDEN, name: 'Hidden One', is_test_account: false },
    { id: OTHER, name: 'Not Racing', is_test_account: false },
  );
  // Dana: official chip time (the race-day job / staff), and her Garmin run.
  db.tables.race_splits.push({ event_id: EVENT, athlete_id: DANA, point: 'finish', elapsed_sec: 11518, source: 'manual', recorded_at: 'x' });
  db.tables.athlete_activities.push(
    { id: 'dana-race', athlete_id: DANA, start_time: '2026-12-06T08:16:30', distance: 42450, duration: 11400, elapsed_duration: 11530, garmin_activity_id: 1, strava_activity_id: null, apple_workout_uuid: null, has_polyline: true, activity_type: 'running' },
    // Noa: a watch run, no official result yet.
    { id: 'noa-race', athlete_id: NOA, start_time: '2026-12-06T09:17:00', distance: 42300, duration: 13000, elapsed_duration: 13100, garmin_activity_id: null, strava_activity_id: 77, apple_workout_uuid: null, has_polyline: true, activity_type: 'running' },
    { id: 'other-run', athlete_id: OTHER, start_time: '2026-12-06T08:16:30', distance: 42450, duration: 11400, elapsed_duration: 11530, garmin_activity_id: 2, strava_activity_id: null, apple_workout_uuid: null, has_polyline: true, activity_type: 'running' },
  );
}

beforeEach(() => { flagOn = true; seed(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('gates', () => {
  it('401 without a verified session, on all three', async () => {
    asAnon();
    expect((await get()).status).toBe(401);
    expect((await post({ dryRun: true, text: '8123 3:11:58' })).status).toBe(401);
    expect((await put({ athleteId: DANA, action: 'no_run' })).status).toBe(401);
  });

  it('403 for a member on the two staff routes, with a code; nothing written', async () => {
    asMember();
    const a = await post({ dryRun: false, text: '8124 3:20:01' });
    expect(a.status).toBe(403);
    expect(await a.json()).toMatchObject({ code: 'staff_required' });
    expect((await put({ athleteId: DANA, action: 'no_run' })).status).toBe(403);
    expect(db.tables.race_splits).toHaveLength(1);
    expect(db.tables.race_result_links).toHaveLength(0);
  });

  it('404 with the flag off — members and staff alike', async () => {
    flagOn = false;
    asMember();
    const r = await get();
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ code: 'not_found' });
    asStaff();
    expect((await get()).status).toBe(404);
    expect((await post({ dryRun: true, text: '8123 3:11:58' })).status).toBe(404);
    expect((await put({ athleteId: DANA, action: 'no_run' })).status).toBe(404);
  });
});

describe('GET results-v2', () => {
  it('member: official ranked with the watch beside it; watch-only apart with the tag; opted-out absent; no staff fields', async () => {
    asMember();
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.official).toEqual([expect.objectContaining({ place: 1, athleteId: DANA, officialSec: 11518, watch: expect.objectContaining({ activityId: 'dana-race', sec: 11530 }) })]);
    expect(body.unofficial).toEqual([expect.objectContaining({ athleteId: NOA, tag: he.raceResults.unofficialTag, watch: expect.objectContaining({ activityId: 'noa-race' }) })]);
    expect(body.noTime.map((r: { athleteId: string }) => r.athleteId)).toEqual([AVI]);
    expect(body.podium).toEqual([{ place: 1, tied: false, athleteId: DANA }]);
    expect(JSON.stringify(body)).not.toContain(HIDDEN);
    expect(body.runners).toBeUndefined();
  });

  it('staff: flags (Avi: none — no official; add an official without a run → no_run), thresholds, linksReady', async () => {
    db.tables.race_splits.push({ event_id: EVENT, athlete_id: AVI, point: 'finish', elapsed_sec: 12001, source: 'manual', recorded_at: 'x' });
    asStaff();
    const body = await (await get()).json();
    const avi = body.runners.find((r: { athleteId: string }) => r.athleteId === AVI);
    expect(avi).toMatchObject({ status: 'official', flags: ['no_run'], watch: null });
    expect(body.runners.find((r: { athleteId: string }) => r.athleteId === HIDDEN)).toMatchObject({ optOut: true });
    expect(body).toMatchObject({ linksReady: true, flagged: 1, thresholds: { gapFlagSec: 180, startWindowMin: 30 }, timeZone: 'Europe/Madrid' });
  });

  it('before migration 404: decisions absent, still answers', async () => {
    seed({ links: false });
    asStaff();
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).linksReady).toBe(false);
  });
});

describe('POST official-backfill', () => {
  it('dry run first: the plan, nothing written', async () => {
    asStaff();
    const res = await post({ dryRun: true, text: ['Dorsal\tNombre\tTiempo real', '8124\tCOHEN, AVI\t3:20:01', '8123\tLEVI, DANA\t3:11:58', '5555\tStranger\t3:00:00'].join('\n') });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.counts).toEqual({ total: 3, change: 1, unchanged: 1, rejected: 1 });
    expect(body.plan.map((p: { status: string }) => p.status)).toEqual(['change', 'unchanged', 'rejected']);
    expect(db.tables.race_splits).toHaveLength(1);
  });

  it('apply writes the official finish at the staff rank; no push, no champions row unless asked', async () => {
    asStaff();
    const res = await post({ dryRun: false, text: '8124 Avi Cohen 3:20:01' });
    expect(await res.json()).toMatchObject({ dryRun: false, written: 1, published: 0 });
    expect(db.tables.race_splits.find((r) => r.athlete_id === AVI)).toMatchObject({ point: 'finish', elapsed_sec: 12001, source: 'manual' });
    expect(db.tables.race_results).toHaveLength(0);
  });

  it('an official result arriving later turns the watch-only runner official (tag gone), and publish feeds records', async () => {
    asStaff();
    const res = await post({ dryRun: false, rows: [{ athleteId: NOA, chip: '3:38:10' }], publish: true });
    expect(await res.json()).toMatchObject({ written: 1, published: 1 });
    expect(db.tables.race_results).toEqual([expect.objectContaining({ athlete_id: NOA, distance: 'marathon', seconds: 13090, race_date: '2026-12-06', activity_id: 'noa-race' })]);
    asMember();
    const body = await (await get()).json();
    expect(body.unofficial).toEqual([]);
    expect(body.official.map((r: { athleteId: string }) => r.athleteId)).toEqual([DANA, NOA]);
    // A second publish updates, never doubles.
    asStaff();
    await post({ dryRun: false, rows: [{ athleteId: NOA, chip: '3:38:00' }], publish: true });
    expect(db.tables.race_results).toHaveLength(1);
    expect(db.tables.race_results[0].seconds).toBe(13080);
  });

  it('bad bodies: 400 with a code', async () => {
    asStaff();
    const r = await post({ text: '8123 3:11:58' });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ code: 'bad_request' });
  });

  it("provider preview (Valencia): one search per bib, a row only when it is ours; nothing written", async () => {
    const html = (bib: string, name: string, chip: string) => `<table><thead><tr><th>Pos. oficial</th><th>Dorsal</th><th>Nombre</th><th>Tiempo oficial</th><th>Tiempo real</th><th>Categoría</th></tr></thead><tbody><tr><td>9</td><td>${bib}</td><td>${name}</td><td>3:22:00</td><td>${chip}</td><td>M-SENIOR</td></tr></tbody></table>`;
    const fetcher = vi.fn(async (_u: string, init: { body: string }) => {
      const bib = new URLSearchParams(init.body).get('txtdorsal')!;
      return new Response(bib === '8124' ? html('8124', 'COHEN, AVI', '3:20:01') : html(bib, 'SOMEONE, ELSE', '3:00:00'), { status: 200 });
    });
    vi.stubGlobal('fetch', fetcher);
    asStaff();
    const res = await post({ dryRun: true, source: 'provider' });
    const body = await res.json();
    expect(fetcher).toHaveBeenCalledTimes(2); // 8123, 8124 — not the opted-out runner's bib
    expect(body.plan).toEqual([expect.objectContaining({ status: 'change', seconds: 12001, runner: expect.objectContaining({ athleteId: AVI }) })]);
    expect(body.rowsForApply).toHaveLength(1);
    expect(db.tables.race_splits).toHaveLength(1);
  }, 10_000);

  it('provider for a race without one: 422 no_provider', async () => {
    seed({ name: 'Tel Aviv 10K' });
    db.tables.events[0].location = 'Tel Aviv';
    asStaff();
    const r = await post({ dryRun: true, source: 'provider' });
    expect(r.status).toBe(422);
    expect(await r.json()).toMatchObject({ code: 'no_provider' });
  });
});

describe('PUT watch-link', () => {
  it("attach: only the runner's own run; then the flag is gone", async () => {
    asStaff();
    const wrong = await put({ athleteId: NOA, action: 'attach', activityId: 'other-run' });
    expect(wrong.status).toBe(422);
    expect(await wrong.json()).toMatchObject({ code: 'activity_mismatch' });
    expect((await put({ athleteId: DANA, action: 'attach', activityId: 'dana-race' })).status).toBe(200);
    expect(db.tables.race_result_links).toEqual([expect.objectContaining({ event_id: EVENT, athlete_id: DANA, decision: 'attach', activity_id: 'dana-race' })]);
  });

  it('hide removes a watch-only run for members; clear brings it back', async () => {
    asStaff();
    expect((await put({ athleteId: NOA, action: 'hide' })).status).toBe(200);
    asMember();
    expect((await (await get()).json()).unofficial).toEqual([]);
    asStaff();
    expect((await put({ athleteId: NOA, action: 'clear' })).status).toBe(200);
    asMember();
    expect((await (await get()).json()).unofficial).toHaveLength(1);
  });

  it('no_run clears the staff flag', async () => {
    db.tables.race_splits.push({ event_id: EVENT, athlete_id: AVI, point: 'finish', elapsed_sec: 12001, source: 'manual', recorded_at: 'x' });
    asStaff();
    expect((await put({ athleteId: AVI, action: 'no_run' })).status).toBe(200);
    const body = await (await get()).json();
    expect(body.runners.find((r: { athleteId: string }) => r.athleteId === AVI).flags).toEqual([]);
  });

  it('400 on a bad body, 404 for a runner not in the race, 503 before migration 404', async () => {
    asStaff();
    expect((await put({ athleteId: DANA, action: 'attach' })).status).toBe(400);
    expect((await put({ athleteId: OTHER, action: 'no_run' })).status).toBe(404);
    seed({ links: false });
    const r = await put({ athleteId: DANA, action: 'no_run' });
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ code: 'unavailable' });
  });
});

describe('club records read the official time (S4c)', () => {
  it('flag on: a run with a race_results row reads the official seconds in its bucket; flag off: untouched', async () => {
    const { officialRecordTimesFor, withOfficialBuckets } = await import('@/lib/race-results/records');
    db.tables.race_results.push({ id: uid(), athlete_id: DANA, distance: 'marathon', seconds: 11518, race_date: '2026-12-06', activity_id: 'dana-race', deleted_at: null });
    const entry = (athleteId: string, seconds: number, activityId: string) => ({ athleteId, name: athleteId, groupId: null, gender: null, seconds, date: '2026-12-06', activityId, activityName: null, fromSegment: false, source: 'auto' as const, note: null });
    const snap = { buckets: [{ key: 'fm', entries: [entry('x', 11520, 'x-run'), entry('dana', 11530, 'dana-race')] }, { key: 'hm', entries: [entry('dana', 5400, 'dana-race')] }] };
    const on = withOfficialBuckets(snap, await officialRecordTimesFor(db.client as never, DANA));
    expect(on.buckets[0].entries.map((e) => [e.athleteId, e.seconds])).toEqual([['dana', 11518], ['x', 11520]]);
    expect(on.buckets[1].entries[0].seconds).toBe(5400);
    flagOn = false;
    expect(withOfficialBuckets(snap, await officialRecordTimesFor(db.client as never, DANA))).toBe(snap);
  });
});
