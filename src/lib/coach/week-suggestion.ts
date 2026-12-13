/**
 * Week suggestions (Roi 12.12 item 12, option a; native r-ai-suggest; flag `ai_week_suggest`, default off).
 * Contract: docs/native-contracts/coach-week-suggestion.md.
 *
 * "הצעה לשבוע הבא" for one pack: a DRAFT of next week, built deterministically — no LLM — from the pack's
 * last 4 sent weeks of `weekly_plans` and how much of each the pack completed (`activity_plan_matches`).
 * The coach edits it and approves; only the approve writes `weekly_plans` (through the coach-save path),
 * and it lands there as a draft week the coach sends as usual. Runners never read a suggestion.
 *
 * The rule (pure, here):
 *  - candidate weeks = the 4 plan weeks before the target week that have workouts for this pack;
 *  - each week's completion = matched sessions ÷ (sessions × the pack's active members), capped at 100;
 *  - the template = the most recent week at ≥ 70% completion (a week with no members to measure counts
 *    as unknown and qualifies); none → the best-completed week;
 *  - the draft = the template's workouts with the copy-specific fields stripped (keys, published
 *    artifacts, auto-fix notes) — the save re-derives workoutKey and the matcher hints.
 */
import type { ParsedWorkout } from '@/lib/ai/types';

export const WEEK_SUGGEST_FEATURE = 'ai_week_suggest' as const;
export const WEEK_SUGGESTIONS_TABLE = 'week_suggestions';
export const BASIS_WEEKS = 4;
export const GOOD_COMPLETION_PCT = 70;
export const MAX_WORKOUTS = 21;
export const MAX_BODY_BYTES = 100_000;

export type SuggestionStatus = 'draft' | 'approved';
/** 'club' = the source weeks were one club-wide list (lane paces in the notation); 'pack' = this pack's part of a grouped week. */
export type SourceShape = 'club' | 'pack';

export interface BasisWeek {
  weekStart: string;
  workouts: ParsedWorkout[];
  /** 0–100, or null when there was nobody to measure. */
  completionPct: number | null;
}

export interface SuggestionBasis {
  weeks: number;
  completionPct: number | null;
  sourceWeek: string | null;
  shape: SourceShape;
}

/** Fields that belong to one week's copy of a workout, never carried into a new week. */
const COPY_KEYS = new Set(['workoutKey', 'originalKey', 'clipboardImageUrl', 'clipboardText', 'autoFixes', 'paceAdjust', 'daySession']);

export function draftWorkout(w: ParsedWorkout): Record<string, unknown> {
  return Object.fromEntries(Object.entries(w).filter(([k, v]) => !COPY_KEYS.has(k) && v !== undefined));
}

const hasSteps = (w: ParsedWorkout | null | undefined) => !!w && Array.isArray(w.steps) && w.steps.length > 0;

/** Sessions of a week that count for completion: workouts with steps, not optional, one per workoutKey. */
export function sessionKeys(workouts: ParsedWorkout[]): string[] {
  const keys = new Set<string>();
  for (const w of workouts) if (hasSteps(w) && !w.optional && w.workoutKey) keys.add(w.workoutKey);
  return [...keys];
}

export function completionPct(matched: number, sessions: number, members: number): number | null {
  if (sessions <= 0 || members <= 0) return null;
  return Math.min(100, Math.round((1000 * matched) / (sessions * members)) / 10);
}

/** Pick the template week (input newest first). Null when no week has a workout. */
export function pickTemplate(weeks: BasisWeek[]): BasisWeek | null {
  const withWork = weeks.filter((w) => w.workouts.some(hasSteps));
  if (withWork.length === 0) return null;
  const good = withWork.find((w) => w.completionPct === null || w.completionPct >= GOOD_COMPLETION_PCT);
  if (good) return good;
  return withWork.reduce((best, w) => ((w.completionPct ?? -1) > (best.completionPct ?? -1) ? w : best));
}

