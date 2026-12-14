/**
 * AI week suggestions (owner item 15, flag `ai_week_suggest_llm`, default off; migration 419).
 * Contract: docs/native-contracts/coach-ai-week-suggestion.md.
 *
 * Next week's workouts for ONE pack, suggested by claude-haiku-4-5 from
 *  - the pack's last 4 sent club weeks and how much of each the pack completed — the same basis the
 *    deterministic suggestion uses (`loadBasis` in week-suggestion-server.ts: youth excluded, fails closed);
 *  - the coach's own history: the club's workout library (T122, `workout_library`), this pack's rows and the
 *    club-wide ones, only those that came from a club week (never a trainee's personal week).
 *
 * Every suggested workout is its own DRAFT ITEM (`week_suggestion_items`), staff only. The coach approves,
 * edits or rejects each one; only the approved items are written into `weekly_plans`, through the coach save
 * (lib/plans/save-week.ts), as a draft week the coach then sends as usual. Nothing here pushes, posts or syncs.
 *
 * This file is pure: the output schema, the prompt, the conversion into the club's ParsedWorkout shape and
 * the PATCH body check. The reads and writes are in ai-week-suggestion-server.ts.
 */
import { z } from 'zod';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { LIBRARY_TYPES } from '@/lib/workouts/library';
import type { BasisWeek } from './week-suggestion';

export const AI_WEEK_SUGGEST_FEATURE = 'ai_week_suggest_llm' as const;
export const WEEK_SUGGESTION_ITEMS_TABLE = 'week_suggestion_items';
/** The owner's choice (14.12). */
export const AI_SUGGEST_MODEL = 'claude-haiku-4-5' as const;
export const AI_MAX_TOKENS = 4000;
/** Generations per pack per target week — each one costs a model call. */
export const MAX_GENERATIONS_PER_WEEK = 5;
export const MAX_AI_WORKOUTS = 10;
/** Library workouts sent as the coach's history (newest first). */
export const HISTORY_LIBRARY_ITEMS = 30;

export type ItemStatus = 'draft' | 'approved' | 'rejected' | 'superseded';

// ── the model's output ──────────────────────────────────────────────────────────────────────────────

const STEP_TYPES = ['warmup', 'interval', 'rest', 'recovery', 'cooldown', 'active'] as const;
const ZONES = ['easy', 'threshold', 'interval', 'tempo', 'sprint', 'marathon_pace'] as const;
/** sec/km bounds: 2:00–15:00. Anything outside is not a running pace. */
const Pace = z.number().int().min(120).max(900);

const BaseStep = {
  type: z.enum(STEP_TYPES),
  durationType: z.enum(['distance', 'time', 'open']),
  /** metres for distance (≤ 50 km), seconds for time (≤ 5 h). */
  durationValue: z.number().positive().max(50_000).optional(),
  targetType: z.enum(['pace', 'no_target']),
  targetZone: z.enum(ZONES).optional(),
  targetPaceMinPerKm: Pace.optional(),
  targetPaceMaxPerKm: Pace.optional(),
  notes: z.string().max(200).optional(),
};
const SubStep = z.object(BaseStep);
const Step = z.object({
  ...BaseStep,
  repeatCount: z.number().int().min(2).max(40).optional(),
  repeatSteps: z.array(SubStep).min(1).max(6).optional(),
});

export const AiWorkoutSchema = z.object({
  dayOfWeek: z.number().int().min(0).max(6),
  name: z.string().min(1).max(120),
  workoutType: z.enum(LIBRARY_TYPES),
  /** One short line for the coach: why this session, from the history. Never shown to runners. */
  reason: z.string().max(300).optional(),
  steps: z.array(Step).min(1).max(15),
});
export const AiWeekSchema = z.object({
  workouts: z.array(AiWorkoutSchema).min(1).max(MAX_AI_WORKOUTS),
});
export type AiWorkout = z.infer<typeof AiWorkoutSchema>;
export type AiWeek = z.infer<typeof AiWeekSchema>;

export class AiSuggestionError extends Error {
  constructor(readonly code: 'ai_invalid_output' | 'ai_unavailable' | 'ai_failed', message: string) {
    super(message);
    this.name = 'AiSuggestionError';
  }
}

/** A step is consistent: a duration where the type needs one, a pace range that reads fast → slow, a repeat with its steps. */
function stepProblem(s: z.infer<typeof SubStep> & { repeatCount?: number; repeatSteps?: unknown[] }): string | null {
  if (s.durationType !== 'open' && !s.durationValue && !s.repeatSteps) return 'a distance/time step without a value';
  if (s.durationType === 'distance' && s.durationValue && s.durationValue < 50) return 'a distance under 50 m';
  if (s.targetType === 'pace' && !s.targetPaceMinPerKm && !s.targetPaceMaxPerKm) return 'a pace step without a pace';
  if (s.targetPaceMinPerKm && s.targetPaceMaxPerKm && s.targetPaceMinPerKm > s.targetPaceMaxPerKm) return 'a pace range slower → faster';
  if ((s.repeatCount == null) !== (s.repeatSteps == null)) return 'repeatCount without repeatSteps (or the reverse)';
  return null;
}

