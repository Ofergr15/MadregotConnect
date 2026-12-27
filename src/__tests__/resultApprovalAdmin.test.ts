import { beforeEach, describe, expect, it, vi } from 'vitest';

/** GET / POST /api/admin/result-approvals: who may, what is answered, and what a decision does. */
type Row = Record<string, any>;
const h = vi.hoisted(() => ({
  t: {} as Record<string, Record<string, any>[]>, broken: new Set<string>(), caller: {} as Record<string, unknown>, rpc: [] as Record<string, any>[], says: 'ok',
  hidden: new Set<string>(), sent: [] as Record<string, any>[], marked: 0, stored: null as null | Record<string, any>,
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));
vi.mock('@/lib/youth/world', () => ({ clubHiddenIds: async () => h.hidden }));
vi.mock('@/lib/athletes/test-accounts', () => ({ testAccountIds: async () => new Set() }));
vi.mock('@/lib/records/server', () => ({ readRoster: async () => [] }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async (o: Row) => { h.sent.push(o); return { recipients: 1, sent: 1 }; } }));
vi.mock('@/lib/prs/club-records-store', () => ({
  getClubRecords: async () => ({}), readClubRecords: async () => h.stored, writeClubRecords: async (_d: unknown, s: Row) => { h.stored = s; }, markClubRecordsStale: async () => { h.marked++; },
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));

const db = {
  rpc: async (_f: string, a: Row) => { h.rpc.push(a); if (h.says === 'ok') for (const i of a.p_items) Object.assign(h.t.result_approvals.find((r) => r.id === i.id)!, { status: a.p_action === 'approve' ? 'approved' : 'rejected', decided_by: a.p_by, decided_at: '2026-12-27T12:00:00Z', version: 9 }); return { data: h.says, error: null }; },
  from: (table: string) => {
    const f: Array<(r: Row) => boolean> = []; let patch: Row | null = null; let cut: [number, number] = [0, 999]; let sort = '';
    const run = () => {
      if (h.broken.has(table)) return { data: null, error: { code: '57014' } };
      const got = (h.t[table] ?? []).filter((r) => f.every((x) => x(r))); if (patch) got.forEach((r) => Object.assign(r, patch));
      return { data: (sort ? [...got].sort((a, b) => (a[sort] < b[sort] ? -1 : 1)) : got).slice(cut[0], cut[1] + 1), error: null };
    };
    const q: Row = {};
    q.select = () => q; q.or = () => { f.push((r) => r.role === 'admin'); return q; };
    q.eq = (c: string, v: unknown) => { f.push((r) => r[c] === v); return q; }; q.neq = (c: string, v: unknown) => { f.push((r) => r[c] !== v); return q; };
    q.in = (c: string, v: unknown[]) => { f.push((r) => v.includes(r[c])); return q; }; q.is = (c: string) => { f.push((r) => r[c] == null); return q; };
    q.not = (c: string) => { f.push((r) => r[c] != null); return q; }; q.lt = (c: string, v: string) => { f.push((r) => r[c] < v); return q; };
    q.gte = (c: string, v: string) => { f.push((r) => Date.parse(r[c]) >= Date.parse(v)); return q; }; q.lte = (c: string, v: string) => { f.push((r) => Date.parse(r[c]) <= Date.parse(v)); return q; };
    q.order = (c: string) => { sort ||= c; return q; }; q.limit = (n: number) => { cut = [0, n - 1]; return q; }; q.range = (a: number, b: number) => { cut = [a, b]; return q; };
    q.update = (p: Row) => { patch = p; return q; };
    q.maybeSingle = async () => { const r = run(); return { ...r, data: r.data?.[0] ?? null }; };
    q.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, no);
    return q;
  },
} as Row;

