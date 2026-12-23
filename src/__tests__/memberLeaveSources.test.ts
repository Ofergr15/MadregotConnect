import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { ACQUISITION_SOURCES, signupAcquisition, stampAcquisition } from '@/lib/lifecycle/acquisition';
import { LEAVE_REASON_CODES, LEAVE_REASON_LABELS_HE } from '@/lib/lifecycle/reasons';
import { parseRange } from '@/lib/lifecycle/range';
import { isOldJoin } from '@/lib/admin/old-join';
import { eraseIdentityCopies } from '@/lib/account/leftovers';
import { softRemove } from '@/lib/admin/purge-athlete';
import { israelToday } from '@/lib/utils';

/**
 * Why members leave and where they came from (mgmt-v5 leave-flow; migrations 458 + 461; owner's answers of 23.12).
 * Every role on every route, before and after each migration. Synthetic people only.
 */

type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; role: string; roles?: string[]; viewingAsBy?: string };
const who = (athleteId: string, role: string, isStaff: boolean, extra: string[] = []): Caller => ({ athleteId, role, roles: [role, ...extra], isStaff, isSuperUser: false });
const ADMIN = who('adm', 'admin', true);
const OWNER: Caller = { ...who('own', 'runner', true), isSuperUser: true };
const MANAGER = who('mgr', 'runner', true, ['academy_manager']);
const COACH = who('coach', 'coach', true);
const ACADEMY_COACH = who('acoach', 'academy_coach', true);
const RUNNER = who('run', 'runner', false);
const LEADER = who('lead', 'runner', false); // a pack leader is a runner with a pack_leaders row
const REFUSED: Array<[string, Caller | null, number]> = [
  ['signed out', null, 401], ['runner', RUNNER, 403], ['pack leader', LEADER, 403], ['club coach', COACH, 403], ['academy coach', ACADEMY_COACH, 403],
  ['an admin viewing as a coach', { ...COACH, viewingAsBy: 'adm' }, 403], ['an admin viewing as a runner', { ...RUNNER, viewingAsBy: 'adm' }, 403],
];
const caller = { current: ADMIN as Caller | null };
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: async () => {
    const c = caller.current;
    if (!c) return { denied: Response.json({ error: 'unauthorized' }, { status: 401 }), caller: {} };
    if (!c.isStaff && !c.isSuperUser) return { denied: Response.json({ code: 'staff_required' }, { status: 403 }), caller: c };
    return { denied: null, caller: { email: `${c.athleteId}@example.test`, ...c } };
  },
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const flagOn = { current: true };
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flagOn.current, enablementRows: async () => [] }));

const lifecycle = await import('@/app/api/admin/members/[id]/lifecycle/route');
const acquisition = await import('@/app/api/admin/members/[id]/acquisition/route');
const leavers = await import('@/app/api/admin/leavers/route');
const sources = await import('@/app/api/admin/member-sources/route');

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();
const dateAgo = (n: number) => israelToday(new Date(Date.now() - n * DAY));
const M1 = '11111111-1111-4111-8111-111111111111'; const A1 = '22222222-2222-4222-8222-222222222222';

const ATH = ['id', 'name', 'email', 'role', 'extra_roles', 'is_super_user', 'status', 'approved', 'availability', 'availability_reason', 'availability_set_by',
  'availability_since', 'removed_at', 'created_at', 'approved_at', 'is_academy', 'academy_joined_on', 'group_id', 'garmin_auth', 'strava_auth', 'is_test_account', 'first_seen_at', 'last_seen_at', 'strava_athlete_id', 'coach_id', 'left_reason'];