/**
 * The model's reply text → a validated week, or AiSuggestionError('ai_invalid_output'). Structured output
 * already constrains the shape; this re-checks it (the bounds, the step logic), so a bad reply is a clean
 * error and never a half-stored draft.
 */
export function parseAiWeek(text: string): AiWeek {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '').trim());
  } catch {
    throw new AiSuggestionError('ai_invalid_output', 'The model did not return JSON');
  }
  const parsed = AiWeekSchema.safeParse(raw);
  if (!parsed.success) throw new AiSuggestionError('ai_invalid_output', `The model's week did not validate: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  for (const w of parsed.data.workouts) {
    if (!w.name.trim()) throw new AiSuggestionError('ai_invalid_output', 'A workout without a name');
    for (const s of w.steps) {
      const p = stepProblem(s) ?? (s.repeatSteps ?? []).map((r) => stepProblem(r)).find(Boolean) ?? null;
      if (p) throw new AiSuggestionError('ai_invalid_output', `"${w.name}": ${p}`);
    }
  }
  return parsed.data;
}

const fmtPace = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

function toStep(s: z.infer<typeof Step>, order: number): WorkoutStep {
  const out: WorkoutStep = { order, type: s.type, durationType: s.durationType, targetType: s.targetType };
  if (s.durationValue) out.durationValue = Math.round(s.durationValue);
  if (s.targetZone) out.targetZone = s.targetZone;
  const fast = s.targetPaceMinPerKm ?? s.targetPaceMaxPerKm;
  const slow = s.targetPaceMaxPerKm ?? s.targetPaceMinPerKm;
  if (s.targetType === 'pace' && fast && slow) {
    out.targetPaceMinPerKm = fast;
    out.targetPaceMaxPerKm = slow;
  }
  // The pace target is prose in this club (CLAUDE.md "four engines"): the graders read it from the notes.
  const paceText = s.targetType === 'pace' && fast && slow ? (fast === slow ? fmtPace(fast) : `${fmtPace(fast)}-${fmtPace(slow)}`) : '';
  const notes = [paceText, s.notes?.trim()].filter(Boolean).join(' ');
  if (notes) out.notes = notes;
  if (s.repeatCount && s.repeatSteps) {
    out.repeatCount = s.repeatCount;
    out.repeatSteps = s.repeatSteps.map((r, i) => toStep(r, i + 1));
  }
  return out;
}

/** One AI workout → the club's ParsedWorkout (this pack's paces in the main pace fields). */
export function toParsedWorkout(w: AiWorkout): ParsedWorkout {
  return {
    dayOfWeek: w.dayOfWeek,
    name: w.name,
    workoutName: w.name,
    steps: w.steps.map((s, i) => toStep(s, i + 1)),
  };
}

// ── the prompt ──────────────────────────────────────────────────────────────────────────────────────

/** This pack's pace on a step: a flat club week carries pack 2/3 in group2Pace/group3Pace. */
function lanePace(s: WorkoutStep, group: number): { min?: number; max?: number } {
  const lane = group === 2 ? s.group2Pace : group === 3 ? s.group3Pace : undefined;
  if (lane && (lane.min || lane.max)) return { min: lane.min || undefined, max: lane.max || undefined };
  return { min: s.targetPaceMinPerKm, max: s.targetPaceMaxPerKm };
}

function describeStep(s: WorkoutStep, group: number): string {
  const len = s.durationType === 'distance' && s.durationValue ? `${s.durationValue}m`
    : s.durationType === 'time' && s.durationValue ? `${s.durationValue}s` : 'open';
  const p = lanePace(s, group);
  const pace = p.min || p.max ? ` @${fmtPace((p.min || p.max)!)}${p.max && p.min && p.max !== p.min ? `-${fmtPace(p.max)}` : ''}` : '';
  const body = `${s.type} ${len}${pace}`;
  if (s.repeatCount && s.repeatSteps?.length) return `${s.repeatCount}x(${s.repeatSteps.map((r) => describeStep(r, group)).join(' + ')})`;
  return body;
}

/**
 * One line per workout: day, name, steps with this pack's paces. Only training content — no athlete,
 * no description or free notes (they can carry names), no heart rate.
 */
export function describeWorkout(w: ParsedWorkout, group: number): string {
  const steps = (w.steps || []).map((s) => describeStep(s, group)).join('; ');
  return `day ${w.dayOfWeek}: ${(w.workoutName || w.name || '').slice(0, 120)} — ${steps}`;
}

export interface HistoryItem {
  name: string;
  workoutType: string;
  workout: ParsedWorkout;
}

export const AI_SYSTEM_PROMPT = `You are an assistant to the head coach of a running club. You draft next week's training for ONE pace group ("pack") from the pack's recent weeks and the coach's own workout library.
Rules:
- Draft a week in the coach's own style: reuse the coach's session types, structures and paces; progress or ease off gently based on how much of each recent week the pack completed (low completion → do not increase load).
- Days are 0=Sunday … 6=Saturday. Keep the pack's usual training days and rest days.
- Paces are seconds per km FOR THIS PACK (targetPaceMinPerKm = faster end, targetPaceMaxPerKm = slower end). Never faster than the fastest pace this pack ran in the history.
- Distances in metres, times in seconds. A repeated rep + recovery is ONE step with repeatCount and repeatSteps.
- workoutType is one of: ${LIBRARY_TYPES.join(', ')}.
- reason: one short sentence for the coach about why this session (Hebrew, gender-neutral).
- Workout names in Hebrew, like the history.
Return only the JSON object.`;

/** The user turn. Deterministic for the same input (stable order), so it is cache-friendly and testable. */
export function buildAiPrompt(input: { group: number; targetWeek: string; basis: BasisWeek[]; history: HistoryItem[] }): string {
  const lines: string[] = [`Pack: ${input.group} (1 = fastest, 3 = slowest). Week to plan: starts Sunday ${input.targetWeek}.`, '', 'Recent weeks of this pack (newest first):'];
  if (input.basis.length === 0) lines.push('(none)');
  for (const wk of input.basis) {
    lines.push(`Week ${wk.weekStart} — completed by the pack: ${wk.completionPct == null ? 'unknown' : `${wk.completionPct}%`}`);
    const ws = [...wk.workouts].filter((w) => w.steps?.length).sort((a, b) => a.dayOfWeek - b.dayOfWeek || (a.partIndex ?? 0) - (b.partIndex ?? 0));
    for (const w of ws) lines.push(`  ${describeWorkout(w, input.group)}`);
  }
  lines.push('', "The coach's workout library (sessions the coach has used before, newest first):");
  if (input.history.length === 0) lines.push('(none)');
  for (const h of input.history) lines.push(`  [${h.workoutType}] ${describeWorkout(h.workout, input.group).replace(/^day \d+: /, '')}`);
  lines.push('', `Draft next week for pack ${input.group}: at most ${MAX_AI_WORKOUTS} workouts.`);
  return lines.join('\n');
}

// ── the coach's edit ────────────────────────────────────────────────────────────────────────────────

/**
 * PATCH body: `{ action: 'reject' }` or `{ action: 'edit', workout }` where `workout` is the club's
 * workout dictionary (dayOfWeek 0–6, a name, steps). The edited workout is validated the same way the
 * deterministic suggestion's PUT is.
 */
export function parseItemPatch(body: unknown):
  | { ok: true; action: 'reject' }
  | { ok: true; action: 'edit'; workout: Record<string, unknown> }
  | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'body must be an object' };
  const b = body as { action?: unknown; workout?: unknown };
  if (b.action === 'reject') return { ok: true, action: 'reject' };
  if (b.action !== 'edit') return { ok: false, error: "action must be 'edit' or 'reject'" };
  const w = b.workout;
  if (!w || typeof w !== 'object' || Array.isArray(w)) return { ok: false, error: 'workout must be an object' };
  if (JSON.stringify(w).length > 20_000) return { ok: false, error: 'workout too large' };
  const o = w as Record<string, unknown>;
  if (!Number.isInteger(o.dayOfWeek) || (o.dayOfWeek as number) < 0 || (o.dayOfWeek as number) > 6) return { ok: false, error: 'dayOfWeek must be 0–6' };
  const name = typeof o.workoutName === 'string' ? o.workoutName : o.name;
  if (typeof name !== 'string' || !name.trim() || name.length > 200) return { ok: false, error: 'the workout needs a name (≤200)' };
  if (!Array.isArray(o.steps) || o.steps.length === 0) return { ok: false, error: 'steps must be a non-empty array' };
  return { ok: true, action: 'edit', workout: o };
}

// ── the response ────────────────────────────────────────────────────────────────────────────────────

export interface ItemRow {
  id: string;
  batch_id: string;
  group_number: number;
  week_start: string;
  workout: unknown;
  workout_type: string | null;
  reason: string | null;
  status: ItemStatus;
  plan_id: string | null;
  edited_at: string | null;
}

export function itemOut(r: ItemRow) {
  const w = (r.workout && typeof r.workout === 'object' ? r.workout : {}) as Record<string, unknown>;
  return {
    id: String(r.id),
    batchId: String(r.batch_id),
    group: Number(r.group_number),
    weekStart: String(r.week_start).slice(0, 10),
    dayOfWeek: Number(w.dayOfWeek ?? 0),
    workout: w,
    workoutType: r.workout_type ?? null,
    reason: r.reason ?? null,
    status: r.status,
    edited: !!r.edited_at,
    planId: r.plan_id ?? null,
  };
}
