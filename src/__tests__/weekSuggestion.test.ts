import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { workoutPlanForGroup } from '@/lib/plans/match-athlete-activities';
import {
  buildSuggestion, completionPct, mergeIntoWeek, parseWorkoutsBody, pickTemplate, type BasisWeek,
} from '@/lib/coach/week-suggestion';
import type { ParsedWorkout } from '@/lib/ai/types';

/**
 * Week suggestions (Roi 12.12 item 12, option a; native r-ai-suggest; flag ai_week_suggest): the
 * deterministic rule, then the three routes against an in-memory DB — staff only, the draft built from
 * the pack's last 4 sent weeks + completion, edits stay a draft, and the approve writes weekly_plans
 * through the coach save (workout library included) as a draft week. Isolation from runners:
 * weekSuggestionIsolation.test.ts.
 */

const run = (km: number) => [{ type: 'run', durationType: 'distance', durationValue: km * 1000 }];
const W = (day: number, name: string, km = 8, extra: Partial<ParsedWorkout> = {}): ParsedWorkout =>
  ({ dayOfWeek: day, name, workoutName: name, steps: run(km), distanceMinKm: km, distanceMaxKm: km, ...extra }) as unknown as ParsedWorkout;

// ── pure ─────────────────────────────────────────────────────────────────────────────────────────────────

describe('the rule', () => {
  const wk = (weekStart: string, pct: number | null, names: string[]): BasisWeek =>
    ({ weekStart, completionPct: pct, workouts: names.map((n, i) => W(i, n)) });

  it('completion: matched ÷ (sessions × members), capped, null with nobody to measure', () => {
    expect(completionPct(6, 3, 4)).toBe(50);
    expect(completionPct(20, 3, 4)).toBe(100);
    expect(completionPct(1, 0, 4)).toBeNull();
    expect(completionPct(1, 3, 0)).toBeNull();
  });

  it('template: the most recent week at ≥70%, else the best-completed one', () => {
    expect(pickTemplate([wk('12-13', 50, ['a']), wk('12-06', 80, ['b']), wk('11-29', 90, ['c'])])?.weekStart).toBe('12-06');
    expect(pickTemplate([wk('12-13', 40, ['a']), wk('12-06', 65, ['b']), wk('11-29', 30, ['c'])])?.weekStart).toBe('12-06');
    expect(pickTemplate([wk('12-13', null, ['a'])])?.weekStart).toBe('12-13');
    expect(pickTemplate([wk('12-13', 90, [])])).toBeNull();
  });

  it('the draft: the template workouts, copy fields stripped, sorted by day; basis averages completion', () => {
    const weeks: BasisWeek[] = [
      { weekStart: '2026-12-13', completionPct: 50, workouts: [W(4, 'טמפו')] },
      { weekStart: '2026-12-06', completionPct: 90, workouts: [
        W(5, 'ארוכה', 24, { workoutKey: 'k5', clipboardText: 'x', clipboardImageUrl: 'y' } as Partial<ParsedWorkout>),
        W(2, '8 × 400', 9.5, { workoutKey: 'k2' } as Partial<ParsedWorkout>),
      ] },
    ];
    const s = buildSuggestion(weeks, 'club')!;
    expect(s.workouts.map((w) => w.name)).toEqual(['8 × 400', 'ארוכה']);
    expect(s.workouts.every((w) => !('workoutKey' in w) && !('clipboardText' in w) && !('clipboardImageUrl' in w))).toBe(true);
    expect(s.workouts[1]).toMatchObject({ dayOfWeek: 5, distanceMaxKm: 24 });
    expect(s.basis).toEqual({ weeks: 2, completionPct: 70, sourceWeek: '2026-12-06', shape: 'club' });
    // Same input, same draft.
    expect(buildSuggestion(weeks, 'club')).toEqual(s);
    expect(buildSuggestion([], 'club')).toBeNull();
  });

  it('merge: grouped weeks change only this pack; a flat week is split for a pack draft', () => {
    const d = [{ dayOfWeek: 1, name: 'new' }];
    const grouped = { group1: { workouts: [{ name: 'g1' }] }, group2: { workouts: [{ name: 'g2' }] }, group3: { workouts: [{ name: 'g3' }] } };
    expect(mergeIntoWeek(grouped, 2, d, 'pack')).toEqual({ group1: { workouts: [{ name: 'g1' }] }, group2: { workouts: d }, group3: { workouts: [{ name: 'g3' }] } });
    expect(mergeIntoWeek({ workouts: [{ name: 'all' }] }, 2, d, 'club')).toEqual({ workouts: d });
    expect(mergeIntoWeek({ workouts: [{ name: 'all' }] }, 3, d, 'pack'))
      .toEqual({ group1: { workouts: [{ name: 'all' }] }, group2: { workouts: [{ name: 'all' }] }, group3: { workouts: d } });
    expect(mergeIntoWeek(null, 1, d, 'club')).toEqual({ workouts: d });
    expect(mergeIntoWeek(null, 1, d, 'pack')).toEqual({ group1: { workouts: d }, group2: { workouts: [] }, group3: { workouts: [] } });
  });

  it('PUT body: an array of named workouts with a day', () => {
    expect(parseWorkoutsBody({ workouts: [{ dayOfWeek: 2, name: 'x', steps: [] }] }).ok).toBe(true);
    expect(parseWorkoutsBody({ workouts: [{ dayOfWeek: 7, name: 'x' }] }).ok).toBe(false);
    expect(parseWorkoutsBody({ workouts: [{ dayOfWeek: 1, name: ' ' }] }).ok).toBe(false);
    expect(parseWorkoutsBody({ workouts: Array.from({ length: 22 }, () => ({ dayOfWeek: 1, name: 'x' })) }).ok).toBe(false);
    expect(parseWorkoutsBody({}).ok).toBe(false);
  });
});

