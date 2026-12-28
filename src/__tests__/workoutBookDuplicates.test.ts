import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Item 159: a new workout is not saved to the book a second time under another name (switch `workout_book_no_duplicates`).
 * Both shelves: the club's (/api/workouts/library) and the academy's (/api/academy/library).
 * The first block is the switch off. It is the same file on the commit before this change, and the answers are the same there.
 */

type Row = Record<string, any>;
let db: ReturnType<typeof createMemoryDb>;
let caller: Row = {};
let broken: (q: Row) => boolean = () => false;
let before: (q: Row) => Promise<unknown> | null = () => null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: async () => ({ denied: null, caller }),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));

const club = await import('@/app/api/workouts/library/route');
const academy = await import('@/app/api/academy/library/route');
const { COACH_ID } = await import('@/lib/constants');

const COACH = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER = 'aaaaaaaa-0000-4000-8000-000000000002';
const NO_DUPES = 'workout_book_no_duplicates';

const turn = (feature: string, enabled = true) => db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled });

beforeEach(() => {
  broken = () => false;
  before = () => null;
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      athletes: ['id', 'name', 'group_id', 'role', 'extra_roles', 'is_academy'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'status', 'week_start_date', 'parsed_workouts'],
      workout_library: ['id', 'fingerprint', 'name', 'workout_type', 'distance_km', 'duration_sec', 'group_number', 'workout', 'source_plan_id', 'first_seen_at', 'last_seen_at'],
      academy_workout_library: ['id', 'scope', 'owner_id', 'name', 'kind', 'notes', 'steps', 'use_count', 'last_used_at', 'created_at', 'updated_at', 'archived_at', 'kind_confirmed'],
    },
    unique: { workout_library: [['id'], ['fingerprint']], academy_workout_library: [['id']] },
    defaults: {
      workout_library: () => ({ id: uid(), first_seen_at: '2026-12-01T00:00:00Z' }),
      academy_workout_library: () => ({ id: uid(), use_count: 0, last_used_at: null, archived_at: null }),
    },
    fail: (q) => (broken(q as Row) ? { code: '57014', message: 'canceled' } : null),
    wait: (q) => before(q as Row),
  });
  db.tables.athletes.push({ id: COACH, name: 'Coach', role: 'coach', extra_roles: [], is_academy: false, group_id: null });
  caller = { athleteId: COACH, role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false };
  for (const f of ['workout_library', 'workout_library_save', 'workout_book_history']) turn(f);
});

// ── the workouts ──
const run = (m: number, more: Row = {}): Row => ({ order: 1, type: 'interval', durationType: 'distance', durationValue: m, targetType: 'no_target', ...more });
const paced = (m: number, min: number, max = min, more: Row = {}) => run(m, { targetType: 'pace', targetPaceMinPerKm: min, targetPaceMaxPerKm: max, ...more });
const rest = (s: number): Row => ({ order: 2, type: 'rest', durationType: 'time', durationValue: s, targetType: 'no_target' });
const times = (n: number, ...steps: Row[]): Row => ({ order: 1, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: n, repeatSteps: steps });
const warm: Row = { order: 1, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'no_target' };
const sets = (reps = 6, pace = 230) => [warm, times(reps, paced(1000, pace), rest(90))];
const rel = (fastPct: number, slowPct: number, m = 1000): Row => ({ type: 'interval', durationType: 'distance', durationValue: m, targetType: 'pace', intensity: { fastPct, slowPct } });

