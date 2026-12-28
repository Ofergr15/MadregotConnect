import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Item 159, the other ways into the book: an edit and a rename on both shelves, the academy's import and its fill, and the composer's
 * templates (/api/academy/workouts). Switch `workout_book_no_duplicates`; a new workout is in workoutBookDuplicates.test.ts.
 * The first block is the switch off. It passes, to the letter, on the commit before this change too.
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
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: caller }) }));

const club = await import('@/app/api/workouts/library/route');
const academy = await import('@/app/api/academy/library/route');
const importing = await import('@/app/api/academy/library/import/route');
const templates = await import('@/app/api/academy/workouts/route');
const { COACH_ID } = await import('@/lib/constants');

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER = 'aaaaaaaa-0000-4000-8000-000000000002';
const NO_DUPES = 'workout_book_no_duplicates';
const LIB = ['id', 'scope', 'owner_id', 'name', 'kind', 'notes', 'steps', 'use_count', 'last_used_at', 'created_at', 'updated_at', 'archived_at'];

const turn = (feature: string, enabled = true) => db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled });

function start(library = [...LIB, 'kind_confirmed', 'import_key']) {
  broken = () => false;
  before = () => null;
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      athletes: ['id', 'name', 'group_id', 'role', 'extra_roles', 'is_academy'],
      groups: ['id', 'name', 'coach_id', 'pace_profile'],
      academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'status', 'week_start_date', 'parsed_workouts'],
      day_sessions: ['id', 'session_date', 'title', 'steps'],
      academy_workouts: ['id', 'coach_id', 'name', 'workout', 'created_at'],
      workout_library: ['id', 'fingerprint', 'name', 'workout_type', 'distance_km', 'duration_sec', 'group_number', 'workout', 'source_plan_id', 'first_seen_at', 'last_seen_at'],
      academy_workout_library: library,
    },
    unique: { workout_library: [['id'], ['fingerprint']], academy_workout_library: [['id'], ['owner_id', 'scope', 'name']], academy_workouts: [['id']] },
    defaults: {
      workout_library: () => ({ id: uid(), first_seen_at: '2026-12-01T00:00:00Z' }),
      academy_workout_library: () => ({ id: uid(), use_count: 0, last_used_at: null, archived_at: null, created_at: '2026-12-01T00:00:00Z' }),
      academy_workouts: () => ({ id: uid(), created_at: '2026-12-01T00:00:00Z' }),
    },
    fail: (q) => (broken(q as Row) ? { code: '57014', message: 'canceled' } : null),
    wait: (q) => before(q as Row),
  });
  db.tables.athletes.push({ id: ME, name: 'Coach', role: 'coach', extra_roles: [], is_academy: false, group_id: null });
  // The packs by their goal: what the first pack's paces are read against.
  for (const goal of ['2:30', '2:35', '2:45']) db.tables.groups.push({ id: uid(), name: `SUB ${goal}`, coach_id: COACH_ID, pace_profile: { marathonGoal: `SUB ${goal}` } });
  caller = { athleteId: ME, role: 'coach', roles: ['coach', 'academy_manager'], isStaff: true, isSuperUser: false };
  for (const f of ['workout_library', 'workout_library_save', 'workout_book_history']) turn(f);
}
beforeEach(() => start());

// ── the workouts ──
const paced = (m: number, pace: number, more: Row = {}): Row => ({ order: 1, type: 'interval', durationType: 'distance', durationValue: m, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace, ...more });
const rest = (s: number): Row => ({ order: 2, type: 'rest', durationType: 'time', durationValue: s, targetType: 'no_target' });
const times = (n: number, ...steps: Row[]): Row => ({ order: 1, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: n, repeatSteps: steps });
const warm: Row = { order: 1, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'no_target' };
const sets = (reps = 6, pace = 230) => [warm, times(reps, paced(1000, pace), rest(90))];
const rel = (fastPct: number, slowPct: number, m = 1000): Row => ({ type: 'interval', durationType: 'distance', durationValue: m, targetType: 'pace', intensity: { fastPct, slowPct } });
const session = (dayOfWeek: number, reps: number, metres: number, pace = 225): Row => ({ dayOfWeek, name: `day ${dayOfWeek}`, steps: [
  { type: 'active', targetType: 'pace', durationType: 'time', durationValue: 900, targetPaceMinPerKm: 285, targetPaceMaxPerKm: 315 },
  { type: 'interval', targetType: 'no_target', repeatCount: reps, durationType: 'time', durationValue: 0, repeatSteps: [
    { type: 'interval', targetType: 'pace', durationType: 'distance', durationValue: metres, targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace },
    { type: 'rest', targetType: 'no_target', durationType: 'time', durationValue: 90 },
  ] },
] });

