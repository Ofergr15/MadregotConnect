import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import type { ParsedWorkout } from '@/lib/ai/types';
import {
  AI_SUGGEST_MODEL, AiSuggestionError, buildAiPrompt, parseAiWeek, parseItemPatch, toParsedWorkout,
} from '@/lib/coach/ai-week-suggestion';

/**
 * Owner item 15 — AI week suggestions (flag ai_week_suggest_llm, migration 419). The model is MOCKED
 * (@anthropic-ai/sdk): no test makes a real call. Pinned here:
 *  - the auth matrix of all four handlers (no session 401, runner 403, flag off 404, view-as 403 on writes,
 *    before 419 → 503);
 *  - a generation stores draft items only — nothing in weekly_plans, nothing in any other table;
 *  - invalid model output → a clean 502 `ai_invalid_output`, nothing stored;
 *  - approve writes EXACTLY the approved items, through the coach save, as a draft week;
 *  - what the model is sent: claude-haiku-4-5, training content only (no athlete id, name or note).
 * Isolation from runner-facing code: aiWeekSuggestionIsolation.test.ts.
 */

// ── the mocked model ────────────────────────────────────────────────────────────────────────────────

const modelCalls: Array<Record<string, unknown>> = [];
const modelReply: { text: string; stop?: string; throws?: boolean } = { text: '' };
vi.mock('@anthropic-ai/sdk', () => {
  class Anthropic {
    messages = {
      create: async (params: Record<string, unknown>) => {
        modelCalls.push(params);
        if (modelReply.throws) throw Object.assign(new Error('overloaded'), { status: 529 });
        return { stop_reason: modelReply.stop ?? 'end_turn', content: [{ type: 'text', text: modelReply.text }] };
      },
    };
  }
  return { default: Anthropic };
});

const step = (o: Record<string, unknown>) => ({ type: 'active', durationType: 'distance', targetType: 'no_target', ...o });
const AI_WEEK = {
  workouts: [
    { dayOfWeek: 0, name: 'קל 10', workoutType: 'easy', reason: 'שבוע קודם הושלם', steps: [step({ durationValue: 10000 })] },
    { dayOfWeek: 2, name: '6 × 1000', workoutType: 'intervals', steps: [
      step({ type: 'warmup', durationValue: 2000 }),
      step({ type: 'interval', durationType: 'open', repeatCount: 6, repeatSteps: [
        step({ type: 'interval', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: 245, targetPaceMaxPerKm: 250 }),
        step({ type: 'recovery', durationType: 'time', durationValue: 90 }),
      ] }),
      step({ type: 'cooldown', durationValue: 2000 }),
    ] },
    { dayOfWeek: 5, name: 'ארוכה 24', workoutType: 'long_run', steps: [step({ durationValue: 24000, targetType: 'pace', targetPaceMinPerKm: 290 })] },
  ],
};

// ── auth / db / flag ────────────────────────────────────────────────────────────────────────────────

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
const flags = { current: new Set(['ai_week_suggest_llm']) };
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async (f: string) => flags.current.has(f),
  enablementRows: async () => [],
  readEnablementRows: async () => ({ rows: [], failed: false }),
}));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), planWeekStartOf: () => '2026-12-13' }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
const libraryWrites: unknown[] = [];
vi.mock('@/lib/workouts/library', async (orig) => ({
  ...(await orig<typeof import('@/lib/workouts/library')>()),
  saveWorkoutsToLibrary: async (_db: unknown, p: unknown) => { libraryWrites.push(p); },
}));

const { GET, POST: GENERATE } = await import('@/app/api/coach/week-suggestion/ai/route');
const { PATCH } = await import('@/app/api/coach/week-suggestion/ai/items/[id]/route');
const { POST: APPROVE } = await import('@/app/api/coach/week-suggestion/ai/approve/route');

const H = { authorization: 'Bearer t', 'content-type': 'application/json' };
const json = async (r: Response) => ({ status: r.status, body: await r.json() });
const get = (q = 'group=2', headers: Record<string, string> = H) => GET(new Request(`http://x/api/coach/week-suggestion/ai?${q}`, { headers }));
const generate = (body: unknown = { group: 2 }, headers: Record<string, string> = H) =>
  GENERATE(new Request('http://x/api/coach/week-suggestion/ai', { method: 'POST', headers, body: JSON.stringify(body) }));
