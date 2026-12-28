// ── The workout builder's model ─────────────────────────────────────────────────
//
// The builder (components/WorkoutEditor.tsx) lets a coach drag any step to any place:
// between two steps, into a repeat block, out of one. The parse is not always shaped
// the way the coach meant — week 11.10's hills came back with the "4 דק׳ בין סטים" rest
// as the last sub-step of the 3× block, so the watch played it three times — and the
// old editor could only append at the end, so there was no way to put it right.
//
// Everything that decides WHERE a step goes lives here, with no React in it: a step
// is addressed by a draft-only `_id` (positions shift under a drag; ids don't), a drop
// target is a `Slot`, and `stripIds` turns the draft back into plain WorkoutSteps.

import type { AutoFix, GroupPace, WorkoutStep } from '@/lib/ai/types';

/** `_from`: the id of the step this one is a copy of. */
export type DraftStep = Omit<WorkoutStep, 'repeatSteps'> & { _id: string; _from?: string; repeatSteps?: DraftStep[] };

/** `top` = a gap in the workout's own list; `in` = a gap inside one repeat block. */
export type Slot = { kind: 'top'; index: number } | { kind: 'in'; repeatId: string; index: number };

let seq = 0;
export const newId = (): string => `st${++seq}`;

export const isRepeat = (s: Pick<WorkoutStep, 'repeatCount' | 'repeatSteps'>): boolean =>
  s.repeatCount !== undefined && Array.isArray(s.repeatSteps);

export function withIds(steps: WorkoutStep[]): DraftStep[] {
  return steps.map((s) => ({
    ...s,
    _id: newId(),
    repeatSteps: s.repeatSteps ? withIds(s.repeatSteps) : undefined,
  })) as DraftStep[];
}

/**
 * Back to what the plan stores: ids dropped, `order` renumbered 1..n at each level,
 * and a repeat's own type/duration mirrored from its first sub-step — the parser
 * writes repeat parents that way and the readers that summarise a block from the
 * parent (not its children) keep working.
 */
export function stripIds(steps: DraftStep[]): WorkoutStep[] {
  return steps.map((s, i) => {
    const { _id, _from, repeatSteps, ...rest } = s;
    void _id; void _from;
    const out: WorkoutStep = { ...rest, order: i + 1 };
    if (repeatSteps) {
      out.repeatSteps = stripIds(repeatSteps);
      const first = out.repeatSteps[0];
      if (first) {
        out.type = first.type;
        out.durationType = first.durationType;
        out.durationValue = first.durationValue;
      }
    } else {
      delete out.repeatSteps;
    }
    return out;
  });
}

/** Where an edited step was when the editor opened (index path; null = it is new), and the same for its sub-steps. */
export interface StepOrigin { from: number[] | null; inner?: StepOrigin[] }

export function originsOf(base: DraftStep[], steps: DraftStep[]): StepOrigin[] {
  const paths = new Map<string, number[]>();
  const walk = (list: DraftStep[], at: number[]) => list.forEach((s, i) => {
    paths.set(s._id, [...at, i]);
    if (s.repeatSteps) walk(s.repeatSteps, [...at, i]);
  });
  walk(base, []);
  const of = (list: DraftStep[]): StepOrigin[] => list.map((s) => ({
    from: paths.get(s._from ?? s._id) ?? null, ...(s.repeatSteps ? { inner: of(s.repeatSteps) } : {}),
  }));
  return of(steps);
}

export interface Located { list: DraftStep[]; index: number; parent?: DraftStep }

export function locate(steps: DraftStep[], id: string): Located | null {
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s._id === id) return { list: steps, index: i };
    if (s.repeatSteps) {
      const j = s.repeatSteps.findIndex((c) => c._id === id);
      if (j >= 0) return { list: s.repeatSteps, index: j, parent: s };
    }
  }
  return null;
}

function slotList(steps: DraftStep[], slot: Slot): DraftStep[] | null {
  if (slot.kind === 'top') return steps;
  const rep = steps.find((s) => s._id === slot.repeatId);
  return rep?.repeatSteps ?? null;
}

/** A repeat emptied by a drag or a delete has nothing left to repeat — it goes. */
export function dropEmptyRepeats(steps: DraftStep[]): DraftStep[] {
  return steps.filter((s) => !s.repeatSteps || s.repeatSteps.length > 0);
}

