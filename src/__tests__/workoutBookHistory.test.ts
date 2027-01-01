import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Item 144: the club shelf with the published weeks in it (read, never written), a copy that keeps its pack, and an update. */

type Row = Record<string, unknown>;
let tables: Record<string, Row[]> = {};
let broken: Record<string, unknown> = {};
let on: string[] = [];
let caller: Row = {};
let raced = false;
const writes: string[] = [];

function table(name: string) {
  const tests: Array<(r: Row) => boolean> = [];
  let patch: Row | null = null;
  let added: Row | null = null;
  let window: [number, number] = [0, Infinity];
  const hits = () => (tables[name] ?? []).filter((r) => tests.every((t) => t(r)));
  const run = () => {
    if (broken[name]) return { data: null, error: broken[name] };
    if (patch) {
      writes.push(`update ${name}`);
      const found = raced ? [] : hits();
      for (const r of found) Object.assign(r, patch);
      return { data: found, error: null };
    }
    return { data: hits().slice(window[0], window[1] + 1), error: null };
  };
  const b: Row = {};
  b.select = () => b; b.order = () => b;
  b.eq = (c: string, v: unknown) => { tests.push((r) => r[c] === v); return b; };
  // Lets a row with no owner column through, so the reader's own check is what is tested.
  b.is = (c: string, v: unknown) => { tests.push((r) => (r[c] ?? null) === v); return b; };
  b.in = (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return b; };
  b.gte = (c: string, v: string) => { tests.push((r) => String(r[c]) >= v); return b; };
  b.range = (a: number, z: number) => { window = [a, z]; return b; };
  b.limit = (n: number) => { window = [0, n - 1]; return b; };
  b.insert = (r: Row) => { writes.push(`insert ${name}`); added = { id: `n${(tables[name] ?? []).length}`, ...r }; (tables[name] ??= []).push(added); return b; };
  b.update = (r: Row) => { patch = r; return b; };
  b.single = async () => ({ data: added, error: null });
  b.maybeSingle = async () => { const r = run(); return { data: (r.data as Row[] | null)?.[0] ?? null, error: r.error }; };
  b.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, no);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: table }) }));
vi.mock('@/lib/features/server', () => ({
  readEnablementRows: async (keys: string[]) => ({
    rows: on.filter((k) => keys.includes(k)).map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true })), failed: false,
  }),
  athleteFacts: async (id: string) => ({ id, groupId: null, role: 'coach', isAcademy: false }),
}));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller }) }));

const { GET, POST, PATCH } = await import('@/app/api/workouts/library/route');
const { hasWords, historyFrom, wholeWorkouts, foldBook } = await import('@/lib/workouts/library-history');
const { COACH_ID } = await import('@/lib/constants');

const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
const sets = (reps: number, pace: number, name = `${reps} × 1000`, metres = 1000) => ({
  dayOfWeek: 2, name,
  steps: [
    { order: 1, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'no_target' },
    { order: 2, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: reps, repeatSteps: [
      { order: 1, type: 'interval', durationType: 'distance', durationValue: metres, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace },
      { order: 2, type: 'rest', durationType: 'time', durationValue: 90, targetType: 'no_target' },
    ] },
  ],
});
const packs = (reps: number, pace: number, name?: string) => ({
  group1: { workouts: [sets(reps, pace, name)] }, group2: { workouts: [sets(reps, pace + 10, name)] }, group3: { workouts: [sets(reps, pace + 20, name)] },
});
const week = (id: string, ago: number, parsed: unknown, more: Row = {}): Row => ({
  id, coach_id: COACH_ID, athlete_id: null, status: 'pushed', week_start_date: day(ago), parsed_workouts: parsed, ...more,
});
type Item = { id: string; name: string; group: number | null; plannedOn: string | null; usedOn: string[]; firstSeenAt: string; version?: string; workout: Row };
const get = async (q = '') => {
  const res = await GET(new Request(`http://x/api/workouts/library?history=1${q}`));
  return { status: res.status, body: await res.json() as { items: Item[]; more: boolean; book?: Row } };
};
const send = async (method: 'POST' | 'PATCH', body: unknown) => {
  const res = await (method === 'POST' ? POST : PATCH)(new Request('http://x/api/workouts/library', { method, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() as Row };
};
const ID = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  tables = { workout_library: [], weekly_plans: [] };
  broken = {}; raced = false; writes.length = 0;
  on = ['workout_library', 'workout_library_save', 'workout_book_history'];
  caller = { athleteId: 'staff-1', role: 'coach', isSuperUser: false, isStaff: true };
});