const call = async (fn: (r: Request) => Promise<Response>, method: string, body: unknown) => {
  const res = await fn(new Request('http://x/api', { method, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() as Row };
};
const save = (name: unknown, steps: Row[], more: Row = {}, extra: Row = {}) => call(club.POST, 'POST', { workout: { name, steps, ...extra }, ...more });
const book = (name: unknown, steps: Row[], more: Row = {}) => call(academy.POST, 'POST', { name, kind: 'intervals', steps, ...more });
const rows = () => db.tables.workout_library;
const shelf = () => db.tables.academy_workout_library;
const entry = (more: Row): Row => {
  const r = { id: uid(), scope: 'mine', owner_id: COACH, name: 'x', kind: 'intervals', notes: null, steps: [rel(105, 100)], use_count: 0, archived_at: null, created_at: '2026-12-01', ...more };
  shelf().push(r);
  return r;
};
const found = (r: { status: number; body: Row }, code: string, existing: unknown) => {
  expect([r.status, r.body.code]).toEqual([409, code]);
  expect(r.body.existing).toEqual(existing);
};

describe('the switch is off', () => {
  const steps: Array<[string, () => Promise<unknown>]> = [
    ['new', () => save('6 × 1000', sets())],
    ['the same again', () => save('6 × 1000', sets())],
    ['the same under another name', () => save('Thursday', sets())],
    ['another one, same name', () => save('Thursday', sets(5))],
    ['another one, same name, yes', () => save('Thursday', sets(5), { sameName: true })],
    ['no name', () => save(' ', sets())],
    ['no steps', () => save('empty', [])],
    ['a pack', () => save('packed', sets(4), { group: 2, saveAnyway: true })],
    ['academy new', () => book('hills', [rel(105, 100)])],
    ['academy, the same under another name', () => book('more hills', [rel(105, 100)])],
    ['academy, same name', () => book('hills', [rel(90, 80)])],
    ['academy, no name', () => book('', [rel(90, 80)])],
  ];
  const answers = async () => {
    const out: unknown[] = [];
    for (const [what, go] of steps) out.push([what, await go()]);
    const kept = [...rows(), ...shelf()].map(({ id: _i, last_seen_at: _l, created_at: _c, ...r }) => r);
    return JSON.stringify([out, kept]).replace(/[0-9a-f]{8}-0000-4000-8000-[0-9a-f]{12}/g, 'ID').replace(/"(created_at|createdAt)":"[^"]*"/g, '"at":0');
  };
  it('answers and stores as before, to the letter', async () => {
    const text = await answers();
    expect(text).toContain('same_name');
    expect(text).not.toMatch(/name_missing|already_in_book|name_taken|duplicatesChecked/);
    expect(createHash('sha256').update(text).digest('hex')).toBe('b2d8e3c4589a6512195759df6d3548509629e36514b4a463537501b79f3bb4b0');
  });
  it('a read of the switch that fails is the switch off', async () => {
    turn(NO_DUPES);
    broken = (q) => q.table === 'feature_enablements';
    expect((await book('a', [rel(105, 100)])).status).toBe(200);
    const again = await book('b', [rel(105, 100)]);
    expect(again.status).toBe(200);
    expect(again.body).not.toHaveProperty('duplicatesChecked');
  });
});

describe('the club shelf', () => {
  beforeEach(() => turn(NO_DUPES));

  it('needs a name', async () => {
    for (const name of [undefined, '', '   ', '\u200f', 7]) {
      const r = await save(name, sets());
      expect([r.status, r.body.code]).toEqual([400, 'name_missing']);
    }
    expect(rows()).toHaveLength(0);
    expect((await save('named', [])).body.code).toBe('bad_request');
  });

  it('finds the same structure under another name, and saves nothing', async () => {
    const first = await save('6 × 1000', sets());
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ saved: true, duplicatesChecked: true });
    found(await save('Thursday', sets()), 'already_in_book', { id: first.body.item.id, name: '6 × 1000' });
    expect(rows()).toHaveLength(1);
  });

  it.each<[string, Row[], Row]>([
    ['its note, description and day', [{ ...warm, notes: 'slowly' }, ...sets().slice(1)], { description: 'words', dayOfWeek: 5 }],
    ['the repeats written out', [warm, ...Array.from({ length: 6 }, () => [paced(1000, 230), rest(90)]).flat()], {}],
    ['sets inside sets', [warm, times(2, times(3, paced(1000, 230), rest(90)))], {}],
    ['a part of a metre and of a second', [warm, times(6, paced(999.8, 230.2, 229.9), rest(90.3))], {}],
    ['"active" for the work', [warm, times(6, paced(1000, 230, 230, { type: 'active' }), rest(90))], {}],
    ['one end of the pace', [warm, times(6, run(1000, { targetType: 'pace', targetPaceMaxPerKm: 230 }), rest(90))], {}],
    ['the pace in the note alone', [warm, times(6, run(1000, { notes: '3:50' }), rest(90))], {}],
  ])('it is the same workout with %s', async (_what, steps, extra) => {
    await save('one', sets());
    expect((await save('two', steps, { keepNotes: true }, extra)).body.code).toBe('already_in_book');
    expect(rows()).toHaveLength(1);
  });

  it.each<[string, Row[]]>([
    ['another pace', sets(6, 231)],
    ['no pace', [warm, times(6, run(1000), rest(90))]],
    ['another number of repeats', sets(5)],
    ['another distance', [warm, times(6, paced(1200, 230), rest(90))]],
    ['the same number as time', [warm, times(6, paced(1000, 230, 230, { durationType: 'time' }), rest(90))]],
    ['another recovery', [warm, times(6, paced(1000, 230), rest(120))]],
    ['a recovery that is run', [warm, times(6, paced(1000, 230), { ...rest(90), type: 'recovery' })]],
    ['another order', [times(6, paced(1000, 230), rest(90)), warm]],
    ["the packs' paces", [warm, times(6, paced(1000, 230, 230, { group2Pace: { min: 240, max: 240 }, group3Pace: { min: 250, max: 250 } }), rest(90))]],
    ["the packs' paces in a note", [warm, times(6, paced(1000, 230, 230, { notes: '3:50 (4:00) ((4:10))' }), rest(90))]],
  ])('it is another workout with %s', async (_what, steps) => {
    await save('one', sets());
    expect((await save('two', steps)).status).toBe(201);
    expect(rows()).toHaveLength(2);
  });

  it('work with no length is told by its note', async () => {
    const free = (notes: string) => [run(0, { durationType: 'open', durationValue: undefined, notes })];
    await save('one', free('hills until tired'), { keepNotes: true });
    expect((await save('two', free('stairs'), { keepNotes: true })).status).toBe(201);
    expect((await save('three', free('Hills  until tired'), { keepNotes: true })).body.code).toBe('already_in_book');
  });

  it('saveAnyway saves it under a name that is free', async () => {
    const first = await save('one', sets());
    await save('other', sets(5));
    const again = await save('two', sets(), { saveAnyway: true });
    expect([again.status, again.body.duplicatesChecked]).toEqual([201, true]);
    expect(rows()).toHaveLength(3);
    found(await save('ONE ', sets(), { saveAnyway: true }), 'already_in_book', { id: first.body.item.id, name: 'one' });
    expect((await save('other', sets(), { saveAnyway: true })).body.code).toBe('name_taken');
    expect(rows()).toHaveLength(3);
    // Only the word true is a yes.
    expect((await save('three', sets(), { saveAnyway: 'yes' })).status).toBe(409);
  });

  it('a name another workout has is taken, however it is typed', async () => {
    const first = await save('6 × 1000', sets());
    for (const more of [{}, { sameName: true }, { saveAnyway: true }]) {
      found(await save('6x1000', sets(6, 220), more), 'name_taken', { id: first.body.item.id, name: '6 × 1000' });
    }
    expect(rows()).toHaveLength(1);
  });

  const week = (parsed: unknown, more: Row = {}) => db.tables.weekly_plans.push({
    id: uid(), coach_id: COACH_ID, athlete_id: null, status: 'pushed', week_start_date: new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10), parsed_workouts: parsed, ...more,
  });
  const packs = (...paces: number[]) => Object.fromEntries(paces.map((p, i) => [`group${i + 1}`, { workouts: [{ dayOfWeek: 2, name: 'club week', steps: sets(6, p) }] }]));
  const allPacks = [warm, times(6, paced(1000, 230, 230, { group2Pace: { min: 240, max: 240 }, group3Pace: { min: 250, max: 250 } }), rest(90))];

  it("a published week's workout is in the book: for everybody when all the packs have it, and for one pack by its own pace", async () => {
    week(packs(230, 240, 250));
    const all = await save('mine', allPacks);
    expect([all.body.code, all.body.existing.name]).toEqual(['already_in_book', 'club week']);
    expect(all.body.existing.id).toMatch(/^week-/);
    expect((await save('mine', sets(6, 240), { group: 2 })).body.code).toBe('already_in_book');
    expect((await save('for all at one pace', sets(6, 230))).status).toBe(201);
    expect((await save('third, faster', sets(6, 245), { group: 3 })).status).toBe(201);
  });

  it("one pack's workout is in the book when the workout for everybody has that pace for it", async () => {
    await save('for all', allPacks);
    expect((await save('second pack', sets(6, 240), { group: 2 })).body.code).toBe('already_in_book');
    expect((await save('second pack, faster', sets(6, 230), { group: 2 })).status).toBe(201);
    expect((await save('for all, in words', [warm, times(6, run(1000, { notes: '3:50 (4:00) ((4:10))' }), rest(90))])).body.code).toBe('already_in_book');
  });

  it('one pack can have its version under the name the other packs have, and not another workout', async () => {
    await save('ladder', sets(6, 230), { group: 1 });
    expect((await save('ladder', sets(6, 240), { group: 2 })).status).toBe(201);
    expect((await save('ladder', sets(9, 250), { group: 3 })).body.code).toBe('name_taken');
    expect((await save('ladder', sets(6, 235), { group: 2 })).body.code).toBe('name_taken');
  });

  it("does not look at, or name, a week this person's book does not show", async () => {
    week({ workouts: [{ dayOfWeek: 1, name: 'private words', steps: sets() }] }, { athlete_id: OTHER });
    week({ workouts: [{ dayOfWeek: 1, name: 'draft words', steps: sets() }] }, { status: 'draft' });
    expect((await save('mine', sets())).status).toBe(201);
    db.tables.weekly_plans.length = 0; rows().length = 0;
    db.tables.feature_enablements.find((r) => r.feature === 'workout_book_history')!.enabled = false;
    week({ workouts: [{ dayOfWeek: 1, name: 'week words', steps: sets() }] });
    const r = await save('mine', sets());
    expect([r.status, r.body.duplicatesChecked]).toEqual([201, true]);
  });

  it('renaming or editing a workout is not a duplicate of itself', async () => {
    const made = await save('one', sets());
    const at = () => rows().find((r) => r.id === made.body.item.id)!;
    const patch = (name: string, steps: Row[]) => call(club.PATCH, 'PATCH', { id: at().id, version: at().fingerprint, workout: { name, steps } });
    expect(await patch('one, renamed', sets())).toMatchObject({ status: 200, body: { saved: true } });
    expect(await patch('one, renamed', sets(7))).toMatchObject({ status: 200, body: { saved: true } });
    expect(rows()).toHaveLength(1);
    // The old structure is free again, although its first id is still in use.
    expect((await save('one', sets())).status).toBe(201);
    expect(rows()).toHaveLength(2);
  });

  it("a new version of a week's workout is not a duplicate of the one it replaces", async () => {
    week({ workouts: [{ dayOfWeek: 2, name: 'club week', steps: sets() }] });
    const list = await club.GET(new Request('http://x/api?history=1')).then((r) => r.json());
    const r = await save('club week, better name', sets(), { replaces: list.items[0].id });
    expect([r.status, r.body.duplicatesChecked]).toEqual([201, true]);
  });

  describe("one pack's new version of a week's workout, with other steps", () => {
    const idOf = async (group: number) => (await club.GET(new Request('http://x/api?history=1')).then((r) => r.json()))
      .items.find((i: Row) => i.group === group && i.name === 'club week' && i.id.startsWith('week-')).id as string;

    it("keeps the name: the other packs' rows of the same workout do not take it, one pack after another", async () => {
      week(packs(230, 240, 250));
      expect((await save('club week', sets(8, 240), { group: 2, replaces: await idOf(2) })).status).toBe(201);
      expect((await save('club week', sets(7, 250), { group: 3, replaces: await idOf(3), saveAnyway: true })).status).toBe(201);
      expect((await save('Club  week', sets(9, 230), { group: 1, replaces: await idOf(1) })).status).toBe(201);
      expect(rows().map((r) => [r.group_number, r.name])).toEqual([[2, 'club week'], [3, 'club week'], [1, 'Club  week']]);
    });

    it('also when the same steps are there under another name and the person saves anyway', async () => {
      week(packs(230, 240, 250));
      await save('eights', sets(8, 240), { group: 2 });
      const at = { group: 2, replaces: await idOf(2) };
      expect((await save('club week', sets(8, 240), at)).body.code).toBe('already_in_book');
      expect((await save('club week', sets(8, 240), { ...at, saveAnyway: true })).status).toBe(201);
    });

    it('a different workout with that name still takes it, for everybody, for another pack or for the same one', async () => {
      week(packs(230, 240, 250));
      const at = { group: 2, replaces: await idOf(2) };
      for (const group of [null, 1, 2]) {
        const other = await save('ladder', sets(12, 235), group === null ? {} : { group });
        for (const more of [{}, { saveAnyway: true }]) found(await save('ladder', sets(8, 240), { ...at, ...more }), 'name_taken', { id: other.body.item.id, name: 'ladder' });
        rows().length = 0;
      }
      // Under the workout's own name too, when it is another workout.
      rows().push({ id: uid(), fingerprint: 'other', name: 'club week', workout_type: 'intervals', distance_km: 5, duration_sec: null, group_number: 3, workout: { steps: sets(12, 235) }, source_plan_id: null, first_seen_at: '2026-12-01T00:00:00Z', last_seen_at: '2026-12-01T00:00:00Z' });
      expect((await save('club week', sets(8, 240), at)).body.code).toBe('name_taken');
    });

    it('without `replaces` nothing changes: the name is taken', async () => {
      week(packs(230, 240, 250));
      expect((await save('club week', sets(8, 240), { group: 2, saveAnyway: true })).body.code).toBe('name_taken');
    });
  });

  it.each(['workout_library', 'weekly_plans'])('a read of %s that fails: saved, and it says it was not checked', async (table) => {
    await save('one', sets());
    broken = (q) => q.table === table && q.op === 'select';
    const r = await save('two', sets(5));
    expect([r.status, r.body.saved, r.body.duplicatesChecked]).toEqual([201, true, false]);
    expect(rows()).toHaveLength(2);
  });

  it('what was read still counts when the weeks fail', async () => {
    await save('one', sets());
    broken = (q) => q.table === 'weekly_plans';
    expect((await save('two', sets())).body.code).toBe('already_in_book');
  });

  it('a save that fails is a failed save, and a missing table is not ready', async () => {
    broken = (q) => q.op === 'insert';
    expect((await save('one', sets())).status).toBe(500);
    delete (db.tables as Row).workout_library;
    broken = () => false;
    expect((await save('one', sets())).body.code).toBe('not_ready');
  });

  it('two saves at once under two names: one row', async () => {
    // Both have read the book before either writes.
    let waiting = 0; let open = () => {};
    const both = new Promise<void>((r) => { open = r; });
    before = (q) => { if (q.op !== 'insert') return null; if (++waiting === 2) open(); return both; };
    const [a, b] = await Promise.all([save('one', sets()), save('two', sets())]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const [won, lost] = a.status === 201 ? [a, b] : [b, a];
    found(lost, 'already_in_book', { id: won.body.item.id, name: won.body.item.name });
    expect(rows()).toHaveLength(1);
  });

  it('tells nobody who saved it, and writes no more than the row', async () => {
    await save('one', sets());
    const r = await save('two', sets());
    expect(Object.keys(r.body).sort()).toEqual(['code', 'error', 'existing']);
    expect(JSON.stringify(r.body)).not.toContain(COACH);
    expect(db.log.filter((q) => q.op !== 'select').map((q) => `${q.op} ${q.table}`)).toEqual(['insert workout_library']);
  });
});