const call = async (fn: (r: Request) => Promise<Response>, method: string, body: unknown) => {
  const res = await fn(new Request('http://x/api', { method, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() as Row };
};
const save = (name: string, steps: Row[], more: Row = {}) => call(club.POST, 'POST', { workout: { name, steps }, ...more });
const rows = () => db.tables.workout_library;
const shelf = () => db.tables.academy_workout_library;
const kept = () => db.tables.academy_workouts;
const row = (name: string) => rows().find((r) => r.name === name)!;
const update = (name: string, workout: Row, more: Row = {}) => call(club.PATCH, 'PATCH', { id: row(name).id, version: row(name).fingerprint, workout, ...more });
const entry = (more: Row): Row => {
  const r = { id: uid(), scope: 'mine', owner_id: ME, name: 'x', kind: 'intervals', notes: null, steps: [rel(105, 100)], use_count: 0, last_used_at: null, archived_at: null, created_at: '2026-12-01', ...more };
  shelf().push(r);
  return r;
};
const edit = (e: Row, more: Row) => call(academy.PATCH, 'PATCH', { id: e.id, action: 'edit', ...more });
const history = (...workouts: Row[]) => db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, status: 'draft', week_start_date: '2026-09-06', parsed_workouts: { workouts } });
const list = async (): Promise<Row[]> => (await importing.GET(new Request('http://x/api')).then((r) => r.json())).candidates;
const bring = (keys: string[], more: Row = {}) => call(importing.POST, 'POST', { keys, kinds: Object.fromEntries(keys.map((k) => [k, 'intervals'])), ...more });
const fill = (more: Row = {}) => call(importing.POST, 'POST', { action: 'fill', ...more });
const template = (name: unknown, steps: Row[] | undefined, more: Row = {}) => call(templates.POST, 'POST', { name, workout: { name, steps }, ...more });
const found = (r: { status: number; body: Row }, code: string, existing: unknown) => {
  expect([r.status, r.body.code]).toEqual([409, code]);
  expect(r.body.existing).toEqual(existing);
};