describe('GET ?history=1', () => {
  it('gives each workout once per pack, with its newest pace and its days, and writes nothing', async () => {
    tables.weekly_plans = [week('a', 100, packs(6, 230)), week('b', 30, packs(6, 220, '6x1000')), week('c', 60, packs(6, 225))];
    const { body } = await get();
    expect(body.items.map((i) => i.group).sort()).toEqual([1, 2, 3]);
    const one = body.items.find((i) => i.group === 1)!;
    expect(one.plannedOn).toBe(day(28));
    expect(one.usedOn).toEqual([day(28), day(58), day(98)]);
    expect(one.firstSeenAt).toBe(day(98));
    expect(JSON.stringify(one.workout)).toContain('"targetPaceMinPerKm":220');
    expect(one.id).toMatch(/^week-/);
    expect(one.version).toBeUndefined();
    expect(body.book).toEqual({ history: 'ready', copy: true, update: true });
    expect(writes).toEqual([]);
  });

  it("never reads a trainee's own week, a draft, another year, or a row whose owner is not known", async () => {
    const unknown = week('u', 10, packs(9, 200, 'secret u'));
    delete unknown.athlete_id;
    tables.weekly_plans = [
      week('p', 10, { workouts: [sets(9, 200, 'secret p')] }, { athlete_id: 'trainee-1' }),
      week('d', 10, packs(9, 200, 'secret d'), { status: 'draft' }),
      week('o', 500, packs(9, 200, 'secret o')), unknown,
    ];
    expect((await get()).body.items).toEqual([]);
  });

  it('keeps the library when the weeks fail, and says so', async () => {
    tables.workout_library = [{ id: ID, fingerprint: 'f1', name: 'saved', workout_type: 'easy', group_number: null, workout: sets(5, 240), last_seen_at: day(3) }];
    broken.weekly_plans = { code: '57014' };
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.items).toHaveLength(1);
    expect(body.items[0].plannedOn).toBeNull();
    expect(body.book).toMatchObject({ history: 'failed' });
  });

  it('answers as before with the switch off', async () => {
    on = ['workout_library'];
    tables.weekly_plans = [week('a', 10, packs(6, 230))];
    const { body } = await get();
    expect(body.items).toEqual([]);
    expect(body.book).toBeUndefined();
  });

  it('finds by words, distance and pace', async () => {
    tables.weekly_plans = [week('a', 20, { workouts: [sets(6, 220), { ...sets(12, 200, 'ערב מהיר', 400), dayOfWeek: 4 }] })];
    const names = async (q: string) => (await get(q)).body.items.map((i) => i.name);
    expect(await names('&q=' + encodeURIComponent('6x1000'))).toEqual(['6 × 1000']);
    expect(await names('&q=' + encodeURIComponent('אינטרוולים 400'))).toEqual(['ערב מהיר']);
    expect(await names('&q=3:40')).toEqual(['6 × 1000']);
    expect(await names('&minPace=190&maxPace=205')).toEqual(['ערב מהיר']);
    expect(await names('&maxKm=3')).toEqual([]);
    expect(await names('&q=' + encodeURIComponent('גבעות'))).toEqual([]);
  });

  it('a copy with another pace stands beside the week it came from', async () => {
    tables.weekly_plans = [week('a', 20, { workouts: [sets(6, 220)] })];
    await send('POST', { workout: sets(6, 215), sameName: true });
    const { body } = await get();
    expect(body.items).toHaveLength(2);
    expect(body.items.filter((i) => i.version)).toHaveLength(1);
    expect(JSON.stringify(body)).not.toMatch(/savedBy|staff-1|replaces/);
  });
});

