import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Who left, why, and taking it back: on a small database in memory. docs/contracts/member-lifecycle.md. */

type Row = Record<string, unknown>;
type Err = { code: string; message: string };
let tables: Record<string, Row[]>;
let on: boolean;
let caller: Row;
let writes: Array<{ table: string; op: string; values?: Row }>;
/** Runs once before the next update of athletes: what somebody else did meanwhile. */
let meanwhile: (() => void) | null;
let fail: Partial<Record<string, Err>>;
let marked: Row[];
let released: string[];

function query(table: string) {
  let op = 'select'; let values: Row = {}; const tests: Array<(r: Row) => boolean> = []; let order: { key: string; up: boolean } | null = null; let span: [number, number] | null = null;
  const run = () => {
    const bad = fail[`${table}.${op}`] ?? (tables[table] ? null : { code: 'PGRST205', message: table });
    if (bad) return { data: null, error: bad };
    if (op !== 'select') writes.push({ table, op, values });
    if (op === 'insert') { const r = { id: `e${tables[table].length + 1}`, at: new Date().toISOString(), voided_at: null, note: null, reason: null, removed_at: null, from_status: null, ...values }; tables[table].push(r); return { data: [r], error: null }; }
    if (op === 'update' && table === 'athletes' && meanwhile) { const f = meanwhile; meanwhile = null; f(); }
    let rows = tables[table].filter((r) => tests.every((t) => t(r)));
    if (op === 'update') rows.forEach((r) => Object.assign(r, values));
    if (op === 'delete') tables[table] = tables[table].filter((r) => !rows.includes(r));
    if (order) { const { key, up } = order; rows = rows.map((r, i) => ({ r, i })).sort((a, b) => (String(a.r[key]).localeCompare(String(b.r[key])) || a.i - b.i) * (up ? 1 : -1)).map((x) => x.r); }
    if (span) rows = rows.slice(span[0], span[1] + 1);
    // What `intake->>x` answers.
    const asked = (r: Row) => { const i = (r.intake ?? {}) as Row; return table === 'signup_requests' && op === 'select' ? { ...r, heard: i.heardFrom, who: i.heardWho, staff: i.staffSource, door: r.source } : { ...r }; };
    return { data: rows.map(asked), error: null };
  };
  const one = () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; };
  const q: Record<string, unknown> = {
    select: () => q, insert: (v: Row) => { op = 'insert'; values = v; return q; }, update: (v: Row) => { op = 'update'; values = v; return q; }, delete: () => { op = 'delete'; return q; },
    eq: (k: string, v: unknown) => { tests.push((r) => r[k] === v); return q; }, is: (k: string) => { tests.push((r) => r[k] == null); return q; },
    neq: (k: string, v: unknown) => { tests.push((r) => r[k] !== v); return q; }, not: (k: string) => { tests.push((r) => r[k] != null); return q; }, gte: (k: string, v: string) => { tests.push((r) => String(r[k]) >= v); return q; },
    in: (k: string, v: unknown[]) => { tests.push((r) => v.includes(r[k])); return q; },
    order: (key: string, o?: { ascending?: boolean }) => { order ??= { key, up: o?.ascending !== false }; return q; },
    range: (a: number, b: number) => { span = [a, b]; return q; }, limit: () => q, returns: () => q,
    maybeSingle: async () => one(), single: async () => one(),
    then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, no),
  };
  return q;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: query }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: async () => (caller.isStaff || caller.isSuperUser ? { denied: null, caller } : { denied: new Response('{}', { status: 403 }), caller }),
}));
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async () => on, enablementRows: async () => [], featureOnForAnyone: async () => on, readClubEnablementRows: async () => ({ rows: [], failed: false }),
}));
vi.mock('@/lib/academy/release-trainees', () => ({ releaseBeforeLeaving: async (_: unknown, who: { id: string }) => { released.push(who.id); return null; } }));
vi.mock('@/lib/athletes/test-accounts', () => ({ testAccountIds: async () => new Set(['test']) }));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => ({ on: false, allow: [] }), clearMaintenanceCache: () => {} }));
vi.mock('@/app/api/athletes/[id]/availability/route', () => ({
  PUT: async (r: Request) => {
    const body = await r.json() as Row; marked.push(body);
    if (body.availability === 'injured') return Response.json({ error: 'injury_not_theirs' }, { status: 403 });
    Object.assign(tables.athletes.find((a) => a.id === 'dana')!, body); return Response.json(body);
  },
}));