/**
 * Move a step to a slot. Returns a new array (the input is not touched) or `null`
 * when the move is not allowed or changes nothing: a repeat block cannot go inside
 * another repeat (Garmin has one level), and dropping a step on its own gap is a no-op.
 *
 * The target index is resolved against the step that sits AT the slot before the
 * source is lifted out, so taking the source out of the same list cannot shift where
 * it lands.
 */
export function moveStep(steps: DraftStep[], id: string, slot: Slot): DraftStep[] | null {
  const next = structuredClone(steps);
  const src = locate(next, id);
  const dst = slotList(next, slot);
  if (!src || !dst) return null;
  const item = src.list[src.index];
  if (slot.kind === 'in' && (item.repeatSteps || slot.repeatId === item._id)) return null;
  const anchor = dst[slot.index];
  if (anchor === item) return null;
  if (anchor === undefined && dst === src.list && src.index === dst.length - 1) return null;
  src.list.splice(src.index, 1);
  let at = anchor ? dst.indexOf(anchor) : dst.length;
  if (at < 0) at = dst.length;
  dst.splice(at, 0, item);
  return dropEmptyRepeats(next);
}

/** Put a new step (or a whole new repeat block) at a slot. */
export function insertAt(steps: DraftStep[], item: DraftStep, slot: Slot): DraftStep[] | null {
  const next = structuredClone(steps);
  const dst = slotList(next, slot);
  if (!dst) return null;
  if (slot.kind === 'in' && item.repeatSteps) return null;
  dst.splice(Math.min(slot.index, dst.length), 0, item);
  return next;
}

export function removeStep(steps: DraftStep[], id: string): DraftStep[] {
  const next = structuredClone(steps);
  const at = locate(next, id);
  if (at) at.list.splice(at.index, 1);
  return dropEmptyRepeats(next);
}

export function updateStep(steps: DraftStep[], id: string, patch: (s: DraftStep) => DraftStep): DraftStep[] {
  const next = structuredClone(steps);
  const at = locate(next, id);
  if (at) at.list[at.index] = patch(at.list[at.index]);
  return next;
}

/** A copy right after the original, with fresh ids all the way down. */
export function duplicateStep(steps: DraftStep[], id: string): { steps: DraftStep[]; newId: string } | null {
  const next = structuredClone(steps);
  const at = locate(next, id);
  if (!at) return null;
  const copy = structuredClone(at.list[at.index]);
  const reId = (s: DraftStep) => { s._from = s._from ?? s._id; s._id = newId(); s.repeatSteps?.forEach(reId); };
  reId(copy);
  at.list.splice(at.index + 1, 0, copy);
  return { steps: next, newId: copy._id };
}

/** "פירוק החזרות": the block's sub-steps, once, in its place. */
export function unwrapRepeat(steps: DraftStep[], id: string): DraftStep[] {
  const next = structuredClone(steps);
  const i = next.findIndex((s) => s._id === id);
  if (i < 0 || !next[i].repeatSteps) return next;
  next.splice(i, 1, ...next[i].repeatSteps!);
  return next;
}

// ── auto-fix paths ───────────────────────────────────────────────────────────────
// An AutoFix names its step by index path (workout.steps[i].repeatSteps[j]). Once
// steps can move, a stale path would point the import's "undo this fix" at whatever
// step now sits there. So the paths are re-derived from the step's identity: the
// fix follows its step, and a fix whose step was deleted is dropped.

function pathOf(steps: DraftStep[], id: string): number[] | null {
  const at = locate(steps, id);
  if (!at) return null;
  if (!at.parent) return [at.index];
  return [steps.indexOf(at.parent), at.index];
}

function idAt(steps: DraftStep[], path: number[]): string | null {
  let s: DraftStep | undefined = steps[path[0]];
  for (const p of path.slice(1)) s = s?.repeatSteps?.[p];
  return s?._id ?? null;
}

export function remapAutoFixes(fixes: AutoFix[] | undefined, before: DraftStep[], after: DraftStep[]): AutoFix[] | undefined {
  if (!fixes) return fixes;
  const out: AutoFix[] = [];
  for (const f of fixes) {
    const id = idAt(before, f.stepPath);
    const path = id ? pathOf(after, id) : null;
    if (path) out.push({ ...f, stepPath: path });
  }
  return out;
}