/** The draft and its basis, or null when there is nothing to build from. Pure and deterministic. */
export function buildSuggestion(weeks: BasisWeek[], shape: SourceShape): { workouts: Record<string, unknown>[]; basis: SuggestionBasis } | null {
  const template = pickTemplate(weeks);
  if (!template) return null;
  const used = weeks.filter((w) => w.workouts.some(hasSteps));
  const measured = used.map((w) => w.completionPct).filter((p): p is number => p !== null);
  const workouts = template.workouts
    .filter(hasSteps)
    .map(draftWorkout)
    .sort((a, b) => Number(a.dayOfWeek ?? 9) - Number(b.dayOfWeek ?? 9) || Number(a.partIndex ?? 0) - Number(b.partIndex ?? 0));
  return {
    workouts,
    basis: {
      weeks: used.length,
      completionPct: measured.length ? Math.round((10 * measured.reduce((a, b) => a + b, 0)) / measured.length) / 10 : null,
      sourceWeek: template.weekStart,
      shape,
    },
  };
}

/**
 * The coach's PUT body: `{ workouts: [...] }`, each a workout dictionary with a day 0–6 and a name.
 * Everything else the screen didn't edit comes back as the server sent it, so it is kept as is.
 */
export function parseWorkoutsBody(body: unknown): { ok: true; workouts: Record<string, unknown>[] } | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { workouts?: unknown }).workouts)) return { ok: false, error: 'workouts must be an array' };
  const list = (body as { workouts: unknown[] }).workouts;
  if (list.length > MAX_WORKOUTS) return { ok: false, error: `at most ${MAX_WORKOUTS} workouts` };
  if (JSON.stringify(list).length > MAX_BODY_BYTES) return { ok: false, error: 'workouts too large' };
  for (const w of list) {
    if (!w || typeof w !== 'object' || Array.isArray(w)) return { ok: false, error: 'each workout must be an object' };
    const o = w as Record<string, unknown>;
    if (!Number.isInteger(o.dayOfWeek) || (o.dayOfWeek as number) < 0 || (o.dayOfWeek as number) > 6) return { ok: false, error: 'dayOfWeek must be 0–6' };
    const name = typeof o.workoutName === 'string' ? o.workoutName : o.name;
    if (typeof name !== 'string' || !name.trim() || name.length > 200) return { ok: false, error: 'each workout needs a name (≤200)' };
    if (o.steps !== undefined && !Array.isArray(o.steps)) return { ok: false, error: 'steps must be an array' };
  }
  return { ok: true, workouts: list as Record<string, unknown>[] };
}

/**
 * The club week after the approve: this pack's workouts placed into the week's `parsed_workouts`.
 *  - grouped week (group1..3) → only `group<N>` is replaced; the other packs are untouched;
 *  - one club-wide list + a club-shaped draft → the list is the draft (all packs shared it already);
 *  - one club-wide list + a pack-shaped draft → split: the other packs keep the list, pack N gets the draft;
 *  - no week yet → club-shaped: the list; pack-shaped: grouped, the other packs empty.
 */
export function mergeIntoWeek(existing: unknown, group: number, workouts: Record<string, unknown>[], shape: SourceShape): Record<string, unknown> {
  const e = (existing && typeof existing === 'object' ? existing : null) as Record<string, unknown> | null;
  const listOf = (v: unknown) => (v && typeof v === 'object' && Array.isArray((v as { workouts?: unknown }).workouts) ? (v as { workouts: unknown[] }).workouts : null);
  const grouped = !!e && [1, 2, 3].some((g) => listOf(e[`group${g}`]));
  if (grouped) {
    const out: Record<string, unknown> = { ...e };
    for (const g of [1, 2, 3]) out[`group${g}`] = g === group ? { workouts } : { workouts: listOf(e![`group${g}`]) ?? [] };
    return out;
  }
  const flat = e ? listOf(e) : null;
  if (shape === 'club') return { workouts };
  const others = flat ?? [];
  return Object.fromEntries([1, 2, 3].map((g) => [`group${g}`, { workouts: g === group ? workouts : others }]));
}

export interface SuggestionRow {
  id: string;
  group_number: number;
  week_start: string;
  workouts: unknown;
  basis: unknown;
  status: SuggestionStatus;
}

/** The `suggestion` object the app decodes (WSParse.suggestion). */
export function suggestionOut(r: SuggestionRow) {
  const b = (r.basis && typeof r.basis === 'object' ? r.basis : {}) as Partial<SuggestionBasis>;
  return {
    id: String(r.id),
    group: Number(r.group_number),
    weekStart: String(r.week_start).slice(0, 10),
    workouts: Array.isArray(r.workouts) ? r.workouts : [],
    basis: {
      weeks: typeof b.weeks === 'number' ? b.weeks : 0,
      completionPct: typeof b.completionPct === 'number' ? b.completionPct : null,
      sourceWeek: b.sourceWeek ?? null,
    },
  };
}
