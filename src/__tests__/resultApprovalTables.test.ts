import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The champions table and the 2000 m test under `club_result_approval`, route by route, over a small database in memory. */
type Row = Record<string, any>;
const h = vi.hoisted(() => ({ t: {} as Record<string, Record<string, any>[]>, broken: new Set<string>(), noNames: false, noFormer: false, missing: new Set<string>(), n: 0, me: {} as Record<string, any> }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (job: () => void) => { void job(); } }));
const KEY: Record<string, string[]> = { app_settings: ['key'], result_approvals: ['table_key', 'bucket_key', 'result_key'] };
const db = {
  rpc: async (_name: string, a: Row) => {
    for (const i of a.p_items) {
      const r = h.t.result_approvals.find((x) => x.id === i.id)!;
      if (r.version !== i.version) return { data: 'changed', error: null };
      Object.assign(r, { status: a.p_action === 'approve' ? 'approved' : 'rejected', version: r.version + 1, decided_by: a.p_by, decided_at: '2026-12-27T12:00:00Z' });
    }
    return { data: 'ok', error: null };
  },
  from: (table: string) => {
    const tests: Array<(r: Row) => boolean> = []; const sorts: string[] = [];
    let range: [number, number] | null = null; let act = (): Row[] => (h.t[table] ?? []).filter((r) => tests.every((f) => f(r)));
    const run = () => {
      if (h.missing.has(table)) return { data: null, error: { code: '42P01', message: 'missing' } };
      if (h.broken.has(table) || (h.noFormer && table === 'athletes' && cols === 'id' && sorts[0] === 'id') || (h.noNames && table === 'athletes' && cols.includes('avatar_url, gender, group_id'))) return { data: null, error: { code: '57014', message: 'timeout' } };
      const got = act().map((r) => ({ ...r }));
      if (sorts[0]) got.sort((a, b) => (a[sorts[0]] > b[sorts[0]] ? 1 : a[sorts[0]] < b[sorts[0]] ? -1 : 0));
      return { data: (range ? got.slice(range[0], range[1] + 1) : got).slice(0, 1000), error: null }; // as the real one: 1,000 rows and no word
    };
    let cols = ''; const q: Row = {};
    q.or = () => q; q.select = (c = '') => { cols = c; return q; };
    q.order = (c: string) => { sorts.push(c); return q; };
    const test = (f: (r: Row) => boolean) => { tests.push(f); return q; };
    q.not = (c: string) => test((r) => r[c] != null);
    q.is = (c: string, v: unknown) => test((r) => (r[c] ?? null) === v);
    q.eq = (c: string, v: unknown) => test((r) => (c.includes('->') ? r.payload?.champions?.resultId : r[c]) === v);
    q.neq = (c: string, v: unknown) => test((r) => r[c] !== v);
    q.gte = (c: string, v: string) => test((r) => r[c] >= v); q.lte = (c: string, v: string) => test((r) => r[c] <= v); q.lt = (c: string, v: string) => test((r) => r[c] < v);
    q.in = (c: string, v: unknown[]) => test((r) => v.includes(r[c]));
    q.ilike = (c: string, v: string) => test((r) => String(r[c]).toLowerCase() === v.toLowerCase());
    q.limit = (n: number) => { range = [0, n - 1]; return q; };
    q.range = (a: number, b: number) => { range = [a, b]; return q; };
    q.maybeSingle = q.single = async () => { const r = run(); return { ...r, data: r.data?.[0] ?? null }; };
    const put = (rows: Row[], o?: { ignoreDuplicates?: boolean }) => { act = () => rows.flatMap((r) => {
      const list = (h.t[table] ??= []); const had = KEY[table] && list.find((x) => KEY[table].every((k) => x[k] === r[k]));
      if (had) { if (o?.ignoreDuplicates) return []; Object.assign(had, r); return [had]; }
      const row = { id: `id${++h.n}`, created_at: '2026-12-27T10:00:00Z', ...(table === 'result_approvals' ? { version: 1, origin: 'new', decided_at: null, decided_by: null } : {}), ...r }; list.push(row); return [row];
    }); return q; };
    q.insert = (r: Row | Row[]) => put([r].flat()); q.upsert = (r: Row | Row[], o: object) => put([r].flat(), o);
    q.update = (p: Row) => { const find = act; act = () => find().map((r) => Object.assign(r, p)); return q; };
    q.delete = () => { const find = act; act = () => { const gone = find(); h.t[table] = h.t[table].filter((r) => !gone.includes(r)); return gone; }; return q; };
    q.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, no);
    return q;
  },
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.me }) }));
vi.mock('@/lib/auth/require-content-staff', () => ({ requireContentStaff: async () => ({ denied: null, email: '', athleteId: h.me.athleteId, isAdmin: h.me.role === 'admin' }) }));
vi.mock('@/lib/records/gate', () => ({ recordsGate: async () => ({ out: null, caller: h.me }) }));
vi.mock('@/lib/academy/staff-scope', () => ({ staffAthleteScope: async () => null }));

const told = vi.hoisted(() => [] as Array<string | undefined>);
vi.mock('@/lib/notifications/staff', async (orig) => ({ ...(await orig<object>()), notifyStaff: async (p: { tag?: string }) => { told.push(p.tag); return { recipients: 1, sent: 1 }; } }));

import { COACH_ID } from '@/lib/constants';
import { decide, publicLists } from '@/lib/result-approval/admin';
import { postApprovedChampions } from '@/lib/champions/approval';
import { rowLists } from '@/lib/result-approval/lists';
import { GET as champions } from '@/app/api/club/champions/route';
import { GET as staffList, PATCH as editChampion, POST as addChampion } from '@/app/api/admin/champions/route';
import { GET as records } from '@/app/api/club/records/route';
import { GET as board, PATCH as decideTest, POST as addTest } from '@/app/api/academy/benchmarks/route';
import { gateTest2000 } from '@/lib/records/test2000';

