import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { COACH_ID } from '@/lib/constants';
import { OUTBOUND_TIMEOUT_MS } from '@/lib/http/timeout';
import { sdkMaxRetries } from '@/lib/http/retry';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { workoutPlanForGroup } from '@/lib/plans/match-athlete-activities';
import { saveWeekPlanRow } from '@/lib/plans/save-week';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { WORKOUT_LIBRARY_TABLE } from '@/lib/workouts/library';
import type { ParsedWorkout } from '@/lib/ai/types';
import { err, loadBasis, parseGroup, suggestGate, targetWeek, type SuggestGate } from './week-suggestion-server';
import { mergeIntoWeek } from './week-suggestion';
import {
  AI_MAX_TOKENS, AI_SUGGEST_MODEL, AI_SYSTEM_PROMPT, AI_WEEK_SUGGEST_FEATURE, AiSuggestionError, AiWeekSchema,
  HISTORY_LIBRARY_ITEMS, MAX_AI_WORKOUTS, MAX_GENERATIONS_PER_WEEK, WEEK_SUGGESTION_ITEMS_TABLE,
  buildAiPrompt, itemOut, parseAiWeek, parseItemPatch, toParsedWorkout,
  type AiWeek, type HistoryItem, type ItemRow,
} from './ai-week-suggestion';

/**
 * AI week suggestions — the reads and writes behind /api/coach/week-suggestion/ai (staff only).
 * THE ONLY MODULE THAT TOUCHES `week_suggestion_items`: no runner-facing route imports it
 * (aiWeekSuggestionIsolation.test.ts). It never pushes, posts to the feed, notifies or syncs a watch:
 * the approve writes a DRAFT week through the coach save, and sending it stays the plan builder's step.
 * Contract docs/native-contracts/coach-ai-week-suggestion.md.
 */

type Open = Extract<SuggestGate, { denied: null }>;
type Db = Open['db'];

const COLS = 'id, batch_id, group_number, week_start, workout, workout_type, reason, status, plan_id, edited_at';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENT = new Set<string>(PLAN_STATUSES);
export { err, parseGroup };

const unavailable = () => err(503, 'unavailable', 'AI week suggestions are not available yet (migration 419)');

/** Staff + flag `ai_week_suggest_llm` (default off → 404). Writes refuse view-as. */
export const aiSuggestGate = (request: Request, opts: { write?: boolean } = {}) =>
  suggestGate(request, { ...opts, feature: AI_WEEK_SUGGEST_FEATURE });

/**
 * The coach's history: library workouts for this pack (and club-wide ones), newest first, ONLY those whose
 * source is a club week (athlete_id null) — a trainee's personal week (a youth's included) never goes to the
 * model. Best effort: no table / no rows / a read error → [] (the pack's own weeks still go).
 */
export async function loadCoachHistory(db: Db, group: number): Promise<HistoryItem[]> {
  try {
    const { data, error } = await db.from(WORKOUT_LIBRARY_TABLE)
      .select('name, workout_type, workout, source_plan_id, last_seen_at')
      .or(`group_number.eq.${group},group_number.is.null`)
      .order('last_seen_at', { ascending: false })
      .limit(HISTORY_LIBRARY_ITEMS * 2);
    if (error || !Array.isArray(data)) return [];
    type Row = { name: string; workout_type: string; workout: unknown; source_plan_id: string | null };
    const rows = data as Row[];
    const sources = [...new Set(rows.map((r) => r.source_plan_id).filter((x): x is string => !!x))];
    if (sources.length === 0) return [];
    const { data: plans, error: pErr } = await db.from('weekly_plans').select('id').in('id', sources).is('athlete_id', null);
    if (pErr || !Array.isArray(plans)) return [];
    const club = new Set((plans as Array<{ id: string }>).map((p) => String(p.id)));
    return rows
      .filter((r) => r.source_plan_id && club.has(String(r.source_plan_id)) && r.workout && typeof r.workout === 'object')
      .slice(0, HISTORY_LIBRARY_ITEMS)
      .map((r) => ({ name: r.name, workoutType: r.workout_type, workout: r.workout as ParsedWorkout }));
  } catch {
    return [];
  }
}

/** One model call → a validated week. Throws AiSuggestionError (unavailable / failed / invalid output). */
export async function generateWeek(prompt: string): Promise<AiWeek> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new AiSuggestionError('ai_unavailable', 'ANTHROPIC_API_KEY is not configured');
  const client = new Anthropic({ apiKey, timeout: OUTBOUND_TIMEOUT_MS.anthropic, maxRetries: sdkMaxRetries('anthropic') });
  let text = '';
  try {
    const res = await client.messages.create({
      model: AI_SUGGEST_MODEL,
      max_tokens: AI_MAX_TOKENS,
      system: AI_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: prompt }],
      output_config: { format: zodOutputFormat(AiWeekSchema) },
    });
    if (res.stop_reason === 'max_tokens') throw new AiSuggestionError('ai_invalid_output', 'The model ran out of tokens');
    if (res.stop_reason === 'refusal') throw new AiSuggestionError('ai_invalid_output', 'The model declined');
    text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  } catch (e) {
    if (e instanceof AiSuggestionError) throw e;
    // Log the class and status only: never the request (it carries the prompt).
    console.error('[ai-week-suggestion] model call failed:', (e as Error)?.name, (e as { status?: number })?.status ?? '');
    throw new AiSuggestionError('ai_failed', 'The model call failed');
  }
  return parseAiWeek(text);
}

