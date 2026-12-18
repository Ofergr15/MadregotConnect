import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * lib/race-results/server.ts, the DB half of race results v2, called directly against the in-memory DB:
 * each read and how it degrades before its migration, the derived load, the backfill apply, the champions
 * publish, the staff decision write and the provider preview loop. The rules (match.ts, backfill.ts) have
 * their own tests in raceResultsV2.test.ts and the routes are in raceResultsV2Routes.test.ts.
 */

const official = vi.hoisted(() => ({ parseResultsHtml: vi.fn(), matchOfficialRow: vi.fn() }));
vi.mock('@/lib/race-live/official-results', async (orig) => ({
  ...(await orig<typeof import('@/lib/race-live/official-results')>()),
  parseResultsHtml: official.parseResultsHtml,
  matchOfficialRow: official.matchOfficialRow,
}));

import {
  LINKS_TABLE, applyBackfill, fetchProviderRows, loadRaceResultsV2, publishChampions, readDecisions, readEvent,
  readFinishes, readRoster, readRuns, setDecision, type RaceEvent,
} from '@/lib/race-results/server';
import type { BackfillPlanRow, RosterEntry } from '@/lib/race-results/backfill';
import { BIB_DELAY_MS, OFFICIAL_RESULTS_USER_AGENT, ROUND_BUDGET_MS } from '@/lib/race-live/official-results';

const EVENT = uid();
const DANA = uid(), AVI = uid(), NOA = uid(), HIDDEN = uid();
const ACT_COLS = ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'elapsed_duration', 'garmin_activity_id', 'strava_activity_id', 'apple_workout_uuid', 'has_polyline', 'activity_type'];

type Schema = Record<string, string[]>;
let db: ReturnType<typeof createMemoryDb>;

function seed(over: Partial<Schema> = {}, drop: string[] = []) {
  const schema: Schema = {
    events: ['id', 'name', 'location', 'date', 'race_class', 'distances'],
    race_live_config: ['event_id', 'race_start_at', 'race_time_zone'],
    race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out'],
    athletes: ['id', 'name'],
    race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source', 'recorded_at'],
    athlete_activities: ACT_COLS,
    race_results: ['id', 'athlete_id', 'distance', 'seconds', 'race_name', 'race_date', 'activity_id', 'created_by', 'deleted_at'],
    [LINKS_TABLE]: ['event_id', 'athlete_id', 'decision', 'activity_id', 'decided_by', 'decided_at'],
    ...over,
  };
  for (const t of drop) delete schema[t];
  db = createMemoryDb({
    schema,
    unique: { race_splits: [['event_id', 'athlete_id', 'point']], [LINKS_TABLE]: [['event_id', 'athlete_id']] },
    defaults: { race_results: () => ({ id: uid(), deleted_at: null }) },
  });
  const t = db.tables;
  t.events?.push({ id: EVENT, name: 'Valencia Marathon', location: 'Valencia', date: '2026-12-06', race_class: 'marathon', distances: ['42.2K'] });
  t.race_live_config?.push({ event_id: EVENT, race_start_at: '2026-12-06T07:15:00.000Z', race_time_zone: null });
  t.race_entries?.push(
    { event_id: EVENT, athlete_id: DANA, bib: '8123', live_opt_out: false },
    { event_id: EVENT, athlete_id: AVI, bib: '8124', live_opt_out: null },
    { event_id: EVENT, athlete_id: NOA, bib: null, live_opt_out: false },
    { event_id: EVENT, athlete_id: HIDDEN, bib: '9', live_opt_out: true },
  );
  t.athletes?.push({ id: DANA, name: 'Dana Levi' }, { id: AVI, name: 'Avi Cohen' }, { id: NOA, name: null }, { id: HIDDEN, name: 'Hidden One' });
  t.race_splits?.push(
    { event_id: EVENT, athlete_id: DANA, point: 'finish', elapsed_sec: 11518.4, source: 'manual', recorded_at: 'x' },
    { event_id: EVENT, athlete_id: AVI, point: 'finish', elapsed_sec: 12001, source: 'organizer', recorded_at: 'x' },
    { event_id: EVENT, athlete_id: NOA, point: 'finish', elapsed_sec: 0, source: 'manual', recorded_at: 'x' },
    { event_id: EVENT, athlete_id: HIDDEN, point: '21k', elapsed_sec: 5000, source: 'manual', recorded_at: 'x' },
  );
  const run = (id: string, athlete: string, start: string, extra: Record<string, unknown> = {}) => ({
    id, athlete_id: athlete, start_time: start, distance: 42450, duration: 11400, elapsed_duration: 11530,
    garmin_activity_id: null, strava_activity_id: null, apple_workout_uuid: null, has_polyline: true, activity_type: 'running', ...extra,
  });
  t.athlete_activities?.push(
    run('dana-race', DANA, '2026-12-06T08:16:30', { garmin_activity_id: 1 }),
    run('noa-race', NOA, '2026-12-06T09:17:00', { strava_activity_id: 77, elapsed_duration: 0, has_polyline: null }),
    run('avi-apple', AVI, '2026-12-05T07:00:00', { apple_workout_uuid: 'U-1', distance: '5000', duration: '1500' }),
    run('avi-other', AVI, '2026-12-07T23:00:00', { garmin_activity_id: -5, strava_activity_id: '' }),
    run('avi-gym', AVI, '2026-12-06T12:00:00', { activity_type: 'strength_training' }),
    run('avi-old', AVI, '2026-11-01T08:00:00', { garmin_activity_id: 9 }),
  );
}