const { GET, POST } = await import('@/app/api/admin/members/[id]/lifecycle/route');
const leaversRoute = await import('@/app/api/admin/leavers/route');
const sourcesRoute = await import('@/app/api/admin/member-sources/route');
const source = await import('@/app/api/admin/members/[id]/acquisition/route');
const { tenures, withDecisions, isOldJoin } = await import('@/lib/lifecycle/extras');
const queue = await import('@/app/api/admin/entry-queue/remove/route');
const people = await import('@/app/api/admin/people/delete/route');
const { COACH_ID } = await import('@/lib/constants');
const { israelToday } = await import('@/lib/utils');

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const say = async (id: string, body: Row) => { const r = await POST(new Request('https://x.test/api', { method: 'POST', body: JSON.stringify(body) }), ctx(id)); return { status: r.status, body: await r.json() as Row & { state: Row; event: Row | null } }; };
const see = async (id: string) => { const r = await GET(new Request('https://x.test/api'), ctx(id)); return { status: r.status, body: await r.json() as Row & { state: Row; events: Row[] } }; };
const leavers = async (q = '') => { const r = await leaversRoute.GET(new Request(`https://x.test/api/admin/leavers${q}`)); return { status: r.status, body: await r.json() as Row & { people: Row[]; reasons: { counts: Array<{ reason: string; n: number }>; missing: number } | null } }; };
const door = (mod: { POST: (r: Request) => Promise<Response> }, body: Row) => mod.POST(new Request('https://x.test/api', { method: 'POST', body: JSON.stringify(body) }));
const dana = () => tables.athletes.find((a) => a.id === 'dana')!;
const events = () => tables.member_lifecycle_events;
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

const person = (id: string, more: Row = {}): Row => ({
  id, name: `name-${id}`, email: `${id}@x.test`, role: 'runner', extra_roles: [], is_super_user: false, status: 'active', approved: true, removed_at: null, coach_id: COACH_ID,
  created_at: '2025-01-10T10:00:00Z', approved_at: '2025-01-15T10:00:00Z', is_academy: false, academy_joined_on: null, birth_date: '1985-05-05', is_youth: false, group_id: 'g1',
  first_seen_at: '2025-01-16T10:00:00Z', last_seen_at: '2025-06-01T10:00:00Z', availability: 'active', garmin_auth: { t: 1 }, strava_auth: { t: 1 }, ...more,
});
const ADMIN = { athleteId: 'boss', email: 'boss@x.test', isStaff: true, isSuperUser: false, role: 'admin', roles: ['admin'] };
const MANAGER = { ...ADMIN, athleteId: 'mgr', role: 'academy_manager', roles: ['academy_manager'] };
const COACH = { ...ADMIN, athleteId: 'coach', role: 'coach', roles: ['coach'] };

beforeEach(() => {
  on = true; caller = ADMIN; writes = []; meanwhile = null; fail = {}; marked = []; released = [];
  tables = {
    athletes: [person('dana'), person('acad', { is_academy: true }), person('boss', { role: 'admin' }), person('coach', { role: 'coach' }), person('mgr')],
    member_lifecycle_events: [], push_subscriptions: [{ id: 'p', athlete_id: 'dana' }], groups: [{ id: 'g1', name: 'A' }], app_settings: [], athlete_activities: [],
    signup_requests: [{ id: 'r1', athlete_id: 'dana', status: 'approved', created_at: '2025-01-10T10:00:00Z', intake: { heardFrom: 'club-member', heardWho: 'a friend', joiner: { birthDate: '1985-05-05' } } }],
  };
});