// ── routes ───────────────────────────────────────────────────────────────────────────────────────────────

type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; viewingAsBy?: string };
const caller: { current: Caller } = { current: { athleteId: uid(), isStaff: true, isSuperUser: false } };
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: async (r: Request) => {
    if (!r.headers.get('authorization')) return { denied: new Response('{}', { status: 401 }), caller: {} };
    const c = { email: 'x', canApprove: false, role: caller.current.isStaff ? 'coach' : 'runner', isCoreRunner: false, ...caller.current };
    return c.isStaff || c.isSuperUser ? { denied: null, caller: c } : { denied: new Response(JSON.stringify({ code: 'staff_required' }), { status: 403 }), caller: c };
  },
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const flagOn = { current: true };
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flagOn.current, enablementRows: async () => [] }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), planWeekStartOf: () => '2026-12-13' }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
const libraryWrites: unknown[] = [];
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async (_db: unknown, p: unknown) => { libraryWrites.push(p); } }));

const { GET } = await import('@/app/api/coach/week-suggestion/route');
const { PUT } = await import('@/app/api/coach/week-suggestion/[id]/route');
const { POST: APPROVE } = await import('@/app/api/coach/week-suggestion/[id]/approve/route');

const H = { authorization: 'Bearer t', 'content-type': 'application/json' };
const json = async (r: Response) => ({ status: r.status, body: await r.json() });
const get = (q: string, headers: Record<string, string> = H) => GET(new Request(`http://x/api/coach/week-suggestion?${q}`, { headers }));
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const put = (id: string, body: unknown) => PUT(new Request(`http://x/api/coach/week-suggestion/${id}`, { method: 'PUT', headers: H, body: JSON.stringify(body) }), ctx(id));
const approve = (id: string) => APPROVE(new Request(`http://x/api/coach/week-suggestion/${id}/approve`, { method: 'POST', headers: H }), ctx(id));