const patch = (id: string, body: unknown, headers: Record<string, string> = H) =>
  PATCH(new Request(`http://x/api/coach/week-suggestion/ai/items/${id}`, { method: 'PATCH', headers, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
const approve = (itemIds: unknown, headers: Record<string, string> = H) =>
  APPROVE(new Request('http://x/api/coach/week-suggestion/ai/approve', { method: 'POST', headers, body: JSON.stringify({ itemIds }) }));

const W = (day: number, name: string, km = 8, extra: Partial<ParsedWorkout> = {}): ParsedWorkout =>
  ({ dayOfWeek: day, name, workoutName: name, description: 'note for דנה כהן', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: km * 1000, targetType: 'no_target', notes: 'דנה: לאט' }], ...extra }) as unknown as ParsedWorkout;

const G2 = uid();
const PLAN_A = uid(), TRAINEE_PLAN = uid();
const ATHLETE_NAME = 'ישראל ישראלי';
const ITEM_COLS = ['id', 'batch_id', 'group_number', 'week_start', 'day_of_week', 'workout', 'workout_type', 'reason', 'status', 'model', 'plan_id',
  'created_by', 'edited_by', 'edited_at', 'decided_by', 'decided_at', 'created_at', 'updated_at'];

function makeDb(opts: { migrated?: boolean } = {}) {
  db = createMemoryDb({
    schema: {
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'original_input', 'created_at'],
      groups: ['id', 'name'],
      athletes: ['id', 'coach_id', 'group_id', 'status', 'is_youth', 'name'],
      activity_plan_matches: ['weekly_plan_id', 'workout_key', 'group_number', 'athlete_id'],
      workout_library: ['id', 'name', 'workout_type', 'group_number', 'workout', 'source_plan_id', 'last_seen_at'],
      ...(opts.migrated === false ? {} : { week_suggestion_items: ITEM_COLS }),
    },
    defaults: {
      week_suggestion_items: () => ({ id: uid(), created_at: new Date().toISOString(), plan_id: null, edited_at: null }),
      weekly_plans: () => ({ id: uid(), created_at: new Date().toISOString() }),
    },
  });
  db.tables.groups.push({ id: G2, name: 'Group 2' });
  for (let i = 0; i < 3; i++) db.tables.athletes.push({ id: uid(), coach_id: COACH_ID, group_id: G2, status: 'active', name: ATHLETE_NAME });
  db.tables.weekly_plans.push(
    { id: PLAN_A, coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-13', status: 'pushed', created_at: '2026-12-12T10:00:00Z',
      parsed_workouts: { workouts: [W(1, 'קל 8'), W(3, 'טמפו 12', 12, { steps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: 12000, targetType: 'pace', targetPaceMinPerKm: 250, targetPaceMaxPerKm: 255, group2Pace: { min: 262, max: 267 } }] } as Partial<ParsedWorkout>)] } },
    { id: TRAINEE_PLAN, coach_id: COACH_ID, athlete_id: uid(), week_start_date: '2026-11-22', status: 'pushed', created_at: '2026-11-21T10:00:00Z',
      parsed_workouts: { workouts: [W(0, 'אישי של מתאמן')] } },
  );
  db.tables.workout_library.push(
    { id: uid(), name: '8 × 400', workout_type: 'intervals', group_number: 2, workout: W(2, '8 × 400'), source_plan_id: PLAN_A, last_seen_at: '2026-12-12T10:00:00Z' },
    // A trainee's personal week: never part of the coach history sent to the model.
    { id: uid(), name: 'אישי של מתאמן', workout_type: 'easy', group_number: null, workout: W(0, 'אישי של מתאמן'), source_plan_id: TRAINEE_PLAN, last_seen_at: '2026-12-11T10:00:00Z' },
  );
}

beforeEach(async () => {
  (await import('@/lib/youth/world')).clearYouthCache();
  makeDb();
  flags.current = new Set(['ai_week_suggest_llm']);
  libraryWrites.length = 0;
  modelCalls.length = 0;
  modelReply.text = JSON.stringify(AI_WEEK);
  delete modelReply.stop;
  delete modelReply.throws;
  process.env.ANTHROPIC_API_KEY = 'test-key';
  caller.current = { athleteId: uid(), isStaff: true, isSuperUser: false };
});