// ── typed numbers ────────────────────────────────────────────────────────────────
// Every number in the builder can be typed as well as nudged, because the program
// has values no − / + lands on (1.2 ק״מ, 2:45). The unit the coach picked next to the
// field decides what a bare number means.

export type DistanceUnit = 'km' | 'm';
export type TimeUnit = 'min' | 'sec';

const num = (t: string): number => parseFloat(t.trim().replace(',', '.'));

/** "1.2" km → 1200, "1,5" km → 1500, "400" m → 400. Not a positive number → null. */
export function parseDistance(text: string, unit: DistanceUnit): number | null {
  const n = num(text);
  if (!(n > 0) || !Number.isFinite(n)) return null;
  return Math.round(unit === 'km' ? n * 1000 : n);
}

/**
 * "1:30" → 90 in any unit; a bare "2.5" in min → 150, "45" in sec → 45. Also "1:05:00".
 * "1:75" is no time (it was read as 2:15); "0:90" is ninety seconds, as coaches write it.
 */
export function parseTime(text: string, unit: TimeUnit): number | null {
  const t = text.trim();
  const hms = t.match(/^(\d{1,2}):(\d{1,2}):(\d{2})$/);
  if (hms) return +hms[2] > 59 || +hms[3] > 59 ? null : +hms[1] * 3600 + +hms[2] * 60 + +hms[3];
  const ms = t.match(/^(\d{1,3}):(\d{1,2})$/);
  if (ms) return +ms[1] > 0 && +ms[2] > 59 ? null : +ms[1] * 60 + +ms[2] || null;
  const n = num(t);
  if (!(n > 0) || !Number.isFinite(n)) return null;
  return Math.round(unit === 'min' ? n * 60 : n);
}

/**
 * A pace per km, the way runners type it: "4:12", "4.12" and "412" are all 4:12.
 * Anything outside 2:00–10:00 /km is a typo, not a pace.
 */
export function parsePace(text: string): number | null {
  const t = text.trim().replace(',', '.');
  const m = t.match(/^(\d{1,2})[:.](\d{1,2})$/) ?? t.match(/^(\d)(\d{2})$/);
  if (!m) return null;
  const sec = m[2].length === 1 ? +m[2] * 10 : +m[2];
  if (sec > 59) return null;
  const v = +m[1] * 60 + sec;
  return v >= 120 && v <= 600 ? v : null;
}

export const defaultDistanceUnit = (meters: number): DistanceUnit => (meters >= 1000 ? 'km' : 'm');
export const defaultTimeUnit = (sec: number): TimeUnit => (sec < 60 ? 'sec' : 'min');