const EV = ['id', 'athlete_id', 'kind', 'reason', 'note', 'effective_on', 'by_athlete_id', 'actor_email', 'meta', 'at', 'created_at'];
/** Which migrations this database has: none, 458 only, or both. */
type Level = 'none' | '458' | '461';
function setup(level: Level = '461') {
  let tick = 0;
  db = createMemoryDb({
    schema: {
      athletes: level === 'none' ? ATH.filter((c) => c !== 'left_reason') : ATH,
      groups: ['id', 'name'], push_subscriptions: ['id', 'athlete_id'],
      athlete_activities: ['id', 'athlete_id', 'activity_type', 'distance', 'start_time'],
      signup_requests: ['id', 'athlete_id', 'created_at', 'status', 'source', ...(level === '461' ? ['acquisition_source'] : [])],
      ...(level === 'none' ? {} : { member_lifecycle_events: level === '461' ? [...EV, 'can_return', 'return_after'] : EV }),
      ...(level === '461' ? { member_acquisition: ['id', 'athlete_id', 'source', 'note', 'referred_by_id', 'set_by_id', 'set_at', 'created_at'] } : {}),
    },
    defaults: { member_lifecycle_events: () => ({ at: new Date(Date.now() + tick++).toISOString(), meta: {} }) },
  });
  person(M1, { name: 'חבר אחד' });
  person(A1, { name: 'חברה באקדמיה', is_academy: true, academy_joined_on: dateAgo(100) });
  person('adm', { name: 'מנהלת', role: 'admin' });
  person('mgr', { name: 'מנהלת אקדמיה', extra_roles: ['academy_manager'], is_academy: true });
  person('coach', { role: 'coach', name: 'מאמן' });
}
function person(id: string, o: Record<string, unknown> = {}) {
  db.tables.athletes.push({ id, name: id, email: `${id}@example.test`, role: 'runner', extra_roles: [], is_super_user: false, status: 'active', approved: true,
    availability: 'active', availability_reason: null, left_reason: null, removed_at: null, created_at: daysAgo(400), approved_at: daysAgo(400), is_academy: false, ...o });
}
/** Somebody out, as the two migrations would hold it. */
function gone(id: string, days: number, reason: string | null, o: Record<string, unknown> = {}, ev: Record<string, unknown> | null = {}) {
  person(id, { status: 'removed', removed_at: daysAgo(days), left_reason: reason, ...o });
  if (ev && db.tables.member_lifecycle_events) {
    db.tables.member_lifecycle_events.push({ id: `ev-${id}`, athlete_id: id, kind: 'left', reason, note: `הערה על ${id}`, effective_on: dateAgo(days), by_athlete_id: 'adm', meta: {}, at: daysAgo(days), ...ev });
  }
}
const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const events = () => db.tables.member_lifecycle_events;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const send = (id: string, body: unknown) => lifecycle.POST(new Request('http://x/', { method: 'POST', body: JSON.stringify(body) }), ctx(id));
const read = async (id: string) => (await lifecycle.GET(new Request('http://x/'), ctx(id))).json();
const patch = (id: string, body: unknown) => acquisition.PATCH(new Request('http://x/', { method: 'PATCH', body: JSON.stringify(body) }), ctx(id));
const getAcq = (id: string) => acquisition.GET(new Request('http://x/'), ctx(id));
const getLeavers = (q = '') => leavers.GET(new Request(`http://x/api/admin/leavers${q}`));
const getSources = (q = '') => sources.GET(new Request(`http://x/api/admin/member-sources${q}`));
const as = (c: Caller | null) => { caller.current = c; };

beforeEach(() => { as(ADMIN); flagOn.current = true; setup(); });

describe('recording a leave: who', () => {
  it('admin and super user: any member', async () => {
    expect((await send(M1, { action: 'left', reason: 'unhappy' })).status).toBe(200);
    as(OWNER);
    expect((await send(A1, { action: 'left', reason: 'goal_change' })).status).toBe(200);
  });

  it('academy manager: leave, undo, edit and return for an academy member', async () => {
    as(MANAGER);
    const left = await (await send(A1, { action: 'left', reason: 'cost', note: 'בקשה להנחה' })).json();
    expect(left.event).toMatchObject({ kind: 'left', reason: 'cost', note: 'בקשה להנחה', actorName: 'מנהלת אקדמיה' });
    expect((await send(A1, { action: 'edit_reason', reason: 'time' })).status).toBe(200);
    expect((await send(A1, { action: 'undo' })).status).toBe(200);
    expect((await send(A1, { action: 'left', reason: 'cost' })).status).toBe(200);
    expect((await send(A1, { action: 'returned' })).status).toBe(200);
    expect(row(A1).status).toBe('active');
  });

  it('academy manager: never a club member, a staff member, an admin or themselves', async () => {
    as(MANAGER);
    const club = await send(M1, { action: 'left', reason: 'cost' });
    expect([club.status, (await club.json()).code]).toEqual([403, 'academy_only']);
    person('ac2', { role: 'academy_coach', is_academy: true });
    expect((await (await send('ac2', { action: 'left' })).json()).code).toBe('protected');
    expect((await (await send('mgr', { action: 'left' })).json()).code).toBe('self');
    as(ADMIN);
    await send(M1, { action: 'left', reason: 'cost' });
    as(MANAGER);
    for (const action of ['returned', 'undo', 'edit_reason']) expect((await (await send(M1, { action, reason: 'time' })).json()).code).toBe('academy_only');
    expect(row(M1).status).toBe('removed');
    expect(events()).toHaveLength(1);
  });

  it('an admin held as an extra role is protected too', async () => {
    person('adm2', { extra_roles: ['admin'] });
    expect((await send('adm2', { action: 'left' })).status).toBe(403);
  });

  it.each(REFUSED)('%s: refused for every leave action, nothing written', async (_n, c, status) => {
    as(c);
    for (const action of ['left', 'undo', 'edit_reason']) expect((await send(A1, { action, reason: 'time' })).status).toBe(status);
    expect(row(A1).status).toBe('active');
    expect(events()).toHaveLength(0);
  });

  it('view-as never writes, whoever is viewed', async () => {
    as({ ...MANAGER, viewingAsBy: 'adm' });
    expect((await (await send(A1, { action: 'left' })).json()).code).toBe('view_as');
    as({ ...ADMIN, viewingAsBy: 'own' });
    expect((await patch(M1, { source: 'friend' })).status).toBe(403);
    expect(events()).toHaveLength(0);
  });
});