describe('the switch is off', () => {
  it('answers and stores as before, to the letter', async () => {
    const out: unknown[] = [];
    const say = async (what: string, r: Promise<unknown>) => { out.push([what, await r]); };
    await save('one', sets()); await save('two', sets(5));
    await say('club: another name', update('two', { name: 'three', steps: sets(5) }));
    await say('club: into the same workout', update('three', { name: 'three', steps: sets() }));
    await say('club: a name that is there', update('three', { name: 'one', steps: sets(7) }));
    await say('club: a name that is there, yes', update('three', { name: 'one', steps: sets(7) }, { sameName: true, saveAnyway: true }));
    await say('club: nothing new', update('one', { name: 'one', steps: sets() }));
    await say('club: no name', update('one', { name: ' ', steps: sets() }));
    await say('club: an old version', call(club.PATCH, 'PATCH', { id: row('one').id, version: 'old', workout: { name: 'one', steps: sets(3) } }));
    const a = entry({ name: 'a' }); const b = entry({ name: 'b', steps: [rel(92, 88)] });
    await say('academy: into the same workout', edit(b, { name: 'b', kind: 'tempo', notes: ' words ', steps: a.steps, saveAnyway: true }));
    await say('academy: a name that is there', edit(b, { name: 'a' }));
    await say('academy: no name', edit(b, { name: ' ' }));
    await say('academy: the type alone', edit(b, { kind: 'easy' }));
    history(session(1, 6, 1000), session(2, 6, 1000, 240), session(3, 10, 400), session(4, 4, 2000));
    const keys = (await list()).map((c) => c.key as string).sort();
    out.push(['keys', keys]);
    await say('import', bring([keys[0], 'no such key'], { saveAnyway: true }));
    await say('import again', bring([keys[0]]));
    await say('import, a name that is taken', (async () => {
      const name = (await list()).find((c) => c.key === keys[1])!.name;
      before = (q) => { if (q.op === 'insert' && q.table === 'academy_workout_library') { before = () => null; entry({ name, scope: 'academy' }); } return null; };
      return bring([keys[1]]);
    })());
    await say('fill', fill());
    await say('fill again', fill());
    await say('template', template('t', sets()));
    await say('template, the same again', template('t', sets()));
    await say('template, under another name', template('u', sets(), { saveAnyway: true }));
    await say('template, no name', template('', sets()));
    await say('template, a name of spaces', template('  ', sets()));
    await say('template, no workout', call(templates.POST, 'POST', { name: 'v' }));
    const stored = [...rows(), ...shelf(), ...kept()].map(({ id: _i, ...r }) => r);
    const text = JSON.stringify([out, stored]).replace(/[0-9a-f]{8}-0000-4000-8000-[0-9a-f]{12}/g, 'ID').replace(/"(\w+_at|\w+At)":"[^"]*"/g, '"at":0');
    expect(text).toContain('same_name');
    expect(text).not.toMatch(/name_missing|already_in_book|name_taken|duplicatesChecked|"duplicates"/);
    expect(createHash('sha256').update(text).digest('hex')).toBe('c4f3b8d5ad935b00a251ee94b9771863834642dbda3baf2dd5403e1fe6a89d21');
    // What was asked of the database, in its order, without the reads of the switches.
    const asked = db.log.filter((q) => !['feature_enablements', 'athletes'].includes(q.table)).map((q) => `${q.op} ${q.table}`).join('\n');
    expect(createHash('sha256').update(asked).digest('hex')).toBe('ae9e830f3daf367cd72bdf4e220c2d7c3ed83b9267db30fd6acec9a87ccbfb5b');
  });
});