describe('the academy shelf', () => {
  beforeEach(() => turn(NO_DUPES));

  it('needs a name', async () => {
    const r = await book('  ', [rel(105, 100)]);
    expect([r.status, r.body.code]).toEqual([400, 'name_missing']);
  });

  it('finds the same relative paces under another name, on both shelves this coach sees', async () => {
    const own = entry({ name: 'own', steps: [rel(105, 100)] });
    const canon = entry({ name: 'canon', scope: 'academy', owner_id: OTHER, steps: [rel(92, 88)] });
    found(await book('new', [rel(105, 100)]), 'already_in_book', { id: own.id, name: 'own' });
    found(await book('new', [rel(92, 88)]), 'already_in_book', { id: canon.id, name: 'canon' });
    found(await book('Canon', [rel(70, 65)]), 'name_taken', { id: canon.id, name: 'canon' });
    expect(shelf()).toHaveLength(2);
    const other = await book('new', [rel(105, 99)]);
    expect([other.status, other.body.duplicatesChecked, other.body.entry.name]).toEqual([200, true, 'new']);
    expect((await book('own again', [rel(105, 100)], { saveAnyway: true })).status).toBe(200);
  });

  it("another coach's own shelf is never named, and an archived workout does not count", async () => {
    entry({ name: 'hidden words', owner_id: OTHER });
    entry({ name: 'old words', archived_at: '2026-12-02' });
    const r = await book('hidden words', [rel(105, 100)]);
    expect([r.status, r.body.duplicatesChecked]).toEqual([200, true]);
    expect(shelf()).toHaveLength(3);
  });

  it('a rename or an edit is not a duplicate of itself', async () => {
    const e = entry({ name: 'one' });
    const edit = (more: Row) => call(academy.PATCH, 'PATCH', { id: e.id, action: 'edit', ...more });
    expect((await edit({ name: 'two', steps: [rel(105, 100)] })).status).toBe(200);
    expect((await edit({ steps: [rel(80, 75)] })).status).toBe(200);
    expect(shelf()).toHaveLength(1);
  });

  it('a read that fails: saved, not checked; a name the shelf refuses is said without a row', async () => {
    entry({ name: 'one' });
    broken = (q) => q.table === 'academy_workout_library' && q.op === 'select';
    const r = await book('two', [rel(105, 100)]);
    expect([r.status, r.body.duplicatesChecked]).toEqual([200, false]);
    // The helper has no index on lower(name) of live rows, so the refusal is played here.
    const insert = db.client.from;
    db.client.from = (t: string) => {
      const b = insert(t);
      if (t === 'academy_workout_library') b.insert = () => ({ select: () => ({ single: async () => ({ data: null, error: { code: '23505' } }) }) });
      return b;
    };
    found(await book('one', [rel(60, 55)]), 'name_taken', null);
  });

  it('two saves at once under two names: one row', async () => {
    let waiting = 0; let open = () => {};
    const both = new Promise<void>((r) => { open = r; });
    before = (q) => { if (q.op !== 'insert') return null; if (++waiting === 2) open(); return both; };
    const done = await Promise.all([book('one', [rel(105, 100)]), book('two', [rel(105, 100)])]);
    expect(done.map((d) => d.status).sort()).toEqual([200, 409]);
    expect(shelf()).toHaveLength(1);
  });
});
