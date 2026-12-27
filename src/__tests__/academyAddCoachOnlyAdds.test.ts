import { beforeEach, describe, expect, it, vi } from 'vitest';

// "Add a coach" (members/bulk, addCoach) takes nobody off, "remove a coach" takes off that one only, and a set that
// could not be read or saved is not "saved". Nobody is lost: not a coach the first read missed, not one added while the
// request ran. Against an in-memory PostgREST whose reads can fail or be overtaken by somebody else's write.

type Row = Record<string, unknown>;
type Err = { code: string; message: string };
const LINKS = 'academy_trainee_coaches';
const db: Record<string, Row[]> = {};
const writes: Array<{ table: string; op: string }> = [];
/** Asked before each query runs: an error to answer with, or null. May also change the tables, as another manager would. */
let before: (table: string, op: string, nth: number) => Err | null = () => null;
const seen: Record<string, number> = {};

class Query {
  private filters: Array<(r: Row) => boolean> = [];
  private op = 'select';
  private rows: Row[] = [];
  constructor(private table: string) {}
  select() { return this; }
  update(row: Row) { this.op = 'update'; this.rows = [row]; return this; }
  insert(row: Row) { this.op = 'insert'; this.rows = [row]; return this; }
  upsert(rows: Row[]) { this.op = 'upsert'; this.rows = rows; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(c: string, v: unknown) { if (!(c === 'coach_id' && this.table === 'athletes')) this.filters.push((r) => r[c] === v); return this; }
  in(c: string, vs: unknown[]) { this.filters.push((r) => vs.includes(r[c])); return this; }
  is(c: string, v: unknown) { this.filters.push((r) => (r[c] ?? null) === v); return this; }
  order() { return this; }
  limit() { return this; }
  private run(): { data: Row[] | null; error: Err | null } {
    const key = `${this.table}:${this.op}`;
    seen[key] = (seen[key] ?? 0) + 1;
    const error = before(this.table, this.op, seen[key]);
    if (error) return { data: null, error };
    const table = (db[this.table] ||= []);
    const hit = table.filter((r) => this.filters.every((f) => f(r)));
    if (this.op === 'select') return { data: hit.map((r) => ({ ...r })), error: null };
    writes.push({ table: this.table, op: this.op });
    if (this.op === 'update') for (const r of hit) Object.assign(r, this.rows[0]);
    if (this.op === 'delete') db[this.table] = table.filter((r) => !hit.includes(r));
    if (this.op === 'insert') table.push({ ...this.rows[0] });
    if (this.op === 'upsert') for (const n of this.rows) if (!table.some((r) => r.athlete_id === n.athlete_id && r.coach_id === n.coach_id)) table.push({ ...n });
    return { data: hit, error: null };
  }
  maybeSingle() { const r = this.run(); return Promise.resolve({ ...r, data: r.data?.[0] ?? null }); }
  then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve().then(() => this.run()).then(res, rej); }
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => new Query(t) }) }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'club' }));
const pushes: string[] = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async (o: { athleteId: string; kind: string }) => { pushes.push(`${o.athleteId}:${o.kind}`); }) }));
const sync = vi.fn(async (..._args: unknown[]) => ({ members: [], removed: [] }));
vi.mock('@/lib/academy/thread-server', async (orig) => ({ ...(await orig<object>()), syncAcademyThreadCoaches: (...args: unknown[]) => sync(...args) }));
vi.mock('@/lib/stream/server', async (orig) => ({ ...(await orig<object>()), getStreamServerClient: () => ({}) }));
const caller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: caller() }) }));

const bulk = await import('@/app/api/academy/members/bulk/route');
const manager = { athleteId: 'mgr', role: 'runner', roles: ['runner', 'academy_manager'], isStaff: true, isSuperUser: false, email: 'm' };
const send = (body: Row) => bulk.POST(new Request('http://x/api/academy/members/bulk', { method: 'POST', body: JSON.stringify(body) }));
const post = async (body: Row) => {
  const res = await send(body);
  return (await res.json()).results as Array<{ athleteId: string; ok: boolean; unchanged?: boolean; error?: string; coachIds?: string[] }>;
};
const add = (athleteIds: string[], coachIds: string[], notify = false) => post({ action: 'addCoach', athleteIds, coachIds, notify });
const remove = (athleteIds: string[], coachId: string, notify = false) => post({ action: 'removeCoach', athleteIds, coachId, notify });
const replace = (athleteIds: string[], coachIds: string[], notify = false) => post({ action: 'coach', athleteIds, coachIds, notify });
const person = (id: string, o: Row = {}): Row => ({ id, name: id, role: 'runner', extra_roles: null, status: 'active', approved: true, is_academy: false, academy_coach_id: null, ...o });
const link = (athlete_id: string, coach_id: string): Row => ({ athlete_id, coach_id, since: '2026-10-01' });
const linked = (id: string) => (db[LINKS] ?? []).filter((r) => r.athlete_id === id).map((r) => r.coach_id).sort();
const lead = (id: string) => db.athletes.find((r) => r.id === id)!.academy_coach_id;
const DOWN: Err = { code: '57014', message: 'canceling statement due to statement timeout' };
const NO_TABLE: Err = { code: '42P01', message: 'relation "academy_trainee_coaches" does not exist' };