describe("an edit on the club's shelf", () => {
  beforeEach(() => turn(NO_DUPES));

  it('needs a name', async () => {
    await save('one', sets());
    for (const name of ['', '  ', '\u200f', 7]) {
      const r = await update('one', { name, steps: sets() });
      expect([r.status, r.body.code]).toEqual([400, 'name_missing']);
    }
    expect((await update('one', { name: 'one', steps: [] })).body.code).toBe('bad_request');
  });

  it('is never a duplicate of itself: a rename, other steps, both, and there and back', async () => {
    await save('one', sets());
    const { id } = row('one');
    for (const [now, name, steps] of [['one', 'two', sets()], ['two', 'two', sets(7)], ['two', 'three', sets(8)], ['three', 'one', sets()]] as const) {
      const r = await update(now, { name, steps });
      expect([r.status, r.body.saved, r.body.duplicatesChecked, r.body.item?.id]).toEqual([200, true, true, id]);
    }
    expect(rows()).toHaveLength(1);
  });

  it('turned into a workout that is there: told which one, nothing is written, and saveAnyway keeps both', async () => {
    await save('one', sets()); await save('two', sets(5));
    const was = structuredClone(rows());
    found(await update('two', { name: 'two', steps: sets() }), 'already_in_book', { id: row('one').id, name: 'one' });
    found(await update('two', { name: 'two', steps: sets() }, { sameName: true }), 'already_in_book', { id: row('one').id, name: 'one' });
    found(await update('two', { name: 'One', steps: sets() }, { saveAnyway: true }), 'already_in_book', { id: row('one').id, name: 'one' });
    expect(rows()).toEqual(was);
    const r = await update('two', { name: 'two', steps: sets() }, { saveAnyway: true });
    expect([r.status, r.body.duplicatesChecked]).toEqual([200, true]);
    expect(rows()).toHaveLength(2);
  });

  it('a name that another workout has is taken, with saveAnyway too', async () => {
    await save('6 × 1000', sets()); await save('two', sets(5)); await save('three', sets(4));
    for (const more of [{}, { saveAnyway: true }, { sameName: true }]) {
      found(await update('two', { name: '6x1000', steps: sets(5) }, more), 'name_taken', { id: row('6 × 1000').id, name: '6 × 1000' });
      found(await update('two', { name: '6x1000', steps: sets(9) }, more), 'name_taken', { id: row('6 × 1000').id, name: '6 × 1000' });
    }
    found(await update('two', { name: '6 × 1000', steps: sets(4) }, { saveAnyway: true }), 'name_taken', { id: row('6 × 1000').id, name: '6 × 1000' });
    expect(row('two')).toBeTruthy();
  });

  it('a twin that was kept on purpose can be renamed and get other words', async () => {
    await save('one', sets()); await save('two', sets(), { saveAnyway: true });
    const words = await update('two', { name: 'two', steps: sets(), description: 'words' }, { keepNotes: true });
    expect([words.status, words.body.saved]).toEqual([200, true]);
    expect(words.body).not.toHaveProperty('duplicatesChecked'); // nothing new to compare
    expect((await update('two', { name: 'three', steps: sets() })).body).toMatchObject({ saved: true, duplicatesChecked: true });
    found(await update('three', { name: 'one', steps: sets() }), 'already_in_book', { id: row('one').id, name: 'one' });
  });

  it("who may, and over which version, is answered before what is in the book", async () => {
    await save('one', sets()); await save('two', sets(5));
    const two = row('two');
    const go = (more: Row) => call(club.PATCH, 'PATCH', { id: two.id, version: two.fingerprint, workout: { name: 'one', steps: sets() }, ...more });
    expect((await go({ version: 'old' })).body.code).toBe('changed');
    expect((await go({ id: uid() })).body.code).toBe('gone');
    caller = { ...caller, athleteId: OTHER, role: 'academy_coach', roles: ['academy_coach'] };
    const r = await go({});
    expect([r.status, r.body.code]).toEqual([403, 'not_yours']);
    expect(JSON.stringify(r.body)).not.toContain('existing');
  });

  it('one pack: its version keeps the name the other packs have, also with other steps', async () => {
    await save('ladder', sets(6, 230), { group: 1 }); await save('ladder', sets(6, 240), { group: 2 });
    const second = rows().find((r) => r.group_number === 2)!;
    const go = (name: string, steps: Row[]) => call(club.PATCH, 'PATCH', { id: second.id, version: second.fingerprint, workout: { name, steps } });
    expect((await go('ladder', sets(8, 240))).body).toMatchObject({ saved: true, duplicatesChecked: true });
  });

  it("the new version of a week's workout can go back to that workout's name and steps", async () => {
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, status: 'pushed', week_start_date: new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10), parsed_workouts: { workouts: [{ dayOfWeek: 2, name: 'club week', steps: sets() }] } });
    const { items } = await club.GET(new Request('http://x/api?history=1')).then((r) => r.json());
    expect((await save('better', sets(7), { replaces: items[0].id })).status).toBe(201);
    expect((await update('better', { name: 'club week', steps: sets() })).body).toMatchObject({ saved: true, duplicatesChecked: true });
    // And a week's workout that it does not replace is in the book.
    await save('mine', sets(4));
    expect((await update('mine', { name: 'mine', steps: sets() })).body.code).toBe('already_in_book');
  });

  it('a book that was not read does not stop the edit, and the same content twice is told', async () => {
    await save('one', sets()); await save('two', sets(5));
    broken = (q) => q.table === 'weekly_plans';
    expect((await update('two', { name: 'two', steps: sets(9) })).body).toMatchObject({ saved: true, duplicatesChecked: false });
    // The list is not read, so only the table's own key knows.
    broken = (q) => q.table === 'workout_library' && q.op === 'select' && !/\b(id|fingerprint)=eq/.test(JSON.stringify(q.filters));
    const r = await update('two', { name: 'one', steps: sets() });
    found(r, 'already_in_book', { id: row('one').id, name: 'one' });
  });

  it('a version that was saved between the read and the write is not written over', async () => {
    await save('one', sets());
    const at = row('one');
    before = (q) => { if (q.op === 'update') { before = () => null; at.fingerprint = 'somebody else'; } return null; };
    expect((await update('one', { name: 'two', steps: sets() })).body.code).toBe('changed');
    broken = (q) => q.op === 'update';
    expect((await update('one', { name: 'two', steps: sets() })).status).toBe(500);
  });
});

