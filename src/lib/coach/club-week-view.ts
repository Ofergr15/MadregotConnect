/**
 * The club plan builder's half of the two preview routes (TP #8, F-12):
 *   GET  /api/coach/club-week/copy    — last week's club week, ready to be this week's draft;
 *   POST /api/coach/club-week/insert  — the week the builder holds, with a library workout in a day.
 * Both answer a week and write nothing; the builder saves it through /api/plans as always.
 * Pure shaping only.
 */

import type { GroupedWeeklyPlans, ParsedWeeklyPlan } from '@/lib/ai/types';
import { splitIntoGroups } from '@/lib/ai/splitGroups';

export type Pack = 1 | 2 | 3;
export const PACKS: readonly Pack[] = [1, 2, 3];
export type LibrarySource = 'club' | 'academy';
export type InsertMode = 'add' | 'replace';

export interface CopyPreview {
  fromWeek: string;
  toWeek: string;
  parsed: unknown;
  workouts: number;
  sourceStatus: string;
  targetExists: boolean;
  targetPlanId: string | null;
}

export interface InsertPreview {
  parsed: unknown;
  inserted: Array<Pack | null>;
  skipped: Array<{ pack: Pack | 'all'; reason: string }>;
  name: string;
}

/** One row of the picker, whichever library it came from. */
export interface PickerEntry { id: string; name: string; sub: string | null; pack: number | null }

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v);
const hasWorkouts = (v: unknown): v is ParsedWeeklyPlan => isObj(v) && Array.isArray(v.workouts);

/**
 * The builder's shape (three packs) from what a route answered. A grouped week keeps its
 * packs (a missing pack is an empty one); a flat week is split the way the builder splits
 * a parsed week (splitIntoGroups). Anything else is null.
 */
export function asGrouped(parsed: unknown): GroupedWeeklyPlans | null {
  if (hasWorkouts(parsed)) return splitIntoGroups({ workouts: parsed.workouts });
  if (!isObj(parsed) || !PACKS.some((p) => hasWorkouts(parsed[`group${p}`]))) return null;
  const pack = (p: Pack): ParsedWeeklyPlan => {
    const g = parsed[`group${p}`];
    return hasWorkouts(g) ? { ...(g as ParsedWeeklyPlan) } : { workouts: [] };
  };
  return { group1: pack(1), group2: pack(2), group3: pack(3) };
}

/** Whether any pack already has a session on `dayOfWeek` (then add / replace is asked). */
export function dayHasWorkouts(grouped: GroupedWeeklyPlans | null, dayOfWeek: number): boolean {
  if (!grouped) return false;
  return PACKS.some((p) => grouped[`group${p}` as const].workouts.some((w) => w.dayOfWeek === dayOfWeek));
}

/** "4:30" → 270 sec/km. The route takes 120–900 (2:00–15:00); outside that, or not m:ss, is null. */
export function parsePace(text: string): number | null {
  const m = /^\s*(\d{1,2}):([0-5]\d)\s*$/.exec(text);
  if (!m) return null;
  const sec = Number(m[1]) * 60 + Number(m[2]);
  return sec >= 120 && sec <= 900 ? sec : null;
}

/**
 * The insert route's `thresholds` from the picker's three pace fields: an empty field is
 * left out (that pack gets nothing — never a guessed pace), a bad one makes the whole
 * body invalid so the coach fixes it first.
 */
export function thresholdsBody(fields: Partial<Record<Pack, string>>): { ok: true; thresholds: Record<string, number> } | { ok: false; pack: Pack } {
  const out: Record<string, number> = {};
  for (const p of PACKS) {
    const raw = (fields[p] ?? '').trim();
    if (!raw) continue;
    const sec = parsePace(raw);
    if (sec == null) return { ok: false, pack: p };
    out[String(p)] = sec;
  }
  return { ok: true, thresholds: out };
}

export function insertBody(opts: {
  grouped: GroupedWeeklyPlans | null; dayOfWeek: number; source: LibrarySource; entryId: string;
  thresholds?: Record<string, number>; mode: InsertMode;
}): Record<string, unknown> {
  return {
    parsed: opts.grouped ?? {},
    dayOfWeek: opts.dayOfWeek,
    source: opts.source,
    entryId: opts.entryId,
    ...(opts.source === 'academy' ? { thresholds: opts.thresholds ?? {} } : {}),
    mode: opts.mode,
  };
}

export function copyKey(weekStart: string): string {
  return `/api/coach/club-week/copy?toWeek=${encodeURIComponent(weekStart)}`;
}

/** The two libraries' list answers as picker rows. Unknown shapes are an empty list. */
export function clubEntries(body: unknown): PickerEntry[] {
  const items = isObj(body) && Array.isArray(body.items) ? (body.items as Raw[]) : [];
  return items.filter((i) => typeof i.id === 'string').map((i) => ({
    id: String(i.id),
    name: String(i.name ?? ''),
    sub: typeof i.distanceKm === 'number' ? `${i.distanceKm}` : null,
    pack: typeof i.group === 'number' ? i.group : null,
  }));
}

export function academyEntries(body: unknown): PickerEntry[] {
  const items = isObj(body) && Array.isArray(body.entries) ? (body.entries as Raw[]) : [];
  return items.filter((i) => typeof i.id === 'string').map((i) => ({
    id: String(i.id), name: String(i.name ?? ''), sub: typeof i.kind === 'string' ? i.kind : null, pack: null,
  }));
}

/** A refusal in the screen's words. */
export type ToolError = 'off' | 'noSourceWeek' | 'libraryOff' | 'notFound' | 'notSetUp' | 'noThreshold' | 'staffOnly' | 'invalid' | 'failed';

export function toolErrorKey(status: number, error?: unknown): ToolError {
  if (error === 'no-source-week') return 'noSourceWeek';
  if (error === 'library-off') return 'libraryOff';
  if (error === 'not-found') return 'notFound';
  if (error === 'not-set-up') return 'notSetUp';
  if (error === 'no-threshold' || status === 422) return 'noThreshold';
  if (status === 404) return 'off';
  if (status === 401 || status === 403) return 'staffOnly';
  if (status === 400 || status === 413) return 'invalid';
  return 'failed';
}