const items = () => db.tables.week_suggestion_items;
const writesOutside = (tables: string[]) => db.log.filter((l) => l.op !== 'select' && !tables.includes(l.table));

// ── pure ────────────────────────────────────────────────────────────────────────────────────────────

describe('the model output', () => {
  it('a valid week parses; each workout becomes the club ParsedWorkout with the pace in the notes', () => {
    const wk = parseAiWeek(JSON.stringify(AI_WEEK));
    const w = toParsedWorkout(wk.workouts[1]);
    expect(w).toMatchObject({ dayOfWeek: 2, name: '6 × 1000', workoutName: '6 × 1000' });
    expect(w.steps.map((s) => s.order)).toEqual([1, 2, 3]);
    expect(w.steps[1]).toMatchObject({ repeatCount: 6, repeatSteps: [{ order: 1, durationValue: 1000, targetPaceMinPerKm: 245, targetPaceMaxPerKm: 250, notes: '4:05-4:10' }, { order: 2 }] });
    // A one-sided pace is a single figure.
    expect(toParsedWorkout(wk.workouts[2]).steps[0]).toMatchObject({ targetPaceMinPerKm: 290, targetPaceMaxPerKm: 290, notes: '4:50' });
  });

  it('invalid output is a clean AiSuggestionError("ai_invalid_output")', () => {
    const bad = (o: unknown) => () => parseAiWeek(typeof o === 'string' ? o : JSON.stringify(o));
    const code = (f: () => unknown) => { try { f(); return 'ok'; } catch (e) { return e instanceof AiSuggestionError ? e.code : 'other'; } };
    expect(code(bad('not json at all'))).toBe('ai_invalid_output');
    expect(code(bad({ workouts: [] }))).toBe('ai_invalid_output');
    expect(code(bad({ workouts: [{ ...AI_WEEK.workouts[0], dayOfWeek: 9 }] }))).toBe('ai_invalid_output');
    expect(code(bad({ workouts: [{ ...AI_WEEK.workouts[0], workoutType: 'yoga' }] }))).toBe('ai_invalid_output');
    expect(code(bad({ workouts: [{ ...AI_WEEK.workouts[0], steps: [step({ targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 250, durationValue: 1000 })] }] }))).toBe('ai_invalid_output');
    expect(code(bad({ workouts: [{ ...AI_WEEK.workouts[0], steps: [step({ targetType: 'pace', targetPaceMinPerKm: 60, durationValue: 1000 })] }] }))).toBe('ai_invalid_output');
    expect(code(bad({ workouts: [{ ...AI_WEEK.workouts[0], steps: [step({})] }] }))).toBe('ai_invalid_output');
    expect(code(bad({ workouts: [{ ...AI_WEEK.workouts[0], name: '   ' }] }))).toBe('ai_invalid_output');
    expect(code(bad('```json\n' + JSON.stringify(AI_WEEK) + '\n```'))).toBe('ok');
  });

  it('the prompt carries training content only: this pack\'s paces, no description or notes', () => {
    const p = buildAiPrompt({ group: 2, targetWeek: '2026-12-20', basis: [{ weekStart: '2026-12-13', completionPct: 50, workouts: [W(3, 'טמפו', 12, { steps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: 12000, targetType: 'pace', targetPaceMinPerKm: 250, group2Pace: { min: 262, max: 267 } }] } as Partial<ParsedWorkout>)] }], history: [] });
    expect(p).toContain('completed by the pack: 50%');
    expect(p).toContain('interval 12000m @4:22-4:27');
    expect(p).not.toMatch(/דנה|note for/);
  });

  it('PATCH body: edit needs a day, a name and steps; reject needs nothing', () => {
    expect(parseItemPatch({ action: 'reject' })).toEqual({ ok: true, action: 'reject' });
    expect(parseItemPatch({ action: 'edit', workout: { dayOfWeek: 1, name: 'x', steps: [{}] } }).ok).toBe(true);
    expect(parseItemPatch({ action: 'edit', workout: { dayOfWeek: 7, name: 'x', steps: [{}] } }).ok).toBe(false);
    expect(parseItemPatch({ action: 'edit', workout: { dayOfWeek: 1, name: 'x', steps: [] } }).ok).toBe(false);
    expect(parseItemPatch({ action: 'approve' }).ok).toBe(false);
  });
});

// ── routes ──────────────────────────────────────────────────────────────────────────────────────────