describe("an edit on the academy's shelves", () => {
  beforeEach(() => turn(NO_DUPES));

  it('is never a duplicate of itself, and the editor may send what it opened', async () => {
    const e = entry({ name: 'one' });
    expect((await edit(e, { name: '\u200f' })).body.code).toBe('name_missing');
    expect((await edit(e, { name: 'two' })).body).toMatchObject({ entry: { name: 'two' }, duplicatesChecked: true });
    expect((await edit(e, { steps: [rel(80, 75)] })).body.duplicatesChecked).toBe(true);
    for (const more of [{ name: 'two', steps: [rel(80, 75)], notes: 'words' }, { kind: 'tempo' }, { notes: '' }]) {
      const r = await edit(e, more);
      expect(r.status).toBe(200);
      expect(r.body).not.toHaveProperty('duplicatesChecked');
    }
  });

  it('turned into a workout that is there, or given its name', async () => {
    const canon = entry({ name: 'canon', scope: 'academy', owner_id: OTHER });
    const e = entry({ name: 'mine', steps: [rel(92, 88)] });
    found(await edit(e, { steps: [rel(105, 100)] }), 'already_in_book', { id: canon.id, name: 'canon' });
    found(await edit(e, { name: ' Canon' }), 'name_taken', { id: canon.id, name: 'canon' });
    found(await edit(e, { name: 'Canon', steps: [rel(105, 100)], saveAnyway: true }), 'already_in_book', { id: canon.id, name: 'canon' });
    expect(e).toMatchObject({ name: 'mine', steps: [rel(92, 88)] });
    expect((await edit(e, { steps: [rel(105, 100)], saveAnyway: true })).status).toBe(200);
    // It has a twin now, and other words or another name are not asked about it again.
    expect((await edit(e, { name: 'mine', steps: [rel(105, 100)], notes: 'words' })).status).toBe(200);
    expect((await edit(e, { name: 'renamed' })).status).toBe(200);
  });

  it("another coach's own shelf is never named", async () => {
    entry({ name: 'hidden words', owner_id: OTHER });
    const mine = entry({ name: 'mine', steps: [rel(92, 88)] });
    expect((await edit(mine, { name: 'hidden words', steps: [rel(105, 100)] })).body.duplicatesChecked).toBe(true);
    // A manager on another coach's entry: their two shelves are not mixed, and the table's own rule names nobody.
    const theirs = entry({ name: 'theirs', owner_id: OTHER, steps: [rel(70, 65)] });
    const r = await edit(theirs, { name: 'hidden words' });
    found(r, 'name_taken', null);
    expect((await edit(theirs, { name: 'mine too', steps: [rel(105, 100)] })).status).toBe(200);
  });

  it('a read that fails: the edit is saved, and it says it was not checked', async () => {
    const e = entry({ name: 'one' });
    let reads = 0;
    broken = (q) => q.table === 'academy_workout_library' && q.op === 'select' && ++reads > 2;
    expect((await edit(e, { name: 'two' })).body).toMatchObject({ entry: { name: 'two' }, duplicatesChecked: false });
    reads = 0;
    broken = (q) => q.table === 'academy_workout_library' && q.op === 'select' && ++reads > 1;
    expect((await edit(e, { name: 'three' })).body).toMatchObject({ entry: { name: 'three' }, duplicatesChecked: false });
  });
});