const BEFORE = '2026-12-01T00:00:00Z'; const ON = '2026-12-27T09:00:00Z';
const race = (id: string, who: string, seconds: number, more: Row = {}) => ({ id, athlete_id: who, distance: '10k', seconds, race_name: 'Race', race_date: '2026-12-20', activity_id: null, created_at: BEFORE, deleted_at: null, ...more });
const test2k = (id: string, who: string, time_seconds: number, more: Row = {}) => ({ id, coach_id: COACH_ID, test_name: '2000m', athlete_name: who, athlete_id: who, time_seconds, notes: null, recorded_on: '2026-12-01', status: 'approved', submitted_by: null, submitted_at: null, created_at: BEFORE, ...more });
const as = (athleteId: string, role = 'runner') => { h.me = { athleteId, role, roles: [role], isStaff: role !== 'runner', isSuperUser: false, email: '' }; };
const turn = (enabled: boolean, set_at = ON) => { h.t.feature_enablements = [{ feature: 'club_result_approval', scope_type: 'club', scope_id: '*', enabled, set_at }]; };
const req = (path: string, method = 'GET', body?: unknown) => new Request(`http://x${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const stats = async () => { vi.resetModules(); return (await import('@/app/api/public/stats/route')).GET(); };
const tick = () => new Promise((r) => setTimeout(r, 5));
const read = async (r: Promise<Response>) => { const x = await r; const text = await x.text(); await tick(); return { status: x.status, text, json: JSON.parse(text) }; };
const reads = { champions: () => champions(req('/api/club/champions')), records: () => records(req('/api/club/records')), board: () => board(req('/api/academy/benchmarks')), stats };
const top = (j: any, key = '10k:all:all') => j.boards[key].top.map((r: Row) => r.id);
const waiting = () => h.t.result_approvals.filter((r) => r.status === 'waiting').map((r) => r.result_key).sort();

beforeEach(() => {
  told.length = 0; h.n = 0; h.noNames = false; h.noFormer = false; h.broken.clear(); h.missing.clear();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-27T10:00:00Z'));
  h.t = {
    athletes: ['a1', 'a2', 'a3', 'boss', 'coach'].map((id) => ({ id, name: id, avatar_url: null, group_id: null, gender: id === 'a3' ? 'female' : 'male', birth_date: null, coach_id: COACH_ID, status: 'active', approved: true })),
    groups: [], athlete_activities: [], app_settings: [{ key: 'club_records', value: JSON.stringify({ computedAt: '2026-12-27T09:59:00Z', buckets: [], athleteCount: 5, breaks: {} }) }],
    race_results: [race('c1', 'a1', 2400), race('c2', 'a2', 2500)], benchmark_results: [test2k('t1', 'a1', 400), test2k('t2', 'a2', 410.4)],
    result_approvals: [], result_approval_events: [], feed_items: [],
  };
  as('a3'); turn(false);
  for (const m of ['error', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

describe('switch off', () => {
  it('no row, a row that says off, and a missing table give the same bytes, and nothing is written', async () => {
    h.t.benchmark_results.push(test2k('open', 'a3', 390, { status: 'pending' }));
    const seen: Record<string, string[]> = {};
    for (const setup of [() => { h.t.feature_enablements = []; }, () => turn(false), () => { turn(true); h.missing.add('result_approvals'); }]) {
      setup();
      const kept = JSON.stringify([h.t.app_settings, h.t.result_approvals, h.t.race_results, h.t.benchmark_results]);
      for (const [name, get] of Object.entries(reads)) { const r = await read(get()); expect(r.status, name).toBe(200); (seen[name] ??= []).push(r.text); }
      expect(JSON.stringify([h.t.app_settings, h.t.result_approvals, h.t.race_results, h.t.benchmark_results])).toBe(kept);
    }
    for (const list of Object.values(seen)) expect(new Set(list).size).toBe(1);
    expect(seen).toMatchSnapshot(); // written by the code before the switch existed; since, the records screen lists approved 2000 m results only
  });
});

describe('switch on', () => {
  it('the first day changes no list, and what stood there is approved once', async () => {
    const before = Object.fromEntries(await Promise.all(Object.entries(reads).map(async ([k, get]) => [k, (await read(get())).text])));
    turn(true);
    for (const [k, get] of Object.entries(reads)) {
      if (k === 'records') expect((await read(get())).json.b2000).toEqual(JSON.parse(before[k]).b2000);
      else expect((await read(get())).text, k).toBe(before[k]);
    }
    expect(h.t.result_approvals.filter((r) => r.table_key !== 'records').map((r) => [r.result_key, r.status, r.origin]).sort()).toEqual([['race:c1', 'approved', 'baseline'], ['race:c2', 'approved', 'baseline'], ['test:t1', 'approved', 'baseline'], ['test:t2', 'approved', 'baseline']]);
    const n = h.t.result_approvals.length;
    for (const get of Object.values(reads)) await read(get());
    expect(h.t.result_approvals.length).toBe(n);
  });
  it('a result typed after the switch went on waits, also when nobody had read the table yet', async () => {
    turn(true);
    h.t.race_results.push(race('late', 'a3', 2300, { created_at: '2026-12-27T09:30:00Z' }));
    const r = await read(champions(req('/api/club/champions')));
    expect(top(r.json)).toEqual(['c1', 'c2']);
    expect(r.text).not.toContain('late'); expect(r.text).not.toContain('2300');
    expect(waiting()).toEqual(['race:late']);
    // For the admin's "would be 1st": what is public, without the one that waits.
    const lists = await rowLists(db as never);
    expect(lists.get('champions:10k')).toEqual([{ athleteId: 'a1', seconds: 2400, sex: 'm' }, { athleteId: 'a2', seconds: 2500, sex: 'm' }]);
    expect(lists.get('test2000:b2000')!.map((x) => x.seconds)).toEqual([400, 410]);
    h.broken.add('result_approvals'); expect((await rowLists(db as never)).size).toBe(0);
  });
  it('the admins hear of a waiting row once, however many screens find it', async () => {
    turn(true); await read(reads.champions()); await read(reads.board());
    h.t.race_results.push(race('late', 'a3', 2300, { created_at: '2026-12-27T09:30:00Z' }));
    h.t.benchmark_results.push(test2k('quick', 'a3', 390, { created_at: '2026-12-27T09:30:00Z' }));
    for (let i = 0; i < 2; i += 1) await Promise.all([reads.champions, reads.champions, reads.board, reads.records].map((get) => read(get())));
    expect(waiting()).toEqual(['race:late', 'test:quick']);
    expect([...told].sort()).toEqual(['result-approval-race:late', 'result-approval-test:quick']);
  });
  it("the admin's list has the places of the champions and of the test", async () => {
    turn(true); await read(reads.champions()); await read(reads.board());
    const lists = await publicLists(db as never);
    expect(lists.get('champions:10k')!.map((x) => [x.athleteId, x.seconds])).toEqual([['a1', 2400], ['a2', 2500]]);
    expect(lists.get('test2000:b2000')!.map((x) => x.seconds)).toEqual([400, 410]);
  });
  it('a 2000 m time whose own approval is open is in no list, with the switch off or on', async () => {
    h.t.benchmark_results.push(test2k('open', 'a1', 390, { status: 'pending' }));
    expect((await read(reads.records())).text).not.toContain('390');
    for (const s of ['recheck', 'rejected']) { h.t.benchmark_results.find((r) => r.id === 'open')!.status = s; expect((await read(reads.records())).text, s).not.toContain('390'); }
    h.t.benchmark_results.find((r) => r.id === 'open')!.status = 'pending';
    turn(true);
    for (const k of ['records', 'board', 'stats'] as const) { const r = await read(reads[k]()); expect(r.text, k).not.toContain('390'); expect(r.text, k).toContain('400'); }
    expect(waiting()).toEqual(['test:open']);
  });
  it('off and on again: what was turned down stays out, what came in while off is approved', async () => {
    turn(true); h.t.race_results.push(race('bad', 'a3', 2300, { created_at: '2026-12-27T09:30:00Z' }));
    await read(reads.champions()); Object.assign(h.t.result_approvals.find((r) => r.result_key === 'race:bad')!, { status: 'rejected', version: 2, decided_at: ON });
    turn(false); h.t.race_results.push(race('mid', 'a3', 2350, { created_at: '2026-12-27T09:40:00Z' }));
    turn(true, '2026-12-27T09:50:00Z');
    expect(top((await read(reads.champions())).json)).toEqual(['mid', 'c1', 'c2']);
  });
  it('more than 1,000 results: all of them are there on the first day, and a waiting one past the first page stays', async () => {
    for (let i = 0; i < 1000; i += 1) h.t.race_results.push(race(`m${String(i).padStart(4, '0')}`, 'a1', 3000 + i));
    h.t.race_results.push(race('z1', 'a3', 2200));
    turn(true); expect(top((await read(reads.champions())).json)).toEqual(['z1', 'c1', 'c2']);
    expect(h.t.result_approvals).toHaveLength(1003);
    h.t.race_results.push(race('z2', 'a3', 2100, { created_at: '2026-12-27T09:30:00Z' }));
    for (let i = 0; i < 2; i += 1) { await read(reads.champions()); expect(waiting()).toEqual(['race:z2']); }
  });
  it('place 11 needs nobody; place 10 of the women does', async () => {
    h.t.race_results = []; for (let i = 0; i < 12; i += 1) { h.t.athletes.push({ ...h.t.athletes[0], id: `m${i}`, name: `m${i}` }); h.t.race_results.push(race(`m${i}`, `m${i}`, 2000 + i)); }
    turn(true); await read(reads.champions());
    h.t.race_results.push(race('man', 'a1', 2100, { created_at: '2026-12-27T09:30:00Z' }), race('woman', 'a3', 2100, { created_at: '2026-12-27T09:30:00Z' }));
    await read(reads.champions());
    expect(waiting()).toEqual(['race:woman']);
  });
  it('a second time of the same runner that would be in the top 10 of the test board waits too', async () => {
    turn(true); await read(reads.board());
    h.t.benchmark_results.push(test2k('second', 'a1', 405, { created_at: '2026-12-27T09:30:00Z' }));
    expect((await read(reads.board())).json.results.map((r: Row) => r.id)).toEqual(['t1', 't2']);
    expect(waiting()).toEqual(['test:second']);
  });
  it('a run marked "only me" is held and no admin is asked', async () => {
    turn(true); await read(reads.champions());
    h.t.feed_items.push({ activity_id: 'run', visibility: 'private' });
    h.t.race_results.push(race('mine', 'a3', 2300, { activity_id: 'run', created_at: '2026-12-27T09:30:00Z' }));
    expect(top((await read(reads.champions())).json)).toEqual(['c1', 'c2']);
    expect(waiting()).toEqual([]);
    h.t.feed_items = []; await read(reads.champions());
    expect(waiting()).toEqual(['race:mine']);
  });
  it('who is on no shared board is neither held nor asked about', async () => {
    for (const i of [1, 2]) h.t.athletes[i].is_test_account = true;
    turn(true); await read(reads.champions()); await read(reads.board());
    h.t.race_results.push(race('x', 'a3', 2300, { created_at: '2026-12-27T09:30:00Z' }), race('y', 'a2', 2300, { created_at: '2026-12-27T09:30:00Z' }));
    h.t.benchmark_results.push(test2k('z', 'a3', 380, { created_at: '2026-12-27T09:30:00Z' }), test2k('w', 'a3', 370, { status: 'pending', created_at: '2026-12-27T09:30:00Z' }));
    as('a3'); expect(top((await read(reads.champions())).json)).toEqual(['x']);
    as('coach', 'coach'); expect((await read(board(req('/api/academy/benchmarks?status=pending')))).json.results.map((r: Row) => r.id)).toEqual(['w']);
    expect(h.t.result_approvals.some((r) => ['a2', 'a3'].includes(r.athlete_id))).toBe(false);
  });
  it('an admin viewing as somebody writes nothing', async () => {
    turn(true); h.me.viewingAsBy = 'boss';
    expect(top((await read(reads.champions())).json)).toEqual(['c1', 'c2']);
    expect(h.t.result_approvals).toEqual([]);
  });
});

describe('not known', () => {
  it.each(['feature_enablements', 'result_approvals'])('%s is not read: no list, never the open one', async (table) => {
    turn(true); await read(reads.champions()); await read(reads.board());
    h.t.race_results.push(race('new', 'a3', 2300)); h.t.benchmark_results.push(test2k('new', 'a3', 390));
    h.broken.add(table);
    const kept = JSON.stringify(h.t);
    for (const k of ['champions', 'board'] as const) { const r = await read(reads[k]()); expect([r.status, r.json.code], k).toEqual([503, 'unavailable']); }
    expect((await read(reads.records())).json.b2000).toEqual([]);
    const s = await stats(); expect(s.headers.get('Cache-Control')).toBe('no-store'); expect((await s.json()).topResults).toEqual([]);
    expect(JSON.stringify(h.t)).toBe(kept);
  });
  it('the runners\' names are not read: nothing is approved or let go, and the next read is the first day', async () => {
    h.noNames = true; const open = await read(reads.champions()); expect(open.status).toBe(200); // off: as it always was
    turn(true);
    const kept = JSON.stringify(h.t);
    expect((await read(reads.champions())).status).toBe(503); expect(JSON.stringify(h.t)).toBe(kept);
    h.noNames = false; expect(top((await read(reads.champions())).json)).toEqual(['c1', 'c2']);
    h.t.race_results.push(race('late', 'a3', 2300, { created_at: '2026-12-27T09:30:00Z' })); await read(reads.champions()); expect(waiting()).toEqual(['race:late']);
    h.noNames = true; expect((await read(reads.champions())).status).toBe(503); expect(waiting()).toEqual(['race:late']);
  });
  it('the switch is not read and was never on: the lists as they are; the mark not read either: no list', async () => {
    const before = [(await read(reads.champions())).text, (await read(reads.board())).text];
    h.broken.add('feature_enablements');
    expect([(await read(reads.champions())).text, (await read(reads.board())).text]).toEqual(before);
    h.broken.add('app_settings'); expect((await read(reads.champions())).status).toBe(503);
    h.broken.clear(); turn(true); h.broken.add('result_approvals'); expect((await read(reads.champions())).status).toBe(503); // on, before anybody read it
  });
  it('the approvals table is gone after it was used: a fault, not off', async () => {
    turn(true); await read(reads.champions()); h.missing.add('result_approvals');
    expect((await read(reads.champions())).status).toBe(503);
  });
});

describe('somebody who left the club or deleted their account', () => {
  const leave = (id: string) => { h.t.athletes.find((a) => a.id === id)!.status = 'removed'; };
  const late = { created_at: '2026-12-27T09:30:00Z' };
  const all = async () => { for (const get of [reads.champions, reads.board, reads.champions, reads.board]) await read(get()); };
  it('their decisions are gone and their results stay as they were: nothing waits and no admin is asked', async () => {
    turn(true); await all();
    const before = [(await read(reads.champions())).text, (await read(reads.board())).text];
    leave('a1'); h.t.result_approvals = h.t.result_approvals.filter((r) => r.athlete_id !== 'a1');
    await all();
    expect([(await read(reads.champions())).text, (await read(reads.board())).text]).toEqual(before);
    expect(waiting()).toEqual([]); expect(told).toEqual([]);
    expect(h.t.result_approvals.some((r) => r.athlete_id === 'a1')).toBe(false);
  });
  it('turned down, or still waiting, before they left: it does not come out by that', async () => {
    turn(true); await all();
    h.t.race_results.push(race('no', 'a3', 2300, late), race('open', 'a3', 2310, late)); h.t.benchmark_results.push(test2k('slow', 'a3', 390, late));
    await all(); expect(waiting()).toEqual(['race:no', 'test:slow']);
    Object.assign(h.t.result_approvals.find((r) => r.result_key === 'race:no')!, { status: 'rejected', version: 2, decided_at: ON });
    await all(); expect(waiting()).toEqual(['race:open', 'test:slow']); told.length = 0;
    leave('a3'); await all();
    expect(top((await read(reads.champions())).json)).toEqual(['c1', 'c2']); expect((await read(reads.records())).text).not.toContain('390');
    expect(waiting()).toEqual(['race:open', 'test:slow']); expect(told).toEqual([]);
  });
  it('a 2000 m time that its own approval never passed is not let in by it; who left was not read: no list', async () => {
    h.t.benchmark_results.push(test2k('open', 'a3', 390, { status: 'pending' })); leave('a3'); turn(true); await all();
    for (const k of ['board', 'stats'] as const) expect((await read(reads[k]())).text, k).not.toContain('390');
    expect(h.t.benchmark_results.find((r) => r.id === 'open')!.status).toBe('pending'); expect(waiting()).toEqual([]);
    h.noFormer = true; expect((await read(reads.champions())).status).toBe(503);
  });
});

describe('who types a champions result', () => {
  const body = { athleteId: 'a3', distance: '10k', seconds: 2300, raceDate: '2026-12-20' };
  it('an admin for somebody else: approved, logged as theirs, with the card', async () => {
    turn(true); as('boss', 'admin');
    expect((await read(addChampion(req('/x', 'POST', body)))).json).toMatchObject({ place: 1, posted: true });
    expect(h.t.result_approvals.find((r) => r.athlete_id === 'a3')).toMatchObject({ status: 'approved', decided_by: 'boss' });
    expect(h.t.feed_items).toHaveLength(1);
  });
  it('a coach, or an admin for themselves: waits, no place and no card; the card comes once, with the approval', async () => {
    turn(true); as('coach', 'coach');
    const added = (await read(addChampion(req('/x', 'POST', body)))).json;
    expect(added).toMatchObject({ ok: true, place: null, posted: false });
    as('boss', 'admin');
    expect((await read(addChampion(req('/x', 'POST', { ...body, athleteId: 'boss' })))).json).toMatchObject({ place: null, posted: false });
    expect(waiting()).toHaveLength(2); expect(h.t.feed_items).toEqual([]);
    Object.assign(h.t.result_approvals.find((r) => r.result_key === `race:${added.id}`)!, { status: 'approved', version: 2, decided_at: ON });
    for (let i = 0; i < 2; i += 1) await postApprovedChampions(db as never, [`race:${added.id}`]);
    expect(h.t.feed_items.map((f) => f.payload.champions.resultId)).toEqual([added.id]);
  });
  it.each([['approve', 1], ['reject', 0]] as const)('%s on the approvals page: %i card', async (action, cards) => {
    turn(true); as('coach', 'coach');
    const added = (await read(addChampion(req('/x', 'POST', body)))).json;
    const row = h.t.result_approvals.find((r) => r.result_key === `race:${added.id}`)!;
    expect(await decide(db as never, { action, items: [{ id: row.id, version: row.version }], note: null, me: 'boss' })).toMatchObject({ ok: true });
    expect(h.t.feed_items.map((f) => f.payload.champions.resultId)).toEqual(Array(cards).fill(added.id));
  });
  it('the staff list: held rows are for admins, besides the caller\'s own and what they typed', async () => {
    turn(true); await read(reads.champions());
    const late = { created_at: '2026-12-27T09:30:00Z' };
    h.t.race_results.push(race('typed', 'a3', 2301, { ...late, created_by: 'coach' }), race('own', 'coach', 2302, { ...late, created_by: 'boss' }), race('other', 'a1', 2303, { ...late, created_by: 'boss' }), race('nobody', 'a2', 2304, late));
    const ids = async () => (await read(staffList(req('/x')))).json.results.map((r: Row) => r.id).sort();
    as('coach', 'coach'); expect(await ids()).toEqual(['c1', 'c2', 'own', 'typed']);
    h.me.athleteId = null; expect(await ids()).toEqual(['c1', 'c2']);
    as('boss', 'admin'); expect(await ids()).toHaveLength(6);
    h.broken.add('result_approvals'); expect(await ids()).toHaveLength(6);
    as('coach', 'coach'); expect((await read(staffList(req('/x')))).status).toBe(503);
    h.broken.clear(); turn(false); expect(await ids()).toHaveLength(6);
  });
  it('many at once: an admin approves them by that, and their own one waits', async () => {
    turn(true); as('boss', 'admin');
    expect((await read(addChampion(req('/x', 'POST', { bulk: [body, { ...body, athleteId: 'boss', seconds: 2310 }] })))).json).toEqual({ ok: true, added: 2 });
    expect(top((await read(reads.champions())).json)).toHaveLength(3);
    expect(waiting()).toHaveLength(1); expect(h.t.feed_items).toEqual([]);
  });
  it('a faster time typed over an approved one waits when a coach typed it', async () => {
    turn(true); as('coach', 'coach');
    await read(editChampion(req('/x', 'PATCH', { id: 'c2', seconds: 2200 })));
    expect(top((await read(reads.champions())).json)).toEqual(['c1']);
    expect(waiting()).toEqual(['race:c2']);
  });
});

describe('the 2000 m test board', () => {
  const mine = { testName: '2000m', athleteName: 'a3', athleteId: 'a3', submittedBy: 'a3', timeSeconds: 395 };
  it('the runner sees their own as waiting; a teammate and a coach see nothing; a coach cannot approve it', async () => {
    turn(true);
    const added = (await read(addTest(req('/x', 'POST', mine)))).json;
    expect(added).toMatchObject({ pending: true, result: { status: 'pending' } });
    const queue = '/api/academy/benchmarks?status=pending';
    expect((await read(board(req(`${queue}&athleteId=a3`)))).json.results).toHaveLength(1);
    as('a1'); expect((await read(reads.board())).text).not.toContain('395');
    as('coach', 'coach'); expect((await read(board(req(queue)))).json.results).toEqual([]);
    expect((await read(decideTest(req('/x', 'PATCH', { id: added.result.id, action: 'approve' })))).status).toBe(403);
    as('boss', 'admin'); expect((await read(board(req(queue)))).json.results).toHaveLength(1);
    expect((await read(decideTest(req('/x', 'PATCH', { id: added.result.id, action: 'approve' })))).status).toBe(200);
    as('a1'); expect((await read(reads.board())).json.results.map((r: Row) => [r.time_seconds, r.rank])).toEqual([[395, 1], [400, 2], [410.4, 3]]);
  });
  it('turned down: not deleted, and only the runner still sees it, with no place', async () => {
    turn(true);
    const { result } = (await read(addTest(req('/x', 'POST', mine)))).json;
    as('boss', 'admin'); await read(decideTest(req('/x', 'PATCH', { id: result.id, action: 'reject' })));
    const again = await read(decideTest(req('/x', 'PATCH', { id: result.id, action: 'approve' })));
    expect([again.status, again.json.code]).toEqual([400, 'changed']); expect(again.json.error).toMatch(/^[א-ת .]+$/);
    as('a1'); expect((await read(board(req('/api/academy/benchmarks?athleteId=a3')))).json.results).toEqual([]);
    as('a3'); expect((await read(board(req('/api/academy/benchmarks?athleteId=a3')))).json.results.map((r: Row) => [r.status, r.rank])).toEqual([['rejected', null]]);
    expect((await read(reads.board())).text).not.toContain('395');
  });
  it('the progress screen: the runner still gets their own time, with what it waits for; nobody else gets the field', async () => {
    const { GET } = await import('@/app/api/records/progress/route');
    const own = async () => (await read(GET(req('/api/records/progress')))).json.mine?.find((m: Row) => m.key === 'b2000');
    h.t.benchmark_results.push(test2k('fast', 'a1', 380, { status: 'pending' }));
    as('a1'); expect(await own()).toMatchObject({ seconds: 380 }); expect(await own()).not.toHaveProperty('approval');
    turn(true);
    expect(await own()).toMatchObject({ seconds: 380, approval: { state: 'waiting', publicSeconds: 400 } });
    as('a2'); expect(await own()).toMatchObject({ seconds: 410, approval: null });
    for (const get of Object.values(reads)) expect((await read(get())).text).not.toContain('"approval"');
  });
  it('an approved time that is moved to somebody else waits again; linked to the same runner it does not', async () => {
    h.t.benchmark_results.push(test2k('free', 'a3', 380, { athlete_id: null }));
    turn(true); await read(reads.board());
    const free = h.t.benchmark_results.find((r) => r.id === 'free')!; const t1 = h.t.benchmark_results.find((r) => r.id === 't1')!;
    const seen = async () => { const r = (await read(reads.board())).json.results.map((x: Row) => x.id); return [r, waiting()]; };
    free.athlete_id = 'a3'; expect(await seen()).toEqual([['free', 't1', 't2'], []]);
    free.athlete_id = 'a2'; expect(await seen()).toEqual([['t1', 't2'], ['test:free']]);
    free.athlete_id = null; free.athlete_name = 'somebody'; expect(await seen()).toEqual([['t1', 't2'], ['test:free']]);
    Object.assign(h.t.result_approvals.find((r) => r.result_key === 'test:free')!, { status: 'approved', decided_at: ON });
    expect(await seen()).toEqual([['free', 't1', 't2'], []]);
    free.athlete_name = 'another'; t1.athlete_id = null;
    expect(await seen()).toEqual([['t2'], ['test:free', 'test:t1']]);
  });
  it('another test keeps the rule it has', async () => {
    turn(true); as('coach', 'coach');
    expect((await read(addTest(req('/x', 'POST', { testName: '5k', athleteName: 'a3', timeSeconds: 1200 })))).json).toMatchObject({ pending: false });
    as('a1'); expect((await read(reads.board())).text).toContain('1200');
  });
});

describe('a result staff reject outside the rule is kept as rejected (#1416), with the switch off and on', () => {
  const statusOf = (id: string) => h.t.benchmark_results.find((r) => r.id === id)?.status;
  const onBoard = async () => { as('a1'); return (await read(reads.board())).json.results.map((r: Row) => r.id); };
  const onBoardAs = async () => (await read(reads.board())).json.results.map((r: Row) => r.id);
  it('off (or 468 not run): reject keeps the row as rejected, off the board; restore sends it back to the queue', async () => {
    h.t.benchmark_results.push(test2k('open', 'a3', 390, { status: 'pending' }));
    for (const missing of [false, true]) {
      if (missing) { h.missing.add('result_approvals'); h.t.benchmark_results.find((r) => r.id === 'open')!.status = 'pending'; }
      as('coach', 'coach');
      expect((await read(decideTest(req('/x', 'PATCH', { id: 'open', action: 'reject', seenSeconds: 390 })))).status).toBe(200);
      expect(statusOf('open')).toBe('rejected');
      expect(await onBoard()).not.toContain('open');
      as('coach', 'coach');
      expect((await read(decideTest(req('/x', 'PATCH', { id: 'open', action: 'restore' })))).status).toBe(200);
      expect(statusOf('open')).toBe('recheck');
    }
  });
  it('rejected while off, then the switch goes on: it stays rejected, is on no list, and nobody is asked about it', async () => {
    h.t.benchmark_results.push(test2k('no', 'a3', 380, { status: 'rejected' }));
    turn(true);
    for (const r of Object.values(reads)) await read(r());
    expect(statusOf('no')).toBe('rejected');
    expect(waiting()).not.toContain('test:no');
    expect(await onBoard()).not.toContain('no');
    as('boss', 'admin');
    expect((await read(board(req('/api/academy/benchmarks?status=pending')))).json.results.map((r: Row) => r.id)).not.toContain('no');
  });
  it('restored while on: it waits for an admin like any new fast time, and a coach still cannot approve it', async () => {
    h.t.benchmark_results.push(test2k('no', 'a3', 380, { status: 'rejected', created_at: '2026-12-27T09:30:00Z' }));
    turn(true); await read(reads.board());
    as('coach', 'coach');
    expect((await read(decideTest(req('/x', 'PATCH', { id: 'no', action: 'restore' })))).status).toBe(200);
    expect(statusOf('no')).toBe('recheck');
    await read(reads.board());
    expect(waiting()).toContain('test:no');
    expect((await read(decideTest(req('/x', 'PATCH', { id: 'no', action: 'approve' })))).status).toBe(403);
  });
  it('on, a result the rule holds: an admin\'s reject is the rule\'s decision (the row is not marked), and restore is not for it', async () => {
    turn(true);
    as('a3');
    const { result } = (await read(addTest(req('/x', 'POST', { testName: '2000m', athleteName: 'a3', athleteId: 'a3', submittedBy: 'a3', timeSeconds: 395 })))).json;
    as('boss', 'admin');
    expect((await read(decideTest(req('/x', 'PATCH', { id: result.id, action: 'reject' })))).status).toBe(200);
    expect(statusOf(result.id)).not.toBe('rejected');
    const r = await read(decideTest(req('/x', 'PATCH', { id: result.id, action: 'restore' })));
    expect([r.status, r.json.code]).toEqual([400, 'not_rejected']);
  });
  it('on, a held result: a time that changed since the admin looked is 400 changed (as the apps read it) and nothing is decided', async () => {
    turn(true);
    as('a3');
    const { result } = (await read(addTest(req('/x', 'POST', { testName: '2000m', athleteName: 'a3', athleteId: 'a3', submittedBy: 'a3', timeSeconds: 395 })))).json;
    as('boss', 'admin');
    const r = await read(decideTest(req('/x', 'PATCH', { id: result.id, action: 'approve', seenSeconds: 399 })));
    expect([r.status, r.json.code]).toEqual([400, 'changed']);
    expect(waiting()).toContain(`test:${result.id}`);
  });
  it('a result the first day approved, rejected by staff: a corrected note or a restore waits for an admin, it does not come back on its own', async () => {
    turn(true); await read(reads.board());   // the first day: t1 and t2 approved as they stand
    expect(h.t.result_approvals.find((r) => r.result_key === 'test:t1')?.status).toBe('approved');
    as('coach', 'coach');
    expect((await read(decideTest(req('/x', 'PATCH', { id: 't1', action: 'reject' })))).status).toBe(200);
    expect(statusOf('t1')).toBe('rejected');
    expect(h.t.result_approvals.find((r) => r.result_key === 'test:t1')?.status).toBe('withdrawn');
    for (const undo of ['note', 'restore'] as const) {
      if (undo === 'note') { as('a1'); await read(addTest(req('/x', 'POST', { id: 't1', testName: '2000m', athleteName: 'a1', timeSeconds: 400, notes: 'windy' }))); }
      else {
        h.t.benchmark_results.find((r) => r.id === 't1')!.status = 'rejected';
        const d = h.t.result_approvals.find((r) => r.result_key === 'test:t1')!; d.status = 'withdrawn';
        as('coach', 'coach'); await read(decideTest(req('/x', 'PATCH', { id: 't1', action: 'restore' })));
      }
      expect(statusOf('t1'), undo).toBe('recheck');
      as('a2'); expect(await onBoardAs(), undo).not.toContain('t1');
      expect(waiting(), undo).toContain('test:t1');
    }
  });
  it('the staff list of rejected results leaves out what the rule turned down (that is reopened on the approvals screen)', async () => {
    turn(true);
    as('a3');
    const { result } = (await read(addTest(req('/x', 'POST', { testName: '2000m', athleteName: 'a3', athleteId: 'a3', submittedBy: 'a3', timeSeconds: 395 })))).json;
    as('boss', 'admin'); await read(decideTest(req('/x', 'PATCH', { id: result.id, action: 'reject' })));
    h.t.benchmark_results.push(test2k('ours', 'a2', 500, { status: 'rejected' }));
    expect((await read(board(req('/api/academy/benchmarks?status=rejected')))).json.results.map((r: Row) => r.id)).toEqual(['ours']);
  });
  it('on: a runner\'s changed note on a top-3 result the rule approved goes back to an admin, and settle does not approve it again', async () => {
    turn(true); await read(reads.board());
    as('a1');
    await read(addTest(req('/x', 'POST', { id: 't1', testName: '2000m', athleteName: 'a1', timeSeconds: 400, notes: 'windy' })));
    expect(h.t.result_approvals.filter((r) => r.result_key === 'test:t1').map((r) => r.status)).not.toContain('approved');
    await read(reads.board());
    expect(statusOf('t1')).toBe('pending');
    as('a2'); expect(await onBoardAs()).not.toContain('t1');
    expect(waiting()).toContain('test:t1');
  });
  it('an admin\'s no stands: a coach\'s reject and restore with the switch off do not turn it into a new question', async () => {
    turn(true);
    as('a3');
    const { result } = (await read(addTest(req('/x', 'POST', { testName: '2000m', athleteName: 'a3', athleteId: 'a3', submittedBy: 'a3', timeSeconds: 395 })))).json;
    as('boss', 'admin'); await read(decideTest(req('/x', 'PATCH', { id: result.id, action: 'reject' })));
    const decision = () => h.t.result_approvals.find((r) => r.result_key === `test:${result.id}`)?.status;
    expect(decision()).toBe('rejected');
    turn(false);
    as('coach', 'coach');
    await read(decideTest(req('/x', 'PATCH', { id: result.id, action: 'reject' })));
    await read(decideTest(req('/x', 'PATCH', { id: result.id, action: 'restore' })));
    expect(decision()).toBe('rejected');
    turn(true);
    as('a1'); expect(await onBoardAs()).not.toContain(result.id);
    expect(waiting()).not.toContain(`test:${result.id}`);
  });
  it('a restore withdraws an approval the reject left behind, so the result still waits for an admin', async () => {
    turn(true); await read(reads.board());
    as('coach', 'coach');
    await read(decideTest(req('/x', 'PATCH', { id: 't1', action: 'reject' })));
    const d = h.t.result_approvals.find((r) => r.result_key === 'test:t1')!;
    d.status = 'approved';   // as if the withdrawal had missed
    await read(decideTest(req('/x', 'PATCH', { id: 't1', action: 'restore' })));
    expect(d.status).toBe('withdrawn');
    as('a2'); expect(await onBoardAs()).not.toContain('t1');
    expect(waiting()).toContain('test:t1');
  });
  it('a rejected result is not approved straight away: it goes back to the queue first', async () => {
    h.t.benchmark_results.push(test2k('no', 'a3', 380, { status: 'rejected' }));
    as('coach', 'coach');
    const r = await read(decideTest(req('/x', 'PATCH', { id: 'no', action: 'approve', seenSeconds: 380 })));
    expect([r.status, r.json.code]).toEqual([400, 'changed']);
    expect(statusOf('no')).toBe('rejected');
  });
  it('restore sent for an approved result changes nothing: the rule\'s approval stays and the result stays on the board', async () => {
    for (const on of [true, false]) {
      turn(true); await read(reads.board());
      const d = () => h.t.result_approvals.find((r) => r.result_key === 'test:t1')?.status;
      expect(d()).toBe('approved');
      turn(on);
      as('coach', 'coach');
      const r = await read(decideTest(req('/x', 'PATCH', { id: 't1', action: 'restore' })));
      expect([r.status, r.json.code], String(on)).toEqual([400, 'not_rejected']);
      expect(d(), String(on)).toBe('approved');
      turn(true);
      as('a2'); expect(await onBoardAs(), String(on)).toContain('t1');
    }
  });
  it('a staff reject that lands while an earlier read is still settling stays rejected', async () => {
    turn(true); await read(reads.board());
    h.t.benchmark_results.find((r) => r.id === 't1')!.status = 'pending';   // approved by the rule, its own status not written yet
    const earlier = await gateTest2000(db as never);
    as('coach', 'coach');
    expect((await read(decideTest(req('/x', 'PATCH', { id: 't1', action: 'reject' })))).status).toBe(200);
    await earlier.settle();
    expect(statusOf('t1')).toBe('rejected');
  });
  it('the Mac thread\'s check: a result stored as rejected counts as refused when the switch goes on, it is not asked about again', async () => {
    h.t.benchmark_results.push(test2k('no', 'a3', 330, { status: 'rejected' }));   // the fastest time there
    turn(true);
    const gate = await gateTest2000(db as never);
    expect(gate.statusOf('no')).toBeNull();
    for (const r of Object.values(reads)) await read(r());
    expect(waiting()).not.toContain('test:no');
    expect(statusOf('no')).toBe('rejected');
  });
  it('a changed note as the very first request after the switch goes on still waits for an admin', async () => {
    turn(true);   // no read yet: this edit is the first day
    as('a1');
    await read(addTest(req('/x', 'POST', { id: 't1', testName: '2000m', athleteName: 'a1', timeSeconds: 400, notes: 'windy' })));
    expect(h.t.result_approvals.filter((r) => r.result_key === 'test:t1').map((r) => r.status)).not.toContain('approved');
    await read(reads.board());
    expect(statusOf('t1')).toBe('pending');
    as('a2'); expect(await onBoardAs()).not.toContain('t1');
  });
  describe('with the switch on, a slow 2000 m result staff rejected waits for a coach when it comes back (Ofer, 27.12)', () => {
    // Eleven faster men and the slow runner (a man too), so the slow time is outside every top 10 of the rule.
    const fast = () => {
      for (const id of [...Array.from({ length: 11 }, (_, i) => `f${i}`), 's1']) h.t.athletes.push({ ...h.t.athletes[0], id, name: id });
      for (let i = 0; i < 11; i++) h.t.benchmark_results.push(test2k(`f${i}`, `f${i}`, 300 + i));
    };
    const queue = async () => { as('coach', 'coach'); return (await read(board(req('/api/academy/benchmarks?status=pending')))).json.results; };
    for (const back of ['corrected', 'restored'] as const) {
      it(`${back}: off the board, in the coach's queue as pending, nobody else asked; a coach's approval puts it back`, async () => {
        fast(); h.t.benchmark_results.push(test2k('slow', 's1', 600));
        turn(true); await read(reads.board());
        as('coach', 'coach');
        expect((await read(decideTest(req('/x', 'PATCH', { id: 'slow', action: 'reject', seenSeconds: 600 })))).status).toBe(200);
        if (back === 'corrected') { as('s1'); await read(addTest(req('/x', 'POST', { id: 'slow', testName: '2000m', athleteName: 's1', timeSeconds: 600, notes: 'fixed' }))); }
        else { as('coach', 'coach'); await read(decideTest(req('/x', 'PATCH', { id: 'slow', action: 'restore' }))); }
        expect(statusOf('slow')).toBe('recheck');
        as('a1'); expect(await onBoardAs()).not.toContain('slow');
        const q = await queue();
        expect(q.find((r: Row) => r.id === 'slow')?.status).toBe('pending');
        expect(waiting()).not.toContain('test:slow');
        as('coach', 'coach');
        expect((await read(decideTest(req('/x', 'PATCH', { id: 'slow', action: 'approve', seenSeconds: 600 })))).status).toBe(200);
        expect(statusOf('slow')).toBe('approved');
        as('a1'); expect(await onBoardAs()).toContain('slow');
      });
    }
    it('a slow result nobody rejected behaves as before: the rule shows it', async () => {
      fast(); h.t.benchmark_results.push(test2k('p', 's1', 650, { status: 'pending' }));
      turn(true);
      as('a1'); expect(await onBoardAs()).toContain('p');
    });
    it('the switch off: a result that came back is an ordinary pending result for a coach', async () => {
      h.t.benchmark_results.push(test2k('slow', 'a3', 600, { status: 'recheck' }));
      expect((await queue()).find((r: Row) => r.id === 'slow')?.status).toBe('pending');
      as('a1'); expect(await onBoardAs()).not.toContain('slow');
    });
    it('a top-10 result that came back stays Ofer\'s: once an admin approves it, it shows on the next read', async () => {
      h.t.benchmark_results.push(test2k('no', 'a2', 380, { status: 'rejected', created_at: '2026-12-27T09:30:00Z' }));
      turn(true); await read(reads.board());
      as('coach', 'coach'); await read(decideTest(req('/x', 'PATCH', { id: 'no', action: 'restore' })));
      await read(reads.board());
      const ask = h.t.result_approvals.find((r) => r.result_key === 'test:no' && r.status === 'waiting')!;
      expect(await decide(db as never, { action: 'approve', items: [{ id: ask.id, version: ask.version }], note: null, me: 'boss' })).toMatchObject({ ok: true });
      as('a1'); expect(await onBoardAs()).toContain('no');
    });
    it('an admin typing a new time for a held result that came back: the answer says approved', async () => {
      h.t.benchmark_results.push(test2k('no', 'a2', 380, { status: 'rejected', created_at: '2026-12-27T09:30:00Z' }));
      turn(true); await read(reads.board());
      as('coach', 'coach'); await read(decideTest(req('/x', 'PATCH', { id: 'no', action: 'restore' })));
      await read(reads.board());
      as('boss', 'admin');
      const r = await read(addTest(req('/x', 'POST', { id: 'no', testName: '2000m', athleteName: 'a2', athleteId: 'a2', timeSeconds: 379 })));
      expect(r.json).toMatchObject({ pending: false, result: { status: 'approved' } });
    });
    it('an admin approved a held result that came back, then its runner changes the time: the new time waits again', async () => {
      fast(); h.t.benchmark_results.push(test2k('back', 's1', 290, { status: 'rejected', created_at: '2026-12-27T09:30:00Z' }));
      turn(true); await read(reads.board());
      as('coach', 'coach'); await read(decideTest(req('/x', 'PATCH', { id: 'back', action: 'restore' })));
      await read(reads.board());
      const ask = h.t.result_approvals.find((r) => r.result_key === 'test:back' && r.status === 'waiting')!;
      await decide(db as never, { action: 'approve', items: [{ id: ask.id, version: ask.version }], note: null, me: 'boss' });
      h.t.benchmark_results.find((r) => r.id === 'back')!.status = 'recheck';   // before any read settles it
      as('s1');
      const r = await read(addTest(req('/x', 'POST', { id: 'back', testName: '2000m', athleteName: 's1', timeSeconds: 650 })));
      expect(r.json).toMatchObject({ pending: true, result: { status: 'pending' } });
      as('a1'); expect(await onBoardAs()).not.toContain('back');
      expect(statusOf('back')).toBe('recheck');
    });
    it('a decision that lands while a runner is editing stands: the edit is refused, the result stays rejected', async () => {
      h.t.benchmark_results.push(test2k('mine', 's1', 600, { status: 'pending', submitted_by: 's1' }));
      fast();
      const from = db.from; let flipped = false;
      (db as Row).from = (t: string) => {
        const q = from(t);
        if (t === 'benchmark_results' && !flipped) {
          const one = q.maybeSingle;
          q.maybeSingle = async () => { const r = await one(); flipped = true; h.t.benchmark_results.find((x) => x.id === 'mine')!.status = 'rejected'; return r; };
        }
        return q;
      };
      as('s1');
      const r = await read(addTest(req('/x', 'POST', { id: 'mine', testName: '2000m', athleteName: 's1', timeSeconds: 590 })));
      (db as Row).from = from;
      expect([r.status, r.json.code]).toEqual([400, 'changed']);
      expect(statusOf('mine')).toBe('rejected');
    });
    it('a settle from an earlier read does not approve a result corrected since', async () => {
      fast(); h.t.benchmark_results.push(test2k('back', 's1', 290, { status: 'rejected', created_at: '2026-12-27T09:30:00Z' }));
      turn(true); await read(reads.board());
      as('coach', 'coach'); await read(decideTest(req('/x', 'PATCH', { id: 'back', action: 'restore' })));
      await read(reads.board());
      const ask = h.t.result_approvals.find((r) => r.result_key === 'test:back' && r.status === 'waiting')!;
      await decide(db as never, { action: 'approve', items: [{ id: ask.id, version: ask.version }], note: null, me: 'boss' });
      h.t.benchmark_results.find((r) => r.id === 'back')!.status = 'recheck';
      const earlier = await gateTest2000(db as never);
      Object.assign(h.t.benchmark_results.find((r) => r.id === 'back')!, { time_seconds: 650 });   // corrected meanwhile
      await earlier.settle();
      expect(statusOf('back')).toBe('recheck');
    });
  });
});

