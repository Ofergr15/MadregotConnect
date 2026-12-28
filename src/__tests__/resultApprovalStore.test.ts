import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The club table under `club_result_approval`, over a small database in memory. */
type Row = Record<string, any>;
const h = vi.hoisted(() => ({ t: {} as Record<string, Record<string, any>[]>, broken: new Set<string>(), missing: new Set<string>(), cards: [] as unknown[], n: 0, during: null as null | (() => void), official: new Map<string, { bucket: string; seconds: number }>(), late: null as null | (() => Promise<void>) }));
vi.mock('@/lib/race-results/records', async (orig) => ({ ...(await orig<object>()), officialRecordTimes: async () => h.official }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (job: () => void) => job() }));
vi.mock('@/lib/youth/world', () => ({ clubHiddenIds: async () => new Set() }));
vi.mock('@/lib/athletes/test-accounts', () => ({ testAccountIds: async () => new Set() }));
vi.mock('@/lib/auth/pending-athletes', () => ({ pendingAthleteIds: async () => new Set(), seesPending: () => true }));
vi.mock('@/lib/records/club-record-card-server', () => ({ postClubRecordCards: async (_db: unknown, before: unknown) => { h.cards.push(before); } }));

import { CLUB_RECORDS_KEY, getClubRecords, markClubRecordsStale, readClubRecords, TTL_MS } from '@/lib/prs/club-records-store';
import { HELD_KEY, ownState, readOwnBreaks } from '@/lib/result-approval/apply';
import { readDecisions } from '@/lib/result-approval/store';

const KEY: Record<string, string[]> = { app_settings: ['key'], result_approvals: ['table_key', 'bucket_key', 'result_key'] };
const db = {
  rpc: async () => ({ data: true, error: null }),
  from: (table: string) => {
    const tests: Array<(r: Row) => boolean> = [];
    let range: [number, number] | null = null; let act = (): Row[] => (h.t[table] ?? []).filter((r) => tests.every((f) => f(r)));
    const run = () => {
      if (h.missing.has(table)) return { data: null, error: { code: '42P01', message: 'missing' } };
      if (h.broken.has(table)) return { data: null, error: { code: '57014', message: 'timeout' } };
      if (table === 'athletes') h.during?.();
      const got = act(); return { data: range ? got.slice(range[0], range[1] + 1) : got, error: null };
    };
    const q: Row = {};
    for (const m of ['select', 'order', 'gte']) q[m] = () => q;
    q.not = (c: string) => { tests.push((r) => r[c] != null); return q; };
    q.is = (c: string, v: unknown) => { tests.push((r) => (r[c] ?? null) === v); return q; };
    q.eq = (c: string, v: unknown) => { tests.push((r) => r[c] === v); return q; };
    q.in = (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return q; };
    q.limit = (n: number) => { range = [0, n - 1]; return q; };
    q.range = (a: number, b: number) => { range = [a, b]; return q; };
    q.maybeSingle = async () => { const r = run(); return { ...r, data: r.data?.[0] ?? null }; };
    const put = (rows: Row[], o?: { ignoreDuplicates?: boolean }) => { act = () => rows.flatMap((r) => {
      const list = (h.t[table] ??= []); const had = KEY[table] && list.find((x) => KEY[table].every((k) => x[k] === r[k]));
      if (had) { if (o?.ignoreDuplicates) return []; Object.assign(had, r); return [had]; }
      const row = { id: `id${++h.n}`, version: 1, origin: 'new', decided_at: null, decided_by: null, ...r }; list.push(row); return [row];
    }); return q; };
    q.insert = (r: Row | Row[]) => put([r].flat()); q.upsert = (r: Row | Row[], o: object) => put([r].flat(), o);
    q.update = (p: Row) => { const find = act; act = () => find().map((r) => Object.assign(r, p)); return q; };
    q.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve().then(run).then(async (r) => {
      const job = h.late;
      if (job && table === 'app_settings' && (r.data as Row[] | null)?.[0]?.key === 'club_records_held') { h.late = null; await job(); }
      return r;
    }).then(ok, no);
    return q;
  },
} as never;

const run = (athlete: string, id: string, seconds: number, day = '2026-12-01') => ({ id, athlete_id: athlete, activity_name: id, activity_type: 'running', start_time: `${day}T06:00:00`, distance: 10000, duration: seconds, laps: null });
const turn = (on: boolean) => { h.t.feature_enablements = [{ feature: 'club_result_approval', scope_type: 'club', scope_id: '*', enabled: on }]; };
const tenK = (s: { buckets: Array<{ key: string; entries: Array<{ athleteId: string; seconds: number }> }> }) => s.buckets.find((b) => b.key === '10k')!.entries.map((e) => [e.athleteId, e.seconds]);
const decide = (id: string, status: string) => { const r = h.t.result_approvals.find((x) => x.activity_id === id)!; Object.assign(r, { status, version: r.version + 1, decided_at: '2026-12-27T12:00:00Z' }); };
const waiting = () => h.t.result_approvals.filter((r) => r.status === 'waiting').map((r) => r.activity_id);