const G2 = uid(), G3 = uid();
const PLAN_A = uid(), PLAN_B = uid();
function makeDb(opts: { migrated?: boolean } = {}) {
  db = createMemoryDb({
    schema: {
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'original_input', 'created_at'],
      weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source'],
      workout_deliveries: ['id', 'plan_id'],
      app_settings: ['key', 'value'],
      groups: ['id', 'name'],
      athletes: ['id', 'coach_id', 'group_id', 'status', 'is_youth'],
      activity_plan_matches: ['weekly_plan_id', 'workout_key', 'group_number', 'athlete_id'],
      ...(opts.migrated === false ? {} : {
        week_suggestions: ['id', 'group_number', 'week_start', 'workouts', 'basis', 'status', 'plan_id', 'created_by', 'updated_by', 'approved_by', 'approved_at', 'created_at', 'updated_at'],
      }),
    },
    unique: { week_suggestions: [['group_number', 'week_start']] },
    defaults: {
      week_suggestions: () => ({ id: uid(), created_at: new Date().toISOString() }),
      weekly_plans: () => ({ id: uid(), created_at: new Date().toISOString() }),
    },
  });
  Object.assign(db.client, { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } });
  db.tables.groups.push({ id: G2, name: 'Group 2' }, { id: G3, name: 'Group 3' });
  for (let i = 0; i < 4; i++) db.tables.athletes.push({ id: uid(), coach_id: COACH_ID, group_id: G2, status: 'active' });
  db.tables.athletes.push({ id: uid(), coach_id: COACH_ID, group_id: G2, status: 'invited' });
  // Two sent club-wide weeks: 12-13 barely run, 12-06 well run → 12-06 is the template.
  db.tables.weekly_plans.push(
    { id: PLAN_A, coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-13', status: 'pushed', created_at: '2026-12-12T10:00:00Z',
      parsed_workouts: { workouts: [W(1, 'קל 8'), W(3, 'טמפו 25')] } },
    { id: PLAN_B, coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-06', status: 'pushed', created_at: '2026-12-05T10:00:00Z',
      parsed_workouts: { workouts: [W(2, '8 × 400', 9.5), W(5, 'ארוכה 24', 24)] } },
    // A coach's unsent draft and a trainee's personal week are never a basis.
    { id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-11-29', status: 'draft', created_at: '2026-11-28T10:00:00Z',
      parsed_workouts: { workouts: [W(0, 'טיוטה')] } },
    { id: uid(), coach_id: COACH_ID, athlete_id: uid(), week_start_date: '2026-11-22', status: 'pushed', created_at: '2026-11-21T10:00:00Z',
      parsed_workouts: { workouts: [W(0, 'אישי')] } },
  );
  const keysB = (workoutPlanForGroup(db.tables.weekly_plans[1].parsed_workouts, 2)?.workouts ?? []).map((w) => w.workoutKey as string);
  const keysA = (workoutPlanForGroup(db.tables.weekly_plans[0].parsed_workouts, 2)?.workouts ?? []).map((w) => w.workoutKey as string);
  // 12-06: 7 of 8 (87.5%); 12-13: 2 of 8 (25%).
  for (let i = 0; i < 7; i++) db.tables.activity_plan_matches.push({ weekly_plan_id: PLAN_B, workout_key: keysB[i % 2], group_number: 2, athlete_id: uid() });
  for (let i = 0; i < 2; i++) db.tables.activity_plan_matches.push({ weekly_plan_id: PLAN_A, workout_key: keysA[0], group_number: 2, athlete_id: uid() });
  // Another pack's matches never count for pack 2.
  db.tables.activity_plan_matches.push({ weekly_plan_id: PLAN_A, workout_key: keysA[0], group_number: 3, athlete_id: uid() });
}

beforeEach(() => {
  makeDb();
  flagOn.current = true;
  libraryWrites.length = 0;
  caller.current = { athleteId: uid(), isStaff: true, isSuperUser: false };
});