describe("the academy's import", () => {
  beforeEach(() => {
    turn(NO_DUPES);
    history(session(1, 6, 1000), session(2, 3, 1200), session(3, 10, 400), session(4, 4, 2000));
  });
  /** The same workout, its repeats one by one: the import's own key does not see it. */
  const apart = (steps: Row[]): Row[] => steps.flatMap((s) => (s.repeatSteps ? Array.from({ length: s.repeatCount }, () => s.repeatSteps).flat() : [s]));

  it('saves the new ones, and says which were there', async () => {
    const all = await list();
    const [a, b, c, d] = all;
    const there = entry({ name: 'by hand', scope: 'academy', owner_id: OTHER, steps: apart(a.steps) });
    const named = entry({ name: b.name.replace('×', 'x'), steps: [rel(60, 55)] });
    const r = await bring([a.key, b.key, c.key, d.key, 'no such key']);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      written: 2, skipped: 3, duplicatesChecked: true,
      duplicates: [
        { key: a.key, name: a.name, code: 'already_in_book', existing: { id: there.id, name: 'by hand' } },
        { key: b.key, name: b.name, code: 'name_taken', existing: { id: named.id, name: named.name } },
      ],
    });
    expect(shelf()).toHaveLength(4);
    expect(shelf().slice(2).map((s) => [s.import_key, s.scope, s.kind])).toEqual([[c.key, 'academy', 'intervals'], [d.key, 'academy', 'intervals']]);
    // The ones that were just written, asked for again: the list knows them.
    const again = await bring([c.key]);
    expect(again.body).toMatchObject({ written: 0, skipped: 1, duplicates: [{ key: c.key, code: 'already_in_book', existing: { id: shelf()[2].id, name: c.name } }] });
  });

  it('two of the same in one import: the first is saved', async () => {
    // Two structures for the import, one workout: the repeats of one day are written one by one.
    const s = session(5, 2, 3000);
    history(s, { ...s, dayOfWeek: 6, steps: apart(s.steps) });
    const twins = (await list()).filter((c) => apart(c.steps).filter((x) => x.durationValue === 3000).length === 2);
    expect(twins).toHaveLength(2);
    const r = await bring(twins.map((t) => t.key));
    expect(r.body).toMatchObject({ written: 1, skipped: 1, duplicates: [{ key: twins[1].key, code: 'already_in_book', existing: { id: shelf()[0].id, name: twins[0].name } }] });
    expect((await bring([twins[1].key], { saveAnyway: true })).body).toMatchObject({ written: 1, duplicates: [] });
  });

  it('saveAnyway: all of them, or only the keys that are listed', async () => {
    const [a, b] = await list();
    entry({ name: 'first', steps: apart(a.steps) }); entry({ name: 'second', steps: apart(b.steps) });
    const some = await bring([a.key, b.key], { saveAnyway: [b.key] });
    expect(some.body).toMatchObject({ written: 1, duplicates: [{ key: a.key, code: 'already_in_book' }] });
    expect((await bring([a.key], { saveAnyway: 'yes' })).body.written).toBe(0);
    expect((await bring([a.key], { saveAnyway: true })).body).toMatchObject({ written: 1, skipped: 0, duplicates: [] });
  });

  it("another coach's own shelf is never named", async () => {
    const [a, b] = await list();
    entry({ name: 'hidden words', owner_id: OTHER, steps: apart(a.steps) });
    entry({ name: 'more hidden words', owner_id: OTHER, steps: b.steps });
    const r = await bring([a.key, b.key]);
    expect(r.body).toMatchObject({ written: 1, duplicates: [{ key: b.key, code: 'already_in_book', existing: null }] });
    expect(JSON.stringify(r.body)).not.toContain('hidden');
  });

  it('a row that was saved in between does not stop the others', async () => {
    // The first of them: unlike the real table, the helper keeps the rows of a refused insert that came before the clash.
    const [b, a, c] = await list();
    before = (q) => { if (q.op === 'insert' && q.table === 'academy_workout_library') { before = () => null; entry({ name: b.name, scope: 'academy', steps: b.steps }); } return null; };
    const r = await bring([b.key, a.key, c.key]);
    expect(r.body).toMatchObject({ written: 2, skipped: 1, duplicatesChecked: true, duplicates: [{ key: b.key, code: 'already_in_book' }] });
    expect(shelf().map((s) => s.name).sort()).toEqual([a.name, b.name, c.name].sort());
  });

  it('shelves that were not read: everything is saved, and it says it was not checked', async () => {
    const [a, b] = await list();
    let reads = 0;
    broken = (q) => q.table === 'academy_workout_library' && q.op === 'select' && ++reads > 1;
    expect((await bring([a.key, b.key])).body).toEqual({ written: 2, skipped: 0, duplicates: [], duplicatesChecked: false });
    broken = (q) => q.op === 'insert';
    expect((await bring([(await list())[2].key])).status).toBe(500);
  });

  it('without the column of migration 159 the chosen ones are still written, and the fill still is not', async () => {
    start(LIB); turn(NO_DUPES); history(session(1, 6, 1000));
    const [a] = await list();
    expect((await fill()).body.needsMigration).toBe(159);
    expect((await bring([a.key])).body).toMatchObject({ written: 1, duplicates: [] });
  });

  it('the fill: the new ones, still to be classified; what is there is told; a second run adds nothing', async () => {
    const [a] = await list();
    const there = entry({ name: 'by hand', scope: 'academy', steps: apart(a.steps) });
    const first = await fill();
    expect(first.body).toEqual({ written: 3, skipped: 1, duplicatesChecked: true, duplicates: [{ key: a.key, name: a.name, code: 'already_in_book', existing: { id: there.id, name: 'by hand' } }] });
    expect(shelf().slice(1).every((s) => s.kind_confirmed === false && s.scope === 'academy')).toBe(true);
    expect((await fill()).body).toMatchObject({ written: 0, skipped: 1 });
    expect(shelf()).toHaveLength(4);
  });
});

