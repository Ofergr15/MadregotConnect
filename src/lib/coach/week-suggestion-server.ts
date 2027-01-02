import { NextResponse } from 'next/server';
import { clubWeekDenied } from '@/lib/plans/write-gate';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { enablementRows, isFeatureEnabled } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { COACH_ID } from '@/lib/constants';
import { listOfIndex, planWeekStartOf, resolveGroup, shiftWeekStart } from '@/lib/utils';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { workoutPlanForGroup } from '@/lib/plans/match-athlete-activities';
import { saveWeekPlanRow } from '@/lib/plans/save-week';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { youthAthleteIds } from '@/lib/youth/world';
import type { ParsedWorkout } from '@/lib/ai/types';
import {
  BASIS_WEEKS, WEEK_SUGGESTIONS_TABLE, WEEK_SUGGEST_FEATURE,
  buildSuggestion, completionPct, mergeIntoWeek, parseWorkoutsBody, sessionKeys, suggestionOut,
  type BasisWeek, type SourceShape, type SuggestionRow,
} from './week-suggestion';
import { errorCode } from '@/lib/errors/swallowed';

/**
 * Week suggestions — the reads and writes behind /api/coach/week-suggestion (staff only).
 * THE ONLY MODULE THAT TOUCHES `week_suggestions`: no runner-facing route imports it, and
 * weekSuggestionIsolation.test.ts fails if one does. Contract docs/native-contracts/coach-week-suggestion.md.
 */

type Db = ReturnType<typeof createServerClient>;

const COLS = 'id, group_number, week_start, workouts, basis, status';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENT = new Set<string>(PLAN_STATUSES);

export const err = (status: number, code: string, error?: string) => NextResponse.json({ error: error ?? code, code }, { status });
const unavailable = () => err(503, 'unavailable', 'Week suggestions are not available yet (migration 409)');

export type SuggestGate = { denied: Response } | { denied: null; caller: VerifiedCaller; db: Db };

/** Staff (coach / admin / academy coach / super user) + flag `ai_week_suggest`. Runners → 403, off → 404. */
export async function suggestGate(request: Request, opts: { write?: boolean } = {}): Promise<SuggestGate> {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return { denied };
  const db = createServerClient();
  const on = caller.athleteId
    ? await isFeatureEnabled(WEEK_SUGGEST_FEATURE, caller.athleteId, db)
    : resolveClubScope(WEEK_SUGGEST_FEATURE, (await enablementRows(WEEK_SUGGEST_FEATURE, db)) ?? []);
  if (!on) return { denied: err(404, 'feature_off', 'not found') };
  if (opts.write && caller.viewingAsBy) return { denied: err(403, 'view_as', 'Read-only while viewing as someone else') };
  // A suggestion is for the club's week, and approving it writes that week.
  const refused = opts.write ? await clubWeekDenied(caller, null, db) : null;
  if (refused) return { denied: refused };
  return { denied: null, caller, db };
}

/** The plan week (Sunday) the suggestion is for: next week. */
export const targetWeek = (today?: string) => shiftWeekStart(planWeekStartOf(today ?? null), 1);

export function parseGroup(v: string | null): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 3 ? n : null;
}

const isGrouped = (p: unknown) => !!p && typeof p === 'object' && [1, 2, 3].some((g) => Array.isArray((p as Record<string, { workouts?: unknown }>)[`group${g}`]?.workouts));

/**
 * The pack's last BASIS_WEEKS sent weeks, newest first, each with its completion.
 * No youth data enters a pack's basis (Y1): a youth (`athletes.is_youth`) is neither counted as a
 * member nor their runs as completions. Fails closed — a failed youth read throws (the GET is a 500
 * and no draft is stored), rather than build a draft that may carry a minor's runs.
 */