describe('POST', () => {
  it('keeps the pack, and refuses it while the switch is off', async () => {
    expect((await send('POST', { workout: sets(6, 230), group: 2 })).status).toBe(201);
    expect(tables.workout_library[0]).toMatchObject({ group_number: 2, source_plan_id: null });
    on = ['workout_library', 'workout_library_save'];
    expect((await send('POST', { workout: sets(7, 230), group: 2 })).status).toBe(400);
    expect((await send('POST', { workout: sets(7, 230), replaces: 'week-1' })).status).toBe(400);
    expect((await send('POST', { workout: sets(7, 230) })).status).toBe(201);
    expect(JSON.stringify(tables.workout_library[1])).not.toContain('savedBy');
  });

  it("puts a new version in the place of a week's workout, for the book only, until a later week has it again", async () => {
    tables.weekly_plans = [week('a', 20, packs(6, 230))];
    const before = JSON.stringify(tables.weekly_plans);
    const old = (await get()).body.items[0].id;
    // The same name is not "taken" by the one that is replaced.
    expect((await send('POST', { workout: sets(6, 225), replaces: old })).status).toBe(201);
    const { body } = await get();
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({ group: null, usedOn: [day(18)] });
    expect(body.items[0].version).toBeTruthy();
    expect(JSON.stringify(tables.weekly_plans)).toBe(before);
    expect(writes).toEqual(['insert workout_library']);
    tables.weekly_plans.push(week('later', -5, packs(6, 230)));
    expect((await get()).body.items).toHaveLength(4);
  });

  it("a new version of one pack leaves the other packs' workouts alone", async () => {
    tables.weekly_plans = [week('a', 20, packs(6, 230))];
    const two = (await get()).body.items.find((i) => i.group === 2)!;
    // Another pack's paces, or one pack's in place of another's, are not taken.
    expect((await send('POST', { workout: sets(6, 235), group: 3, replaces: two.id })).status).toBe(400);
    expect((await send('POST', { workout: sets(6, 235), group: 2, replaces: two.id, sameName: true })).status).toBe(201);
    const { body } = await get();
    expect(body.items.map((i) => i.group).sort()).toEqual([1, 2, 3]);
    expect(body.items.find((i) => i.group === 2)!.version).toBeTruthy();
    expect(body.items.filter((i) => i.version)).toHaveLength(1);
  });

  it('lets only an admin or a club coach replace, and only what is there', async () => {
    tables.weekly_plans = [week('a', 20, packs(6, 230))];
    const old = (await get()).body.items[0].id;
    expect((await send('POST', { workout: sets(6, 225), replaces: 'week-gone' }))).toMatchObject({ status: 409, body: { code: 'changed' } });
    caller = { athleteId: 'staff-2', role: 'academy_coach', isStaff: true };
    expect((await get()).body.book).toMatchObject({ copy: true, update: false });
    expect((await send('POST', { workout: sets(6, 225), replaces: old })).status).toBe(403);
    expect(writes).toEqual([]);
  });
});