beforeEach(() => {
  for (const k of Object.keys(db)) delete db[k];
  for (const k of Object.keys(seen)) delete seen[k];
  writes.length = 0; pushes.length = 0; sync.mockClear();
  before = () => null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  process.env.STREAM_API_KEY = 'k'; process.env.STREAM_API_SECRET = 's';
  caller.mockReturnValue(manager);
  db.athletes = [
    person('mgr'), ...['dana', 'guy', 'avi', 'new'].map((c) => person(c, { role: 'academy_coach' })),
    person('two', { is_academy: true, academy_coach_id: 'dana' }),
    person('one', { is_academy: true, academy_coach_id: 'dana' }),
    person('none', { is_academy: true }),
  ];
  db[LINKS] = [link('two', 'dana'), link('two', 'guy'), link('one', 'dana')];
  db.academy_coach_history = [];
});

describe('the coaches they have now could not be read', () => {
  it.each([
    ['addCoach', { coachIds: ['new'] }], ['removeCoach', { coachId: 'guy' }], ['coach', { coachIds: ['new'] }], ['remove', {}],
  ])('%s: stops before any write, with the answer of PUT /api/academy/coach', async (action, more) => {
    before = (t, op, n) => (t === LINKS && op === 'select' && n === 1 ? DOWN : null);
    const was = JSON.stringify(db);
    const res = await send({ action, athleteIds: ['two', 'none'], notify: true, ...more });
    expect([res.status, (await res.json()).code]).toEqual([503, 'unavailable']);
    expect([writes, pushes, JSON.stringify(db)]).toEqual([[], [], was]);
    expect(sync).not.toHaveBeenCalled();
  });

  it('remove, read: every coach of theirs is told, also the second one', async () => {
    expect((await post({ action: 'remove', athleteIds: ['two'] }))[0].ok).toBe(true);
    expect(pushes.filter((p) => p.endsWith(':academy_trainee_removed')).sort()).toEqual(['dana:academy_trainee_removed', 'guy:academy_trainee_removed']);
  });

  it('before 135 there is no such table, which is an answer: remove works', async () => {
    before = (t) => (t === LINKS ? NO_TABLE : null);
    expect((await post({ action: 'remove', athleteIds: ['one'] }))[0].ok).toBe(true);
    expect(db.athletes.find((r) => r.id === 'one')!.is_academy).toBe(false);
  });
});