describe('auth matrix', () => {
  it('no session 401 · runner 403 · flag off 404 · view-as 403 on writes · before 419 → 503', async () => {
    const id = uid();
    const calls = (h: Record<string, string> = H) => [get('group=2', h), generate({ group: 2 }, h), patch(id, { action: 'reject' }, h), approve([id], h)];

    for (const r of await Promise.all(calls({}))) expect(r.status).toBe(401);

    caller.current = { athleteId: uid(), isStaff: false, isSuperUser: false };
    for (const r of await Promise.all(calls())) expect(r.status).toBe(403);

    caller.current = { athleteId: uid(), isStaff: true, isSuperUser: false };
    flags.current = new Set(['ai_week_suggest']); // the deterministic suggestion's flag does not open these
    for (const r of await Promise.all(calls())) expect(await json(r)).toMatchObject({ status: 404, body: { code: 'feature_off' } });

    flags.current = new Set(['ai_week_suggest_llm']);
    caller.current = { athleteId: uid(), isStaff: true, isSuperUser: false, viewingAsBy: uid() };
    expect((await get()).status).toBe(200);
    const [, g, p, a] = await Promise.all(calls());
    for (const r of [g, p, a]) expect(await json(r)).toMatchObject({ status: 403, body: { code: 'view_as' } });

    caller.current = { athleteId: null, isStaff: false, isSuperUser: true };
    expect((await get()).status).toBe(404); // super user without an athlete row reads the club scope: default off

    caller.current = { athleteId: uid(), isStaff: true, isSuperUser: false };
    makeDb({ migrated: false });
    const [g2, ge2, p2, a2] = await Promise.all(calls());
    for (const r of [g2, ge2, p2, a2]) expect(await json(r)).toMatchObject({ status: 503, body: { code: 'unavailable' } });
    expect(modelCalls).toHaveLength(0); // no money spent before the table exists

    expect((await get('group=4')).status).toBe(400);
    expect((await generate({ group: 'x' })).status).toBe(400);
  });
});

describe('POST — generate', () => {
  it('stores one draft item per workout; nothing reaches weekly_plans or any other table', async () => {
    const r = await json(await generate());
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ group: 2, weekStart: '2026-12-20' });
    expect(r.body.items.map((i: { dayOfWeek: number; status: string }) => [i.dayOfWeek, i.status])).toEqual([[0, 'draft'], [2, 'draft'], [5, 'draft']]);
    expect(r.body.items[0]).toMatchObject({ workoutType: 'easy', reason: 'שבוע קודם הושלם', edited: false, planId: null });
    expect(items().every((i) => i.model === 'claude-haiku-4-5' && i.status === 'draft')).toBe(true);
    expect(db.tables.weekly_plans).toHaveLength(2);
    expect(writesOutside(['week_suggestion_items'])).toEqual([]);
    expect(libraryWrites).toEqual([]);
    // GET reads them back without a model call.
    const before = modelCalls.length;
    expect((await json(await get())).body.items).toHaveLength(3);
    expect(modelCalls).toHaveLength(before);
  });

  it('calls claude-haiku-4-5 with structured output and no athlete identity, trainee week or free notes', async () => {
    await generate();
    expect(modelCalls).toHaveLength(1);
    const c = modelCalls[0] as { model: string; output_config: { format: { type: string } }; messages: Array<{ content: string }> };
    expect(c.model).toBe('claude-haiku-4-5');
    expect(AI_SUGGEST_MODEL).toBe('claude-haiku-4-5');
    expect(c.output_config.format.type).toBe('json_schema');
    const sent = JSON.stringify(c);
    expect(sent).toContain('טמפו 12');
    expect(sent).toContain('8 × 400'); // the coach's library
    expect(sent).toContain('@4:22-4:27'); // pack 2's pace, not pack 1's
    expect(sent).not.toContain(ATHLETE_NAME);
    expect(sent).not.toContain('אישי של מתאמן');
    expect(sent).not.toMatch(/דנה|note for/);
    for (const a of db.tables.athletes) expect(sent).not.toContain(a.id);
  });

  it('invalid model output → 502 ai_invalid_output, nothing stored; earlier drafts kept', async () => {
    await generate();
    const kept = items().map((i) => i.id);
    for (const text of ['sorry, I cannot', JSON.stringify({ workouts: [{ ...AI_WEEK.workouts[0], dayOfWeek: 8 }] })]) {
      modelReply.text = text;
      expect(await json(await generate())).toMatchObject({ status: 502, body: { code: 'ai_invalid_output' } });
    }
    modelReply.text = JSON.stringify(AI_WEEK);
    modelReply.stop = 'max_tokens';
    expect(await json(await generate())).toMatchObject({ status: 502, body: { code: 'ai_invalid_output' } });
    expect(items().map((i) => i.id)).toEqual(kept);
    expect(items().every((i) => i.status === 'draft')).toBe(true);
  });

  it('a failed call is 502 ai_failed; no key is 503 ai_unavailable; nothing stored', async () => {
    modelReply.throws = true;
    expect(await json(await generate())).toMatchObject({ status: 502, body: { code: 'ai_failed' } });
    delete process.env.ANTHROPIC_API_KEY;
    expect(await json(await generate())).toMatchObject({ status: 503, body: { code: 'ai_unavailable' } });
    expect(items()).toHaveLength(0);
  });

  it('a new generation supersedes open drafts only; capped per pack-week; a sent week is 409; no history is 422', async () => {
    const first = (await json(await generate())).body.items;
    await patch(first[0].id, { action: 'reject' });
    const second = (await json(await generate())).body.items;
    expect(second.filter((i: { status: string }) => i.status === 'draft')).toHaveLength(3);
    expect(second.filter((i: { status: string }) => i.status === 'rejected').map((i: { id: string }) => i.id)).toEqual([first[0].id]);
    expect(items().filter((i) => i.status === 'superseded')).toHaveLength(2);
    for (let i = 0; i < 3; i++) await generate();
    expect(await json(await generate())).toMatchObject({ status: 429, body: { code: 'generation_limit' } });
    expect(modelCalls).toHaveLength(5);

    makeDb();
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-20', status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts: { workouts: [] } });
    expect(await json(await generate())).toMatchObject({ status: 409, body: { code: 'week_already_sent' } });

    makeDb();
    db.tables.weekly_plans.length = 0;
    db.tables.workout_library.length = 0;
    expect(await json(await generate())).toMatchObject({ status: 422, body: { code: 'no_history' } });
    expect(modelCalls).toHaveLength(5);
  });
});