describe('GET /api/coach/week-suggestion?group=N', () => {
  it('drafts next week from the best-run recent week, stores it once, in the shape WSParse reads', async () => {
    const r = await json(await get('group=2'));
    expect(r.status).toBe(200);
    const s = r.body.suggestion;
    expect(s).toMatchObject({ id: expect.any(String), group: 2, weekStart: '2026-12-20', basis: { weeks: 2, sourceWeek: '2026-12-06' } });
    expect(s.basis.completionPct).toBeCloseTo((87.5 + 25) / 2, 1);
    expect(s.workouts.map((w: { name: string; dayOfWeek: number }) => [w.dayOfWeek, w.name])).toEqual([[2, '8 × 400'], [5, 'ארוכה 24']]);
    expect(s.workouts[0]).toMatchObject({ distanceMinKm: 9.5, distanceMaxKm: 9.5 });
    expect(s.workouts.some((w: Record<string, unknown>) => 'workoutKey' in w)).toBe(false);
    expect(db.tables.week_suggestions).toHaveLength(1);
    const again = await json(await get('group=2'));
    expect(again.body.suggestion.id).toBe(s.id);
    expect(db.tables.week_suggestions).toHaveLength(1);
    // Building a draft wrote nothing to weekly_plans.
    expect(db.tables.weekly_plans).toHaveLength(4);
  });

  it('an admin viewing as the coach stores no draft in their name, and sees one that is there', async () => {
    caller.current.viewingAsBy = 'admin@x.test';
    expect((await json(await get('group=2'))).body).toEqual({ suggestion: null });
    expect(db.tables.week_suggestions).toHaveLength(0);
    delete caller.current.viewingAsBy;
    const { id } = (await json(await get('group=2'))).body.suggestion;
    caller.current.viewingAsBy = 'admin@x.test';
    expect((await json(await get('group=2'))).body.suggestion.id).toBe(id);
  });

  it('no sent weeks to learn from → suggestion null, nothing stored', async () => {
    db.tables.weekly_plans.length = 0;
    expect((await json(await get('group=1'))).body).toEqual({ suggestion: null });
    expect(db.tables.week_suggestions).toHaveLength(0);
  });

  it('runner 403, no session 401, flag off 404, bad group 400, before 409 → 503', async () => {
    caller.current = { athleteId: uid(), isStaff: false, isSuperUser: false };
    expect((await get('group=2')).status).toBe(403);
    expect((await get('group=2', {})).status).toBe(401);
    caller.current = { athleteId: uid(), isStaff: true, isSuperUser: false };
    flagOn.current = false;
    expect(await json(await get('group=2'))).toMatchObject({ status: 404, body: { code: 'feature_off' } });
    flagOn.current = true;
    expect((await get('group=4')).status).toBe(400);
    makeDb({ migrated: false });
    expect(await json(await get('group=2'))).toMatchObject({ status: 503, body: { code: 'unavailable' } });
  });
});