describe('off', () => {
  it('both routes are not there, and nothing is read or written', async () => {
    on = false;
    expect([(await say('dana', { action: 'left' })).status, (await see('dana')).status, (await leavers()).status]).toEqual([404, 404, 404]);
    expect(writes).toEqual([]);
  });
  it('the older doors write what they wrote before', async () => {
    on = false; delete tables.member_lifecycle_events;
    expect((await door(people, { athleteId: 'dana', mode: 'soft' })).status).toBe(200);
    expect(writes).toEqual([{ table: 'athletes', op: 'update', values: { status: 'removed', garmin_auth: null, strava_auth: null, removed_at: expect.any(String) } }, { table: 'push_subscriptions', op: 'delete', values: {} }]);
  });
});

describe('a leave', () => {
  it('takes the member out on the day they left, keeps why apart from their row, and is in the list', async () => {
    const day = israelToday(new Date(Date.now() - 3 * 86_400_000));
    const r = await say('dana', { action: 'left', reason: 'injury', note: ' back in summer ', effectiveOn: day, canReturn: 'yes', returnAfter: israelToday(new Date(Date.now() + 90 * 86_400_000)) });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, state: { status: 'removed', leftReason: 'injury' }, event: { kind: 'left', reason: 'injury', note: 'back in summer', effectiveOn: day, actorName: 'name-boss' } });
    expect(dana()).toMatchObject({ status: 'removed', removed_at: `${day}T10:00:00.000Z`, garmin_auth: null, strava_auth: null });
    expect(Object.keys(dana())).not.toContain('left_reason');
    expect(tables.push_subscriptions).toEqual([]);
    const l = await leavers();
    expect(l.body).toMatchObject({ scope: 'club', total: 1, reasonsAvailable: true, reasons: { missing: 0 }, undated: 0, people: [{ id: 'dana', leftOn: day, reason: 'injury', backdated: true, groupName: 'A' }] });
    expect(l.body.people[0].undoUntil).toBeTruthy();
  });
  it('with no reason counts as missing; "unknown" is an answer', async () => {
    await say('dana', { action: 'left' }); await say('acad', { action: 'left', reason: 'unknown' });
    const { reasons } = (await leavers()).body;
    expect(reasons?.missing).toBe(1);
    expect(reasons?.counts.find((c) => c.reason === 'unknown')?.n).toBe(1);
  });
  it.each<[string, Row, string]>([
    ['a future day', { effectiveOn: '2099-01-01' }, 'bad_effective_on'], ['an old day', { effectiveOn: '2020-01-01' }, 'bad_effective_on'], ['a reason of its own', { reason: 'boring' }, 'bad_reason'],
    ['a long note', { note: 'x'.repeat(281) }, 'bad_note'], ['a day to ask with no way back', { canReturn: 'no', returnAfter: israelToday(new Date(Date.now() + 9 * 86_400_000)) }, 'bad_return_after'],
  ])('%s is refused and nothing is written', async (_n, more, code) => {
    expect(await say('dana', { action: 'left', ...more })).toMatchObject({ status: 400, body: { code } });
    expect(writes).toEqual([]);
  });
  it('the table is not there: not ready, nothing written, and the list says so', async () => {
    delete tables.member_lifecycle_events;
    expect(await say('dana', { action: 'left', reason: 'time' })).toMatchObject({ status: 503, body: { code: 'migration_pending' } });
    expect(writes).toEqual([]);
    expect((await see('dana')).body).toMatchObject({ historyAvailable: false, undoUntil: null });
    Object.assign(dana(), { status: 'removed', removed_at: daysAgo(2) });
    expect((await leavers()).body).toMatchObject({ total: 1, reasonsAvailable: false, reasonsHidden: 'migration_pending', reasons: null });
    for (const action of ['undo', 'returned', 'edit_reason']) expect(await say('dana', { action, reason: 'time' })).toMatchObject({ status: 503 });
    expect(dana().status).toBe('removed');
  });
  it('the history was not saved: the member stays in', async () => {
    fail['member_lifecycle_events.insert'] = { code: '57014', message: 'timeout' };
    expect((await say('dana', { action: 'left', reason: 'time' })).status).toBe(500);
    expect(dana().status).toBe('active');
  });
  it('changed meanwhile: refused, and the leave that did not happen is not in the history', async () => {
    meanwhile = () => Object.assign(dana(), { status: 'removed', removed_at: daysAgo(0) });
    expect(await say('dana', { action: 'left', reason: 'time' })).toMatchObject({ status: 409, body: { code: 'changed' } });
    expect((await see('dana')).body.events.map((e) => e.kind)).toEqual(['removed']);
    expect(await say('dana', { action: 'undo' })).toMatchObject({ status: 409, body: { code: 'nothing_to_undo' } });
  });
});