export async function loadBasis(db: Db, group: number, target: string): Promise<{ weeks: BasisWeek[]; shape: SourceShape }> {
  const starts = Array.from({ length: BASIS_WEEKS }, (_, i) => shiftWeekStart(target, -(i + 1)));
  const [plansRes, groupsRes, youth] = await Promise.all([
    db.from('weekly_plans').select('id, week_start_date, parsed_workouts, status, created_at')
      .eq('coach_id', COACH_ID).is('athlete_id', null).in('week_start_date', starts).in('status', [...PLAN_STATUSES]),
    db.from('groups').select('id, name'),
    youthAthleteIds(db),
  ]);
  if (plansRes.error) throw new Error(plansRes.error.message);
  if (groupsRes.error) throw new Error(groupsRes.error.message);
  if (youth.failed) throw new Error('youth read failed');
  const adult = (id: string | null | undefined) => !id || !youth.ids.has(id);
  type PlanRow = { id: string; week_start_date: string; parsed_workouts: unknown; status: string; created_at: string | null };
  const newest = new Map<string, PlanRow>();
  for (const r of (plansRes.data || []) as PlanRow[]) {
    const k = String(r.week_start_date).slice(0, 10);
    const cur = newest.get(k);
    if (!cur || String(r.created_at ?? '') > String(cur.created_at ?? '')) newest.set(k, r);
  }
  const packIds = ((groupsRes.data || []) as Array<{ id: string; name: string | null }>)
    .filter((g) => listOfIndex(resolveGroup(g.name).index) === group).map((g) => g.id);
  let members = 0;
  if (packIds.length) {
    const { data, error } = await db.from('athletes').select('id, status').eq('coach_id', COACH_ID).in('group_id', packIds);
    if (error) throw new Error(error.message);
    members = ((data || []) as Array<{ id: string; status: string | null }>).filter((a) => (a.status ?? 'active') === 'active' && adult(a.id)).length;
  }
  const planIds = [...newest.values()].map((r) => r.id);
  const matchesRes = planIds.length
    ? await db.from('activity_plan_matches').select('weekly_plan_id, workout_key, athlete_id').in('weekly_plan_id', planIds).eq('group_number', group)
    : { data: [], error: null };
  // Not read is not "nobody did it": the draft would be made easier for a pack that ran everything.
  if (matchesRes.error) throw new Error(matchesRes.error.message);
  const matches = planIds.length
    ? ((matchesRes.data || []) as Array<{ weekly_plan_id: string; workout_key: string; athlete_id: string | null }>)
        .filter((m) => adult(m.athlete_id))
    : [];
  let shape: SourceShape = 'club';
  const weeks: BasisWeek[] = starts.flatMap((ws) => {
    const row = newest.get(ws);
    if (!row) return [];
    if (isGrouped(row.parsed_workouts)) shape = 'pack';
    const workouts = (workoutPlanForGroup(row.parsed_workouts, group)?.workouts ?? []) as ParsedWorkout[];
    const keys = new Set(sessionKeys(workouts));
    const matched = matches.filter((m) => m.weekly_plan_id === row.id && keys.has(m.workout_key)).length;
    return [{ weekStart: ws, workouts, completionPct: completionPct(matched, keys.size, members) }];
  });
  return { weeks, shape };
}

async function readRow(db: Db, filter: { id: string } | { group: number; week: string }): Promise<SuggestionRow | null | 'missing'> {
  let q = db.from(WEEK_SUGGESTIONS_TABLE).select(COLS);
  q = 'id' in filter ? q.eq('id', filter.id) : q.eq('group_number', filter.group).eq('week_start', filter.week);
  const { data, error } = await q.maybeSingle<SuggestionRow>();
  if (error) {
    if (isMissingTable(error)) return 'missing';
    throw new Error(error.message);
  }
  return data ?? null;
}

/** GET ?group=N — next week's draft for the pack; built (and stored) on first ask. Approved → null. */
export async function getSuggestion(g: Extract<SuggestGate, { denied: null }>, group: number): Promise<Response> {
  const { db, caller } = g;
  const week = targetWeek();
  const found = await readRow(db, { group, week });
  if (found === 'missing') return unavailable();
  if (found) return NextResponse.json({ suggestion: found.status === 'draft' ? suggestionOut(found) : null });

  const { weeks, shape } = await loadBasis(db, group, week);
  const built = buildSuggestion(weeks, shape);
  // An admin viewing as the coach stores no draft in their name.
  if (!built || caller.viewingAsBy) return NextResponse.json({ suggestion: null });
  const { data, error } = await db.from(WEEK_SUGGESTIONS_TABLE)
    .insert({ group_number: group, week_start: week, workouts: built.workouts, basis: built.basis, status: 'draft', created_by: caller.athleteId })
    .select(COLS).single<SuggestionRow>();
  if (error) {
    if (isMissingTable(error)) return unavailable();
    // Two coaches opened it at once: the other insert won — answer with that row.
    const again = await readRow(db, { group, week });
    if (again && again !== 'missing') return NextResponse.json({ suggestion: again.status === 'draft' ? suggestionOut(again) : null });
    throw new Error((error as { message?: string }).message ?? 'insert failed');
  }
  return NextResponse.json({ suggestion: suggestionOut(data) });
}

/** PUT /:id { workouts } — the coach's edits. Still a draft; nothing reaches weekly_plans. */
export async function saveSuggestion(g: Extract<SuggestGate, { denied: null }>, id: string, body: unknown): Promise<Response> {
  const { db, caller } = g;
  if (!UUID_RE.test(id)) return err(404, 'not_found', 'Not found');
  const parsed = parseWorkoutsBody(body);
  if (!parsed.ok) return err(400, 'bad_request', parsed.error);
  const row = await readRow(db, { id });
  if (row === 'missing') return unavailable();
  if (!row) return err(404, 'not_found', 'Not found');
  if (row.status !== 'draft') return err(409, 'not_draft', 'Already approved');
  const { data, error } = await db.from(WEEK_SUGGESTIONS_TABLE)
    .update({ workouts: parsed.workouts, updated_by: caller.athleteId, updated_at: new Date().toISOString() })
    .eq('id', id).eq('status', 'draft').select(COLS).maybeSingle<SuggestionRow>();
  if (error) throw new Error(error.message);
  if (!data) return err(409, 'not_draft', 'Already approved');
  return NextResponse.json({ suggestion: suggestionOut(data) });
}