describe('PUT + approve', () => {
  it('edits stay a draft; approve writes weekly_plans through the coach save as a draft week + the library', async () => {
    const s = (await json(await get('group=2'))).body.suggestion;
    const edited = s.workouts.map((w: Record<string, unknown>, i: number) => (i === 1 ? { ...w, name: 'ארוכה 22', distanceMinKm: 22, distanceMaxKm: 22 } : w));
    const p = await json(await put(s.id, { workouts: edited }));
    expect(p.status).toBe(200);
    expect(p.body.suggestion.workouts[1]).toMatchObject({ name: 'ארוכה 22', distanceMaxKm: 22 });
    expect(db.tables.weekly_plans.filter((r) => r.week_start_date === '2026-12-20')).toHaveLength(0);

    const a = await json(await approve(s.id));
    expect(a).toMatchObject({ status: 200, body: { approved: true, weekStart: '2026-12-20', group: 2 } });
    const week = db.tables.weekly_plans.find((r) => r.week_start_date === '2026-12-20')!;
    expect(week).toMatchObject({ coach_id: COACH_ID, status: 'draft', original_input: '[week suggestion]' });
    // Club-wide source weeks → the week is the club list; normalized on the way in (workoutKey re-derived).
    const ws = week.parsed_workouts.workouts as ParsedWorkout[];
    expect(ws.map((w) => w.name)).toEqual(['8 × 400', 'ארוכה 22']);
    expect(ws.every((w) => typeof w.workoutKey === 'string')).toBe(true);
    expect(libraryWrites).toEqual([expect.objectContaining({ planId: week.id, personal: false })]);
    expect(db.tables.week_suggestions[0]).toMatchObject({ status: 'approved', plan_id: week.id });

    // Approved: GET says nothing to suggest; a second approve / edit is 409.
    expect((await json(await get('group=2'))).body).toEqual({ suggestion: null });
    expect((await json(await approve(s.id))).body.code).toBe('not_draft');
    expect((await put(s.id, { workouts: edited })).status).toBe(409);
  });

  it('the week could not be written: a draft again, but not over an approval somebody else made since', async () => {
    const s = (await json(await get('group=2'))).body.suggestion;
    const row = db.tables.week_suggestions[0];
    const from = db.client.from.bind(db.client);
    let meanwhile = () => {};
    db.client.from = ((t: string) => {
      const q = from(t) as unknown as Record<string, unknown>;
      if (t === 'weekly_plans') q.insert = () => { meanwhile(); const no: unknown = new Proxy({}, { get: (_x, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) : () => no) }); return no; };
      return q;
    }) as never;
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await approve(s.id)).status).toBe(500);
    expect(row).toMatchObject({ status: 'draft', approved_by: null, approved_at: null });
    meanwhile = () => { row.approved_at = 'later'; row.approved_by = 'other'; };
    expect((await approve(s.id)).status).toBe(500);
    expect(row).toMatchObject({ status: 'approved', approved_by: 'other', approved_at: 'later' });
    said.mockRestore();
  });

  it('writing the week throws: a draft again, and it can be approved', async () => {
    const s = (await json(await get('group=2'))).body.suggestion;
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => {
      const q = from(t) as unknown as Record<string, unknown>;
      if (t === 'weekly_plans') q.insert = () => { throw new Error('socket closed'); };
      return q;
    }) as never;
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await approve(s.id)).status).toBe(500);
    expect(db.tables.week_suggestions[0]).toMatchObject({ status: 'draft', approved_by: null, approved_at: null });
    db.client.from = from as never;
    expect((await approve(s.id)).status).toBe(200);
    said.mockRestore();
  });

  it('a week the coach already sent is 409 week_already_sent and is not touched', async () => {
    const s = (await json(await get('group=2'))).body.suggestion;
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-20', status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts: { workouts: [W(0, 'שנשלח')] } });
    expect(await json(await approve(s.id))).toMatchObject({ status: 409, body: { code: 'week_already_sent' } });
    expect(db.tables.week_suggestions[0].status).toBe('draft');
    expect(libraryWrites).toEqual([]);
  });

  // The approve reads the week, claims the suggestion, and the save reads the week again.
  const atSecondRead = (what: (q: Record<string, unknown>) => void) => {
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => {
      const q = from(t) as unknown as Record<string, unknown>;
      if (t === 'weekly_plans' && db.tables.week_suggestions[0].status === 'approved') what(q);
      return q;
    }) as never;
  };
  const nextWeek = (status: string) => ({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-20', status, created_at: '2026-12-19T10:00:00Z', parsed_workouts: { workouts: [W(0, 'של המאמן')] } });
  const weeks = () => db.tables.weekly_plans.filter((r) => r.week_start_date === '2026-12-20');

  it('sent between the check and the write: 409 week_already_sent, the sent week stays and the suggestion is a draft again', async () => {
    const s = (await json(await get('group=2'))).body.suggestion;
    const row = nextWeek('draft');
    db.tables.weekly_plans.push(row);
    atSecondRead(() => { row.status = 'pushed'; });
    expect(await json(await approve(s.id))).toMatchObject({ status: 409, body: { code: 'week_already_sent', error: expect.stringContaining('already sent') } });
    expect(weeks()).toEqual([expect.objectContaining({ id: row.id, status: 'pushed', parsed_workouts: { workouts: [W(0, 'של המאמן')] } })]);
    expect(db.tables.week_suggestions[0]).toMatchObject({ status: 'draft', approved_by: null, approved_at: null });
    expect(libraryWrites).toEqual([]);
  });

  it.each([['edited', true], ['written for the first time', false]])('a week the coach %s while it was approved: 409, the coach\'s stays, and the next approve takes it', async (_n, before) => {
    const s = (await json(await get('group=2'))).body.suggestion;
    const row = nextWeek('draft');
    if (before) db.tables.weekly_plans.push(row);
    let done = false;
    const real = db.client.from;
    atSecondRead(() => {
      if (done) return;
      done = true;
      if (before) row.parsed_workouts = { workouts: [W(0, 'עריכה חדשה')] };
      else db.tables.weekly_plans.push(row);
    });
    const kept = before ? 'עריכה חדשה' : 'של המאמן';
    expect(await json(await approve(s.id))).toMatchObject({ status: 409, body: { code: 'week_changed' } });
    expect(weeks()).toEqual([expect.objectContaining({ id: row.id, status: 'draft', parsed_workouts: { workouts: [W(0, kept)] } })]);
    expect(db.tables.week_suggestions[0]).toMatchObject({ status: 'draft', approved_by: null, approved_at: null });
    db.client.from = real;
    expect((await approve(s.id)).status).toBe(200);
    expect(weeks()).toHaveLength(1);
  });

  it('edited after the save looked whether the week was sent: seen too, and the coach\'s stays', async () => {
    const s = (await json(await get('group=2'))).body.suggestion;
    const row = nextWeek('draft');
    db.tables.weekly_plans.push(row);
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => {
      if (t === 'workout_deliveries') row.parsed_workouts = { workouts: [W(0, 'עריכה חדשה')] };
      return from(t as never);
    }) as never;
    expect(await json(await approve(s.id))).toMatchObject({ status: 409, body: { code: 'week_changed' } });
    expect(weeks()).toEqual([expect.objectContaining({ status: 'draft', parsed_workouts: { workouts: [W(0, 'עריכה חדשה')] } })]);
    expect(db.tables.week_suggestions[0].status).toBe('draft');
  });

  it('a week that was sent and is a draft again: 409 too, the coach\'s edit stays', async () => {
    const s = (await json(await get('group=2'))).body.suggestion;
    const row = nextWeek('draft');
    db.tables.weekly_plans.push(row);
    db.tables.weekly_plan_versions.push({ id: uid(), plan_id: row.id, state: 'published', week_start: '2026-12-20', athlete_id: null, published_at: '2026-12-19T11:00:00Z', source: null });
    expect(await json(await approve(s.id))).toMatchObject({ status: 409, body: { code: 'week_already_sent' } });
    expect(weeks()).toEqual([expect.objectContaining({ status: 'draft', parsed_workouts: { workouts: [W(0, 'של המאמן')] } })]);
    expect(db.tables.week_suggestions[0].status).toBe('draft');
  });

  it('the second read fails: refused, no second row for the week, and the suggestion is a draft again', async () => {
    const s = (await json(await get('group=2'))).body.suggestion;
    db.tables.weekly_plans.push(nextWeek('draft'));
    let writes = 0;
    atSecondRead((q) => {
      q.maybeSingle = async () => ({ data: null, error: { code: '57014', message: 'timeout' } });
      const select = q.select as (...a: unknown[]) => object;
      q.select = (...a: unknown[]) => Object.assign(select.apply(q, a), { maybeSingle: q.maybeSingle });
      for (const k of ['insert', 'update']) { const real = q[k] as (...a: unknown[]) => unknown; q[k] = (...a: unknown[]) => { writes += 1; return real.apply(q, a); }; }
    });
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await approve(s.id)).status).toBe(500);
    said.mockRestore();
    expect(writes).toBe(0);
    expect(weeks()).toEqual([expect.objectContaining({ status: 'draft', parsed_workouts: { workouts: [W(0, 'של המאמן')] } })]);
    expect(db.tables.week_suggestions[0]).toMatchObject({ status: 'draft', approved_by: null, approved_at: null });
  });

  it('a grouped week in progress: only this pack changes', async () => {
    db.tables.weekly_plans.forEach((r) => {
      if (r.id === PLAN_B) r.parsed_workouts = { group1: { workouts: [W(2, 'g1')] }, group2: { workouts: [W(2, 'g2 intervals')] }, group3: { workouts: [W(2, 'g3')] } };
    });
    const s = (await json(await get('group=2'))).body.suggestion;
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-20', status: 'draft', created_at: '2026-12-19T10:00:00Z',
      original_input: 'the coach text', parsed_workouts: { group1: { workouts: [W(1, 'p1')] }, group2: { workouts: [W(1, 'p2 old')] }, group3: { workouts: [W(1, 'p3')] } } });
    expect((await approve(s.id)).status).toBe(200);
    const week = db.tables.weekly_plans.find((r) => r.week_start_date === '2026-12-20')!;
    expect(week.parsed_workouts.group1.workouts.map((w: ParsedWorkout) => w.name)).toEqual(['p1']);
    expect(week.parsed_workouts.group3.workouts.map((w: ParsedWorkout) => w.name)).toEqual(['p3']);
    expect(week.parsed_workouts.group2.workouts.map((w: ParsedWorkout) => w.name)).toEqual(s.workouts.map((w: ParsedWorkout) => w.name));
    expect(week.original_input).toBe('the coach text');
  });

  it('runners can neither edit nor approve; bad ids and bodies are refused; view-as is read-only', async () => {
    const s = (await json(await get('group=2'))).body.suggestion;
    caller.current = { athleteId: uid(), isStaff: false, isSuperUser: false };
    expect((await put(s.id, { workouts: s.workouts })).status).toBe(403);
    expect((await approve(s.id)).status).toBe(403);
    caller.current = { athleteId: uid(), isStaff: true, isSuperUser: false };
    expect((await put(s.id, { workouts: [{ dayOfWeek: 9, name: 'x' }] })).status).toBe(400);
    expect((await put(uid(), { workouts: s.workouts })).status).toBe(404);
    expect((await approve('nope')).status).toBe(404);
    caller.current = { athleteId: uid(), isStaff: true, isSuperUser: false, viewingAsBy: uid() };
    expect((await json(await approve(s.id))).body.code).toBe('view_as');
    expect(db.tables.week_suggestions[0].status).toBe('draft');
  });
});