describe('PATCH', () => {
  const saved = async () => {
    await send('POST', { workout: sets(6, 230), group: 2 });
    Object.assign(tables.workout_library[0], { id: ID });
    return String((await get()).body.items[0].version);
  };

  it('writes over the same row, for the same pack, and touches no week', async () => {
    tables.weekly_plans = [week('a', 20, packs(6, 230))];
    const before = JSON.stringify(tables.weekly_plans);
    await send('POST', { workout: sets(6, 231), group: 2, sameName: true });
    Object.assign(tables.workout_library[0], { id: ID });
    const version = (await get()).body.items.find((i) => i.id === ID)!.version;
    const res = await send('PATCH', { id: ID, version, workout: sets(8, 230) });
    expect(res).toMatchObject({ status: 200, body: { saved: true, item: { id: ID, name: '8 × 1000' } } });
    expect(tables.workout_library).toHaveLength(1);
    expect(tables.workout_library[0]).toMatchObject({ group_number: 2, name: '8 × 1000', workout: { savedBy: 'staff-1' } });
    expect(tables.workout_library[0].fingerprint).not.toBe(version);
    expect(JSON.stringify(tables.weekly_plans)).toBe(before);
    expect(writes.filter((w) => w.includes('weekly_plans'))).toEqual([]);
  });

  it('is for whoever saved it, and for an admin or a club coach', async () => {
    const version = await saved();
    caller = { athleteId: 'other', role: 'academy_coach', isStaff: true };
    expect((await get()).body.items[0].version).toBeUndefined();
    expect(await send('PATCH', { id: ID, version, workout: sets(8, 230) })).toMatchObject({ status: 403, body: { code: 'not_yours' } });
    caller = { athleteId: 'staff-1', role: 'academy_coach', isStaff: true };
    expect((await send('PATCH', { id: ID, version, workout: sets(8, 230) })).status).toBe(200);
  });

  it("never writes over a week's workout", async () => {
    tables.workout_library = [{ id: ID, fingerprint: 'f1', name: 'x', workout_type: 'easy', group_number: 1, workout: sets(5, 240), source_plan_id: null }];
    expect((await send('PATCH', { id: ID, version: 'f1', workout: sets(8, 230) })).status).toBe(403);
    expect(writes).toEqual([]);
  });

  it('stops when another version is there, before the write or during it', async () => {
    const version = await saved();
    expect(await send('PATCH', { id: ID, version: 'old', workout: sets(8, 230) })).toMatchObject({ status: 409, body: { code: 'changed' } });
    raced = true;
    expect(await send('PATCH', { id: ID, version, workout: sets(8, 230) })).toMatchObject({ status: 409, body: { code: 'changed' } });
    expect(tables.workout_library[0].name).toBe('6 × 1000');
  });

  it('asks about a taken name, and is closed with the switch off', async () => {
    const version = await saved();
    tables.workout_library.push({ id: 'z', name: '8 × 1000', workout_type: 'easy' });
    expect(await send('PATCH', { id: ID, version, workout: sets(8, 230) })).toMatchObject({ status: 409, body: { code: 'same_name' } });
    on = ['workout_library', 'workout_library_save'];
    expect((await send('PATCH', { id: ID, version, workout: sets(8, 230) })).status).toBe(404);
  });
});

describe('the parts', () => {
  it('folds a name, starts a year back, and never cuts a workout between its packs', () => {
    expect(foldBook(' 6 X 1000  ״חזק״ ')).toBe('6×1000 חזק');
    expect(historyFrom('2026-12-28')).toBe('2025-12-28');
    const item = (id: string, group: number, name: string) => ({
      id, group, name, type: 'easy' as const, distanceKm: 5, durationSec: null, workout: {}, sourcePlanId: null, firstSeenAt: null, lastSeenAt: null, plannedOn: null, usedOn: [],
    });
    const cut = wholeWorkouts([item('1', 1, 'a'), item('2', 1, 'b'), item('3', 2, 'a'), item('4', 2, 'b')], 3);
    expect(cut.items.map((i) => i.id)).toEqual(['1', '3']);
    expect(cut.more).toBe(true);
    expect(hasWords(item('1', 1, 'a'), '5 ק״מ')).toBe(true);
  });
});

describe('the shelf in order (`workout_book_tidy`)', () => {
  const two = () => { tables = { workout_library: [], weekly_plans: [week('w1', 7, packs(6, 200, 'שלישי')), week('w2', 14, packs(6, 210, 'חמישי'))] }; };
  it('off: a row for every day\'s name, as before', async () => {
    two();
    expect(new Set((await get()).body.items.map((i) => i.name))).toEqual(new Set(['שלישי', 'חמישי']));
  });
  it('on: one workout by its main part, all its packs, and nothing is written', async () => {
    two();
    on = [...on, 'workout_book_tidy'];
    const { items } = (await get()).body;
    expect(items.map((i) => `${i.name} ${i.group}`).sort()).toEqual(['6 × 1 ק״מ 1', '6 × 1 ק״מ 2', '6 × 1 ק״מ 3']);
    expect(items[0].usedOn).toHaveLength(2);
    expect((await get('&type=intervals&q=6')).body.items).toHaveLength(3);
    expect(writes).toEqual([]);
  });
});