/**
 * POST /:id/approve — the draft into weekly_plans through the coach save (lib/plans/save-week.ts:
 * normalize, update-or-insert, cache, version, workout library), as a DRAFT week the coach then sends
 * from the plan builder (watch push + notifications stay that step's). A week already sent is 409: the
 * coach edits a sent week in the builder, not by overwriting it from a suggestion.
 */
export async function approveSuggestion(g: Extract<SuggestGate, { denied: null }>, id: string): Promise<Response> {
  const { db, caller } = g;
  if (!UUID_RE.test(id)) return err(404, 'not_found', 'Not found');
  const row = await readRow(db, { id });
  if (row === 'missing') return unavailable();
  if (!row) return err(404, 'not_found', 'Not found');
  if (row.status !== 'draft') return err(409, 'not_draft', 'Already approved');
  const week = String(row.week_start).slice(0, 10);
  const workouts = Array.isArray(row.workouts) ? (row.workouts as Record<string, unknown>[]) : [];
  if (workouts.length === 0) return err(400, 'empty', 'The draft has no workouts');

  const { data: cur, error: curErr } = await db.from('weekly_plans').select('id, status, parsed_workouts, created_at')
    .eq('coach_id', COACH_ID).eq('week_start_date', week).is('athlete_id', null)
    .order('created_at', { ascending: false }).limit(1);
  if (curErr) throw new Error(curErr.message);
  const existing = ((cur || []) as Array<{ id: string; status: string | null; parsed_workouts: unknown }>)[0] ?? null;
  const alreadySent = () => err(409, 'week_already_sent', 'That week was already sent; edit it in the plan builder');
  if (existing && SENT.has(String(existing.status))) return alreadySent();

  // Claim the draft first, so two approvals can't both write the week.
  const stamp = new Date().toISOString();
  const { data: claimed, error: claimErr } = await db.from(WEEK_SUGGESTIONS_TABLE)
    .update({ status: 'approved', approved_by: caller.athleteId, approved_at: stamp, updated_at: stamp })
    .eq('id', id).eq('status', 'draft').select('id').maybeSingle();
  if (claimErr) throw new Error(claimErr.message);
  if (!claimed) return err(409, 'not_draft', 'Already approved');

  const shape = ((row.basis as { shape?: SourceShape } | null)?.shape) === 'pack' ? 'pack' : 'club';
  const parsed = mergeIntoWeek(existing?.parsed_workouts ?? null, Number(row.group_number), workouts, shape);
  const saved = await saveWeekPlanRow(db, {
    weekStart: week, parsed, status: 'draft', athleteId: null,
    originalInput: existing ? undefined : '[week suggestion]', by: caller.athleteId ?? null, kind: 'week_suggestion',
    // Read again at the write: sent since the check above, or sent and a draft again, stays; not read = not written.
    refuseSent: true,
    // Nor over a coach's edit from a moment ago: what is written was made from `existing`.
    madeFrom: existing,
  }).catch((error: unknown) => {
    console.error('week suggestion: writing the week threw:', id, errorCode(error));
    return { data: null, error: error ?? new Error('save failed'), sent: undefined, changed: undefined };
  });
  if (saved.error || saved.sent) {
    // The week wasn't written: the draft goes back to being a draft.
    // Only this approval, and said when it stays approved with no week behind it: nobody can approve it again then.
    const back = () => db.from(WEEK_SUGGESTIONS_TABLE).update({ status: 'draft', approved_by: null, approved_at: null })
      .eq('id', id).eq('status', 'approved').eq('approved_at', stamp);
    let { error: stuck } = await back();
    if (stuck) ({ error: stuck } = await back());
    if (stuck) console.error('week suggestion: no week was written, and it still reads as approved:', id, stuck.message);
    if (!saved.error) {
      if (SENT.has(String(saved.sent?.status))) return alreadySent();
      // Only edited: a code of its own. The app says "refresh" to a code it doesn't know, and "already sent" to the other one.
      if (saved.changed) return err(409, 'week_changed', 'That week was changed meanwhile; refresh and approve again');
      return err(409, 'week_already_sent', 'That week was sent meanwhile; look at it in the plan builder');
    }
    throw new Error('weekly_plans write failed');
  }
  const planId = String((saved.data as { id?: string } | null)?.id ?? '');
  await db.from(WEEK_SUGGESTIONS_TABLE).update({ plan_id: planId || null }).eq('id', id);
  return NextResponse.json({ approved: true, planId, weekStart: week, group: Number(row.group_number) });
}