/** A client whose reads/writes on one table answer with `error` (a timeout, say), the rest untouched. */
function failing(table: string, error = { code: '57014', message: 'canceling statement due to statement timeout' }) {
  const chain: object = new Proxy({}, {
    get(_t, k) {
      if (k === 'then') return (res: (v: unknown) => void) => res({ data: null, error });
      return () => chain;
    },
  });
  return { from: (t: string) => (t === table ? chain : db.client.from(t)) } as never;
}

const ev = (over: Partial<RaceEvent> = {}): RaceEvent => ({
  id: EVENT, name: 'Valencia Marathon', location: 'Valencia', date: '2026-12-06', race_class: 'marathon', distances: ['42.2K'], ...over,
});
const selects = (table: string) => db.log.filter((l) => l.table === table && l.op === 'select');

beforeEach(() => { seed(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('readEvent', () => {
  it('the row, or null for an unknown id; an error throws', async () => {
    expect(await readEvent(db.client, EVENT)).toMatchObject({ id: EVENT, race_class: 'marathon' });
    expect(await readEvent(db.client, uid())).toBeNull();
    await expect(readEvent(failing('events'), EVENT)).rejects.toThrow('events: canceling statement');
  });
});

describe('readRoster', () => {
  it('every entry with its name, bib and opt-out as a boolean', async () => {
    const roster = await readRoster(db.client, EVENT);
    expect(roster).toEqual([
      { athleteId: DANA, bib: '8123', name: 'Dana Levi', optOut: false },
      { athleteId: AVI, bib: '8124', name: 'Avi Cohen', optOut: false },
      { athleteId: NOA, bib: null, name: null, optOut: false },
      { athleteId: HIDDEN, bib: '9', name: 'Hidden One', optOut: true },
    ]);
  });

  it('no entries: no athletes read', async () => {
    expect(await readRoster(db.client, uid())).toEqual([]);
    expect(selects('athletes')).toHaveLength(0);
  });

  it('a failed read throws, for either table', async () => {
    await expect(readRoster(failing('race_entries'), EVENT)).rejects.toThrow('race_entries:');
    await expect(readRoster(failing('athletes'), EVENT)).rejects.toThrow('athletes:');
  });
});

describe('readFinishes', () => {
  it('finish points only, positive only, rounded, with the source', async () => {
    const m = await readFinishes(db.client, EVENT);
    expect([...m.entries()]).toEqual([[DANA, { sec: 11518, source: 'manual' }], [AVI, { sec: 12001, source: 'organizer' }]]);
    await expect(readFinishes(failing('race_splits'), EVENT)).rejects.toThrow('race_splits:');
  });
});

describe('readRuns', () => {
  it('no runners: no read', async () => {
    expect(await readRuns(db.client, [], '2026-12-06')).toEqual([]);
    expect(selects('athlete_activities')).toHaveLength(0);
  });

  it('the day before to the day after, runs only, with each source told apart', async () => {
    const runs = await readRuns(db.client, [DANA, AVI, NOA], '2026-12-06');
    const byId = Object.fromEntries(runs.map((r) => [r.id, r]));
    expect(Object.keys(byId).sort()).toEqual(['avi-apple', 'avi-other', 'dana-race', 'noa-race']);
    expect(byId['dana-race']).toEqual({
      id: 'dana-race', athleteId: DANA, startTime: '2026-12-06T08:16:30', distanceM: 42450, movingSec: 11400, elapsedSec: 11530, source: 'garmin', hasMap: true,
    });
    expect(byId['noa-race']).toMatchObject({ source: 'strava', elapsedSec: null, hasMap: false });
    expect(byId['avi-apple']).toMatchObject({ source: 'apple', distanceM: 5000, movingSec: 1500 });
    // A non-positive garmin id and an empty strava id are neither.
    expect(byId['avi-other'].source).toBe('other');
    const f = selects('athlete_activities')[0].filters;
    expect(f).toContain('start_time=gte.2026-12-05T00:00:00');
    expect(f).toContain('start_time=lte.2026-12-07T23:59:59');
  });

  it('before the later columns: degrades a step at a time, never to "no run"', async () => {
    seed({ athlete_activities: ACT_COLS.filter((c) => c !== 'apple_workout_uuid' && c !== 'has_polyline') });
    const runs = await readRuns(db.client, [DANA], '2026-12-06');
    expect(runs.map((r) => r.id)).toEqual(['dana-race']);
    expect(runs[0]).toMatchObject({ elapsedSec: 11530, hasMap: false });
    expect(selects('athlete_activities')).toHaveLength(2);

    seed({ athlete_activities: ACT_COLS.filter((c) => !['apple_workout_uuid', 'has_polyline', 'elapsed_duration'].includes(c)) });
    const bare = await readRuns(db.client, [DANA], '2026-12-06');
    expect(bare[0]).toMatchObject({ id: 'dana-race', elapsedSec: null });
    expect(selects('athlete_activities')).toHaveLength(3);
  });

  it('any other failure throws: a failed read must not flag every runner no_run', async () => {
    await expect(readRuns(failing('athlete_activities'), [DANA], '2026-12-06')).rejects.toThrow('athlete_activities:');
  });
});

describe('readDecisions', () => {
  it('before migration 404: not ready, no decisions', async () => {
    seed({}, [LINKS_TABLE]);
    const d = await readDecisions(db.client, EVENT);
    expect(d.ready).toBe(false);
    expect(d.byAthlete.size).toBe(0);
  });

  it('attach (with a run), no_run and hide; an attach with no run or an unknown kind is ignored', async () => {
    db.tables[LINKS_TABLE].push(
      { event_id: EVENT, athlete_id: DANA, decision: 'attach', activity_id: 'dana-race' },
      { event_id: EVENT, athlete_id: AVI, decision: 'no_run', activity_id: null },
      { event_id: EVENT, athlete_id: NOA, decision: 'hide', activity_id: null },
      { event_id: EVENT, athlete_id: HIDDEN, decision: 'attach', activity_id: null },
      { event_id: EVENT, athlete_id: uid(), decision: 'maybe', activity_id: null },
    );
    const d = await readDecisions(db.client, EVENT);
    expect(d.ready).toBe(true);
    expect([...d.byAthlete.entries()]).toEqual([
      [DANA, { kind: 'attach', activityId: 'dana-race' }], [AVI, { kind: 'no_run' }], [NOA, { kind: 'hide' }],
    ]);
  });

  it('any other failure throws', async () => {
    await expect(readDecisions(failing(LINKS_TABLE), EVENT)).rejects.toThrow(`${LINKS_TABLE}:`);
  });
});

describe('loadRaceResultsV2', () => {
  it('no such event: null', async () => {
    expect(await loadRaceResultsV2(db.client, uid())).toBeNull();
  });

  it('the frame from the event and config; official only from source manual', async () => {
    const l = (await loadRaceResultsV2(db.client, EVENT))!;
    expect(l.frame).toEqual({ date: '2026-12-06', gunAt: '2026-12-06T07:15:00.000Z', timeZone: 'Europe/Madrid', courseM: expect.any(Number) });
    expect(l.linksReady).toBe(true);
    const row = (id: string) => l.rows.find((r) => r.athleteId === id)!;
    expect(row(DANA)).toMatchObject({ status: 'official', officialSec: 11518 });
    // Avi's finish is the organizer's, not the official one.
    expect(row(AVI).officialSec).toBeNull();
    expect(l.official.get(AVI)).toEqual({ sec: 12001, source: 'organizer' });
    expect(l.rows).toHaveLength(4);
  });

  it('a configured zone wins over the place', async () => {
    db.tables.race_live_config[0].race_time_zone = 'Asia/Jerusalem';
    expect((await loadRaceResultsV2(db.client, EVENT))!.frame!.timeZone).toBe('Asia/Jerusalem');
  });

  it('before migration 404 (no zone column): the gun still read; with no config table, no gun', async () => {
    seed({ race_live_config: ['event_id', 'race_start_at'] });
    expect((await loadRaceResultsV2(db.client, EVENT))!.frame!.gunAt).toBe('2026-12-06T07:15:00.000Z');
    expect(selects('race_live_config')).toHaveLength(2);
    seed({}, ['race_live_config']);
    const l = (await loadRaceResultsV2(db.client, EVENT))!;
    expect(l.frame!.gunAt).toBeNull();
    expect(selects('race_live_config')).toHaveLength(1);
  });

  it('a config read that fails for another reason throws', async () => {
    await expect(loadRaceResultsV2(failing('race_live_config'), EVENT)).rejects.toThrow('race_live_config:');
  });

  it('an event with no date: no frame, no rows, no runs read', async () => {
    db.tables.events[0].date = null;
    const l = (await loadRaceResultsV2(db.client, EVENT))!;
    expect(l.frame).toBeNull();
    expect(l.rows).toEqual([]);
    expect(l.roster).toHaveLength(4);
    expect(selects('athlete_activities')).toHaveLength(0);
  });

  it('a run staff attached outside the ±1 day net is read by id', async () => {
    db.tables[LINKS_TABLE].push({ event_id: EVENT, athlete_id: AVI, decision: 'attach', activity_id: 'avi-old' });
    const l = (await loadRaceResultsV2(db.client, EVENT))!;
    expect(selects('athlete_activities')).toHaveLength(2);
    expect(selects('athlete_activities')[1].filters).toContain('id=in.(avi-old)');
    expect(l.rows.find((r) => r.athleteId === AVI)!.watch).toMatchObject({ activityId: 'avi-old' });
  });

  it('an attached run already in the net is not read twice', async () => {
    db.tables[LINKS_TABLE].push({ event_id: EVENT, athlete_id: DANA, decision: 'attach', activity_id: 'dana-race' });
    await loadRaceResultsV2(db.client, EVENT);
    expect(selects('athlete_activities')).toHaveLength(1);
  });
});

const planRow = (over: Partial<BackfillPlanRow>): BackfillPlanRow => ({
  line: 1, input: { athleteId: null, bib: null, name: null }, status: 'change', reason: null, matchedBy: 'bib',
  runner: null, seconds: null, timeKind: 'chip', gunSec: null, current: null, ...over,
});
const runner = (athleteId: string) => ({ athleteId, name: null, bib: null, optedOut: false });

describe('applyBackfill', () => {
  beforeEach(() => { vi.spyOn(console, 'info').mockImplementation(() => undefined); });

  it('writes only change rows with a runner and a time, at source manual; no publish without asking', async () => {
    const plan = [
      planRow({ runner: runner(AVI), seconds: 12100, current: { sec: 12001, source: 'organizer' } }),
      planRow({ runner: runner(NOA), seconds: null }),
      planRow({ runner: null, seconds: 9999 }),
      planRow({ status: 'unchanged', runner: runner(DANA), seconds: 11518 }),
      planRow({ status: 'rejected', runner: runner(HIDDEN), seconds: 1 }),
    ];
    const out = await applyBackfill(db.client, EVENT, plan, { by: 'staff-1', publish: false });
    expect(out).toEqual({ written: 1, published: 0, publishSkipped: null });
    const avi = db.tables.race_splits.find((r) => r.athlete_id === AVI && r.point === 'finish');
    expect(avi).toMatchObject({ elapsed_sec: 12100, source: 'manual' });
    expect(db.tables.race_splits.filter((r) => r.athlete_id === HIDDEN && r.point === 'finish')).toHaveLength(0);
    expect(db.tables.race_results).toHaveLength(0);
    expect(console.info).toHaveBeenCalledWith('[race-results] backfill applied', expect.objectContaining({ eventId: EVENT, by: 'staff-1' }));
  });

  it('nothing to change: no write, no log', async () => {
    const out = await applyBackfill(db.client, EVENT, [planRow({ status: 'unchanged', runner: runner(DANA), seconds: 11518 })], { by: null, publish: false });
    expect(out.written).toBe(0);
    expect(db.log.filter((l) => l.table === 'race_splits' && l.op === 'upsert')).toHaveLength(0);
    expect(console.info).not.toHaveBeenCalled();
  });

  it('with publish: the champions rows for change and unchanged runners', async () => {
    const plan = [
      planRow({ runner: runner(AVI), seconds: 12100 }),
      planRow({ status: 'unchanged', runner: runner(DANA), seconds: 11518 }),
      planRow({ status: 'rejected', runner: runner(NOA), seconds: 13000 }),
    ];
    const out = await applyBackfill(db.client, EVENT, plan, { by: 'staff-1', publish: true });
    expect(out).toEqual({ written: 1, published: 2, publishSkipped: null });
    expect(db.tables.race_results.map((r) => r.athlete_id).sort()).toEqual([DANA, AVI].sort());
  });
});

describe('publishChampions', () => {
  it('no runners: nothing read', async () => {
    expect(await publishChampions(db.client, EVENT, [], null)).toEqual({ published: 0, publishSkipped: null });
    expect(db.log).toHaveLength(0);
  });

  it('a new row per official runner, with the race name, date, distance, its run and who', async () => {
    const out = await publishChampions(db.client, EVENT, [DANA, AVI], 'staff-1');
    // Avi has no official (manual) finish, so only Dana is published.
    expect(out).toEqual({ published: 1, publishSkipped: null });
    expect(db.tables.race_results).toEqual([expect.objectContaining({
      athlete_id: DANA, distance: 'marathon', seconds: 11518, race_date: '2026-12-06', race_name: 'Valencia Marathon',
      activity_id: 'dana-race', created_by: 'staff-1',
    })]);
  });

  it('a second publish updates the row, never doubles it, and keeps a linked run', async () => {
    db.tables.race_results.push({ id: 'rr1', athlete_id: DANA, distance: 'marathon', seconds: 11600, race_date: '2026-12-06', race_name: 'x', activity_id: 'kept', created_by: null, deleted_at: null });
    await publishChampions(db.client, EVENT, [DANA], null);
    expect(db.tables.race_results).toHaveLength(1);
    expect(db.tables.race_results[0]).toMatchObject({ id: 'rr1', seconds: 11518, activity_id: 'kept' });
  });

  it('an existing row with no run gets the derived run', async () => {
    db.tables.race_results.push({ id: 'rr1', athlete_id: DANA, distance: 'marathon', seconds: 11600, race_date: '2026-12-06', race_name: 'x', activity_id: null, created_by: null, deleted_at: null });
    await publishChampions(db.client, EVENT, [DANA], null);
    expect(db.tables.race_results[0]).toMatchObject({ activity_id: 'dana-race' });
  });

  it('a run already linked to another runner\'s row is left unlinked; a deleted row does not count', async () => {
    db.tables.race_results.push(
      { id: 'other', athlete_id: uid(), distance: 'half', seconds: 1, race_date: '2026-01-01', race_name: 'y', activity_id: 'dana-race', created_by: null, deleted_at: null },
      { id: 'gone', athlete_id: DANA, distance: 'marathon', seconds: 1, race_date: '2026-12-06', race_name: 'z', activity_id: null, created_by: null, deleted_at: '2026-12-07' },
    );
    await publishChampions(db.client, EVENT, [DANA], null);
    const mine = db.tables.race_results.filter((r) => r.athlete_id === DANA && r.deleted_at === null);
    expect(mine).toEqual([expect.objectContaining({ seconds: 11518, activity_id: null })]);
  });

  it('a long race name is cut to 80; an unnamed race stores null', async () => {
    db.tables.events[0].name = `Valencia ${'x'.repeat(100)}`;
    await publishChampions(db.client, EVENT, [DANA], null);
    expect(db.tables.race_results[0].race_name).toHaveLength(80);
    seed();
    db.tables.events[0].name = null;
    await publishChampions(db.client, EVENT, [DANA], null);
    expect(db.tables.race_results[0].race_name).toBeNull();
  });

  it('skips with a reason: no race date, not a records distance, no race_results table', async () => {
    db.tables.events[0].date = null;
    expect(await publishChampions(db.client, EVENT, [DANA], null)).toEqual({ published: 0, publishSkipped: 'no race date' });
    seed();
    Object.assign(db.tables.events[0], { race_class: null, distances: ['15K'] });
    expect((await publishChampions(db.client, EVENT, [DANA], null)).publishSkipped).toMatch(/not a records distance/);
    seed({}, ['race_results']);
    expect(await publishChampions(db.client, EVENT, [DANA], null)).toEqual({ published: 0, publishSkipped: 'migration 163 not applied (race_results)' });
  });

  it('a failed read throws; a failed write is warned and not counted', async () => {
    await expect(publishChampions(failing('race_results'), EVENT, [DANA], null)).rejects.toThrow('race_results:');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    seed({ race_results: ['id', 'athlete_id', 'distance', 'seconds', 'race_date', 'activity_id', 'created_by', 'deleted_at'] });
    const out = await publishChampions(db.client, EVENT, [DANA], null);
    expect(out.published).toBe(0);
    expect(warn).toHaveBeenCalledWith('[race-results] champions row not written', DANA, expect.any(String));
  });
});

describe('setDecision', () => {
  it('attach keeps the run; no_run and hide store none; a second call replaces the first', async () => {
    expect(await setDecision(db.client, EVENT, DANA, 'attach', 'dana-race', 'staff-1')).toBe('ok');
    expect(db.tables[LINKS_TABLE]).toEqual([expect.objectContaining({ athlete_id: DANA, decision: 'attach', activity_id: 'dana-race', decided_by: 'staff-1' })]);
    expect(await setDecision(db.client, EVENT, DANA, 'no_run', 'dana-race', null)).toBe('ok');
    expect(db.tables[LINKS_TABLE]).toEqual([expect.objectContaining({ decision: 'no_run', activity_id: null })]);
    expect(await setDecision(db.client, EVENT, DANA, 'hide', 'x', null)).toBe('ok');
    expect(db.tables[LINKS_TABLE][0]).toMatchObject({ decision: 'hide', activity_id: null });
    expect(Date.parse(db.tables[LINKS_TABLE][0].decided_at)).not.toBeNaN();
  });

  it('clear deletes only that runner\'s row', async () => {
    await setDecision(db.client, EVENT, DANA, 'hide', null, null);
    await setDecision(db.client, EVENT, AVI, 'no_run', null, null);
    expect(await setDecision(db.client, EVENT, DANA, 'clear', null, null)).toBe('ok');
    expect(db.tables[LINKS_TABLE].map((r) => r.athlete_id)).toEqual([AVI]);
  });

  it('before migration 404: unavailable; any other failure: failed, with a warning', async () => {
    seed({}, [LINKS_TABLE]);
    expect(await setDecision(db.client, EVENT, DANA, 'hide', null, null)).toBe('unavailable');
    expect(await setDecision(db.client, EVENT, DANA, 'clear', null, null)).toBe('unavailable');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await setDecision(failing(LINKS_TABLE), EVENT, DANA, 'hide', null, null)).toBe('failed');
    expect(warn).toHaveBeenCalled();
  });
});

describe('fetchProviderRows', () => {
  const roster: RosterEntry[] = [
    { athleteId: DANA, bib: ' 8123 ', name: 'Dana Levi', optOut: false },
    { athleteId: AVI, bib: '8124', name: 'Avi Cohen', optOut: false },
    { athleteId: NOA, bib: null, name: 'Noa', optOut: false },
    { athleteId: uid(), bib: '  ', name: 'Blank', optOut: false },
    { athleteId: HIDDEN, bib: '9', name: 'Hidden', optOut: true },
  ];
  const html = (status = 200, body = '<table></table>') => ({ status, ok: status >= 200 && status < 300, text: async () => body });
  const okRow = (name: string, chipSec: number) => ({ ok: true, row: { bib: 'b', name, category: 'M', gunSec: chipSec + 30, chipSec }, chipSec });

  beforeEach(() => {
    official.parseResultsHtml.mockReset().mockReturnValue({ rows: [] });
    official.matchOfficialRow.mockReset();
  });
  const deps = (fetcher: unknown, clockValues?: number[]) => {
    const sleep = vi.fn(async () => undefined);
    const clock = clockValues ? () => clockValues.shift() ?? 1e12 : () => 0;
    return { fetcher: fetcher as typeof fetch, sleep, clock };
  };

  it('only the Valencia marathon', async () => {
    const fetcher = vi.fn();
    expect(await fetchProviderRows(ev({ name: 'Tel Aviv Marathon', location: 'Tel Aviv' }), roster, deps(fetcher))).toBeNull();
    expect(await fetchProviderRows(ev({ race_class: 'half' }), roster, deps(fetcher))).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('one honest POST per bib, never for an opted-out or bib-less runner, paced apart', async () => {
    const fetcher = vi.fn(async () => html());
    official.matchOfficialRow.mockReturnValueOnce(okRow('LEVI, DANA', 11518)).mockReturnValueOnce(okRow('COHEN, AVI', 12001));
    const d = deps(fetcher);
    const out = (await fetchProviderRows(ev(), roster, d))!;
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://resultados.valenciaciudaddelrunning.com/2026/maraton-buscar.php');
    expect(init).toMatchObject({ method: 'POST', body: 'txtdorsal=8123', cache: 'no-store' });
    expect((init.headers as Record<string, string>)['user-agent']).toBe(OFFICIAL_RESULTS_USER_AGENT);
    expect(d.sleep.mock.calls).toEqual([[BIB_DELAY_MS]]);
    expect(out).toMatchObject({ asked: 2, unreached: 0, refused: null, skipped: [] });
    expect(out.rows).toEqual([
      { line: 1, athleteId: DANA, bib: ' 8123 ', name: 'LEVI, DANA', chip: 11518, gun: 11548, times: [], badTime: false },
      { line: 2, athleteId: AVI, bib: '8124', name: 'COHEN, AVI', chip: 12001, gun: 12031, times: [], badTime: false },
    ]);
    expect(official.matchOfficialRow.mock.calls[0][1]).toEqual({ athleteId: DANA, bib: ' 8123 ', name: 'Dana Levi', gender: null });
  });

  it('the year comes from the event date, else the current year', async () => {
    const fetcher = vi.fn(async () => html());
    official.matchOfficialRow.mockReturnValue({ ok: false, reason: 'no-row' });
    await fetchProviderRows(ev({ date: '2025-12-07' }), roster.slice(1, 2), deps(fetcher));
    expect((fetcher.mock.calls[0] as unknown[])[0]).toContain('/2025/');
    fetcher.mockClear();
    await fetchProviderRows(ev({ date: null }), roster.slice(1, 2), deps(fetcher));
    expect((fetcher.mock.calls[0] as unknown[])[0]).toContain(`/${new Date().getUTCFullYear()}/`);
  });

  it('a refusal stops the round and counts the rest as unreached', async () => {
    const fetcher = vi.fn(async () => html(429, ''));
    const out = (await fetchProviderRows(ev(), roster, deps(fetcher)))!;
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ asked: 1, refused: 'refused (429)', unreached: 1, rows: [] });
  });

  it('a captcha page is a refusal too', async () => {
    const fetcher = vi.fn(async () => html(200, '<div class="cf-challenge"></div>'));
    expect((await fetchProviderRows(ev(), roster, deps(fetcher)))!.refused).toBe('captcha');
  });

  it('a changed page layout stops the round', async () => {
    official.parseResultsHtml.mockReturnValue({ error: 'layout' });
    const out = (await fetchProviderRows(ev(), roster, deps(vi.fn(async () => html()))))!;
    expect(out).toMatchObject({ refused: 'page layout changed', unreached: 1, asked: 1 });
  });

  it('an HTTP error, a non-match and a network failure skip that runner and go on', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(html(500, 'oops'))
      .mockResolvedValueOnce(html());
    official.matchOfficialRow.mockReturnValue({ ok: false, reason: 'name-mismatch' });
    const out = (await fetchProviderRows(ev(), roster, deps(fetcher)))!;
    expect(out.skipped).toEqual([{ athleteId: DANA, reason: 'http 500' }, { athleteId: AVI, reason: 'name-mismatch' }]);
    expect(out.asked).toBe(2);

    const down = vi.fn(async () => { throw new Error('ECONNRESET'); });
    const out2 = (await fetchProviderRows(ev(), roster, deps(down)))!;
    expect(out2.skipped).toEqual([{ athleteId: DANA, reason: 'unreachable' }, { athleteId: AVI, reason: 'unreachable' }]);
  });

  it('out of time budget: the rest are unreached and not asked', async () => {
    const fetcher = vi.fn(async () => html());
    official.matchOfficialRow.mockReturnValue({ ok: false, reason: 'no-row' });
    // started = 0; first bib at 0 (asked), second at the budget (stops).
    const out = (await fetchProviderRows(ev(), roster, deps(fetcher, [0, 0, ROUND_BUDGET_MS])))!;
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ asked: 1, unreached: 1 });
  });
});