describe('recording a leave: what', () => {
  it('a day in the past is the day they left everywhere; the recording keeps its own time', async () => {
    const day = dateAgo(30);
    const b = await (await send(M1, { action: 'left', reason: 'moved', effectiveOn: day, canReturn: 'maybe', returnAfter: dateAgo(-60) })).json();
    expect(israelToday(new Date(b.state.removedAt))).toBe(day);
    expect(b.event).toMatchObject({ effectiveOn: day, canReturn: 'maybe', returnAfter: dateAgo(-60) });
    const [p] = (await (await getLeavers()).json()).people;
    expect(p).toMatchObject({ id: M1, leftOn: day, backdated: true, recordedBy: 'מנהלת' });
    expect(p.undoUntil).toBeTruthy(); // 7 days from the recording, not from the day they left
  });

  it('400 on a date, reason or return date outside the form', async () => {
    for (const b of [{ effectiveOn: dateAgo(-1) }, { effectiveOn: '2020-01-01' }, { reason: 'bored' }, { note: 'x'.repeat(281) }, { canReturn: 'sure' },
      { canReturn: 'yes', returnAfter: dateAgo(1) }, { canReturn: 'no', returnAfter: dateAgo(-30) }]) {
      expect((await send(M1, { action: 'left', ...b })).status).toBe(400);
    }
    expect((await send(M1, { action: 'paused', reason: 'unhappy' })).status).toBe(400); // a leave reason only
    expect(row(M1).status).toBe('active');
  });

  it('undo inside 7 days: a member as they were, no gap, and the history keeps all of it', async () => {
    row(M1).status = 'invited';
    await send(M1, { action: 'left', reason: 'time' });
    const b = await (await send(M1, { action: 'undo' })).json();
    expect(b).toMatchObject({ needsWatchReconnect: true, state: { status: 'invited', removedAt: null, leftReason: null }, event: { kind: 'undone' } });
    expect(events().map((e) => e.kind)).toEqual(['left', 'undone']);
    expect((await (await send(M1, { action: 'undo' })).json()).code).toBe('not_left');
    expect((await (await getLeavers()).json()).total).toBe(0);
  });

  it('undo is late after 7 days, and refused where nobody recorded the leave', async () => {
    gone('g1', 8, 'time'); gone('g2', 2, 'unknown', {}, { meta: { backfilled: true } }); gone('g3', 2, null, {}, null);
    expect((await (await send('g1', { action: 'undo' })).json()).code).toBe('undo_expired');
    expect((await (await send('g2', { action: 'undo' })).json()).code).toBe('nothing_to_undo');
    expect((await (await send('g3', { action: 'undo' })).json()).code).toBe('nothing_to_undo');
    expect((await send('g1', { action: 'returned' })).status).toBe(200);
  });

  it('a deleted account does not come back', async () => {
    gone('g1', 2, 'time', { email: 'deleted+g1@invalid' });
    for (const action of ['undo', 'returned']) expect((await (await send('g1', { action })).json()).code).toBe('deleted_account');
  });

  it('edit_reason: a new row with the whole answer; what was not sent stays; a missing reason is completed', async () => {
    await send(M1, { action: 'left', note: 'ראשונה' });
    expect((await (await getLeavers()).json()).reasons.missing).toBe(1);
    await send(M1, { action: 'edit_reason', canReturn: 'yes', returnAfter: dateAgo(-30) });
    expect((await (await getLeavers()).json()).people[0]).toMatchObject({ reasonMissing: true, note: 'ראשונה', canReturn: 'yes' });
    await send(M1, { action: 'edit_reason', reason: 'unknown' }); // "nobody knows" is an answer
    expect((await (await getLeavers()).json()).people[0]).toMatchObject({ reasonMissing: false, reason: 'unknown' });
    await send(M1, { action: 'edit_reason', reason: 'injury', note: null, canReturn: 'no' });
    expect((await (await getLeavers()).json()).people[0]).toMatchObject({ reason: 'injury', note: null, canReturn: 'no', returnAfter: null });
    expect(events()).toHaveLength(4);
    expect(events()[0].note).toBe('ראשונה');
    expect((await send(M1, { action: 'edit_reason' })).status).toBe(400);
    expect((await send(A1, { action: 'edit_reason', reason: 'time' })).status).toBe(409);
  });
});