describe("the composer's templates", () => {
  beforeEach(() => turn(NO_DUPES));

  it('the same rule: a name, the same workout, a name that is taken, and saveAnyway', async () => {
    expect((await template('  ', sets())).body.code).toBe('name_missing');
    expect((await call(templates.POST, 'POST', { name: 'v' })).body).toEqual({ error: 'name and workout are required' });
    const first = await template('one', sets());
    expect([first.status, first.body.duplicatesChecked, first.body.workout.name]).toEqual([201, true, 'one']);
    const existing = { id: first.body.workout.id, name: 'one' };
    found(await template('two', sets()), 'already_in_book', existing);
    found(await template('ONE', sets(), { saveAnyway: true }), 'already_in_book', existing);
    found(await template('One', sets(5), { saveAnyway: true }), 'name_taken', existing);
    expect(kept()).toHaveLength(1);
    expect((await template('two', sets(), { saveAnyway: true })).status).toBe(201);
    expect((await template('three', sets(5))).status).toBe(201);
    expect(kept().every((r) => r.coach_id === COACH_ID)).toBe(true);
  });

  it('two with no steps are not one workout', async () => {
    expect((await template('rest', [])).status).toBe(201);
    expect((await template('gym', undefined)).status).toBe(201);
  });

  it('a read that fails: saved, not checked; a save that fails is a failed save', async () => {
    broken = (q) => q.table === 'academy_workouts' && q.op === 'select';
    expect((await template('one', sets())).body.duplicatesChecked).toBe(false);
    broken = (q) => q.op === 'insert';
    expect((await template('two', sets(5))).status).toBe(500);
  });

  it('two saves at once under two names: one row', async () => {
    let waiting = 0; let open = () => {};
    const both = new Promise<void>((r) => { open = r; });
    before = (q) => { if (q.op !== 'insert') return null; if (++waiting === 2) open(); return both; };
    const done = await Promise.all([template('one', sets()), template('two', sets())]);
    expect(done.map((d) => d.status).sort()).toEqual([201, 409]);
    expect(kept()).toHaveLength(1);
  });
});