describe('addCoach only adds', () => {
  it('keeps everybody, puts the new coach last, and deletes nothing', async () => {
    const r = await add(['two', 'none'], ['new'], true);
    expect(r.map((x) => x.coachIds)).toEqual([['dana', 'guy', 'new'], ['new']]);
    expect(linked('two')).toEqual(['dana', 'guy', 'new']);
    expect(lead('two')).toBe('dana');
    expect(lead('none')).toBe('new');
    expect(writes.some((w) => w.op === 'delete')).toBe(false);
    expect(db.academy_coach_history).toMatchObject([{ athlete_id: 'none', coach_id: 'new' }]);
    expect(pushes.sort()).toEqual(['new:academy_trainee_assigned', 'none:academy_coach_assigned', 'two:academy_coach_added'].sort());
    expect(sync.mock.calls.map((c) => [c[2], c[3]])).toEqual([['two', []], ['none', []]]);
  });

  it('a first read of the links that fails takes no coach off', async () => {
    before = (t, op, n) => (t === LINKS && op === 'select' && n === 1 ? DOWN : null);
    await add(['two'], ['new']);
    expect(linked('two')).toEqual(expect.arrayContaining(['dana', 'guy']));
    expect(lead('two')).toBe('dana');
  });

  it('links that cannot be read at the write are a failure, and nothing is written', async () => {
    before = (t, op, n) => (t === LINKS && op === 'select' && n >= 2 ? DOWN : null);
    const r = await add(['two', 'none'], ['new'], true);
    expect(r.map((x) => [x.ok, x.error])).toEqual([[false, 'write_failed'], [false, 'write_failed']]);
    expect(writes).toEqual([]);
    expect(pushes).toEqual([]);
    expect(sync).not.toHaveBeenCalled();
  });

  it('a coach somebody else adds while the request runs stays', async () => {
    before = (t, op, n) => { if (t === LINKS && op === 'select' && n === 2) db[LINKS].push(link('one', 'avi')); return null; };
    await add(['two', 'one'], ['new']);
    expect(linked('one')).toEqual(['avi', 'dana', 'new']);
  });

  it('also when they are added between the read and the write, and as the first coach', async () => {
    before = (t, op, n) => {
      if (t === LINKS && op === 'upsert' && n === 1) { db[LINKS].push(link('none', 'avi')); db.athletes.find((r) => r.id === 'none')!.academy_coach_id = 'avi'; }
      return null;
    };
    const r = await add(['none'], ['new']);
    expect(r[0].ok).toBe(true);
    expect(linked('none')).toEqual(['avi', 'new']);
    expect(lead('none')).toBe('avi');
    expect(db.academy_coach_history).toEqual([]);
  });

  it('a link that was not saved is not answered as added', async () => {
    before = (t, op) => (t === LINKS && op === 'upsert' ? DOWN : null);
    const r = await add(['one'], ['new'], true);
    expect(r[0]).toMatchObject({ ok: false, error: 'write_failed' });
    expect(linked('one')).toEqual(['dana']);
    expect(pushes).toEqual([]);
  });

  it('who already has the coach is unchanged and nobody is told', async () => {
    const r = await add(['two'], ['guy'], true);
    expect(r[0]).toMatchObject({ ok: true, unchanged: true, coachIds: ['dana', 'guy'] });
    expect(writes).toEqual([]);
    expect(pushes).toEqual([]);
  });

  it('a first-coach column that could not be written is put right by the next add', async () => {
    before = (t, op) => (t === 'athletes' && op === 'update' ? DOWN : null);
    expect((await add(['none'], ['new']))[0]).toMatchObject({ ok: true, coachIds: ['new'] });
    expect(lead('none')).toBeNull();
    before = () => null;
    pushes.length = 0;
    expect((await add(['none'], ['new'], true))[0]).toMatchObject({ ok: true, unchanged: true, coachIds: ['new'] });
    expect(lead('none')).toBe('new');
    expect(linked('none')).toEqual(['new']);
    expect(pushes).toEqual([]);
  });

  it('before 135: a first coach goes in the column, a second is refused', async () => {
    before = (t) => (t === LINKS ? NO_TABLE : null);
    const r = await add(['none', 'one'], ['new']);
    expect(r[0]).toMatchObject({ ok: true, coachIds: ['new'] });
    expect(r[1]).toMatchObject({ ok: false, error: 'no_schema' });
    expect(lead('none')).toBe('new');
    expect(lead('one')).toBe('dana');
  });

  it('one trainee whose write throws does not stop the others', async () => {
    before = (t, op, n) => { if (t === LINKS && op === 'upsert' && n === 1) throw new Error('socket'); return null; };
    const r = await add(['two', 'one'], ['new']);
    expect(r.map((x) => x.ok)).toEqual([false, true]);
    expect(linked('two')).toEqual(['dana', 'guy']);
  });
});