describe('a leave is only undone as itself', () => {
  const put = async (id: string) => { // PUT /api/athletes with a status: no history row
    Object.assign(row(id), { status: 'active' });
    const { clearLeave } = await import('@/lib/lifecycle/clear-leave');
    await clearLeave(db.client, id);
  };

  it('back by a door with no history, then removed on purpose: undo is refused and the old reason is not used', async () => {
    for (const cleared of [true, false]) {
      setup();
      await send(M1, { action: 'left', reason: 'cost', note: 'ישן' });
      if (cleared) await put(M1); else row(M1).status = 'active';
      await new Promise((r) => setTimeout(r, 3));
      await softRemove(db.client, M1); // People page, with no history row either
      expect((await (await send(M1, { action: 'undo' })).json()).code).toBe('nothing_to_undo');
      expect(row(M1).status).toBe('removed');
      const b = await read(M1);
      expect(b.undoUntil).toBeNull();
      const [p] = (await (await getLeavers()).json()).people;
      expect(p).toMatchObject({ id: M1, note: null, undoUntil: null });
      expect(p).toMatchObject({ reason: null, reasonMissing: true });
      await send(M1, { action: 'edit_reason', note: 'חדש' });
      expect(events().at(-1)).toMatchObject({ kind: 'reason_edited', reason: 'unknown', note: 'חדש' });
    }
  });

  it('coming back takes the date and the reason off the row, and never off somebody who is out', async () => {
    await send(M1, { action: 'left', reason: 'cost' });
    const { clearLeave } = await import('@/lib/lifecycle/clear-leave');
    await clearLeave(db.client, M1);
    expect(row(M1)).toMatchObject({ status: 'removed', left_reason: 'cost' });
    await put(M1);
    expect(row(M1)).toMatchObject({ removed_at: null, left_reason: null });
    setup('none'); Object.assign(row(M1), { removed_at: daysAgo(3) });
    await clearLeave(db.client, M1);
    expect(row(M1).removed_at).toBeNull();
  });

  it.each(['src/app/api/athletes/route.ts', 'src/app/api/admin/entry-queue/remove/route.ts', 'src/app/api/admin/registrations/approve/route.ts',
    'src/app/api/admin/approve/route.ts', 'src/lib/academy/admit-server.ts', 'src/app/api/strava/callback/route.ts', 'src/app/api/athletes/connect/route.ts',
  ])('%s, a door that can turn a removed row back on, clears the leave', (file) => {
    expect(readFileSync(file, 'utf8')).toMatch(/await clearLeave\(/);
  });

  it('entry queue restore clears it, for real', async () => {
    await send(M1, { action: 'left', reason: 'cost' });
    const { POST } = await import('@/app/api/admin/entry-queue/remove/route');
    const r = await POST(new Request('http://x/', { method: 'POST', body: JSON.stringify({ athleteId: M1, action: 'restore' }) }));
    expect(r.status).toBe(200);
    expect(row(M1)).toMatchObject({ status: 'active', removed_at: null, left_reason: null });
  });
});

describe('a write lands only on the row that was read', () => {
  /** Change the row right before the athletes update runs. */
  function meanwhile(change: () => void) {
    const from = db.client.from.bind(db.client);
    db.client.from = (t: string) => {
      const q = from(t);
      if (t === 'athletes') { const up = q.update.bind(q); q.update = (v: unknown) => { change(); return up(v); }; }
      return q;
    };
  }

  it.each(['undo', 'returned'])('%s after the member deleted their account in between: 409, still out', async (action) => {
    await send(M1, { action: 'left', reason: 'time' });
    meanwhile(() => { row(M1).email = `deleted+${M1}@invalid`; });
    const r = await send(M1, { action });
    expect([r.status, (await r.json()).code]).toEqual([409, 'changed']);
    expect(row(M1).status).toBe('removed');
    expect(events()).toHaveLength(1);
  });

  it('two admins at once: one leave, one history row', async () => {
    const both = await Promise.all([send(M1, { action: 'left', reason: 'time' }), send(M1, { action: 'left', reason: 'cost' })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(events()).toHaveLength(1);
  });

  it('a deleted account: no reason, note or source is written about it', async () => {
    gone(M1.replace(/1/g, '5'), 2, 'time', { email: `deleted+${M1.replace(/1/g, '5')}@invalid` });
    const id = M1.replace(/1/g, '5'); const n = events().length;
    for (const r of [await send(id, { action: 'edit_reason', note: 'x' }), await patch(id, { source: 'web', note: 'x' })]) {
      expect([r.status, (await r.json()).code]).toEqual([409, 'deleted_account']);
    }
    expect(events()).toHaveLength(n);
    expect(db.tables.member_acquisition).toHaveLength(0);
  });
});

describe('a leave whose history was not saved', () => {
  /** The next `times` history inserts fail. */
  function historyDown(times: number) {
    const from = db.client.from.bind(db.client);
    db.client.from = (t: string) => {
      const q = from(t);
      if (t !== 'member_lifecycle_events') return q;
      const ins = q.insert.bind(q);
      q.insert = (v: unknown) => (times-- > 0 ? { select: () => ({ maybeSingle: async () => ({ data: null, error: { code: '57014' } }) }) } : ins(v));
      return q;
    };
  }

  it('says so, and the same request again completes it: one row, undo works', async () => {
    historyDown(1);
    const ask = { action: 'left', reason: 'moved', note: 'לחיפה', effectiveOn: dateAgo(4) };
    const r = await send(M1, ask);
    expect([r.status, (await r.json()).code]).toEqual([500, 'history_not_saved']);
    expect(row(M1)).toMatchObject({ status: 'removed', left_reason: 'moved', garmin_auth: null });
    expect((await send(M1, ask)).status).toBe(200);
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ kind: 'left', reason: 'moved', note: 'לחיפה', effective_on: dateAgo(4) });
    expect((await (await send(M1, ask)).json()).code).toBe('already_left');
    expect((await send(M1, { action: 'undo' })).status).toBe(200);
  });

  it('a retry without a date or a reason keeps the first ones', async () => {
    historyDown(1);
    await send(M1, { action: 'left', reason: 'moved', effectiveOn: dateAgo(4) });
    await send(M1, { action: 'left' });
    expect(events()[0]).toMatchObject({ reason: 'moved', effective_on: dateAgo(4) });
    expect(israelToday(new Date(row(M1).removed_at))).toBe(dateAgo(4));
  });

  it('the leave is one write on the member row', async () => {
    db.log.length = 0;
    await send(M1, { action: 'left', reason: 'moved' });
    expect(db.log.filter((l) => l.table === 'athletes' && l.op === 'update')).toHaveLength(1);
    expect(db.tables.push_subscriptions).toHaveLength(0);
  });
});

describe('why, and the free note: only admin and academy manager', () => {
  beforeEach(async () => {
    await send(A1, { action: 'injured', reason: 'injury', note: 'ברך' });
    await send(A1, { action: 'left', reason: 'unhappy', note: 'אישי', canReturn: 'no' });
    await send(M1, { action: 'left', reason: 'cost', note: 'אישי' });
  });

  it.each([['club coach', COACH], ['academy coach', ACADEMY_COACH]])('%s sees that they left, not why, and no note', async (_n, c) => {
    as(c);
    const b = await read(A1);
    expect(b).toMatchObject({ leaveDetails: 'hidden', undoUntil: null, state: { status: 'removed', leftReason: null } });
    expect(b.events.map((e: Record<string, unknown>) => [e.kind, e.reason, e.note, e.canReturn])).toEqual([['left', null, null, null], ['injured', 'injury', null, null]]);
    expect(JSON.stringify(b)).not.toMatch(/אישי|ברך|unhappy/);
  });

  it('academy manager: an academy member in full, a club member hidden', async () => {
    as(MANAGER);
    const b = await read(A1);
    expect(b).toMatchObject({ leaveDetails: 'visible', state: { leftReason: 'unhappy' } });
    expect(b.events[0]).toMatchObject({ reason: 'unhappy', note: 'אישי' });
    expect(b.undoUntil).toBeTruthy();
    expect(JSON.stringify(await read(M1))).not.toMatch(/אישי|cost/);
  });

  it.each(['undo', 'returned'])('a reason sent with %s is not kept, so a coach never reads it', async (action) => {
    await send(A1, { action, reason: 'unhappy' });
    await send(A1, { action, reason: 'cost' });
    expect(events().find((e) => e.kind === (action === 'undo' ? 'undone' : 'returned'))).toMatchObject({ reason: null });
    as(COACH);
    expect(JSON.stringify(await read(A1))).not.toMatch(/unhappy|cost/);
  });

  it('a coach who pauses somebody with a note gets no note back', async () => {
    person('p1'); as(COACH);
    const b = await (await send('p1', { action: 'paused', reason: 'time', note: 'סודי' })).json();
    expect(b.event).toMatchObject({ reason: 'time', note: null });
  });

  it('a note never reaches the log, also when the write fails', async () => {
    const spies = (['log', 'error', 'warn'] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    person('p1');
    const from = db.client.from.bind(db.client);
    db.client.from = (t: string) => {
      const q = from(t);
      if (t === 'member_lifecycle_events') q.insert = () => ({ select: () => ({ maybeSingle: async () => ({ data: null, error: { code: '23514', details: 'Failing row contains (סודי)' } }) }) });
      return q;
    };
    await send('p1', { action: 'left', reason: 'time', note: 'סודי' });
    expect((await send(A1, { action: 'edit_reason', note: 'סודי' })).status).toBe(500);
    const said = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    spies.forEach((s) => s.mockRestore());
    expect(said).toContain('23514');
    expect(said).not.toContain('סודי');
  });

  it('a deleted account loses every note, and keeps the codes the club counts', async () => {
    await patch(A1, { source: 'friend', note: 'אישי' });
    await eraseIdentityCopies(db.client, A1);
    expect(events().filter((e) => e.athlete_id === A1).map((e) => [e.reason, e.note])).toEqual([['injury', null], ['unhappy', null]]);
    expect(db.tables.member_acquisition[0]).toMatchObject({ source: 'friend', note: null });
  });
});

describe('GET /api/admin/leavers', () => {
  it.each(REFUSED)('%s: refused', async (_n, c, status) => {
    as(c);
    expect((await getLeavers()).status).toBe(status);
    expect((await getSources()).status).toBe(status);
  });

  it('counts per reason in the range, newest first; who came back, never got in, was deleted or is a test account is out', async () => {
    gone('g1', 10, 'injury'); gone('g2', 20, 'injury'); gone('g3', 30, 'moved'); gone('old', 500, 'cost');
    gone('queue', 5, null, {}, { kind: 'removed', meta: { fromStatus: 'invited' } }); gone('del', 5, 'time', { email: 'deleted+del@invalid' }); gone('t', 5, 'time', { is_test_account: true });
    gone('never', 5, 'time', { approved: false }); gone('nodate', 5, 'unknown', { removed_at: null }, { meta: { backfilled: true } });
    const b = await (await getLeavers()).json();
    expect(b.people.map((p: { id: string }) => p.id)).toEqual(['g1', 'g2', 'g3']);
    expect(b).toMatchObject({ scope: 'club', total: 3, undated: 1, reasonsAvailable: true, reasonsHidden: null, medianTenureMonths: 12 });
    expect(Object.fromEntries(b.reasons.counts.map((r: { reason: string; n: number }) => [r.reason, r.n]))).toMatchObject({ injury: 2, moved: 1, cost: 0 });
    const day = await (await getLeavers(`?from=${dateAgo(20)}&to=${dateAgo(20)}`)).json();
    expect(day.people.map((p: { id: string }) => p.id)).toEqual(['g2']);
  });

  it('a member an admin took out is listed with no reason; a request closed before they got in is not', async () => {
    const { POST } = await import('@/app/api/admin/entry-queue/remove/route');
    const people = await import('@/app/api/admin/people/delete/route');
    const take = (h: typeof POST, body: object) => h(new Request('http://x/', { method: 'POST', body: JSON.stringify(body) }));
    person('member'); person('member2'); person('invited', { status: 'invited' }); person('invited2', { status: 'invited' });
    for (const athleteId of ['member', 'invited']) expect((await take(POST, { athleteId, action: 'remove' })).status).toBe(200);
    for (const athleteId of ['member2', 'invited2']) expect((await take(people.POST, { athleteId, mode: 'soft' })).status).toBe(200);
    const b = await (await getLeavers()).json();
    expect(b.people.map((p: { id: string }) => p.id).sort()).toEqual(['member', 'member2']);
    expect(b.reasons.missing).toBe(2);
    expect(b.reasons.counts.every((r: { n: number }) => r.n === 0)).toBe(true);
    expect(b.people[0]).toMatchObject({ reason: null, reasonMissing: true, note: null, recordedBy: 'מנהלת', undoUntil: null });
  });

  it('academy manager: academy members only, and under 4 people no split by reason; an admin always gets it', async () => {
    gone('c1', 3, 'cost');
    for (const n of [1, 2, 3]) gone(`a${n}`, n, 'time', { is_academy: true });
    as(MANAGER);
    const few = await (await getLeavers()).json();
    expect(few).toMatchObject({ scope: 'academy', total: 3, reasons: null, reasonsHidden: 'small_group' });
    expect(few.people.map((p: { id: string }) => p.id)).toEqual(['a1', 'a2', 'a3']);
    as(ADMIN);
    expect((await (await getLeavers(`?from=${dateAgo(1)}`)).json()).reasons).not.toBeNull();
    gone('a4', 4, 'moved', { is_academy: true });
    as(MANAGER);
    expect((await (await getLeavers()).json()).reasons.counts.find((r: { reason: string }) => r.reason === 'time').n).toBe(3);
  });

  it('400 on a bad range, 404 with the flag off', async () => {
    for (const q of ['?from=2026-02-30', '?from=2026-05-02&to=2026-05-01', '?from=1999-01-01']) expect((await getLeavers(q)).status).toBe(400);
    flagOn.current = false;
    for (const r of [getLeavers(), getSources(), getAcq(M1), patch(M1, { source: 'web' })]) expect((await r).status).toBe(404);
  });

  it('the default range is a year, and the same for both reads', () => {
    expect(parseRange(new URLSearchParams(), '2026-12-23')).toEqual({ from: '2025-12-24', to: '2026-12-23' });
  });
});

describe('where they came from', () => {
  it('the sign-up: the answer first, then the door; the app alone says nothing', () => {
    expect(signupAcquisition({ heardFrom: 'club-member', channel: 'web', apple: true })).toBe('friend');
    expect(signupAcquisition({ heardFrom: 'instagram', channel: 'app_ios' })).toBe('social');
    expect(signupAcquisition({ channel: 'invite', apple: true })).toBe('invite');
    expect(signupAcquisition({ channel: 'app_ios', apple: true })).toBe('apple');
    expect(signupAcquisition({ channel: 'web' })).toBe('web');
    expect(signupAcquisition({ channel: 'app_ios' })).toBeNull();
    expect(signupAcquisition({ channel: 'something else' })).toBeNull();
  });

  it('stamping never fails a sign-up', async () => {
    setup('458');
    await expect(stampAcquisition(db.client, 'r1', 'web')).resolves.toBeUndefined();
    await expect(stampAcquisition({ from: () => { throw new Error('down'); } } as never, 'r1', 'web')).resolves.toBeUndefined();
  });

  it('counts joins by source, still members, active; an old member is not recorded, never guessed', async () => {
    const recent = { approved_at: daysAgo(20), created_at: daysAgo(20) };
    person('n1', recent); person('n2', recent); person('n3', recent); gone('n4', 2, 'time', recent);
    db.tables.signup_requests.push(
      { id: 'r1', athlete_id: 'n1', source: 'public-form', acquisition_source: 'friend', created_at: daysAgo(21) },
      { id: 'r2', athlete_id: 'n2', source: 'strava-login', acquisition_source: null, created_at: daysAgo(21) },
      { id: 'r4', athlete_id: 'n4', source: 'public-form', acquisition_source: 'web', created_at: daysAgo(21) });
    db.tables.athlete_activities.push({ id: 'x', athlete_id: 'n1', activity_type: 'running', distance: 5000, start_time: `${dateAgo(2)}T06:00:00` });
    expect((await patch('n4', { source: 'friend' })).status).toBe(200); // an admin's word wins over the stamp
    const b = await (await getSources(`?from=${dateAgo(30)}`)).json();
    expect(b).toMatchObject({ joined: 4, available: true, sources: [{ source: 'friend', joined: 2, stillMembers: 1, active: 1 }], notRecorded: { joined: 2, stillMembers: 2, active: 0 } });
    expect(JSON.stringify(b)).not.toContain('example.test');
    as(MANAGER);
    expect((await (await getSources()).json())).toMatchObject({ scope: 'academy', joined: 1 }); // A1
  });

  it('one member: an admin edits, the academy manager reads an academy member', async () => {
    expect(await (await getAcq(M1)).json()).toEqual({ available: true, acquisition: null, canEdit: true });
    const b = await (await patch(M1, { source: 'friend', note: ' מהעבודה ', referredById: A1 })).json();
    expect(b.acquisition).toMatchObject({ source: 'friend', via: 'staff', note: 'מהעבודה', referredBy: { id: A1, name: 'חברה באקדמיה' }, setBy: 'מנהלת' });
    await patch(M1, { source: 'unknown' });
    expect(db.tables.member_acquisition).toHaveLength(1);
    expect((await (await getAcq(M1)).json()).acquisition).toMatchObject({ source: 'unknown', note: null, referredBy: null });
    for (const bad of [{}, { source: 'tv' }, { source: 'web', referredById: A1 }, { source: 'friend', referredById: M1 }, { source: 'friend', referredById: 'x' },
      { source: 'friend', referredById: '99999999-9999-4999-8999-999999999999' }]) expect((await patch(M1, bad)).status).toBe(400);
    as(MANAGER);
    expect(await (await getAcq(A1)).json()).toMatchObject({ canEdit: false });
    expect((await getAcq(M1)).status).toBe(403);
    expect((await patch(A1, { source: 'web' })).status).toBe(403);
  });

  it.each(REFUSED)('%s: neither reads nor edits', async (_n, c, status) => {
    as(c);
    expect((await getAcq(A1)).status).toBe(status);
    expect((await patch(A1, { source: 'web' })).status).toBe(status);
  });
});

describe('before the migrations', () => {
  it('458 only: leaving works with its reasons; what needs 461 is a 503 with nothing written; the source is not available', async () => {
    setup('458');
    for (const b of [{ action: 'left', reason: 'unhappy' }, { action: 'left', canReturn: 'yes' }, { action: 'undo' }, { action: 'edit_reason', reason: 'time' }]) {
      const r = await send(M1, b);
      expect([r.status, (await r.json()).code]).toEqual([503, 'migration_pending']);
    }
    expect(row(M1).status).toBe('active');
    expect((await send(M1, { action: 'left', reason: 'time' })).status).toBe(200);
    expect(await read(M1)).toMatchObject({ historyAvailable: true, undoUntil: null, state: { leftReason: 'time' } });
    const l = await (await getLeavers()).json();
    expect(l).toMatchObject({ total: 1, reasonsAvailable: true });
    expect(l.people[0]).toMatchObject({ reason: 'time', source: null, undoUntil: null });
    expect((await send(M1, { action: 'returned' })).status).toBe(200);
    expect(await (await getSources()).json()).toMatchObject({ available: false, sources: null, notRecorded: null });
    expect(await (await getAcq(M1)).json()).toEqual({ available: false, acquisition: null, canEdit: false });
    expect((await patch(M1, { source: 'web' })).status).toBe(503);
  });

  it('neither: who left is still listed, and says why is not known', async () => {
    setup('none');
    db.tables.athletes.push({ ...row(M1), id: 'g1', status: 'removed', removed_at: daysAgo(5) });
    expect(await (await getLeavers()).json()).toMatchObject({ total: 1, reasonsAvailable: false, reasons: null, reasonsHidden: 'migration_pending' });
    expect((await send(M1, { action: 'left' })).status).toBe(503);
    expect(row(M1).status).toBe('active');
  });
});

describe('the migration file and the constants', () => {
  const sql = readFileSync('supabase/migrations/461_member_leave_sources.sql', 'utf8');
  const code = sql.replace(/--[^\n]*/g, '');
  const lists = (first: string) => [...code.matchAll(/IN \(([^)]*)\)/g)].map((m) => m[1].split(',').map((s) => s.trim().replace(/'/g, ''))).filter((l) => l[0] === first);

  it('is a draft, only adds, and matches the code lists', () => {
    expect(sql.split('\n')[0]).toBe("-- DRAFT, NOT RUN, needs the owner's yes.");
    expect(code).not.toMatch(/DROP (TABLE|COLUMN)|DELETE FROM|UPDATE|INSERT/);
    expect(lists('injury')).toEqual([[...LEAVE_REASON_CODES], [...LEAVE_REASON_CODES]]);
    expect(lists('friend')).toEqual([[...ACQUISITION_SOURCES], [...ACQUISITION_SOURCES]]);
    expect(code.match(/REFERENCES/g)).toHaveLength(1);
    expect(code).toMatch(/member_acquisition ENABLE ROW LEVEL SECURITY/);
    for (const c of LEAVE_REASON_CODES) expect(LEAVE_REASON_LABELS_HE[c]).toBeTruthy();
  });

  it.each(['458_member_lifecycle.sql', '461_member_leave_sources.sql'])('%s gives up on a lock instead of holding up the club', (f) => {
    const body = readFileSync(`supabase/migrations/${f}`, 'utf8').replace(/--[^\n]*/g, '').trim();
    expect(body).toMatch(/^BEGIN;\s+SET LOCAL lock_timeout = '5s';/);
    expect(body).toMatch(/COMMIT;$/);
    expect(body.match(/COMMIT;/g)).toHaveLength(1);
  });

  it('every reason and kind of 458 is still allowed', () => {
    const old = readFileSync('supabase/migrations/458_member_lifecycle.sql', 'utf8');
    for (const [, l] of old.matchAll(/IN \(('(?:moved|left)'[^)]*)\)/g)) for (const c of l.split(',')) expect(code).toContain(c.trim());
  });
});

describe('a join request older than 60 days', () => {
  it('is marked from day 61', () => {
    const now = Date.parse('2026-12-23T10:00:00Z');
    expect([59, 60, 61].map((d) => isOldJoin(new Date(now - d * DAY).toISOString(), now))).toEqual([false, false, true]);
    expect(isOldJoin(null, now)).toBe(false);
  });
});