beforeEach(async () => {
  Object.assign(h, { cards: [], n: 0, during: null, official: new Map(), late: null }); h.broken.clear(); h.missing.clear();
  h.t = {
    athletes: ['a1', 'a2'].map((id) => ({ id, name: id, group_id: null, gender: 'male', birth_date: null, coach_id: (undefined as unknown) })),
    athlete_activities: [run('a1', 'r1', 2400), run('a2', 'r2', 2500)], app_settings: [], result_approvals: [], result_approval_events: [], feed_items: [],
  };
  const { COACH_ID } = await import('@/lib/constants');
  for (const a of h.t.athletes) Object.assign(a, { coach_id: COACH_ID, status: 'active' });
  turn(false);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
/** Off, then on, then a new fast run. */
async function newRun() {
  await getClubRecords(db); turn(true); await getClubRecords(db);
  h.t.athlete_activities.push(run('a2', 'fast', 2300, '2026-12-20')); await markClubRecordsStale(db);
  return getClubRecords(db);
}

describe('switch on', () => {
  it('nothing disappears on the first day, and no card is posted for it', async () => {
    const before = await getClubRecords(db);
    turn(true);
    const after = await getClubRecords(db);
    expect(after.recomputed).toBe(true);
    expect({ ...after.snapshot, computedAt: '' }).toEqual({ ...before.snapshot, computedAt: '' });
    expect(h.t.result_approvals.map((r) => [r.activity_id, r.status, r.origin])).toEqual([['r1', 'approved', 'baseline'], ['r2', 'approved', 'baseline']]);
    expect(h.cards).toEqual([null, null]);
    expect((await getClubRecords(db)).recomputed).toBe(false);
  });

  it('a new result waits: it is nowhere in the answer, the old one stays, the runner has their own history', async () => {
    const { snapshot } = await newRun();
    expect(tenK(snapshot)).toEqual([['a1', 2400], ['a2', 2500]]);
    expect(JSON.stringify(snapshot)).not.toMatch(/fast|2300|approvals/);
    expect(h.t.app_settings.find((r) => r.key === 'club_records')!.value).not.toMatch(/fast|2300/);
    expect(waiting()).toEqual(['fast']);
    expect((await readOwnBreaks(db, 'a2'))['10k'].map((b) => b.seconds)).toEqual([2500, 2300]);
    expect(await readOwnBreaks(db, 'a1')).toEqual({});
    const own = { athleteId: 'a2', sex: 'm' as const, decisions: await readDecisions(db, 'records', 'a2'), entries: snapshot.buckets.find((b) => b.key === '10k')!.entries, hidden: new Set<string>() };
    expect(ownState({ seconds: 2300, date: '2026-12-20T06:00:00', activityId: 'fast' }, own)).toEqual({ state: 'waiting', publicSeconds: 2500 });
    expect(ownState({ seconds: 2500, date: '2026-12-01T06:00:00', activityId: 'r2' }, own)).toBeNull();
  });

  it('approved: in the table at the next reading. Rejected: never, and asked about once', async () => {
    await newRun(); decide('fast', 'approved'); await markClubRecordsStale(db);
    expect(tenK((await getClubRecords(db)).snapshot)).toEqual([['a2', 2300], ['a1', 2400]]);
    decide('fast', 'rejected'); await markClubRecordsStale(db);
    expect(tenK((await getClubRecords(db)).snapshot)).toEqual([['a1', 2400], ['a2', 2500]]);
    expect(waiting()).toEqual([]);
  });

  it('a run marked only me is held and nobody is asked; a deleted run stops waiting', async () => {
    h.t.feed_items = [{ activity_id: 'fast', visibility: 'private' }];
    expect(tenK((await newRun()).snapshot)).toHaveLength(2);
    expect(waiting()).toEqual([]);
    h.t.feed_items = []; await markClubRecordsStale(db); await getClubRecords(db);
    expect(waiting()).toEqual(['fast']);
    h.t.athlete_activities.pop(); await markClubRecordsStale(db); await getClubRecords(db);
    expect(h.t.result_approvals.find((r) => r.activity_id === 'fast')!.status).toBe('withdrawn');
  });

  it('a decision made while the table is computed is in the table', async () => {
    await newRun(); await markClubRecordsStale(db);
    h.during = () => { h.during = null; decide('fast', 'approved'); void markClubRecordsStale(db); };
    expect(tenK((await getClubRecords(db)).snapshot)[0]).toEqual(['a2', 2300]);
  });
});

describe('a decision made after the last look, right before the table is stored', () => {
  /** The runner's own part is written last before the table: the moment after both walks. */
  const before = (job: () => Promise<void>) => { h.late = job; };
  const reads = async () => { const s = await getClubRecords(db); return [s.recomputed, tenK(s.snapshot)[0]]; };
  it('approved: the table is stored as too old, and the next reading has it', async () => {
    await newRun(); await markClubRecordsStale(db);
    before(async () => { decide('fast', 'approved'); await markClubRecordsStale(db); });
    expect(await reads()).toEqual([true, ['a1', 2400]]);
    expect((await readClubRecords(db))!.computedAt).toMatch(/^1970/);
    expect(await reads()).toEqual([true, ['a2', 2300]]);
    expect(await reads()).toEqual([false, ['a2', 2300]]);
  });
  it('turned down: it is not in the stored table for a moment', async () => {
    await newRun(); decide('fast', 'approved'); await markClubRecordsStale(db);
    before(async () => { decide('fast', 'rejected'); await markClubRecordsStale(db); });
    expect(await reads()).toEqual([true, ['a1', 2400]]);
    expect(JSON.stringify(await readClubRecords(db))).not.toMatch(/fast|2300/);
    expect(tenK((await getClubRecords(db)).snapshot)).toEqual([['a1', 2400], ['a2', 2500]]);
  });
  it('computed behind the answer (club_records_serve_old): a rejection made before the table is stored is not overwritten', async () => {
    await newRun(); decide('fast', 'approved'); await markClubRecordsStale(db); await getClubRecords(db);
    const table = () => h.t.app_settings.find((r) => r.key === CLUB_RECORDS_KEY)!;
    const stored = JSON.parse(table().value);
    table().value = JSON.stringify({ ...stored, computedAt: new Date(Date.now() - TTL_MS - 60_000).toISOString() });
    h.t.feature_enablements.push({ feature: 'club_records_serve_old', scope_type: 'club', scope_id: '*', enabled: true });
    before(async () => { decide('fast', 'rejected'); await markClubRecordsStale(db); });
    expect(await reads()).toEqual([false, ['a2', 2300]]); // the old one, and the new one is made behind it
    await vi.waitFor(() => expect(h.late).toBeNull()); await new Promise((r) => setTimeout(r, 20));
    expect((await readClubRecords(db))!.computedAt).toMatch(/^1970/);
    expect(await reads()).toEqual([true, ['a1', 2400]]);
    expect(JSON.stringify(await readClubRecords(db))).not.toMatch(/fast|2300/);
  });
});

it('computed behind the answer: a slow one that began before a newer table writes nothing, the runners\' own part included', async () => {
  await newRun();
  const row = (key: string) => h.t.app_settings.find((r) => r.key === key)!;
  row(CLUB_RECORDS_KEY).value = JSON.stringify({ ...JSON.parse(row(CLUB_RECORDS_KEY).value), computedAt: new Date(Date.now() - TTL_MS - 60_000).toISOString() });
  h.t.feature_enablements.push({ feature: 'club_records_serve_old', scope_type: 'club', scope_id: '*', enabled: true });
  let newer = '';
  h.during = () => {
    h.during = null;
    for (const key of [CLUB_RECORDS_KEY, HELD_KEY]) row(key).value = JSON.stringify({ ...JSON.parse(row(key).value), computedAt: new Date().toISOString(), newer: true });
    newer = JSON.stringify([row(CLUB_RECORDS_KEY).value, row(HELD_KEY).value]);
  };
  expect((await getClubRecords(db)).recomputed).toBe(false);
  await vi.waitFor(() => expect(h.during).toBeNull()); await new Promise((r) => setTimeout(r, 20));
  expect(JSON.stringify([row(CLUB_RECORDS_KEY).value, row(HELD_KEY).value])).toBe(newer);
});

describe('a run that nobody is asked about, because its runner stated a time or hid the distance', () => {
  const historyOf = (s: { breaks?: Record<string, Record<string, Array<{ activityId: string | null }>>> }, who: string) => (s.breaks!['10k'][who] ?? []).map((b) => b.activityId);
  const state = (o: Row) => { h.t.athlete_pr_overrides = [{ athlete_id: 'a2', bucket_key: '10k', seconds: null, achieved_on: null, note: null, hidden: false, ...o }]; };
  it.each([['stated', { seconds: 2500, achieved_on: '2026-12-01' }], ['hidden', { hidden: true }]])('%s: the faster run is in no history others see, only in their own', async (_what, o) => {
    state(o);
    const { snapshot } = await newRun();
    expect(JSON.stringify(snapshot)).not.toMatch(/fast|2300/);
    expect(waiting()).toEqual([]);
    expect((await readOwnBreaks(db, 'a2'))['10k'].map((b) => b.activityId)).toContain('fast');
    expect(historyOf(snapshot, 'a1')).toEqual(['r1']);
  });
  it('one that was approved before stays in the history; with the switch off nothing changes', async () => {
    await newRun(); decide('fast', 'approved'); state({ seconds: 2500, achieved_on: '2026-12-01' }); await markClubRecordsStale(db);
    expect(historyOf((await getClubRecords(db)).snapshot, 'a2')).toEqual(['r2', 'fast']);
    decide('fast', 'rejected'); turn(false);
    expect(historyOf((await getClubRecords(db)).snapshot, 'a2')).toEqual(['r2', 'fast']);
  });
  it('one that would not be in a top 10 stays in the history', async () => {
    for (let i = 0; i < 10; i += 1) { h.t.athletes.push({ ...h.t.athletes[0], id: `q${i}`, name: `q${i}` }); h.t.athlete_activities.push(run(`q${i}`, `rq${i}`, 2000 + i)); }
    state({ seconds: 2500, achieved_on: '2026-12-01' });
    expect(historyOf((await newRun()).snapshot, 'a2')).toEqual(['r2', 'fast']);
  });
});

describe('an official time faster than the watch', () => {
  const official = (id: string, seconds: number, bucket = '10k') => h.official.set(id, { bucket, seconds });
  it('the first day: it stays in the table, nobody is asked, and so at the next computation', async () => {
    official('r1', 2380); official('r2', 2100, '5k');
    await getClubRecords(db); turn(true);
    expect(tenK((await getClubRecords(db)).snapshot)).toEqual([['a1', 2400], ['a2', 2500]]);
    expect(h.t.result_approvals.map((r) => [r.activity_id, r.status, r.seconds])).toEqual([['r1', 'approved', 2380], ['r2', 'approved', 2500]]);
    await markClubRecordsStale(db);
    expect(tenK((await getClubRecords(db)).snapshot)).toEqual([['a1', 2400], ['a2', 2500]]);
    expect(waiting()).toEqual([]);
  });
  it('approved once: it is not asked about again; an official time that comes later is, once', async () => {
    official('fast', 2280); await newRun();
    expect(h.t.result_approvals.find((r) => r.activity_id === 'fast')).toMatchObject({ status: 'waiting', seconds: 2280 });
    const again = async () => { await markClubRecordsStale(db); return tenK((await getClubRecords(db)).snapshot)[0]; };
    decide('fast', 'approved');
    for (let i = 0; i < 2; i += 1) { expect(await again()).toEqual(['a2', 2300]); expect(waiting()).toEqual([]); }
    official('fast', 2250);
    expect(await again()).toEqual(['a1', 2400]); expect(waiting()).toEqual(['fast']);
    decide('fast', 'approved');
    expect(await again()).toEqual(['a2', 2300]); expect(waiting()).toEqual([]);
  });
});

describe('not read is not off', () => {
  it.each(['feature_enablements', 'result_approvals'])('%s fails: the last table stays and nothing is written', async (table) => {
    await newRun(); await markClubRecordsStale(db);
    const was = JSON.stringify(h.t.app_settings);
    h.broken.add(table);
    const { snapshot, recomputed } = await getClubRecords(db);
    expect([recomputed, tenK(snapshot)]).toEqual([false, [['a1', 2400], ['a2', 2500]]]);
    expect(JSON.stringify(h.t.app_settings)).toBe(was);
  });
  it('the migration was not run: as off', async () => {
    h.missing.add('result_approvals'); turn(true); h.t.athlete_activities.push(run('a2', 'fast', 2300));
    expect(tenK((await getClubRecords(db)).snapshot)[0]).toEqual(['a2', 2300]);
    expect((await readClubRecords(db))!.approvals).toBeUndefined();
    expect((await getClubRecords(db)).recomputed).toBe(false);
  });
});

it('turned off: every result is back, and no club record card for those that waited', async () => {
  await newRun(); h.cards = []; turn(false);
  expect(tenK((await getClubRecords(db)).snapshot)[0]).toEqual(['a2', 2300]);
  expect(h.cards).toEqual([null]);
});