describe('removeCoach takes off one coach', () => {
  const open = () => (db.academy_coach_history ?? []).filter((h) => h.ended_on == null).map((h) => h.coach_id);

  it('a second coach goes, the first stays, and the chat loses only them', async () => {
    const r = await remove(['two'], 'guy');
    expect(r[0]).toMatchObject({ ok: true, coachIds: ['dana'] });
    expect(linked('two')).toEqual(['dana']);
    expect(lead('two')).toBe('dana');
    expect(writes).toEqual([{ table: LINKS, op: 'delete' }]);
    expect(sync.mock.calls.map((c) => [c[2], c[3]])).toEqual([['two', ['guy']]]);
  });

  it('the first coach goes: the next one leads, and the history follows', async () => {
    db.academy_coach_history = [{ athlete_id: 'two', coach_id: 'dana', started_on: '2026-10-01', ended_on: null }];
    expect((await remove(['two'], 'dana'))[0]).toMatchObject({ ok: true, coachIds: ['guy'] });
    expect(linked('two')).toEqual(['guy']);
    expect(lead('two')).toBe('guy');
    expect(open()).toEqual(['guy']);
  });

  it('the only coach goes: nobody leads and nothing stays open', async () => {
    db.academy_coach_history = [{ athlete_id: 'one', coach_id: 'dana', started_on: '2026-10-01', ended_on: null }];
    expect((await remove(['one'], 'dana'))[0]).toMatchObject({ ok: true, coachIds: [] });
    expect(linked('one')).toEqual([]);
    expect(lead('one')).toBeNull();
    expect(open()).toEqual([]);
  });

  it('a first read of the links that fails takes no coach off', async () => {
    before = (t, op, n) => (t === LINKS && op === 'select' && n === 1 ? DOWN : null);
    await remove(['two'], 'dana');
    expect(linked('two')).toEqual(['dana', 'guy']);
    expect(lead('two')).toBe('dana');
  });

  it('links that cannot be read at the write are a failure, and nothing is written', async () => {
    before = (t, op, n) => (t === LINKS && op === 'select' && n >= 2 ? DOWN : null);
    expect((await remove(['two'], 'guy', true))[0]).toMatchObject({ ok: false, error: 'write_failed' });
    expect(writes).toEqual([]);
    expect(pushes).toEqual([]);
    expect(sync).not.toHaveBeenCalled();
  });

  it('a coach added while the request runs stays, and leads when the first one goes', async () => {
    before = (t, op) => { if (t === LINKS && op === 'delete') db[LINKS].push(link('one', 'avi')); return null; };
    await remove(['one'], 'dana');
    expect(linked('one')).toEqual(['avi']);
    expect(lead('one')).toBe('avi');
  });

  it('a coach taken off meanwhile does not come back as the first', async () => {
    before = (t, op) => { if (t === LINKS && op === 'delete') db[LINKS] = db[LINKS].filter((r) => r.coach_id !== 'guy'); return null; };
    expect((await remove(['two'], 'dana'))[0]).toMatchObject({ ok: true, coachIds: [] });
    expect(lead('two')).toBeNull();
  });

  it('a first coach set meanwhile stays, with the history as it was', async () => {
    before = (t, op) => {
      if (t === 'athletes' && op === 'update') db.athletes.find((r) => r.id === 'two')!.academy_coach_id = 'avi';
      return null;
    };
    expect((await remove(['two'], 'dana'))[0].ok).toBe(true);
    expect(lead('two')).toBe('avi');
    expect(db.academy_coach_history).toEqual([]);
  });

  it('a write that fails is said, and asking again finishes it', async () => {
    before = (t, op) => (t === LINKS && op === 'delete' ? DOWN : null);
    expect((await remove(['two'], 'dana', true))[0]).toMatchObject({ ok: false, error: 'write_failed' });
    expect(linked('two')).toEqual(['dana', 'guy']);
    expect(lead('two')).toBe('dana');
    before = (t, op) => (t === 'athletes' && op === 'update' ? DOWN : null);
    expect((await remove(['two'], 'dana', true))[0]).toMatchObject({ ok: false, error: 'write_failed' });
    expect(lead('two')).toBe('dana');
    expect(pushes).toEqual([]);
    before = () => null;
    expect((await remove(['two'], 'dana'))[0]).toMatchObject({ ok: true, coachIds: ['guy'] });
    expect(linked('two')).toEqual(['guy']);
    expect(lead('two')).toBe('guy');
  });

  it('a coach the trainee does not have: unchanged, nothing written, nobody told', async () => {
    expect((await remove(['two'], 'avi', true))[0]).toMatchObject({ ok: true, unchanged: true, coachIds: ['dana', 'guy'] });
    expect(writes).toEqual([]);
    expect(pushes).toEqual([]);
  });

  it('before 135 the column is all there is', async () => {
    before = (t) => (t === LINKS ? NO_TABLE : null);
    expect((await remove(['one'], 'dana'))[0]).toMatchObject({ ok: true, coachIds: [] });
    expect(lead('one')).toBeNull();
  });
});

describe('replacing the coaches (R54-01)', () => {
  it('a read that fails inside the save is an error, and nothing is written', async () => {
    before = (t, op, n) => (t === LINKS && op === 'select' && n >= 2 ? DOWN : null);
    expect((await replace(['two'], ['new'], true))[0]).toMatchObject({ ok: false, error: 'write_failed' });
    expect(writes).toEqual([]);
    expect(linked('two')).toEqual(['dana', 'guy']);
    expect(lead('two')).toBe('dana');
    expect(pushes).toEqual([]);
  });

  it('old coaches that could not be taken off: an error, and the old set is back', async () => {
    before = (t, op, n) => (t === LINKS && op === 'delete' && n === 1 ? DOWN : null);
    expect((await replace(['two'], ['new'], true))[0]).toMatchObject({ ok: false, error: 'write_failed' });
    expect(linked('two')).toEqual(['dana', 'guy']);
    expect(lead('two')).toBe('dana');
    expect(pushes).toEqual([]);
  });

  it('a replace that works leaves the new coach alone', async () => {
    expect((await replace(['two'], ['new']))[0]).toMatchObject({ ok: true, coachIds: ['new'] });
    expect(linked('two')).toEqual(['new']);
    expect(lead('two')).toBe('new');
  });
});