async function readItems(db: Db, group: number, week: string): Promise<ItemRow[] | 'missing'> {
  const { data, error } = await db.from(WEEK_SUGGESTION_ITEMS_TABLE).select(COLS)
    .eq('group_number', group).eq('week_start', week).neq('status', 'superseded')
    .order('created_at', { ascending: true });
  if (error) {
    if (isMissingTable(error)) return 'missing';
    throw new Error(error.message);
  }
  return ((data || []) as ItemRow[]).sort((a, b) => itemOut(a).dayOfWeek - itemOut(b).dayOfWeek);
}

const listOut = (group: number, week: string, rows: ItemRow[]) =>
  NextResponse.json({ group, weekStart: week, items: rows.map(itemOut) });

async function sentWeek(db: Db, week: string): Promise<{ id: string; status: string | null; parsed_workouts: unknown } | null> {
  const { data, error } = await db.from('weekly_plans').select('id, status, parsed_workouts, created_at')
    .eq('coach_id', COACH_ID).eq('week_start_date', week).is('athlete_id', null)
    .order('created_at', { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  return ((data || []) as Array<{ id: string; status: string | null; parsed_workouts: unknown }>)[0] ?? null;
}

/** GET ?group=N — next week's items for the pack (draft, approved, rejected). Never calls the model. */
export async function listItems(g: Open, group: number): Promise<Response> {
  const week = targetWeek();
  const rows = await readItems(g.db, group, week);
  if (rows === 'missing') return unavailable();
  return listOut(group, week, rows);
}

/**
 * POST { group } — ask the model for next week. The open drafts of an earlier generation for the same pack and
 * week are superseded (approved / rejected items stay). Capped at MAX_GENERATIONS_PER_WEEK per pack-week.
 * A model failure stores nothing.
 */
export async function generateItems(g: Open, group: number): Promise<Response> {
  const { db, caller } = g;
  const week = targetWeek();
  const { data: prior, error: priorErr } = await db.from(WEEK_SUGGESTION_ITEMS_TABLE).select('batch_id')
    .eq('group_number', group).eq('week_start', week);
  if (priorErr) {
    if (isMissingTable(priorErr)) return unavailable();
    throw new Error(priorErr.message);
  }
  if (new Set(((prior || []) as Array<{ batch_id: string }>).map((r) => r.batch_id)).size >= MAX_GENERATIONS_PER_WEEK) {
    return err(429, 'generation_limit', `At most ${MAX_GENERATIONS_PER_WEEK} AI suggestions per pack per week`);
  }
  const existing = await sentWeek(db, week);
  if (existing && SENT.has(String(existing.status))) return err(409, 'week_already_sent', 'That week was already sent; edit it in the plan builder');

  const { weeks } = await loadBasis(db, group, week);
  const history = await loadCoachHistory(db, group);
  if (!weeks.some((w) => w.workouts.length) && history.length === 0) return err(422, 'no_history', 'No past weeks or library workouts to learn from');

  let suggested: AiWeek;
  try {
    suggested = await generateWeek(buildAiPrompt({ group, targetWeek: week, basis: weeks, history }));
  } catch (e) {
    if (e instanceof AiSuggestionError) {
      const status = e.code === 'ai_unavailable' ? 503 : 502;
      return err(status, e.code, e.code === 'ai_invalid_output' ? 'The AI suggestion was not a valid week; nothing was saved. Try again.' : e.message);
    }
    throw e;
  }

  const stamp = new Date().toISOString();
  const { error: supErr } = await db.from(WEEK_SUGGESTION_ITEMS_TABLE).update({ status: 'superseded', updated_at: stamp })
    .eq('group_number', group).eq('week_start', week).eq('status', 'draft');
  if (supErr) throw new Error(supErr.message);
  const batch = randomUUID();
  const rows = suggested.workouts.slice(0, MAX_AI_WORKOUTS).map((w) => ({
    batch_id: batch, group_number: group, week_start: week, day_of_week: w.dayOfWeek,
    workout: toParsedWorkout(w), workout_type: w.workoutType, reason: w.reason?.trim() || null,
    status: 'draft', model: AI_SUGGEST_MODEL, created_by: caller.athleteId ?? null, created_at: stamp, updated_at: stamp,
  }));
  const { error: insErr } = await db.from(WEEK_SUGGESTION_ITEMS_TABLE).insert(rows);
  if (insErr) throw new Error(insErr.message);
  const all = await readItems(db, group, week);
  if (all === 'missing') return unavailable();
  return listOut(group, week, all);
}

/** PATCH /items/:id { action: 'edit', workout } | { action: 'reject' } — a draft only; nothing reaches weekly_plans. */
export async function patchItem(g: Open, id: string, body: unknown): Promise<Response> {
  const { db, caller } = g;
  if (!UUID_RE.test(id)) return err(404, 'not_found', 'Not found');
  const p = parseItemPatch(body);
  if (!p.ok) return err(400, 'bad_request', p.error);
  const stamp = new Date().toISOString();
  const patch = p.action === 'reject'
    ? { status: 'rejected', decided_by: caller.athleteId ?? null, decided_at: stamp, updated_at: stamp }
    : { workout: p.workout, day_of_week: p.workout.dayOfWeek, edited_by: caller.athleteId ?? null, edited_at: stamp, updated_at: stamp };
  const { data, error } = await db.from(WEEK_SUGGESTION_ITEMS_TABLE).update(patch)
    .eq('id', id).eq('status', 'draft').select(COLS).maybeSingle<ItemRow>();
  if (error) {
    if (isMissingTable(error)) return unavailable();
    throw new Error(error.message);
  }
  if (!data) {
    const { data: exists } = await db.from(WEEK_SUGGESTION_ITEMS_TABLE).select('id').eq('id', id).maybeSingle();
    return exists ? err(409, 'not_draft', 'Already decided') : err(404, 'not_found', 'Not found');
  }
  return NextResponse.json({ item: itemOut(data) });
}

/**
 * POST /approve { itemIds } — exactly these draft items, all of one pack and week, are added to that pack's
 * workouts in the week, through the coach save (lib/plans/save-week.ts) as a DRAFT week. Other drafts stay
 * drafts. A week already sent is 409: it is edited in the plan builder. Nothing is pushed, posted or notified.
 */
export async function approveItems(g: Open, body: unknown): Promise<Response> {
  const { db, caller } = g;
  const ids = (body && typeof body === 'object' ? (body as { itemIds?: unknown }).itemIds : null);
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_AI_WORKOUTS * MAX_GENERATIONS_PER_WEEK) return err(400, 'bad_request', 'itemIds must be a non-empty array');
  if (!ids.every((x) => typeof x === 'string' && UUID_RE.test(x))) return err(400, 'bad_request', 'itemIds must be ids');
  const unique = [...new Set(ids as string[])];

  const { data, error } = await db.from(WEEK_SUGGESTION_ITEMS_TABLE).select(COLS).in('id', unique);
  if (error) {
    if (isMissingTable(error)) return unavailable();
    throw new Error(error.message);
  }
  const rows = (data || []) as ItemRow[];
  if (rows.length !== unique.length) return err(404, 'not_found', 'Not found');
  if (rows.some((r) => r.status !== 'draft')) return err(409, 'not_draft', 'Already decided');
  const group = Number(rows[0].group_number);
  const week = String(rows[0].week_start).slice(0, 10);
  if (rows.some((r) => Number(r.group_number) !== group || String(r.week_start).slice(0, 10) !== week)) return err(400, 'mixed_items', 'Approve one pack and week at a time');

  const existing = await sentWeek(db, week);
  if (existing && SENT.has(String(existing.status))) return err(409, 'week_already_sent', 'That week was already sent; edit it in the plan builder');

  // Claim the items first, so two approvals can't both write them.
  const stamp = new Date().toISOString();
  const { data: claimed, error: claimErr } = await db.from(WEEK_SUGGESTION_ITEMS_TABLE)
    .update({ status: 'approved', decided_by: caller.athleteId ?? null, decided_at: stamp, updated_at: stamp })
    .in('id', unique).eq('status', 'draft').select('id');
  if (claimErr) throw new Error(claimErr.message);
  const claimedIds = ((claimed || []) as Array<{ id: string }>).map((r) => String(r.id));
  const release = () => db.from(WEEK_SUGGESTION_ITEMS_TABLE).update({ status: 'draft', decided_by: null, decided_at: null }).in('id', claimedIds);
  if (claimedIds.length !== unique.length) {
    if (claimedIds.length) await release();
    return err(409, 'not_draft', 'Already decided');
  }

  const current = ((workoutPlanForGroup(existing?.parsed_workouts ?? null, group)?.workouts ?? []) as unknown as Record<string, unknown>[]);
  const added = rows.map((r) => r.workout as Record<string, unknown>);
  const combined = [...current, ...added]
    .sort((a, b) => Number(a.dayOfWeek ?? 9) - Number(b.dayOfWeek ?? 9) || Number(a.partIndex ?? 0) - Number(b.partIndex ?? 0));
  const parsed = mergeIntoWeek(existing?.parsed_workouts ?? null, group, combined, 'pack');
  const saved = await saveWeekPlanRow(db, {
    weekStart: week, parsed, status: 'draft', athleteId: null,
    originalInput: existing ? undefined : '[AI week suggestion]', by: caller.athleteId ?? null, kind: 'ai_week_suggestion',
  });
  if (saved.error) {
    await release();
    throw new Error('weekly_plans write failed');
  }
  const planId = String((saved.data as { id?: string } | null)?.id ?? '');
  await db.from(WEEK_SUGGESTION_ITEMS_TABLE).update({ plan_id: planId || null }).in('id', unique);
  return NextResponse.json({ approved: unique.length, planId, weekStart: week, group, status: 'draft' });
}