import { GET as LIST } from '@/app/api/admin/result-approvals/route';
import { GET as ONE } from '@/app/api/admin/result-approvals/[id]/route';
import { POST } from '@/app/api/admin/result-approvals/decide/route';
import { onlyAdmins, remindAdmins, tellAdmins, waitingCount } from '@/lib/result-approval/notify';
import { toDecision } from '@/lib/result-approval/store';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const item = (n: number, athlete: string, over: Row = {}): Row => ({
  id: ID(n), version: 1, table_key: 'records', bucket_key: '10k', athlete_id: athlete, runner_name: null, result_key: `run:x${n}`, activity_id: `x${n}`, start_at: '2026-12-20T06:00:00',
  distance_m: 10000, duration_s: 2300, seconds: 2300, from_segment: false, status: 'waiting', origin: 'new', waiting_since: `2026-12-2${n % 10}T08:00:00Z`, decided_at: null, decided_by: null, told_at: null, reminded_at: null, ...over,
});
const act = (id: string, athlete: string, over: Row = {}): Row => ({ id, athlete_id: athlete, activity_name: 'run', start_time: '2026-12-20T06:00:00+00:00', distance: 10000, duration: 2300, source: 'garmin', average_hr: 170, max_hr: 185, has_polyline: true, splits: null, laps: null, gps_points: [1, 2], ...over });
const list = async (q = '') => { const r = await LIST(new Request(`https://x/api/admin/result-approvals${q}`)); return { status: r.status, body: await r.json() }; };
const send = async (body: unknown) => { const r = await POST(new Request('https://x', { method: 'POST', body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };

beforeEach(() => {
  Object.assign(h, { rpc: [], says: 'ok', sent: [], marked: 0, hidden: new Set(), caller: { athleteId: 'boss', role: 'admin', roles: ['admin'], isSuperUser: false } }); h.broken.clear();
  h.stored = { approvals: true, computedAt: '2026-12-27T08:00:00Z', breaks: {}, buckets: [{ key: '10k', label: '10K', meters: 10000, entries: [
    { athleteId: 'a1', seconds: 2250, gender: 'male', activityId: 'o1' }, { athleteId: 'a2', seconds: 2280, gender: 'female', activityId: 'o2' }, { athleteId: 'a3', seconds: 2600, gender: 'male', activityId: 'o3' }] }] };
  h.t = {
    feature_enablements: [{ feature: 'club_result_approval', scope_type: 'club', scope_id: '*', enabled: true }],
    athletes: [{ id: 'boss', name: 'Boss', role: 'admin', status: 'active' }, { id: 'a3', name: 'Runner', gender: 'male', status: 'active', avatar_url: null, groups: null }, { id: 'coach', name: 'Coach', role: 'coach', status: 'active' }],
    athlete_activities: [act('x1', 'a3'), act('x1s', 'a3', { source: 'strava', start_time: '2026-12-20T06:00:30+00:00' })], result_approvals: [item(1, 'a3')], result_approval_events: [{ id: 1, approval_id: ID(1), at: '2026-12-21T08:00:00Z', by_athlete: null, action: 'waiting', seconds: 2300, note: null }],
  };
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('who may', () => {
  it('a coach: 403 everywhere, nothing decided', async () => {
    h.caller = { athleteId: 'coach', role: 'coach', roles: ['coach'], isStaff: true };
    expect((await list()).status).toBe(403);
    expect((await ONE(new Request('https://x'), { params: Promise.resolve({ id: ID(1) }) })).status).toBe(403);
    expect((await send({ action: 'approve', items: [{ id: ID(1), version: 1 }] })).status).toBe(403);
    expect(h.rpc).toEqual([]);
  });
  it('off = 404; the switch or the rows not read = 503, never an empty list', async () => {
    h.t.feature_enablements = []; expect((await list()).status).toBe(404); expect(await waitingCount(db as never)).toBeNull();
    h.broken.add('feature_enablements'); expect((await list()).status).toBe(503);
    h.broken.clear(); h.t.feature_enablements = [{ feature: 'club_result_approval', scope_type: 'club', scope_id: '*', enabled: true }];
    h.broken.add('result_approvals'); expect((await list()).status).toBe(503);
  });
});

it('the list: the run, its place, the time before it and the facts', async () => {
  const { body } = await list();
  expect(body).toEqual({ waiting: 1, nextCursor: null, groups: [{
    key: 'run:x1', athlete: { id: 'a3', name: 'Runner', avatarUrl: null, packIndex: null },
    run: { activityId: 'x1', name: 'run', startAt: '2026-12-20T06:00:00+00:00', distanceM: 10000, durationSec: 2300, source: 'garmin', deleted: false },
    items: [{ id: ID(1), version: 1, table: 'records', bucket: '10k', seconds: 2300, places: { all: 3, sex: 2 }, sexList: 'men', previousSeconds: 2600, fromSegment: false, status: 'waiting', decidedAt: null, decidedBy: null }],
    flags: ['second_recording', 'big_jump'], mayDecide: true, since: '2026-12-21T08:00:00Z' }] });
  expect(await waitingCount(db as never)).toBe(1);
});

it('which list the second place is in: women, men, or null with the place itself', async () => {
  const at = async () => { const [i] = (await list()).body.groups[0].items; return [i.places.sex, i.sexList]; };
  const runner = h.t.athletes.find((r) => r.id === 'a3')!;
  runner.gender = 'female'; expect(await at()).toEqual([2, 'women']);
  runner.gender = null; expect(await at()).toEqual([null, null]);
  runner.gender = 'male'; h.t.result_approvals[0].table_key = 'test2000'; expect(await at()).toEqual([null, null]);
});

it.each([['stated:a3:2300:-', 'records', 'stated'], ['race:r1', 'champions', 'official'], ['test:t1', 'test2000', 'test']])('no run behind it (%s): the source is still said', async (result_key, table_key, source) => {
  h.t.result_approvals = [item(1, 'a3', { result_key, table_key, activity_id: null, start_at: null, distance_m: null, duration_s: null })];
  expect((await list()).body.groups[0].run).toEqual({ activityId: null, name: null, startAt: null, distanceM: null, durationSec: null, source, deleted: false });
});

it('one that left the list by itself: 404, and not among the items of a 409', async () => {
  h.t.result_approvals[0].status = 'withdrawn'; h.says = 'changed';
  expect((await ONE(new Request('https://x'), { params: Promise.resolve({ id: ID(1) }) })).status).toBe(404);
  expect(await send({ action: 'approve', items: [{ id: ID(1), version: 1 }] })).toMatchObject({ status: 409, body: { code: 'changed', items: [] } });
});

it('35 runs: two pages, each run once, also when one is decided between them; a baseline row is not a decision', async () => {
  h.t.athlete_activities = []; h.t.result_approvals = Array.from({ length: 35 }, (_, i) => item(i + 1, 'a3', { waiting_since: '2026-12-21T08:00:00Z' }));
  const one = (await list()).body; h.t.result_approvals[0].status = 'approved';
  const two = (await list(`?cursor=${encodeURIComponent(one.nextCursor)}`)).body;
  const keys = [...one.groups, ...two.groups].map((g: Row) => g.key);
  expect([one.groups.length, two.groups.length, new Set(keys).size, two.nextCursor]).toEqual([30, 5, 35, null]);
  h.t.result_approvals = [item(1, 'a3', { status: 'approved', origin: 'baseline', decided_at: '2026-12-20T00:00:00Z' }), item(2, 'a3', { status: 'rejected', origin: 'baseline', decided_at: '2026-12-21T00:00:00Z', decided_by: 'boss' })];
  expect((await list('?status=decided')).body.groups.map((g: Row) => [g.key, g.items[0].decidedBy.name])).toEqual([['run:x2', 'Boss']]);
  expect((await list('?status=decided&baseline=1')).body.groups).toHaveLength(2);
});

it('the detail: evidence, second recordings, the log', async () => {
  const b = await (await ONE(new Request('https://x'), { params: Promise.resolve({ id: ID(1) }) })).json();
  expect(b.evidence).toEqual({ splits: [], avgHr: 170, maxHr: 185, gpsPoints: 2, hasRoute: true, raceName: null, enteredBy: null, copies: [{ activityId: 'x1s', source: 'strava', seconds: 2300 }] });
  expect(b.log).toEqual([{ at: '2026-12-21T08:00:00Z', by: null, action: 'waiting', seconds: 2300, note: null }]);
});

describe('a decision', () => {
  const one = [{ id: ID(1), version: 1 }];
  it('names who decided and the version seen, and the table is computed again', async () => {
    const r = await send({ action: 'approve', items: one, note: ' ok ' });
    expect(r).toMatchObject({ status: 200, body: { ok: true, items: [{ id: ID(1), status: 'approved', decidedBy: { id: 'boss', name: 'Boss' } }] } });
    expect(h.rpc).toEqual([{ p_items: one, p_action: 'approve', p_by: 'boss', p_note: 'ok' }]);
    expect(h.marked).toBe(1);
  });
  it('a rejected result leaves the stored table at once', async () => {
    h.t.result_approvals = [item(1, 'a3', { status: 'approved', activity_id: 'o3', result_key: 'run:o3', seconds: 2600 })];
    await send({ action: 'reject', items: one });
    expect(h.stored!.buckets[0].entries.map((e: Row) => e.athleteId)).toEqual(['a1', 'a2']);
  });
  it('409 with the current row when it changed; the table is left alone', async () => {
    h.says = 'changed';
    expect(await send({ action: 'approve', items: one })).toMatchObject({ status: 409, body: { code: 'changed', items: [{ id: ID(1), status: 'waiting' }] } });
    expect(h.marked).toBe(0);
  });
  it('saved, and then the rows could not be read: 200 with no items, never "not saved"', async () => {
    h.rpc = Object.assign([], { push: () => { h.broken.add('result_approvals'); return 1; } });
    expect(await send({ action: 'approve', items: one })).toEqual({ status: 200, body: { ok: true, items: [] } });
  });
  it('their own result: another admin decides; the only admin may', async () => {
    h.caller = { ...h.caller, athleteId: 'a3' };
    expect((await list()).body.groups[0]).toMatchObject({ mayDecide: false, flags: expect.arrayContaining(['own_result']) });
    expect(await send({ action: 'approve', items: one })).toMatchObject({ status: 403, body: { code: 'own_result' } });
    expect(h.rpc).toEqual([]);
    h.t.athletes[0].role = 'coach';
    expect((await list()).body.groups[0].mayDecide).toBe(true);
    expect((await send({ action: 'approve', items: one })).status).toBe(200);
  });
  it.each([{}, { action: 'delete', items: one }, { action: 'approve', items: [] }, { action: 'approve', items: [{ id: 'x', version: 1 }] }, { action: 'approve', items: [...one, ...one] }, { action: 'approve', items: one, note: 'x'.repeat(301) }])('400: %j', async (b) => {
    expect((await send(b)).status).toBe(400);
  });
});

describe('who is told', () => {
  const rows = () => h.t.result_approvals.map(toDecision);
  it('one message per run, to admins only, without time or place; many at once are one', async () => {
    h.t.result_approvals = [item(1, 'a3'), item(2, 'a3', { activity_id: 'x1', bucket_key: '5k' })];
    await tellAdmins(db as never, rows());
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].copy('he')).toEqual({ title: '🏅 תוצאה ממתינה לאישור', body: 'תוצאה של Runner ממתינה לאישור' });
    expect(await h.sent[0].narrow(['boss', 'coach', 'a3'])).toEqual(['boss']);
    expect(h.t.result_approvals.every((r) => r.told_at)).toBe(true);
    h.sent = []; h.t.result_approvals = [1, 2, 3, 4].map((n) => item(n, 'a3'));
    await tellAdmins(db as never, rows());
    expect(h.sent.map((s) => s.copy('he').body)).toEqual(['4 תוצאות ממתינות לאישור']);
    h.broken.add('athletes'); expect(await onlyAdmins(db as never, ['boss'])).toEqual([]);
  });
  it('somebody who is left out of the club table is in no list, no message and no decision', async () => {
    h.hidden = new Set(['a3']);
    await tellAdmins(db as never, rows());
    expect(h.sent).toEqual([]);
    expect((await list()).body).toEqual({ waiting: 0, groups: [], nextCursor: null });
    expect((await ONE(new Request('https://x'), { params: Promise.resolve({ id: ID(1) }) })).status).toBe(404);
    expect((await send({ action: 'approve', items: [{ id: ID(1), version: 1 }] })).status).toBe(404);
  });
  it('a reminder that was not sent: once more the next day; one that began to go out is not sent again', async () => {
    const day = (n: number) => new Date(`2026-12-2${n}T09:00:00Z`);
    await expect(remindAdmins(db as never, day(4), async () => { throw new Error('not told'); })).rejects.toThrow('not told');
    expect(h.t.result_approvals[0].reminded_at).toBeNull();
    const tell = vi.fn(async () => 1);
    expect([await remindAdmins(db as never, day(5), tell), await remindAdmins(db as never, day(6), tell)]).toEqual([1, 0]);
    expect(tell).toHaveBeenCalledTimes(1);
    h.t.result_approvals = [item(1, 'a3')];
    await expect(remindAdmins(db as never, day(4), async (o) => { o.onStart!(); throw new Error('cut'); })).rejects.toThrow('cut');
    expect(await remindAdmins(db as never, day(5), tell)).toBe(0);
  });
  it('the admins could not be read: that is a failure, not "nobody to tell"', async () => {
    const send = async (o: { narrow?: (ids: string[]) => Promise<string[]> }) => { h.broken.add('athletes'); await o.narrow!(['boss']); return 1; };
    await expect(remindAdmins(db as never, new Date('2026-12-24T09:00:00Z'), send)).rejects.toBeTruthy();
    expect(h.t.result_approvals[0].reminded_at).toBeNull();
  });
  it('one reminder, after three days', async () => {
    const tell = vi.fn(async () => 1);
    expect(await remindAdmins(db as never, new Date('2026-12-23T08:00:00Z'), tell)).toBe(0);
    expect(await remindAdmins(db as never, new Date('2026-12-24T09:00:00Z'), tell)).toBe(1);
    expect(await remindAdmins(db as never, new Date('2026-12-25T09:00:00Z'), tell)).toBe(0);
    expect(tell).toHaveBeenCalledTimes(1);
  });
});