const pad = (n: number) => n.toString().padStart(2, '0');
export function mmss(sec: number): string {
  const s = Math.round(sec);
  if (s >= 3600) return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

/** The text in the duration box, in the unit shown beside it. */
export function durationBoxText(step: Pick<WorkoutStep, 'durationType' | 'durationValue'>, unit: DistanceUnit | TimeUnit): string {
  const v = step.durationValue ?? 0;
  if (step.durationType === 'distance') return unit === 'km' ? String(+(v / 1000).toFixed(3)) : String(v);
  return unit === 'sec' ? String(v) : mmss(v);
}

/** − / + step size: small values move in small steps. */
export function durationNudge(step: Pick<WorkoutStep, 'durationType' | 'durationValue'>, unit: DistanceUnit | TimeUnit): number {
  const v = step.durationValue ?? 0;
  if (step.durationType === 'distance') return unit === 'km' ? 100 : v < 1000 ? 50 : 100;
  if (unit === 'sec' || v < 60) return 5;
  return v < 600 ? 15 : 60;
}

// ── the structure chart ─────────────────────────────────────────────────────────

const DEFAULT_PACE: Record<string, number> = { warmup: 315, active: 285, interval: 230, recovery: 330, cooldown: 320, rest: 0 };

/** Seconds a step takes, for drawing only: distance at its pace, a lap press as a guess. */
export function chartSeconds(s: WorkoutStep): number {
  if (s.durationType === 'time') return s.durationValue || 60;
  if (s.durationType === 'distance') return ((s.durationValue || 400) / 1000) * (s.targetPaceMinPerKm || DEFAULT_PACE[s.type] || 300);
  return s.type === 'rest' || s.type === 'recovery' ? 60 : 120;
}

/** Bar height 0..1: a rest sits low, an interval with no pace stands tall, otherwise by pace. */
export function chartIntensity(s: WorkoutStep): number {
  if (s.type === 'rest') return 0.16;
  if (s.type === 'recovery') return 0.28;
  if (!s.targetPaceMinPerKm) return s.type === 'interval' ? 0.92 : s.type === 'warmup' ? 0.4 : 0.55;
  return Math.max(0.25, Math.min(1, (380 - s.targetPaceMinPerKm) / (380 - 200)));
}

// ── the three packs' paces ──────────────────────────────────────────────────────
// A step's pace is three paces, one per pack: ❶ on the step itself, ❷/❸ in
// group2Pace/group3Pace. The builder always reads and writes all three, so a new
// block or an edited pace never leaves ❷/❸ behind (the editor used to set ❶ only,
// and the watch then had nothing to show the other packs).
//
// Nothing written for ❷/❸ = as ❶. Written with no numbers in it = that pack has no pace
// (splitGroups NONE), and it stays without one until the coach gives it one: null here.

export const PACK_MARK = ['❶', '❷', '❸'] as const;
export type PackPaces = [GroupPace | null, GroupPace | null, GroupPace | null];

const NO_PACE = { min: null, max: null } as unknown as GroupPace;

/** Each pack's pace as it is stored; null when no pack has one. */
export function packPaces(s: WorkoutStep): PackPaces | null {
  const band = (min?: number | null, max?: number | null): GroupPace | null => {
    const [a, b] = [min || max, max || min];
    return a && b ? { min: a, max: b } : null;
  };
  const g1 = band(s.targetPaceMinPerKm, s.targetPaceMaxPerKm);
  const of = (p?: GroupPace | null) => (p ? band(p.min, p.max) : g1);
  const all: PackPaces = [g1, of(s.group2Pace), of(s.group3Pace)];
  return all.some(Boolean) ? all : null;
}

export const samePackPace = (a: GroupPace | null, b: GroupPace | null): boolean => a?.min === b?.min && a?.max === b?.max;
export const allPacksSame = (p: PackPaces): boolean => p.every((x) => samePackPace(x, p[0]));

// Pace text in a note ("4:15 (4:25) ((4:35))", "4:40-5:15"). Durations ("1:40:00")
// are not paces and are left alone.
const PACE_IN_NOTE = /(?<![\d:])\d{1,2}:\d{2}(?:\s*[-–—]\s*\d{1,2}:\d{2})?(?![\d:])/g;

/** The note without its pace text — once the numbers are edited, the note's copy is stale. */
export function stripPaceText(notes: string | undefined): string | undefined {
  if (!notes) return notes;
  const out = notes
    .replace(PACE_IN_NOTE, '')
    .replace(/\(\(\s*\)\)|\(\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,·–-]+|[\s,·–-]+$/g, '')
    .trim();
  return out || undefined;
}

/** Writes the packs' paces. A pack whose pace is the one it had keeps what is stored for it, none included. */
export function setPackPaces<S extends WorkoutStep>(s: S, p: PackPaces): S {
  const was = packPaces(s);
  const norm = (x: GroupPace): GroupPace => ({ min: Math.min(x.min, x.max), max: Math.max(x.min, x.max) });
  const kept = (i: number) => !!was && samePackPace(was[i], p[i]);
  const other = (i: 1 | 2, stored: GroupPace | undefined): GroupPace | undefined => {
    if (stored && kept(i)) return stored;
    const x = p[i];
    return x ? norm(x) : p[0] ? NO_PACE : undefined;
  };
  const out: S = { ...s, group2Pace: other(1, s.group2Pace), group3Pace: other(2, s.group3Pace), notes: stripPaceText(s.notes) };
  if (!p[0]) return { ...out, targetPaceMinPerKm: undefined, targetPaceMaxPerKm: undefined };
  const first = norm(p[0]);
  return {
    ...out, targetType: 'pace', targetZone: undefined,
    ...(kept(0) ? {} : { targetPaceMinPerKm: first.min, targetPaceMaxPerKm: first.max }),
  };
}

export function clearPace<S extends WorkoutStep>(s: S): S {
  return {
    ...s, targetType: 'no_target', targetZone: undefined,
    targetPaceMinPerKm: undefined, targetPaceMaxPerKm: undefined, group2Pace: undefined, group3Pace: undefined,
    notes: stripPaceText(s.notes),
  };
}
