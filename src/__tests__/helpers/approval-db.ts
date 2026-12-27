import { COACH_ID } from '@/lib/constants';

/** A small club in memory for the readers under `club_result_approval`: a runner, a teammate and eleven slower runners. */
export type Row = Record<string, any>;
export const state = { t: {} as Record<string, Row[]>, broken: new Set<string>(), missing: new Set<string>(), read: [] as string[], n: 0 };

const at = (r: Row, c: string) => { const [a, b] = c.split('->>'); return b ? r[a]?.[b] : r[c]; };
const KEY: Record<string, string[]> = { app_settings: ['key'], result_approvals: ['table_key', 'bucket_key', 'result_key'] };
export const db = {
  rpc: async () => ({ data: true, error: null }),
  from: (table: string) => {
    const tests: Array<(r: Row) => boolean> = [];
    const sorts: Array<[string, boolean]> = [];
    let range: [number, number] | null = null;
    let act = (): Row[] => (state.t[table] ?? []).filter((r) => tests.every((f) => f(r)));
    const run = () => {
      state.read.push(table);
      if (state.missing.has(table)) return { data: null, error: { code: '42P01', message: 'missing' } };
      if (state.broken.has(table)) return { data: null, error: { code: '57014', message: 'timeout' } };
      const got = [...act()];
      if (sorts.length) got.sort((a, b) => { for (const [c, up] of sorts) { const x = String(a[c]).localeCompare(String(b[c])); if (x) return up ? x : -x; } return 0; });
      const page = range ? got.slice(range[0], range[1] + 1) : got;
      return { data: page.map((r) => ({ ...r })), error: null, count: got.length };
    };
    const q: Row = {};
    const add = (f: (r: Row) => boolean) => { tests.push(f); return q; };
    for (const m of ['select', 'or']) q[m] = () => q;
    q.order = (c: string, o?: { ascending?: boolean }) => { sorts.push([c, o?.ascending !== false]); return q; };
    q.not = (c: string) => add((r) => at(r, c) != null);
    q.is = (c: string, v: unknown) => add((r) => (at(r, c) ?? null) === v);
    q.eq = (c: string, v: unknown) => (c.includes('.') ? q : add((r) => at(r, c) === v));
    q.neq = (c: string, v: unknown) => add((r) => at(r, c) !== v);
    q.in = (c: string, v: unknown[]) => add((r) => v.includes(at(r, c)));
    q.gte = (c: string, v: any) => (c.includes('.') ? q : add((r) => at(r, c) >= v));
    q.lte = (c: string, v: any) => add((r) => at(r, c) <= v);
    q.lt = (c: string, v: any) => add((r) => at(r, c) < v);
    q.limit = (n: number) => { range = [0, n - 1]; return q; };
    q.range = (a: number, b: number) => { range = [a, b]; return q; };
    q.maybeSingle = q.single = async () => { const r = run(); return { ...r, data: r.data?.[0] ?? null }; };
    const put = (rows: Row[], o?: { ignoreDuplicates?: boolean }) => { act = () => rows.flatMap((r) => {
      const list = (state.t[table] ??= []); const had = KEY[table] && list.find((x) => KEY[table].every((k) => x[k] === r[k]));
      if (had) { if (o?.ignoreDuplicates) return []; Object.assign(had, r); return [had]; }
      const row = { id: `id${++state.n}`, version: 1, origin: 'new', decided_at: null, decided_by: null, ...r }; list.push(row); return [row];
    }); return q; };
    q.insert = (r: Row | Row[]) => put([r].flat()); q.upsert = (r: Row | Row[], o: object) => put([r].flat(), o);
    q.update = (p: Row) => { const find = act; act = () => find().map((r) => Object.assign((state.t[table] ?? []).find((x) => x === r) ?? r, p)); return q; };
    q.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, no);
    return q;
  },
} as never;

export const NOW = new Date('2026-12-27T10:00:00Z');
export const ME = '11111111-1111-4111-8111-111111111111';
export const MATE = '22222222-2222-4222-8222-222222222222';
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const OLD = id(1); export const FAST = id(2); export const FIRST = id(3);
/** `seconds` for 10 km in a run a little longer, as the run page asks for before it looks for a stretch. */
export const tenK = (seconds: number) => ({ distance: 10250, duration: Math.round(seconds * 1.025) });
export const run = (athlete: string, rid: string, seconds: number, day: string): Row => ({
  id: rid, athlete_id: athlete, activity_name: `run ${rid.slice(-3)}`, activity_type: 'running', start_time: `${day}T06:00:00`, ...tenK(seconds), laps: null, source: 'garmin',
});

/** ME: 41:40 in March; FAST: 38:20 on 26.12, the club's best. The others: 40:00 and slower. */
export function club(): void {
  Object.assign(state, { read: [], n: 0 }); state.broken.clear(); state.missing.clear();
  const others = Array.from({ length: 12 }, (_, i) => (i === 0 ? MATE : id(900 + i)));
  state.t = {
    athletes: [ME, ...others].map((x, i) => ({
      id: x, name: `runner ${i}`, group_id: 'g1', gender: 'male', birth_date: null, coach_id: COACH_ID, status: 'active', approved: true, is_test_account: false, is_youth: false,
      default_hidden_fields: null, leaderboard_opt_out: false, squad_compare: true, created_at: '2025-01-01T00:00:00Z', groups: { name: 'קבוצה 1' }, role: 'runner', extra_roles: [], is_academy: false,
    })),
    athlete_activities: [run(ME, FIRST, 2600, '2026-02-01'), run(ME, OLD, 2500, '2026-03-01'), ...others.map((x, i) => run(x, id(100 + i), 2400 + i * 5, '2026-05-01'))],
    app_settings: [], result_approvals: [], result_approval_events: [], feed_items: [], athlete_pr_overrides: [], athlete_pr_exclusions: [], scheduled_notifications: [], race_matches: [],
    seasons: [{ id: 's1', name: 'season', starts_on: '2027-01-04', ends_on: null, status: 'draft', opened_at: null }],
    feature_enablements: ['records_tab', 'native_season_change', 'personal_record_feed'].map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true })),
    activity_streams: [OLD, FAST].map((a) => ({ activity_id: a, series: trace(tenK(a === FAST ? 2300 : 2500).duration), sample_count: 200, interval_sec: 10, metrics: [], laps: null })),
  };
}
const trace = (sec: number) => { const t = Array.from({ length: Math.floor(sec / 5) + 1 }, (_, i) => i * 5); return { t, d: t.map((x) => (x * 10250) / sec) }; };
export const turn = (enabled: boolean) => { state.t.feature_enablements.push({ feature: 'club_result_approval', scope_type: 'club', scope_id: '*', enabled }); };
export const fastRun = () => { state.t.athlete_activities.push(run(ME, FAST, 2300, '2026-12-26')); };
export const decide = (rid: string, status: string) => { for (const r of state.t.result_approvals.filter((x) => x.activity_id === rid)) Object.assign(r, { status, version: r.version + 1, decided_at: NOW.toISOString() }); };