describe('Y1 — no youth data in a pack\'s basis', () => {
  beforeEach(async () => { (await import('@/lib/youth/world')).clearYouthCache(); });

  it('youth members and their runs never count toward a pack\'s completion', async () => {
    // Same pack, plus 4 youth members whose runs would inflate 12-13 to full.
    const youthIds = Array.from({ length: 4 }, () => uid());
    for (const id of youthIds) db.tables.athletes.push({ id, coach_id: COACH_ID, group_id: G2, status: 'active', is_youth: true });
    const keysA = (workoutPlanForGroup(db.tables.weekly_plans[0].parsed_workouts, 2)?.workouts ?? []).map((w) => w.workoutKey as string);
    for (const id of youthIds) for (const k of keysA) db.tables.activity_plan_matches.push({ weekly_plan_id: PLAN_A, workout_key: k, group_number: 2, athlete_id: id });
    const r = await json(await get('group=2'));
    expect(r.status).toBe(200);
    // Exactly the adult-only numbers of the first test: 87.5% and 25% over 4 adult members.
    expect(r.body.suggestion.basis.completionPct).toBeCloseTo((87.5 + 25) / 2, 1);
  });

  it('a failed youth read stores no draft (fails closed)', async () => {
    const realFrom = db.client.from.bind(db.client);
    (db.client as { from: unknown }).from = (t: string) => {
      const b = realFrom(t);
      if (t !== 'athletes') return b;
      const realSelect = b.select.bind(b);
      b.select = ((cols: string) => cols.includes('is_youth')
        ? { eq: () => Promise.resolve({ data: null, error: { message: 'boom', code: '57014' } }) }
        : realSelect(cols)) as typeof b.select;
      return b;
    };
    const r = await get('group=2').catch(() => null);
    expect(r === null || r.status >= 500).toBe(true);
    expect(db.tables.week_suggestions).toHaveLength(0);
  });
});