describe('who', () => {
  it.each<[string, string, Row, string]>([
    ['an admin', 'boss2', { role: 'admin' }, 'protected'], ['an admin by another role', 'x', { extra_roles: ['admin'] }, 'protected'], ['a super user', 'x', { is_super_user: true }, 'protected'],
    ['a coach', 'x', { role: 'coach' }, 'staff_role'], ['somebody not let in', 'x', { approved: false }, 'not_a_member'],
    ['under 21 by the mark', 'x', { is_youth: true }, 'not_here'], ['under 21 by the date', 'x', { birth_date: '2010-01-01' }, 'not_here'],
  ])('%s is not recorded as somebody who left', async (_n, id, more, code) => {
    tables.athletes.push(person(id, more));
    expect(await say(id, { action: 'left', reason: 'time' })).toMatchObject({ status: 403, body: { code } });
    expect(writes).toEqual([]); expect(released).toEqual([]);
  });
  it('nobody about themselves, nobody while viewing as somebody, no coach', async () => {
    caller = { ...ADMIN, athleteId: 'dana' }; expect((await say('dana', { action: 'left' })).body.code).toBe('self');
    caller = { ...ADMIN, viewingAsBy: 'x@x.test' }; expect((await say('dana', { action: 'left' })).body.code).toBe('view_as');
    caller = COACH; expect((await say('dana', { action: 'left' })).body.code).toBe('admin_required');
    expect((await leavers()).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it('the academy manager: academy members only', async () => {
    caller = MANAGER;
    expect((await say('dana', { action: 'left' })).body.code).toBe('academy_only');
    expect((await say('acad', { action: 'left', reason: 'cost' })).status).toBe(200);
    Object.assign(dana(), { status: 'removed', removed_at: daysAgo(1) });
    expect((await leavers()).body).toMatchObject({ scope: 'academy', total: 1, reasons: null, reasonsHidden: 'small_group', people: [{ id: 'acad' }] });
    expect((await see('dana')).body).toMatchObject({ leaveDetails: 'hidden' });
  });
  it('a coach sees that somebody left, and never why', async () => {
    await say('dana', { action: 'left', reason: 'unhappy', note: 'secret' });
    caller = COACH;
    const r = await see('dana');
    expect(r.body).toMatchObject({ leaveDetails: 'hidden', undoUntil: null, state: { status: 'removed', leftReason: null } });
    expect(JSON.stringify(r.body)).not.toMatch(/secret|unhappy/);
  });
  it('not in the list and not counted: under 21, admins, test and deleted accounts', async () => {
    const gone = { status: 'removed', removed_at: daysAgo(1) };
    tables.athletes.push(person('young', { ...gone, birth_date: '2008-01-01' }), person('youth', { ...gone, is_youth: true }), person('adm', { ...gone, extra_roles: ['admin'] }), person('test', gone),
      person('del', { ...gone, email: 'deleted+del@invalid' }), person('plain', gone), person('nodate', { status: 'removed' }), person('never', { status: 'removed', first_seen_at: null, last_seen_at: null }));
    expect((await leavers()).body).toMatchObject({ total: 1, undated: 1, people: [{ id: 'plain', reason: null, reasonMissing: true }] });
    expect((await leavers('?from=2026-02-30')).body.code).toBe('bad_range');
  });
});

describe('taking it back', () => {
  it('within 7 days: the status and the date only, nothing connected again', async () => {
    dana().status = 'disconnected';
    await say('dana', { action: 'left', reason: 'time' }); writes = [];
    expect(await say('dana', { action: 'undo' })).toMatchObject({ status: 200, body: { needsWatchReconnect: true, state: { status: 'disconnected', removedAt: null, leftReason: null }, event: { kind: 'undone' } } });
    expect(writes.filter((w) => w.table === 'athletes')).toEqual([{ table: 'athletes', op: 'update', values: { status: 'disconnected', removed_at: null } }]);
    expect((await leavers()).body.total).toBe(0);
    expect((await say('dana', { action: 'undo' })).body.code).toBe('not_left');
  });
  it('after 7 days: only a return, and the leave stays in the history', async () => {
    await say('dana', { action: 'left', reason: 'time' }); events()[0].at = daysAgo(7.01);
    expect((await say('dana', { action: 'undo' })).body.code).toBe('undo_expired');
    expect((await say('dana', { action: 'returned' })).body).toMatchObject({ ok: true, state: { status: 'active' } });
    expect((await see('dana')).body.events.map((e) => e.kind)).toEqual(['returned', 'left']);
  });
  it('came back and was removed again: the old leave says nothing about it', async () => {
    await say('dana', { action: 'left', reason: 'time' });
    await door(queue, { athleteId: 'dana', action: 'restore' });
    await new Promise((r) => setTimeout(r, 3));
    await door(queue, { athleteId: 'dana' });
    expect((await say('dana', { action: 'undo' })).body.code).toBe('nothing_to_undo');
    expect((await see('dana')).body).toMatchObject({ undoUntil: null, state: { leftReason: null }, events: [{ kind: 'removed' }, { kind: 'left' }] });
    expect((await leavers()).body.people[0]).toMatchObject({ reasonMissing: true, undoUntil: null });
  });
  it.each([['people', people, { mode: 'soft' }], ['entry queue', queue, {}]] as const)('removed again while already out (%s): not undone any more', async (_n, mod, more) => {
    await say('dana', { action: 'left', reason: 'time' });
    expect((await door(mod, { athleteId: 'dana', ...more })).status).toBe(200);
    expect((await say('dana', { action: 'undo' })).body.code).toBe('nothing_to_undo');
    expect(dana().status).toBe('removed');
  });
  it('that later removal could not be noted: it is not done either', async () => {
    await say('dana', { action: 'left', reason: 'time' }); writes = [];
    fail['member_lifecycle_events.insert'] = { code: '57014', message: 'timeout' };
    expect((await door(people, { athleteId: 'dana', mode: 'soft' })).status).toBe(500);
    expect((await door(queue, { athleteId: 'dana' })).status).toBe(500);
    expect(writes).toEqual([]);
  });
  it('never gives a staff role back, never a deleted account, and never over a change in between', async () => {
    await say('dana', { action: 'left', reason: 'time' });
    dana().extra_roles = ['coach'];
    for (const action of ['undo', 'returned']) expect((await say('dana', { action })).body.code).toBe('staff_role');
    dana().extra_roles = [];
    meanwhile = () => { dana().email = 'deleted+dana@invalid'; };
    expect((await say('dana', { action: 'undo' })).body.code).toBe('changed');
    for (const action of ['undo', 'returned', 'edit_reason']) expect((await say('dana', { action, reason: 'time' })).body.code).toBe('deleted_account');
    expect(dana().status).toBe('removed');
  });
});

describe('the reason, later', () => {
  it('keeps what was not sent, clears what is null, and does not open the undo again', async () => {
    await say('dana', { action: 'left', reason: 'time', note: 'n', canReturn: 'yes' }); events()[0].at = daysAgo(8);
    expect((await say('dana', { action: 'edit_reason', reason: 'moved' })).body).toMatchObject({ state: { leftReason: 'moved' }, event: { note: 'n', canReturn: 'yes' } });
    expect((await say('dana', { action: 'edit_reason', note: null })).body).toMatchObject({ event: { note: null, reason: 'moved' } });
    expect((await see('dana')).body).toMatchObject({ undoUntil: null, state: { leftReason: 'moved' } });
    expect((await say('dana', { action: 'edit_reason' })).body.code).toBe('nothing_to_change');
  });
  it('for somebody an admin took out: a reason, and still no undo', async () => {
    await door(queue, { athleteId: 'dana' });
    expect((await say('dana', { action: 'edit_reason', reason: 'cost' })).status).toBe(200);
    expect((await leavers()).body.people[0]).toMatchObject({ reason: 'cost', undoUntil: null });
    expect((await say('dana', { action: 'undo' })).body.code).toBe('nothing_to_undo');
  });
});

describe('a break', () => {
  it('goes through the route that has the rules, and only then into the history', async () => {
    caller = COACH;
    expect((await say('dana', { action: 'paused', reason: 'time', note: 'private' })).body).toMatchObject({ state: { availability: 'paused' }, event: { kind: 'paused', reason: null, note: null } });
    expect(marked).toEqual([{ availability: 'paused' }]);
    expect((await say('dana', { action: 'paused' })).body.code).toBe('no_change');
    expect(await say('dana', { action: 'injured' })).toMatchObject({ status: 403, body: { code: 'injury_not_theirs' } });
    expect(events().map((e) => e.kind)).toEqual(['paused']);
    expect((await say('dana', { action: 'returned' })).body.state.availability).toBe('active');
  });
  it('with days says from when and until when, also before it begins, and never its kind', async () => {
    const day = (n: number) => israelToday(new Date(Date.now() + n * 86_400_000));
    const plan = (from: string, until: string | null) => Object.assign(dana(), { availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'mild_illness', from, until }) });
    caller = COACH;
    plan(day(5), day(9));
    const ahead = await see('dana');
    expect(ahead.body.state).toMatchObject({ availability: 'active', availabilityFrom: day(5), availabilityUntil: day(9) });
    expect(JSON.stringify(ahead.body)).not.toContain('mild_illness');
    plan(day(-2), null);
    expect((await see('dana')).body.state).toMatchObject({ availability: 'paused', availabilityFrom: day(-2), availabilityUntil: null });
    plan(day(-9), day(-5));
    expect((await see('dana')).body.state).not.toHaveProperty('availabilityFrom');
    plan(day(5), day(9)); dana().birth_date = '2010-01-01';
    expect((await see('dana')).body.state).not.toHaveProperty('availabilityFrom');
  });
  it('of an under-21 is marked as today, and nothing about it is kept', async () => {
    dana().birth_date = '2010-01-01'; caller = COACH;
    expect((await say('dana', { action: 'paused', reason: 'injury', note: 'x' })).status).toBe(200);
    expect(events()).toEqual([]);
  });
});

describe('where they came from', () => {
  const read = async (id: string) => (await source.GET(new Request('https://x.test/api'), ctx(id))).json() as Promise<Row>;
  const write = async (id: string, body: Row) => { const r = await source.PATCH(new Request('https://x.test/api', { method: 'PATCH', body: JSON.stringify(body) }), ctx(id)); return { status: r.status, body: await r.json() as Row }; };
  const intake = () => tables.signup_requests[0].intake as Row;

  it('is their own answer until an admin says otherwise, and both stay on their request', async () => {
    expect(await read('dana')).toMatchObject({ available: true, canEdit: true, acquisition: { source: 'friend', via: 'signup', note: 'a friend' } });
    const before = { ...intake() };
    expect((await write('dana', { source: 'org', note: 'work' })).body).toMatchObject({ acquisition: { source: 'org', via: 'staff', note: 'work', setBy: 'name-boss' } });
    expect(intake()).toEqual({ ...before, staffSource: expect.objectContaining({ source: 'org' }) });
    expect(writes.map((w) => w.table)).toEqual(['signup_requests']);
  });
  it('nobody but an admin writes it, never about an under-21 or a deleted account, and with no request there is nowhere to keep it', async () => {
    caller = MANAGER; expect(await write('acad', { source: 'web' })).toMatchObject({ status: 403, body: { code: 'admin_required' } });
    expect((await source.GET(new Request('https://x.test/api'), ctx('dana'))).status).toBe(403);
    caller = ADMIN;
    expect(await read('acad')).toEqual({ available: true, canEdit: false, acquisition: null });
    expect(await write('acad', { source: 'web' })).toMatchObject({ status: 409, body: { code: 'no_request' } });
    expect((await write('dana', { source: 'moon' })).body.code).toBe('bad_source');
    expect((await write('dana', { source: 'friend', referredById: 'nobody' })).body.code).toBe('bad_referrer');
    dana().birth_date = '2010-01-01'; expect((await write('dana', { source: 'web' })).body.code).toBe('not_here');
    expect(await read('dana')).toEqual({ available: false, canEdit: false, acquisition: null });
    dana().email = 'deleted+dana@invalid'; expect((await write('dana', { source: 'web' })).body.code).toBe('deleted_account');
    expect(writes).toEqual([]);
  });
  it('is the door on their request when nobody said: an invite or Strava, and nothing for the plain form', async () => {
    const r = tables.signup_requests[0];
    const door = async (more: Row) => { Object.assign(r, { intake: null, source: 'public-form', channel: null }, more); return (await read('dana')).acquisition; };
    expect(await door({ channel: 'invite' })).toMatchObject({ source: 'invite', via: 'signup', note: null, setBy: null });
    expect(await door({ source: 'strava-login' })).toMatchObject({ source: 'strava', via: 'signup' });
    expect(await door({ channel: 'web' })).toBeNull();
    expect(await door({ channel: 'app_ios' })).toBeNull();
    expect(await door({ channel: 'invite', intake: { heardFrom: 'race' } })).toMatchObject({ source: 'event' });
    expect((await write('dana', { source: 'org' })).body).toMatchObject({ acquisition: { source: 'org', via: 'staff' } });
  });
  it('who joined and who stayed, by source; an under-21 is not counted', async () => {
    tables.athletes.push(person('young', { is_youth: true }));
    tables.athlete_activities.push({ id: 'a', athlete_id: 'dana', activity_type: 'running', start_time: israelToday() });
    const r = await (await sourcesRoute.GET(new Request('https://x.test/api?from=2025-01-01&to=2025-02-01'))).json() as Row;
    // dana, acad, coach and mgr; not the admin.
    expect(r).toMatchObject({ scope: 'club', joined: 4, available: true, sources: [{ source: 'friend', joined: 1, stillMembers: 1, active: 1 }], notRecorded: { joined: 3, stillMembers: 3, active: 0 } });
    caller = COACH; expect((await sourcesRoute.GET(new Request('https://x.test/api'))).status).toBe(403);
    on = false; expect((await sourcesRoute.GET(new Request('https://x.test/api'))).status).toBe(404);
    expect([(await source.GET(new Request('https://x.test/api'), ctx('dana'))).status, (await write('dana', { source: 'web' })).status]).toEqual([404, 404]);
  });
  it('is on the leavers list too', async () => {
    await say('dana', { action: 'left', reason: 'time' });
    expect((await leavers()).body.people[0]).toMatchObject({ source: 'friend' });
  });
});

describe('what the switch adds to older answers', () => {
  it('how long they are with us: whole months, and nobody under 21', async () => {
    tables.athletes.push(person('young', { birth_date: '2010-01-01' }), person('waits', { approved: false }));
    const t = await tenures({ from: query } as never);
    expect(t.get('dana')).toMatchObject({ tenureSince: '2025-01-15', tenureBasis: 'approved_at' });
    expect([t.has('young'), t.has('waits')]).toEqual([false, false]);
  });
  it('how long a request waits, and since when it is old', async () => {
    const p = (more: Row) => ({ key: 'k', lane: 'club', name: 'n', athleteId: 'dana', requestId: 'r1', at: 'requested', owner: 'staff', startedAt: daysAgo(61), waitingHours: 30, ...more });
    const board = { journey: { club: { people: [p({}), p({ at: 'signed_in', waitingHours: 99 })] } } };
    const out = (await withDecisions({ from: query } as never, board as never)) as unknown as typeof board;
    expect(out.journey.club.people).toMatchObject([{ sla: 'warn', olderThan60Days: true }, { sla: null, olderThan60Days: false }]);
    fail['signup_requests.select'] = { code: '57014', message: 'timeout' };
    expect(await withDecisions({ from: query } as never, board as never)).toBe(board);
    expect([isOldJoin(daysAgo(59)), isOldJoin(daysAgo(61)), isOldJoin(null)]).toEqual([false, true, false]);
  });
});

describe('after the safety read', () => {
  const ev = (id: string, kind: string, n: number, from: string | null = null): Row => ({ id, athlete_id: 'acad', kind, at: daysAgo(n), voided_at: null, effective_on: '2026-01-01', removed_at: null, from_status: from, reason: null, note: null });
  it('an injury and the return that ended it are told only to whoever may see it', async () => {
    tables.academy_trainee_coaches = [];
    events().push(ev('1', 'injured', 9), ev('2', 'returned', 8, 'injured'), ev('3', 'paused', 7), ev('4', 'returned', 6, 'paused'));
    caller = COACH; // a club coach, about an academy trainee who is not theirs
    expect((await see('acad')).body.events.map((e) => e.id)).toEqual(['4', '3']);
    caller = ADMIN;
    expect((await see('acad')).body.events.map((e) => e.id)).toEqual(['4', '3', '2', '1']);
  });
  it('a return keeps what it ended', async () => {
    dana().availability = 'injured';
    expect((await say('dana', { action: 'returned' })).status).toBe(200);
    expect(events()[0]).toMatchObject({ kind: 'returned', from_status: 'injured' });
  });
  it('how long somebody under 21 is with us is not told', async () => {
    expect((await see('dana')).body.tenure).toMatchObject({ since: '2025-01-15' });
    dana().birth_date = '2010-01-01';
    expect((await see('dana')).body.tenure).toBeNull();
  });
  it('the academy manager brings back only from a recorded leave', async () => {
    const acad = tables.athletes.find((a) => a.id === 'acad')!;
    await door(queue, { athleteId: 'acad' });
    caller = MANAGER; writes = [];
    expect(await say('acad', { action: 'returned' })).toMatchObject({ status: 409, body: { code: 'not_left' } });
    await say('acad', { action: 'edit_reason', reason: 'time' });
    expect((await say('acad', { action: 'returned' })).body.code).toBe('not_left');
    expect(writes.filter((w) => w.table === 'athletes')).toEqual([]);
    caller = ADMIN; expect((await say('acad', { action: 'returned' })).status).toBe(200);
    caller = MANAGER; await say('acad', { action: 'left', reason: 'time' });
    expect((await say('acad', { action: 'returned' })).status).toBe(200);
    expect(acad.status).toBe('active');
  });
});