describe('PATCH — edit / reject', () => {
  it('edits stay drafts; reject decides; a decided item is 409; unknown 404', async () => {
    const [a, b] = (await json(await generate())).body.items;
    const edited = { ...a.workout, name: 'קל 12', dayOfWeek: 1 };
    const e = await json(await patch(a.id, { action: 'edit', workout: edited }));
    expect(e).toMatchObject({ status: 200, body: { item: { status: 'draft', edited: true, dayOfWeek: 1, workout: { name: 'קל 12' } } } });
    expect(await json(await patch(b.id, { action: 'reject' }))).toMatchObject({ status: 200, body: { item: { status: 'rejected' } } });
    expect(await json(await patch(b.id, { action: 'edit', workout: edited }))).toMatchObject({ status: 409, body: { code: 'not_draft' } });
    expect((await patch(uid(), { action: 'reject' })).status).toBe(404);
    expect((await patch('nope', { action: 'reject' })).status).toBe(404);
    expect((await patch(a.id, { action: 'edit', workout: { dayOfWeek: 1 } })).status).toBe(400);
    expect(db.tables.weekly_plans.filter((r) => r.week_start_date === '2026-12-20')).toHaveLength(0);
  });
});

describe('POST /approve', () => {
  it('writes exactly the approved items — edited as edited — into a DRAFT week; other drafts stay drafts', async () => {
    const [a, b, c] = (await json(await generate())).body.items;
    await patch(a.id, { action: 'edit', workout: { ...a.workout, name: 'קל 12' } });
    await patch(c.id, { action: 'reject' });
    const r = await json(await approve([a.id]));
    expect(r).toMatchObject({ status: 200, body: { approved: 1, weekStart: '2026-12-20', group: 2, status: 'draft' } });
    const week = db.tables.weekly_plans.find((w) => w.week_start_date === '2026-12-20')!;
    expect(week).toMatchObject({ coach_id: COACH_ID, status: 'draft', original_input: '[AI week suggestion]' });
    expect(week.athlete_id ?? null).toBeNull(); // the club week, not a personal one
    expect(PLAN_STATUSES).not.toContain(week.status); // every runner read skips a draft week
    const names = (g: number) => (week.parsed_workouts[`group${g}`].workouts as ParsedWorkout[]).map((w) => w.name);
    expect(names(2)).toEqual(['קל 12']);
    expect(names(1)).toEqual([]);
    expect(names(3)).toEqual([]);
    expect(libraryWrites).toEqual([expect.objectContaining({ planId: week.id })]);
    const byId = Object.fromEntries(items().map((i) => [i.id, i]));
    expect(byId[a.id]).toMatchObject({ status: 'approved', plan_id: week.id });
    expect(byId[b.id]).toMatchObject({ status: 'draft', plan_id: null });
    expect(byId[c.id].status).toBe('rejected');
    // Only weekly_plans (the coach save) and the items table were written.
    expect(writesOutside(['week_suggestion_items', 'weekly_plans', 'weekly_plan_versions'])).toEqual([]);

    // The second approve adds to the pack's day list; it does not replace the first.
    expect((await approve([b.id])).status).toBe(200);
    const after = db.tables.weekly_plans.find((w) => w.week_start_date === '2026-12-20')!;
    expect((after.parsed_workouts.group2.workouts as ParsedWorkout[]).map((w) => [w.dayOfWeek, w.name])).toEqual([[0, 'קל 12'], [2, '6 × 1000']]);
    expect(db.tables.weekly_plans.filter((w) => w.week_start_date === '2026-12-20')).toHaveLength(1);
  });

  it('a draft week the coach started keeps the other packs and its text; this pack gains the items', async () => {
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-20', status: 'draft', created_at: '2026-12-19T10:00:00Z',
      original_input: 'the coach text', parsed_workouts: { workouts: [W(4, 'משותף')] } });
    const [a] = (await json(await generate())).body.items;
    expect((await approve([a.id])).status).toBe(200);
    const week = db.tables.weekly_plans.find((w) => w.week_start_date === '2026-12-20')!;
    expect(week.original_input).toBe('the coach text');
    expect((week.parsed_workouts.group1.workouts as ParsedWorkout[]).map((w) => w.name)).toEqual(['משותף']);
    expect((week.parsed_workouts.group2.workouts as ParsedWorkout[]).map((w) => w.name)).toEqual(['קל 10', 'משותף']);
  });

  it('refuses rejected / approved / unknown / mixed items and a sent week, writing nothing', async () => {
    const [a, b] = (await json(await generate())).body.items;
    await patch(b.id, { action: 'reject' });
    expect(await json(await approve([a.id, b.id]))).toMatchObject({ status: 409, body: { code: 'not_draft' } });
    expect(items().find((i) => i.id === a.id)!.status).toBe('draft'); // nothing claimed
    expect((await approve([a.id, uid()])).status).toBe(404);
    expect((await approve([])).status).toBe(400);
    expect((await approve(['nope'])).status).toBe(400);
    const other = { ...items()[0], id: uid(), group_number: 3 };
    db.tables.week_suggestion_items.push(other);
    expect(await json(await approve([a.id, other.id]))).toMatchObject({ status: 400, body: { code: 'mixed_items' } });
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-20', status: 'partial', created_at: '2026-12-19T10:00:00Z', parsed_workouts: { workouts: [] } });
    expect(await json(await approve([a.id]))).toMatchObject({ status: 409, body: { code: 'week_already_sent' } });
    expect(items().find((i) => i.id === a.id)!.status).toBe('draft');
    expect(libraryWrites).toEqual([]);
  });
});

describe('nothing reaches athletes before approval — by construction', () => {
  const SRC = join(process.cwd(), 'src');
  const server = readFileSync(join(SRC, 'lib/coach/ai-week-suggestion-server.ts'), 'utf8');
  it('the server module imports no push, feed, notification, Garmin, Strava or watch module', () => {
    const imports = [...server.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    expect(imports.filter((i) => /push|feed|notif|garmin|strava|watch|device|stream|mail/i.test(i))).toEqual([]);
  });
  it('the approve writes status draft through saveWeekPlanRow, and nowhere a sent status', () => {
    expect(server).toMatch(/saveWeekPlanRow\(db, \{[\s\S]*?status: 'draft'/);
    expect(server).not.toMatch(/status: '(pushed|partial)'/);
    expect(server.match(/from\('weekly_plans'\)\.(insert|update|upsert)/g)).toBeNull();
  });
});
