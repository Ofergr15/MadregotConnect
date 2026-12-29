/**
 * The workout book v3's step model — one shape for "choose, adjust, send".
 *
 * `library-draft.ts` gave the book's form four kinds of row and zone-only efforts, which
 * was right for a form with no pace field. v3 is a different screen: the coach sees the
 * trainee's own paces and nudges them (`4:05` → `4:00`), types `5x1000 ב-4:05`, and takes
 * a club session whose paces were written for a squad. All three produce an effort that is
 * not one of the six named zones, and the mockup draws a rest as a line of its own
 * ("מנוחה 2:00 ג׳וג"). So the model here is:
 *
 *     run   — one unbroken block: the warmup, the tempo, the long run
 *     reps  — `count ×` a block, with its recovery
 *     rest  — standing or jogging between blocks
 *     hr    — a block held at a share of max heart rate
 *
 * and an effort is ALWAYS a `RelativeIntensity` (with the zone it is nearest, for words and
 * colour). The book's one invariant is untouched: nothing here stores sec/km. A pace exists
 * only when a threshold is handed in, and every pace a screen shows goes through
 * `effortPace` so the number on the phone is the number the watch gets.
 *
 * ── A typed pace becomes a percentage of THIS trainee's threshold ────────────────────────
 *
 * `ב-4:05` for a trainee with a 4:30 threshold is 110% of their threshold speed. Stored
 * that way, the same entry gives a 5:00-threshold trainee 4:33 — the TrainingPeaks rule the
 * mockup quotes ("נשמר כ'מהיר ל־Shahar', כך שגם מתאמן אחר יקבל את הקצב שלו"). The band is
 * centred on what was typed and ±1.5% wide (about ±4 s/km at 4:30), because `min === max`
 * is a watch alarm on the first stride off the number — see `RelativeIntensity`.
 *
 * Pure: no clock, no fetch, no Hebrew except in `structureName`, whose output is data (the
 * name an imported entry is saved under), not UI copy.
 */

import type { WorkoutStep } from '@/lib/ai/types';
import { PACE_KINDS, kindShift, toneOfPct as sharedToneOfPct, unshiftPace, type PaceAdjust } from './pace-kinds';
import { MAX_PACE_SEC_PER_KM, MIN_PACE_SEC_PER_KM } from './repace';
import {
  ZONE_INTENSITY,
  paceFromPct,
  resolveIntensity,
  zoneCentrePace,
  type LibraryKind,
  type LibraryStep,
  type RelativeIntensity,
} from './library';
import { DRAFT_ZONES, SURELY_TYPED, isDraftZone, type DraftZone } from './library-draft';

export type Measure = 'distance' | 'time';

/** Metres for distance, seconds for time. */
export interface Length {
  measure: Measure;
  value: number;
  /** Both ends of a time written as a range ("50-70 דק׳"), when it was; `value` is then its
   *  middle. The one-day session keeps the range (WorkoutStep.durationMaxValue). */
  range?: { min: number; max: number };
}

export interface Effort {
  /** The named effort nearest the intensity — for the words and the colour only. */
  zone: DraftZone | null;
  intensity: RelativeIntensity;
}

export type RestMode = 'jog' | 'walk' | 'stand';

export interface RestSpec {
  length: Length;
  mode: RestMode | null;
  /**
   * The coach's words on the recovery, carried verbatim (`הליכה וג׳ל`). Same reason as
   * `restNote` in library-draft: a rewrite would drop the half `mode` cannot say.
   */
  note?: string;
}

export type BookStep =
  | { kind: 'run'; role: 'warmup' | 'main' | 'cooldown'; length: Length | null; effort: Effort | null; note?: string }
  | { kind: 'reps'; count: number; work: Length; effort: Effort | null; rest: RestSpec | null; note?: string }
  | { kind: 'rest'; length: Length; mode: RestMode | null; note?: string }
  | { kind: 'hr'; seconds: number; minPct: number; maxPct: number };

/**
 * A typical threshold, used ONLY to estimate size when the trainee has no test.
 *
 * Totals and the profile bar need a pace to turn kilometres into minutes, and refusing to
 * draw a bar because nobody tested is a worse screen than an estimate marked `כ־`. It is
 * never used to resolve a pace a watch receives — `resolveLibraryWorkout` still refuses.
 */
export const ESTIMATE_THRESHOLD_SEC = 300;

/** Half-width of the band a typed pace is stored with, in percentage points of speed. */
export const TYPED_HALF_WIDTH_PCT = 1.5;

const round1 = (n: number) => Math.round(n * 10) / 10;

// ── Efforts ────────────────────────────────────────────────────────────────────────────

export function centrePct(intensity: RelativeIntensity): number {
  return (intensity.fastPct + intensity.slowPct) / 2;
}

/** The named zone whose centre is closest. Ties go to the easier one. */
export function nearestZone(pct: number): DraftZone {
  let best: DraftZone = 'easy';
  let bestGap = Infinity;
  for (const zone of DRAFT_ZONES) {
    const gap = Math.abs(centrePct(ZONE_INTENSITY[zone]!) - pct);
    if (gap < bestGap - 1e-9) { best = zone; bestGap = gap; }
  }
  return best;
}

export function effortFromZone(zone: DraftZone): Effort {
  return { zone, intensity: { ...ZONE_INTENSITY[zone]! } };
}

/** A centre percentage → an effort with the typed band width. */
export function effortFromPct(pct: number, halfWidth = TYPED_HALF_WIDTH_PCT): Effort {
  const centre = round1(pct);
  return {
    zone: nearestZone(centre),
    intensity: { fastPct: round1(centre + halfWidth), slowPct: round1(centre - halfWidth) },
  };
}

/**
 * `ב-4:05` for a trainee with threshold `thresholdSec` → their effort. With a coach's pace
 * update in force (`adjust`, lib/academy/pace-kinds.ts) the typed pace is what the watch
 * gets, so the effort is the one that comes out at 4:05 AFTER the update.
 */
export function effortFromPace(paceSec: number, thresholdSec: number, adjust?: PaceAdjust | null, halfWidth = TYPED_HALF_WIDTH_PCT): Effort {
  return effortFromPct((thresholdSec / unshiftPace(paceSec, thresholdSec, adjust)) * 100, halfWidth);
}

/** The centre of the band a watch is given for this effort — what the pace update classifies. */
function bandCentre(effort: Effort, thresholdSec: number): number {
  const { min, max } = resolveIntensity(thresholdSec, effort.intensity);
  return (min + max) / 2;
}

/**
 * The pace a step shows: the CENTRE of its band, so a typed `4:05` reads back as `4:05` —
 * moved by the coach's pace update when one is in force, by the same rule that moves the
 * resolved workout (`applyPaceAdjust` in coach-tools.ts). No update = exactly as before.
 */
export function effortPace(effort: Effort, thresholdSec: number, adjust?: PaceAdjust | null): number {
  const base = paceFromPct(thresholdSec, centrePct(effort.intensity));
  const by = kindShift(bandCentre(effort, thresholdSec), thresholdSec, adjust);
  return by ? Math.min(MAX_PACE_SEC_PER_KM, Math.max(MIN_PACE_SEC_PER_KM, base + by)) : base;
}

/** A named zone's own band, untouched by a typed pace or a nudge — it says a word, not a pace. */
export function isPureZone(effort: Effort | null | undefined): boolean {
  if (!effort?.zone) return false;
  const z = ZONE_INTENSITY[effort.zone];
  return !!z && z.fastPct === effort.intensity.fastPct && z.slowPct === effort.intensity.slowPct;
}

/** The bar's three tones. Thresholds are the mockup's own colour split. */
export type Tone = 'e' | 't' | 'f' | 'r';

export function toneOfPct(pct: number): Exclude<Tone, 'r'> {
  return sharedToneOfPct(pct);
}

export function toneOf(effort: Effort | null): Exclude<Tone, 'r'> {
  return effort ? toneOfPct(centrePct(effort.intensity)) : 'e';
}

/**
 * The trainee screens' tone of a repeat's WORK leg (trainee-experience-v2 phones 1, 2, 4):
 * a rep faster than threshold is the fast block, full brand at full height ("5 × 1 ק״מ
 * ב־4:05" against a 4:12 threshold is 103% — the book's split calls that tempo, and the
 * week's key session drew like an easy-ish day). A rep at or slower than threshold (cruise
 * intervals) stays tempo. The book's own screens keep `toneOf`; the coach tools' kinds do too.
 */
export function traineeRepsTone(effort: Effort | null): Exclude<Tone, 'r'> {
  const tone = toneOf(effort);
  return tone === 't' && effort && centrePct(effort.intensity) > 100 ? 'f' : tone;
}

// ── LibraryStep ⇄ BookStep ─────────────────────────────────────────────────────────────

const MODE_NOTE: Record<RestMode, string> = { jog: 'ג׳וג', walk: 'הליכה', stand: 'עמידה' };

export function restModeOf(type: string | undefined, note: string | undefined): RestMode | null {
  const n = (note ?? '').replace(/[׳’`´]/g, "'");
  if (/ג'?וג/.test(n)) return 'jog';
  if (/הליכה/.test(n)) return 'walk';
  if (/עמידה|מוחלטת/.test(n)) return 'stand';
  return type === 'recovery' ? 'jog' : null;
}

function lengthOf(step: Pick<LibraryStep, 'durationType' | 'durationValue'>): Length | null {
  if ((step.durationType === 'distance' || step.durationType === 'time') && step.durationValue && step.durationValue > 0) {
    return { measure: step.durationType, value: step.durationValue };
  }
  return null;
}

function effortOf(step: LibraryStep): Effort | null {
  if (!step.intensity) return null;
  const zone = isDraftZone(step.targetZone) ? step.targetZone : nearestZone(centrePct(step.intensity));
  return { zone, intensity: { ...step.intensity } };
}

function paceFields(effort: Effort | null) {
  if (!effort) return { targetType: 'no_target' as const };
  return {
    targetType: 'pace' as const,
    ...(effort.zone ? { targetZone: effort.zone } : {}),
    intensity: { ...effort.intensity },
  };
}

function restLibraryStep(order: number, rest: { length: Length; mode: RestMode | null; note?: string }): LibraryStep {
  const note = rest.note ?? (rest.mode ? MODE_NOTE[rest.mode] : undefined);
  return {
    order,
    type: rest.mode === 'jog' ? 'recovery' : 'rest',
    durationType: rest.length.measure,
    durationValue: rest.length.value,
    targetType: 'no_target',
    ...(note ? { notes: note } : {}),
  };
}

/** What the book stores. `order` is assigned here, so no screen holds it. */
export function toLibrarySteps(steps: BookStep[]): LibraryStep[] {
  return steps.map((step, index) => {
    const order = index + 1;
    switch (step.kind) {
      case 'run':
        return {
          order,
          type: step.role === 'main' ? 'active' : step.role,
          durationType: step.length?.measure ?? 'open',
          ...(step.length ? { durationValue: step.length.value } : {}),
          ...paceFields(step.effort),
          ...(step.note ? { notes: step.note } : {}),
        };
      case 'reps': {
        const work: LibraryStep = {
          order: 1,
          type: 'interval',
          durationType: step.work.measure,
          durationValue: step.work.value,
          ...paceFields(step.effort),
          ...(step.note ? { notes: step.note } : {}),
        };
        return {
          order,
          type: 'interval',
          durationType: step.work.measure,
          targetType: 'no_target',
          repeatCount: step.count,
          repeatSteps: step.rest ? [work, restLibraryStep(2, step.rest)] : [work],
        };
      }
      case 'rest':
        return restLibraryStep(order, step);
      case 'hr':
        return {
          order,
          type: 'active',
          durationType: 'time',
          durationValue: step.seconds,
          targetType: 'heart_rate',
          targetHrMinPct: step.minPct,
          targetHrMaxPct: step.maxPct,
        };
    }
  });
}

const isRestType = (type: string) => type === 'rest' || type === 'recovery';

/** A rest note worth carrying: anything but the bare mode word `restLibraryStep` writes itself. */
function ownNote(note: string | undefined, mode: RestMode | null): boolean {
  return !!note && !(mode && note === MODE_NOTE[mode]);
}

/**
 * What the book stores → the editable model, or `null` when it cannot be said exactly.
 *
 * Null rather than a best effort for the reason library-draft gives: a lossy read shown as
 * a complete form deletes the steps it did not understand on the next send. The screens
 * fall back to read-only lines for these, and still send the entry as stored.
 */
export function fromLibrarySteps(steps: LibraryStep[]): BookStep[] | null {
  const out: BookStep[] = [];
  for (const step of steps) {
    if (step.repeatSteps?.length) {
      if (!step.repeatCount || step.repeatCount < 1) return null;
      const inner = step.repeatSteps;
      if (inner.length > 2) return null;
      const [work, rest] = inner;
      if (!work || isRestType(work.type) || work.repeatSteps?.length) return null;
      if (work.targetType === 'heart_rate') return null;
      const workLength = lengthOf(work);
      if (!workLength) return null;
      let restSpec: RestSpec | null = null;
      if (rest) {
        if (!isRestType(rest.type) || rest.repeatSteps?.length) return null;
        const restLength = lengthOf(rest);
        if (!restLength) return null;
        const mode = restModeOf(rest.type, rest.notes);
        restSpec = { length: restLength, mode, ...(ownNote(rest.notes, mode) ? { note: rest.notes } : {}) };
      }
      out.push({
        kind: 'reps',
        count: step.repeatCount,
        work: workLength,
        effort: effortOf(work),
        rest: restSpec,
        ...(work.notes ? { note: work.notes } : {}),
      });
      continue;
    }

    if (step.targetType === 'heart_rate') {
      const length = lengthOf(step);
      if (!length || length.measure !== 'time') return null;
      if (typeof step.targetHrMinPct !== 'number' || typeof step.targetHrMaxPct !== 'number') return null;
      out.push({ kind: 'hr', seconds: length.value, minPct: step.targetHrMinPct, maxPct: step.targetHrMaxPct });
      continue;
    }

    if (isRestType(step.type)) {
      const length = lengthOf(step);
      if (!length) return null;
      const mode = restModeOf(step.type, step.notes);
      out.push({ kind: 'rest', length, mode, ...(ownNote(step.notes, mode) ? { note: step.notes } : {}) });
      continue;
    }

    const role = step.type === 'warmup' || step.type === 'cooldown' ? step.type : 'main';
    out.push({
      kind: 'run',
      role,
      length: lengthOf(step),
      effort: effortOf(step),
      ...(step.notes ? { note: step.notes } : {}),
    });
  }
  return out;
}

// ── Absolute paces → the book (club plans, saved plans, the import) ─────────────────────

const PACE_TOKEN = /\(*\s*\d{1,2}:\d{2}(?:\s*[-–—]\s*\d{1,2}:\d{2})?\s*\)*/g;

/**
 * A note with the paces taken out. `"3:50 (4:00) ((4:10)) מתגברת"` → `"מתגברת"`.
 *
 * The Garmin converter prints a note VERBATIM when it contains a pace, so a club note left
 * intact would put the squad's numbers on the trainee's watch next to the trainee's own.
 */
export function stripPaceText(notes: string | undefined): string | undefined {
  if (!notes) return undefined;
  const cleaned = notes
    .replace(PACE_TOKEN, ' ')
    .replace(/\s*[-–—,·]\s*$/g, '')
    .replace(/^\s*[-–—,·]\s*/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || undefined;
}

function parseClock(s: string): number {
  const [m, sec] = s.split(':').map(Number);
  return m * 60 + sec;
}

/** The first pace or pace range written in a note, as sec/km. */
export function paceInNote(notes: string | undefined): { min: number; max: number } | null {
  const m = (notes ?? '').match(/(\d{1,2}:\d{2})(?:\s*[-–—]\s*(\d{1,2}:\d{2}))?/);
  if (!m) return null;
  const a = parseClock(m[1]);
  const b = m[2] ? parseClock(m[2]) : a;
  if (!(a >= 120 && a <= 900) || !(b >= 120 && b <= 900)) return null;
  return { min: Math.min(a, b), max: Math.max(a, b) };
}

/** `"60-80 דקות"` / `"50 דקות"` in a note → seconds, the middle of a range. */
export function minutesInNote(notes: string | undefined): number | null {
  const m = (notes ?? '').match(/(\d{1,3})(?:\s*[-–—]\s*(\d{1,3}))?\s*(?:דק|דקות|min)/);
  if (!m) return null;
  const a = Number(m[1]);
  const b = m[2] ? Number(m[2]) : a;
  const mid = (a + b) / 2;
  return mid > 0 && mid <= 300 ? Math.round(mid * 60) : null;
}

export interface Converted {
  steps: LibraryStep[];
  /** Why a human should look before this is saved. Empty when the conversion was exact. */
  review: string[];
}

/**
 * Steps written at absolute paces (a club lane, a trainee's saved week) → book steps,
 * relative to `referenceSec`.
 *
 * `referenceSec` is the threshold the paces were WRITTEN for — a lane's reference (see
 * senior-pick.ts) or the trainee's own test. Every pace becomes `reference / pace` of
 * threshold speed. Zone-only steps take the zone's table value. A step whose only pace is
 * in its note (the club's easy days are `open` steps with `"60-80 דקות 4:40-5:15"`) is
 * read from the note and flagged, because that is a parse of prose, not of a field.
 */
export function absoluteToLibrary(steps: WorkoutStep[], referenceSec: number): Converted {
  const review = new Set<string>();

  const convert = (step: WorkoutStep): LibraryStep => {
    const {
      targetPaceMinPerKm, targetPaceMaxPerKm, group2Pace, group3Pace,
      group2HeartRate, group3HeartRate, durationMaxValue, repeatSteps, notes, ...rest
    } = step;
    void group2Pace; void group3Pace; void group2HeartRate; void group3HeartRate; void durationMaxValue;
    const out: LibraryStep = { ...rest } as LibraryStep;
    const cleanNotes = stripPaceText(notes);
    if (cleanNotes) out.notes = cleanNotes; else delete out.notes;

    if (repeatSteps?.length) {
      out.repeatSteps = repeatSteps.map(convert);
      return out;
    }

    let fast = typeof targetPaceMinPerKm === 'number' && targetPaceMinPerKm > 0 ? targetPaceMinPerKm : null;
    let slow = typeof targetPaceMaxPerKm === 'number' && targetPaceMaxPerKm > 0 ? targetPaceMaxPerKm : fast;
    if (fast === null && slow !== null) fast = slow;

    if (fast === null && !isRestType(step.type) && step.targetType !== 'heart_rate') {
      const fromNote = paceInNote(notes);
      if (fromNote) {
        fast = fromNote.min;
        slow = fromNote.max;
        review.add('pace-from-note');
      }
    }
    if (out.durationType === 'open' && !isRestType(step.type)) {
      const seconds = minutesInNote(notes);
      if (seconds) {
        out.durationType = 'time';
        out.durationValue = seconds;
        review.add('length-from-note');
      } else {
        review.add('open-length');
      }
    }

    if (fast !== null && slow !== null && step.targetType !== 'heart_rate') {
      out.targetType = 'pace';
      const fastPct = (referenceSec / fast) * 100;
      const slowPct = (referenceSec / slow) * 100;
      // One pace written as one number (`3:05`) is a band of zero width, which on a watch is
      // an alarm on every stride off it. Widened the way a typed pace is.
      out.intensity = fast === slow
        ? { fastPct: round1(fastPct + TYPED_HALF_WIDTH_PCT), slowPct: round1(fastPct - TYPED_HALF_WIDTH_PCT) }
        : { fastPct: round1(fastPct), slowPct: round1(slowPct) };
      if (!isDraftZone(out.targetZone)) out.targetZone = nearestZone(centrePct(out.intensity));
    } else if (isDraftZone(step.targetZone) && (step.targetType === 'pace' || (step.targetType === 'no_target' && !isRestType(step.type) && SURELY_TYPED.has(step.targetZone)))) {
      // A typed zone ("סף") comes as `no_target` with its zone.
      out.targetType = 'pace';
      out.intensity = { ...ZONE_INTENSITY[step.targetZone]! };
    } else if (step.targetType === 'pace') {
      out.targetType = 'no_target';
      delete out.targetZone;
    }
    return out;
  };

  return { steps: steps.map(convert), review: [...review] };
}

// ── Size: totals and the profile bar ───────────────────────────────────────────────────

/** Walking, for a rest written in metres. 12:30/km. */
const WALK_SEC_PER_KM = 750;

function stepPace(effort: Effort | null, thresholdSec: number): number {
  return effort ? effortPace(effort, thresholdSec) : paceFromPct(thresholdSec, centrePct(ZONE_INTENSITY.easy!));
}

interface Piece { tone: Tone; sec: number; metres: number; known: boolean }

function piecesOfLength(length: Length | null, paceSec: number, tone: Tone, moving = true): Piece {
  if (!length) return { tone, sec: 0, metres: 0, known: false };
  if (length.measure === 'distance') {
    return { tone, sec: (length.value * paceSec) / 1000, metres: moving ? length.value : length.value, known: true };
  }
  return { tone, sec: length.value, metres: moving ? (length.value / paceSec) * 1000 : 0, known: true };
}

function restPiece(rest: { length: Length; mode: RestMode | null }, thresholdSec: number): Piece {
  if (rest.mode === 'jog') {
    return piecesOfLength(rest.length, stepPace(null, thresholdSec) * 1.1, 'r');
  }
  // A walk or a stand: time, and no ground covered unless it was written in metres.
  if (rest.length.measure === 'distance') {
    return { tone: 'r', sec: (rest.length.value * WALK_SEC_PER_KM) / 1000, metres: rest.length.value, known: true };
  }
  return { tone: 'r', sec: rest.length.value, metres: 0, known: true };
}

/** Every atomic piece of the session in order, repeats expanded. */
function pieces(steps: BookStep[], thresholdSec: number, trainee = false): Piece[] {
  const out: Piece[] = [];
  for (const step of steps) {
    switch (step.kind) {
      case 'run':
        out.push(piecesOfLength(step.length, stepPace(step.effort, thresholdSec), toneOf(step.effort)));
        break;
      case 'reps': {
        const work = piecesOfLength(step.work, stepPace(step.effort, thresholdSec), trainee ? traineeRepsTone(step.effort) : toneOf(step.effort));
        const rest = step.rest ? restPiece(step.rest, thresholdSec) : null;
        for (let i = 0; i < step.count; i++) {
          out.push(work);
          // No recovery after the last rep: the mockup's bars end on the work, and a
          // trailing rest is time the session does not actually contain.
          if (rest && i < step.count - 1) out.push(rest);
        }
        break;
      }
      case 'rest':
        out.push(restPiece(step, thresholdSec));
        break;
      case 'hr':
        out.push({ tone: 't', sec: step.seconds, metres: (step.seconds / stepPace(null, thresholdSec)) * 1000, known: true });
        break;
    }
  }
  return out;
}

export interface BookTotals {
  distanceM: number;
  durationSec: number;
  /** True when a test was missing or a block had no length — the screen prefixes `כ־`. */
  estimated: boolean;
}

export function bookTotals(steps: BookStep[], thresholdSec: number | null): BookTotals {
  const list = pieces(steps, thresholdSec ?? ESTIMATE_THRESHOLD_SEC);
  return {
    distanceM: Math.round(list.reduce((s, p) => s + p.metres, 0)),
    durationSec: Math.round(list.reduce((s, p) => s + p.sec, 0)),
    estimated: thresholdSec === null || list.some(p => !p.known),
  };
}

/**
 * One planned session's size as the trainee is shown it — the home card, screen 4, screen
 * 5's plan column and the week board all size it here: the stored steps through the book
 * model at the reference they were written for, drawn at the trainee's threshold. Null with
 * no steps or no length.
 */
export function sessionSize(steps: WorkoutStep[] | null | undefined, referenceSec: number, drawAtSec: number): { distanceM: number; durationSec: number } | null {
  if (!steps?.length) return null;
  const model = fromLibrarySteps(absoluteToLibrary(steps, referenceSec).steps);
  if (!model) return null;
  const t = bookTotals(model, drawAtSec);
  return t.durationSec > 0 || t.distanceM > 0 ? { distanceM: t.distanceM, durationSec: t.durationSec } : null;
}

export interface BarSegment { tone: Tone; weight: number }

/**
 * The mini profile: one segment per piece, weighted by time, adjacent same-tone pieces
 * merged (a warmup written as two steps is one block of green, as it is on the mockup).
 * An open block gets the weight of ten minutes so it is visible rather than absent.
 */
export function profileBar(steps: BookStep[], thresholdSec: number | null, opts: { trainee?: boolean } = {}): BarSegment[] {
  // `trainee`: the reps toned as the trainee screens draw them (traineeRepsTone).
  const list = pieces(steps, thresholdSec ?? ESTIMATE_THRESHOLD_SEC, !!opts.trainee);
  const out: BarSegment[] = [];
  for (const p of list) {
    const weight = p.known ? p.sec : 600;
    if (weight <= 0) continue;
    const last = out[out.length - 1];
    if (last && last.tone === p.tone && p.tone !== 'f' && p.tone !== 'r') last.weight += weight;
    else out.push({ tone: p.tone, weight });
  }
  return out;
}

// ── The adjust screen: which numbers there are, and what ± does to each ────────────────

export type FieldName = 'count' | 'length' | 'pace' | 'rest' | 'hrMin' | 'hrMax';

export interface FieldRef {
  step: number;
  field: FieldName;
}

/** The step the quick row edits: the first set of reps, else the first effort-bearing run. */
export function mainStepIndex(steps: BookStep[]): number {
  const reps = steps.findIndex(s => s.kind === 'reps');
  if (reps >= 0) return reps;
  const main = steps.findIndex(s => s.kind === 'run' && s.role === 'main');
  if (main >= 0) return main;
  return steps.findIndex(s => s.kind === 'run');
}

/** The quick row's cells: `חזרות · כל חזרה · קצב` for reps, `אורך · קצב` for a run. */
export function quickFields(steps: BookStep[]): FieldRef[] {
  const i = mainStepIndex(steps);
  if (i < 0) return [];
  const step = steps[i];
  if (step.kind === 'reps') {
    return [{ step: i, field: 'count' }, { step: i, field: 'length' }, { step: i, field: 'pace' }];
  }
  if (step.kind === 'run') {
    const out: FieldRef[] = [];
    if (step.length) out.push({ step: i, field: 'length' });
    out.push({ step: i, field: 'pace' });
    return out;
  }
  return [];
}

/**
 * A field's raw value: a count, metres/seconds for a length, sec/km for a pace (or a
 * percentage when there is no threshold to turn it into one).
 */
export function fieldValue(steps: BookStep[], ref: FieldRef, thresholdSec: number | null, adjust?: PaceAdjust | null): number | null {
  const step = steps[ref.step];
  if (!step) return null;
  switch (ref.field) {
    case 'count':
      return step.kind === 'reps' ? step.count : null;
    case 'length':
      if (step.kind === 'reps') return step.work.value;
      if (step.kind === 'run') return step.length?.value ?? null;
      if (step.kind === 'rest') return step.length.value;
      if (step.kind === 'hr') return step.seconds;
      return null;
    case 'pace': {
      const effort = step.kind === 'reps' || step.kind === 'run' ? step.effort : null;
      if (!effort) return null;
      return thresholdSec ? effortPace(effort, thresholdSec, adjust) : centrePct(effort.intensity);
    }
    case 'rest':
      return step.kind === 'reps' && step.rest ? step.rest.length.value : null;
    case 'hrMin':
      return step.kind === 'hr' ? step.minPct : null;
    case 'hrMax':
      return step.kind === 'hr' ? step.maxPct : null;
  }
}

/** Which measure a length field is in, so the UI knows to print metres, km or a clock. */
export function fieldMeasure(steps: BookStep[], ref: FieldRef): Measure | 'count' | 'pace' | 'pct' | null {
  const step = steps[ref.step];
  if (!step) return null;
  if (ref.field === 'count') return 'count';
  if (ref.field === 'pace') return 'pace';
  if (ref.field === 'hrMin' || ref.field === 'hrMax') return 'pct';
  if (ref.field === 'rest') return step.kind === 'reps' && step.rest ? step.rest.length.measure : null;
  if (step.kind === 'reps') return step.work.measure;
  if (step.kind === 'run') return step.length?.measure ?? null;
  if (step.kind === 'rest') return step.length.measure;
  if (step.kind === 'hr') return 'time';
  return null;
}

/**
 * One tap of + on a field: the step the coach would expect next.
 *
 * The grids are the coaching conventions, not a constant step: a rep goes 400 → 500 → 600
 * but 1000 → 1200 → 1400, a rest moves in 15 s up to two minutes and 30 s past it. `sign`
 * picks the direction so − walks the same grid backwards (from 1200, − is 1000, not 1100).
 */
function stepSize(kind: 'repDistance' | 'runDistance' | 'repTime' | 'runTime' | 'restTime' | 'restDistance', value: number, sign: 1 | -1): number {
  // Measure the grid on the side being moved into, so the boundary value steps the small
  // way going down and the large way going up.
  const v = sign > 0 ? value : value - 1;
  switch (kind) {
    case 'repDistance': return v < 1000 ? 100 : v < 2000 ? 200 : 400;
    case 'runDistance': return 500;
    case 'repTime': return v < 120 ? 15 : v < 600 ? 30 : 60;
    case 'runTime': return v < 600 ? 60 : 300;
    case 'restTime': return v < 120 ? 15 : v < 300 ? 30 : 60;
    case 'restDistance': return 100;
  }
}

const LIMITS = {
  count: [1, 50],
  distance: [100, 60000],
  time: [10, 6 * 3600],
  pace: [150, 900],
  pct: [40, 140],
  hr: [50, 100],
} as const;

const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v));

/** A deep-enough copy that editing the result never touches `steps`. */
function cloneSteps(steps: BookStep[]): BookStep[] {
  return JSON.parse(JSON.stringify(steps)) as BookStep[];
}

/** Set a field to an exact value (the wheel), keeping everything else about the step. */
export function setField(steps: BookStep[], ref: FieldRef, value: number, thresholdSec: number | null, adjust?: PaceAdjust | null): BookStep[] {
  const next = cloneSteps(steps);
  const step = next[ref.step];
  if (!step) return steps;
  switch (ref.field) {
    case 'count':
      if (step.kind === 'reps') step.count = Math.round(clamp(value, LIMITS.count));
      break;
    case 'length': {
      const set = (len: Length) => { len.value = Math.round(clamp(value, LIMITS[len.measure])); };
      if (step.kind === 'reps') set(step.work);
      else if (step.kind === 'run' && step.length) set(step.length);
      else if (step.kind === 'rest') set(step.length);
      else if (step.kind === 'hr') step.seconds = Math.round(clamp(value, LIMITS.time));
      break;
    }
    case 'pace': {
      if (step.kind !== 'reps' && step.kind !== 'run') break;
      const half = step.effort
        ? (step.effort.intensity.fastPct - step.effort.intensity.slowPct) / 2
        : TYPED_HALF_WIDTH_PCT;
      step.effort = thresholdSec
        ? effortFromPace(clamp(value, LIMITS.pace), thresholdSec, adjust, half)
        : effortFromPct(clamp(value, LIMITS.pct), half);
      break;
    }
    case 'rest':
      if (step.kind === 'reps' && step.rest) step.rest.length.value = Math.round(clamp(value, LIMITS[step.rest.length.measure]));
      break;
    case 'hrMin':
      if (step.kind === 'hr') step.minPct = Math.round(clamp(value, LIMITS.hr));
      break;
    case 'hrMax':
      if (step.kind === 'hr') step.maxPct = Math.round(clamp(value, LIMITS.hr));
      break;
  }
  return next;
}

/** One tap of + (`sign = 1`) or − on a field. */
export function nudgeField(steps: BookStep[], ref: FieldRef, sign: 1 | -1, thresholdSec: number | null, adjust?: PaceAdjust | null): BookStep[] {
  const step = steps[ref.step];
  const value = fieldValue(steps, ref, thresholdSec, adjust);
  if (!step || value === null) return steps;
  let delta: number;
  switch (ref.field) {
    case 'count': delta = 1; break;
    case 'pace':
      // `+` makes the NUMBER bigger, which for a pace is slower. Literal on purpose: the
      // control sits under the number, and a + that shrinks it reads as broken. Without a
      // threshold the number is a percentage of threshold speed, so + is 1 point easier.
      if (!thresholdSec) return setField(steps, ref, value - sign, null);
      delta = 5;
      break;
    case 'rest': {
      const measure = step.kind === 'reps' && step.rest ? step.rest.length.measure : 'time';
      delta = stepSize(measure === 'time' ? 'restTime' : 'restDistance', value, sign);
      break;
    }
    case 'hrMin': case 'hrMax': delta = 1; break;
    case 'length': {
      const measure = fieldMeasure(steps, ref);
      if (step.kind === 'reps') delta = stepSize(measure === 'time' ? 'repTime' : 'repDistance', value, sign);
      else if (step.kind === 'rest') delta = stepSize(measure === 'time' ? 'restTime' : 'restDistance', value, sign);
      else delta = stepSize(measure === 'time' ? 'runTime' : 'runDistance', value, sign);
      break;
    }
  }
  // Snap onto the grid first, so 1050 + 100 is 1100 and not 1150.
  const snapped = sign > 0 ? Math.floor(value / delta) * delta + delta : Math.ceil(value / delta) * delta - delta;
  return setField(steps, ref, ref.field === 'pace' ? value + sign * delta : snapped, thresholdSec, adjust);
}

/** The wheel's rows for a field, centred on the current value. */
export function wheelOptions(steps: BookStep[], ref: FieldRef, thresholdSec: number | null, adjust?: PaceAdjust | null): number[] {
  const value = fieldValue(steps, ref, thresholdSec, adjust);
  if (value === null) return [];
  const range = (from: number, to: number, by: number) => {
    const out: number[] = [];
    for (let v = from; v <= to + 1e-9; v += by) out.push(Math.round(v * 10) / 10);
    return out;
  };
  const withValue = (list: number[]) => (list.includes(value) ? list : [...list, value].sort((a, b) => a - b));
  const measure = fieldMeasure(steps, ref);
  switch (ref.field) {
    case 'count': return range(1, 30, 1);
    case 'pace':
      return thresholdSec ? withValue(range(150, 600, 5).map(Math.round)) : withValue(range(60, 130, 1));
    case 'hrMin': case 'hrMax': return range(50, 100, 1);
    case 'rest':
      return measure === 'time' ? withValue(range(15, 600, 15)) : withValue(range(100, 1000, 100));
    case 'length': {
      const step = steps[ref.step];
      if (measure === 'time') {
        return step?.kind === 'reps'
          ? withValue([...range(15, 120, 15), ...range(150, 600, 30), ...range(660, 1800, 60)])
          : withValue([...range(60, 600, 60), ...range(900, 3 * 3600, 300)]);
      }
      return step?.kind === 'reps'
        ? withValue([100, 150, 200, 300, 400, 500, 600, 800, 1000, 1200, 1500, 1600, 2000, 2500, 3000, 4000, 5000])
        : withValue(range(500, 42000, 500));
    }
  }
}

/** A new step for "+ שלב", placed before the cooldown when there is one. */
export function addStep(steps: BookStep[], kind: 'run' | 'reps' | 'rest'): BookStep[] {
  const next = cloneSteps(steps);
  const fresh: BookStep = kind === 'reps'
    ? { kind: 'reps', count: 4, work: { measure: 'distance', value: 400 }, effort: effortFromZone('interval'), rest: { length: { measure: 'time', value: 90 }, mode: 'jog' } }
    : kind === 'rest'
      ? { kind: 'rest', length: { measure: 'time', value: 120 }, mode: 'walk' }
      : { kind: 'run', role: 'main', length: { measure: 'distance', value: 2000 }, effort: effortFromZone('easy') };
  const cooldown = next.findIndex(s => s.kind === 'run' && s.role === 'cooldown');
  if (cooldown >= 0) next.splice(cooldown, 0, fresh);
  else next.push(fresh);
  return next;
}

export function removeStep(steps: BookStep[], index: number): BookStep[] {
  return steps.filter((_, i) => i !== index);
}

// ── Identity: structure keys and names ─────────────────────────────────────────────────

/**
 * What makes two sessions "the same workout" for the book: the steps' kinds, lengths and
 * rep counts and the TONE of each effort — not its exact percentage.
 *
 * `5 × 1000 @ 4:05` and `5 × 1000 @ 4:00` are one session the coach ran two weeks apart,
 * and the import would otherwise put both in the book, one row each, forever. Notes and
 * step order numbers are ignored for the same reason.
 */
export function structureKey(steps: LibraryStep[]): string {
  const one = (s: LibraryStep): string => {
    const role = s.type === 'warmup' ? 'w' : s.type === 'cooldown' ? 'c' : isRestType(s.type) ? 'r' : 'a';
    const len = s.durationType === 'open' || !s.durationValue ? 'o' : `${s.durationType === 'distance' ? 'd' : 't'}${s.durationValue}`;
    const effort = s.targetType === 'heart_rate'
      ? `h${s.targetHrMinPct ?? ''}-${s.targetHrMaxPct ?? ''}`
      : s.intensity ? toneOfPct(centrePct(s.intensity)) : 'x';
    if (s.repeatSteps?.length) return `${s.repeatCount ?? 1}[${s.repeatSteps.map(one).join(',')}]`;
    return `${role}:${len}:${role === 'r' ? 'x' : effort}`;
  };
  return steps.map(one).join('|');
}

function kmText(metres: number): string {
  const km = metres / 1000;
  return Number.isInteger(km) ? String(km) : String(Math.round(km * 10) / 10);
}

/** A rep this short is an accent on a run, not a set (≤ 30 s, or ≤ 150 m) — `15 × 200 מ׳` is a set. */
const isShortRep = (len: Length) => (len.measure === 'time' ? len.value <= 30 : len.value <= 150);
/** More strides than this is a session of its own. */
const MAX_STRIDES = 10;
/** Strides may be at most this share of the session's time. */
const STRIDES_SHARE = 0.2;
/** Faster work beyond this share of the session is a set of its own, not a run with strides. */
const SET_SHARE = 0.05;
/** From this far, a run with strides is the long run. */
const LONG_RUN_M = 14000;

function stridesOf(steps: BookStep[], reps: Array<Extract<BookStep, { kind: 'reps' }>>, totals: BookTotals): string | null {
  const strides = reps.filter(r => r.count >= 2 && r.count <= MAX_STRIDES && isShortRep(r.work));
  if (!strides.length || !(totals.durationSec > 0)) return null;
  const work = (list: typeof reps) => list.reduce((sum, r) => sum + bookTotals([{ ...r, rest: null }], null).durationSec, 0);
  if (work(reps) > totals.durationSec * STRIDES_SHARE) return null;
  // A real set beside them (3 × 2 דק׳ in tempo) is the session, strides or not.
  const set = reps.filter(r => !strides.includes(r) && toneOf(r.effort) !== 'e');
  const fastRuns = steps.filter(st => st.kind === 'run' && st.role === 'main' && !!st.effort && toneOf(st.effort) !== 'e');
  // A long run with faster kilometres in it is still the long run (24 ק״מ, 15 of them faster).
  const longRun = totals.distanceM >= LONG_RUN_M;
  if (work(set) + (longRun ? 0 : bookTotals(fastRuns, null).durationSec) > totals.durationSec * SET_SHARE) return null;
  const n = strides.reduce((sum, r) => sum + r.count, 0);
  if (totals.distanceM >= LONG_RUN_M) return `ארוכה ${kmText(Math.round(totals.distanceM / 500) * 500)} ק״מ + ${n} האצות`;
  const timed = steps.some(st => st.kind === 'run' && st.length?.measure === 'time');
  const base = timed
    ? `קל ${Math.round(totals.durationSec / 300) * 5} דק׳`
    : `קל ${kmText(Math.round(totals.distanceM / 500) * 500)} ק״מ`;
  const one = strides[0];
  const sameShape = strides.every(r => r.work.measure === one.work.measure && r.work.value === one.work.value);
  return sameShape ? `${base} + ${n} × ${repLengthText(one.work)} האצות` : `${base} + ${n} האצות`;
}

// ── Naming a session by its sets (Ofer, 2026-10-20) ─────────────────────────────────────
//
// The set the session is FOR names it: picked by intensity, then by how long it works — not by
// whichever comes last. A small set inside a big run is said after the run ("ארוכה 36.6 ק״מ +
// 5 × 500 מ׳"); a ladder is said as one ("סדרות יורדות 90 → 15 שנ׳ (14)"); strides with no
// effort of their own trail the set ("+ 5 × 30 שנ׳"). Null = no set to name it by.

interface SetBlock { count: number; work: Length; effort: Effort | null; workSec: number; pseudo?: boolean }

/** Below this share of the session (time or distance), a set is said after the session. */
const SET_IN_SESSION_SHARE = 0.3;
/** A set at least this share of all the sets' work is named beside the main one. */
const SIDE_SET_SHARE = 0.3;
/** A warm-up longer than this is an easy run the session sits on. */
export const EASY_WARMUP_SEC = 25 * 60;

const sameLength = (a: Length, b: Length) => a.measure === b.measure && a.value === b.value;
const pctOf = (e: Effort | null) => (e ? centrePct(e.intensity) : 0);

function setBlocks(steps: BookStep[]): SetBlock[] {
  const out: SetBlock[] = [];
  const workOf = (count: number, work: Length, effort: Effort | null) =>
    bookTotals([{ kind: 'reps', count, work, effort, rest: null }], null).durationSec;
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    if (st.kind === 'reps' && st.count >= 2) { out.push({ count: st.count, work: st.work, effort: st.effort, workSec: workOf(st.count, st.work, st.effort) }); continue; }
    // Consecutive single fast pieces of one length (3 × 2 דק׳ written as three steps) are a set.
    const single = (x: BookStep | undefined) => (x?.kind === 'reps' && x.count === 1 ? { work: x.work, effort: x.effort }
      : x?.kind === 'run' && x.role === 'main' && x.length && x.effort && toneOf(x.effort) !== 'e' ? { work: x.length, effort: x.effort } : null);
    const first = single(st);
    if (!first) continue;
    let j = i + 1;
    while (j < steps.length) {
      const nx = single(steps[j]);
      if (!nx || !sameLength(nx.work, first.work)) break;
      j++;
    }
    if (j - i >= 2) { out.push({ count: j - i, work: first.work, effort: first.effort, workSec: workOf(j - i, first.work, first.effort), pseudo: true }); i = j - 1; }
  }
  return out;
}

/** One set written twice in a row (2 × 2 ק״מ, then 2 × 2 ק״מ) is said once: 4 × 2 ק״מ. */
function mergeSame(list: SetBlock[]): SetBlock[] {
  const out: SetBlock[] = [];
  for (const b of list) {
    const prev = out[out.length - 1];
    if (prev && sameLength(prev.work, b.work)) out[out.length - 1] = { ...prev, count: prev.count + b.count, workSec: prev.workSec + b.workSec };
    else out.push(b);
  }
  return out;
}

/**
 * How long a long run is, said the way it was written: kilometres when its runs are measured in
 * distance, minutes when in time — a time-written run has no distance of its own until a
 * trainee's pace gives it one, and a name must not change with whoever reads it.
 */
function sessionLength(steps: BookStep[], totals: BookTotals): string {
  const runs = steps.filter((st): st is Extract<BookStep, { kind: 'run' }> => st.kind === 'run' && !!st.length);
  const timed = runs.reduce((n, r) => n + (r.length!.measure === 'time' ? r.length!.value : 0), 0);
  const metred = runs.reduce((n, r) => n + (r.length!.measure === 'distance' ? r.length!.value : 0), 0);
  if (timed > 0 && timed >= totals.durationSec / 2) return `${Math.round(totals.durationSec / 300) * 5} דק׳`;
  return `${kmText(metred >= totals.distanceM / 2 ? totals.distanceM : totals.distanceM)} ק״מ`;
}

const isStride = (b: SetBlock) => !b.effort && b.count <= MAX_STRIDES && isShortRep(b.work);

function setText(b: SetBlock): string {
  // `טמפו` as the club says it: a set at tempo, or tempo pieces written one by one (as the
  // existing rule: `5 × 1 ק״מ` at threshold is not "סף").
  const word = b.effort && (b.effort.zone === 'tempo' || (b.pseudo && toneOf(b.effort) === 't')) ? ` ${TONE_WORD.tempo}` : '';
  return `${b.count} × ${repLengthText(b.work)}${word}`;
}

/** Three or more sets in a row stepping one way on one unit: one ladder. */
function ladderOf(sets: SetBlock[]): { from: number; to: number; measure: Measure; count: number; down: boolean } | null {
  for (let i = 0; i + 2 < sets.length; i++) {
    let j = i + 1;
    const down = sets[i + 1].work.value < sets[i].work.value;
    while (j < sets.length && sets[j].work.measure === sets[i].work.measure
      && (down ? sets[j].work.value < sets[j - 1].work.value : sets[j].work.value > sets[j - 1].work.value)) j++;
    if (j - i >= 3) {
      const run = sets.slice(i, j);
      return { from: run[0].work.value, to: run[run.length - 1].work.value, measure: run[0].work.measure, count: run.reduce((n, r) => n + r.count, 0), down };
    }
  }
  return null;
}

function setTitle(steps: BookStep[], totals: BookTotals): string | null {
  const all0 = setBlocks(steps);
  // Single pieces written one by one (the club's "4 × 45 שנ׳ עולים" before the work) are the set
  // only when nothing else is: beside a real set, or on a long run, they are the warm-up's drill.
  const real = all0.some(b => !b.pseudo && !isStride(b));
  const blocks = all0.filter(b => !b.pseudo || (!real && totals.distanceM < LONG_RUN_M));
  const sets = blocks.filter(b => !isStride(b));
  if (!sets.length || !(totals.durationSec > 0)) return null;
  const strides = blocks.filter(isStride);
  const ladder = ladderOf(sets);
  let core: string;
  let coreSec: number;
  if (ladder) {
    const unit = ladder.measure === 'time' ? 'שנ׳' : 'מ׳';
    core = `סדרות ${ladder.down ? 'יורדות' : 'עולות'} ${ladder.from} → ${ladder.to} ${unit} (${ladder.count})`;
    coreSec = sets.reduce((n, b) => n + b.workSec, 0);
  } else {
    // By intensity, then by how long it works.
    const main = [...sets].sort((a, b) => pctOf(b.effort) - pctOf(a.effort) || b.workSec - a.workSec)[0];
    const all = sets.reduce((n, b) => n + b.workSec, 0);
    const named = mergeSame(sets.filter(b => b === main || (b.effort && b.workSec >= all * SIDE_SET_SHARE))).slice(0, 2);
    core = named.map(setText).join(' + ');
    coreSec = named.reduce((n, b) => n + b.workSec, 0);
  }
  // A small set inside a bigger run is said after the run.
  const workM = sets.reduce((n, b) => n + (b.work.measure === 'distance' ? b.work.value * b.count : 0), 0);
  const small = coreSec < totals.durationSec * SET_IN_SESSION_SHARE && (workM === 0 || workM < totals.distanceM * SET_IN_SESSION_SHARE);
  const warm = steps.filter(st => st.kind === 'run' && st.role === 'warmup');
  const easyBase = steps.some(st => st.kind === 'run' && st.role === 'main' && (!st.effort || toneOf(st.effort) === 'e'))
    || bookTotals(warm, null).durationSec > EASY_WARMUP_SEC;
  const tail = strides.length ? ` + ${mergeSame(strides).map(setText).join(' + ')}` : '';
  if (small && totals.distanceM >= LONG_RUN_M && easyBase) return `ארוכה ${sessionLength(steps, totals)} + ${core}${tail}`;
  if (small && easyBase) return `קל + ${core}${tail}`;
  return `${core}${tail}`;
}

function repLengthText(len: Length): string {
  if (len.measure === 'time') {
    return len.value % 60 === 0 ? `${len.value / 60} דק׳` : `${len.value} שנ׳`;
  }
  return len.value >= 1000 && len.value % 500 === 0 ? `${kmText(len.value)} ק״מ` : `${len.value} מ׳`;
}

const TONE_WORD: Partial<Record<DraftZone, string>> = {
  tempo: 'טמפו', threshold: 'סף', marathon_pace: 'קצב מרתון',
};

/**
 * A plain Hebrew name from the structure — what an imported entry is saved under, and the
 * title the adjust screen shows for a typed session. Written the way the mockup names
 * them: `5 × 1 ק״מ`, `6 × 800 מ׳`, `3 × 2 ק״מ טמפו`, `טמפו 20 דקות`, `16 ק״מ ארוכה`.
 */
export function structureName(steps: BookStep[]): string {
  const reps = steps.filter((s): s is Extract<BookStep, { kind: 'reps' }> => s.kind === 'reps');
  const totals = bookTotals(steps, null);
  const bySets = setTitle(steps, totals);
  if (bySets) return bySets;
  if (reps.length > 1) {
    const sameShape = reps.every(r => r.work.measure === reps[0].work.measure && r.work.value === reps[0].work.value);
    if (!sameShape) {
      const values = reps.map(r => r.work.value);
      const unit = reps[0].work.measure === 'time' ? 'שנ׳' : '';
      return `סדרות ${Math.min(...values)}–${Math.max(...values)}${unit ? ` ${unit}` : ''}`;
    }
  }
  // Strides on a run (Ofer, 2026-10-20): a session whose reps are short
  // (≤ 30 s or ≤ 150 m, at most ten) and a small part of it is named for the RUN, with the strides after it — "קל 45 דק׳ + 6 × 20
  // שנ׳ האצות", "ארוכה 24 ק״מ + 2 האצות" — not "6 × 20 שנ׳", which reads as an interval session.
  const accents = stridesOf(steps, reps, totals);
  if (accents) return accents;
  const main = reps.find(r => toneOf(r.effort) !== 'e' || reps.length === 1) ?? reps[0];
  if (main) {
    const strides = toneOf(main.effort) === 'f' && main.work.measure === 'distance' && main.work.value <= 200
      && steps.some(s => s.kind === 'run' && s.role === 'main' && toneOf(s.effort) === 'e');
    if (strides) {
      const run = steps.find(s => s.kind === 'run' && s.role === 'main');
      return `קל ${kmText(run && run.kind === 'run' && run.length?.measure === 'distance' ? run.length.value : totals.distanceM)} ק״מ + ${main.count} האצות`;
    }
    // Only `טמפו` is said of a set of reps — `5 × 1 ק״מ` at threshold is how the club names
    // it, and `5 × 1 ק״מ סף` is not a phrase anybody uses.
    const word = main.effort?.zone === 'tempo' ? TONE_WORD.tempo : undefined;
    return `${main.count} × ${repLengthText(main.work)}${word ? ` ${word}` : ''}`;
  }
  const hr = steps.find(s => s.kind === 'hr');
  if (hr && hr.kind === 'hr') return `דופק ${Math.round(hr.seconds / 60)} דקות`;
  // The longest faster run, not the first one: a 16 km session with 1.8 km at marathon pace
  // first and 10 km of it later is the 10 km.
  const fastRuns = steps.filter((s): s is Extract<BookStep, { kind: 'run' }> => s.kind === 'run' && s.role === 'main' && !!s.effort && toneOf(s.effort) !== 'e');
  const longest = fastRuns.sort((a, b) => bookTotals([b], null).durationSec - bookTotals([a], null).durationSec)[0];
  // A long run with a short faster piece in it is the long run (16 km, 1.8 of it faster).
  if (longest && totals.distanceM >= LONG_RUN_M
    && bookTotals(fastRuns, null).durationSec < totals.durationSec * SET_IN_SESSION_SHARE) {
    return `${kmText(Math.round(totals.distanceM / 500) * 500)} ק״מ ארוכה`;
  }
  const run = longest
    ?? steps.find(s => s.kind === 'run' && s.role === 'main')
    ?? steps.find(s => s.kind === 'run');
  if (run && run.kind === 'run') {
    // The words follow the effort's TONE: a run stored as `easy` whose pace says tempo is
    // named for the pace, not for the label it came in with.
    const zone = run.effort
      ? (run.effort.zone && toneOfPct(centrePct(ZONE_INTENSITY[run.effort.zone]!)) === toneOf(run.effort)
        ? run.effort.zone
        : nearestZone(centrePct(run.effort.intensity)))
      : null;
    const word = zone ? TONE_WORD[zone] : undefined;
    if (word && run.length?.measure === 'time') return `${word} ${Math.round(run.length.value / 60)} דקות`;
    if (word && run.length) return `${kmText(run.length.value)} ק״מ ${word}`;
    if (totals.distanceM >= 14000) return `${kmText(Math.round(totals.distanceM / 500) * 500)} ק״מ ארוכה`;
    if (run.length?.measure === 'time') return `${Math.round(run.length.value / 60)} דקות קל`;
    if (totals.distanceM > 0) return `${kmText(Math.round(totals.distanceM / 500) * 500)} ק״מ קל`;
  }
  return 'אימון';
}

/** Which of the book's six chips an entry belongs under. `hint` is the source's own name. */
export function guessKind(steps: BookStep[], hint = ''): LibraryKind {
  if (/טסט|מבחן|test/i.test(hint)) return 'test';
  if (/גבע|עליות|עליה|hill/i.test(hint)) return 'hills';
  if (steps.some(s => s.kind === 'reps' && toneOf(s.effort) === 'f')
      && !/האצות/.test(structureName(steps))) return 'intervals';
  if (steps.some(s => (s.kind === 'reps' || s.kind === 'run') && s.effort && toneOf(s.effort) === 't')) return 'tempo';
  if (/ארוכ|long/i.test(hint) || bookTotals(steps, null).distanceM >= 14000) return 'long';
  return 'easy';
}

// ── The editor's structural edits (2026-10-19, Ofer: "a coach needs EDITING too, not only
// auto-detection — to fix and to add") ─────────────────────────────────────────────────
//
// The parse is a first draft, never a lock: every step can change type, measure, value,
// pace (or pace range) and count, and steps can be added anywhere, removed, moved and
// duplicated. All pure and immutable, like the field edits above.

/** What a step IS, in the coach's words — the type chips on a step's sheet. */
export type StepType = 'warmup' | 'steady' | 'interval' | 'recovery' | 'cooldown';

export function stepType(step: BookStep | undefined): StepType | null {
  if (!step) return null;
  if (step.kind === 'reps') return 'interval';
  if (step.kind === 'rest') return 'recovery';
  if (step.kind === 'run') return step.role === 'warmup' ? 'warmup' : step.role === 'cooldown' ? 'cooldown' : 'steady';
  return null;
}

/** The step's main length, whatever it is: a run's, a rep's work, a recovery's. */
function stepLength(step: BookStep): Length | null {
  if (step.kind === 'reps') return step.work;
  if (step.kind === 'run') return step.length;
  if (step.kind === 'rest') return step.length;
  return null;
}

/** Turn a step into another type, keeping its length and its effort where they still mean something. */
export function convertStep(steps: BookStep[], index: number, type: StepType): BookStep[] {
  const step = steps[index];
  if (!step || step.kind === 'hr' || stepType(step) === type) return steps;
  const next = cloneSteps(steps);
  const length = stepLength(step) ?? { measure: 'time', value: 600 };
  const effort = step.kind === 'run' || step.kind === 'reps' ? step.effort : null;
  const note = step.note;
  let fresh: BookStep;
  if (type === 'interval') {
    fresh = { kind: 'reps', count: 4, work: { ...length }, effort: effort && !isPureZone(effort) ? effort : effortFromZone('interval'), rest: { length: { measure: 'time', value: 90 }, mode: 'jog' }, note };
  } else if (type === 'recovery') {
    fresh = { kind: 'rest', length: { measure: length.measure, value: length.measure === 'time' ? Math.min(length.value, 600) : Math.min(length.value, 1000) }, mode: 'jog', note };
  } else {
    const role = type === 'warmup' ? 'warmup' : type === 'cooldown' ? 'cooldown' : 'main';
    // A reps block becomes one run of its whole volume, not of one rep.
    const total = step.kind === 'reps' ? { ...length, value: length.value * step.count } : { ...length };
    const easy = role !== 'main' || !effort ? effortFromZone('easy') : effort;
    fresh = { kind: 'run', role, length: total, effort: easy, note };
  }
  next[index] = fresh;
  return next;
}

/** Distance ↔ time for a step's length, converted at the step's own pace (an estimate without a test). */
export function setMeasure(steps: BookStep[], index: number, measure: Measure, thresholdSec: number | null): BookStep[] {
  const step = steps[index];
  const len = step ? stepLength(step) : null;
  if (!step || !len || len.measure === measure) return steps;
  const next = cloneSteps(steps);
  const target = stepLength(next[index])!;
  const effort = step.kind === 'run' || step.kind === 'reps' ? step.effort : null;
  const pace = effort ? effortPace(effort, thresholdSec ?? ESTIMATE_THRESHOLD_SEC) : paceFromPct(thresholdSec ?? ESTIMATE_THRESHOLD_SEC, centrePct(ZONE_INTENSITY.easy!));
  const value = measure === 'time'
    ? Math.max(30, Math.round((len.value / 1000) * pace / 30) * 30)
    : Math.max(100, Math.round((len.value / pace) * 1000 / 100) * 100);
  target.measure = measure;
  target.value = Math.round(clamp(value, LIMITS[measure]));
  delete target.range;
  return next;
}

/**
 * The effort that is shown at `centre` and that the watch gets as `centre ± spreadSec` (a second at most off at each end), with the
 * update in force. Near the line between two kinds a wider band can fall in the other kind, which moves it by another number of
 * seconds, so what comes out is checked, and the next candidate is tried: each end a few tenths of a percent aside, then the pace another kind
 * would be moved from. 0 = the typed band. Null = no band comes out right: the step then stays as it is on the screen.
 */
function rangeEffort(centre: number, spreadSec: number, thresholdSec: number, adjust?: PaceAdjust | null): Effort | null {
  const fast = Math.max(MIN_PACE_SEC_PER_KM, centre - spreadSec), slow = Math.min(MAX_PACE_SEC_PER_KM, centre + spreadSec);
  const zones = Object.entries(adjust?.zones ?? {}).map(([zone, set]) => (set ?? 0) - (zoneCentrePace(thresholdSec, zone) ?? 0));
  const moves = new Set([centre - unshiftPace(centre, thresholdSec, adjust), 0, ...PACE_KINDS.map((k) => Math.round(adjust?.[k] ?? 0)), ...zones]);
  for (const by of moves) {
    if (!(fast - by > 0)) continue;
    const pct = (thresholdSec / (centre - by)) * 100, half = spreadSec ? round1((thresholdSec / (fast - by) - thresholdSec / (slow - by)) * 50) : TYPED_HALF_WIDTH_PCT;
    const { fastPct, slowPct } = effortFromPct(pct, half).intensity;
    for (const a of ASIDE) for (const b of spreadSec ? ASIDE : [a]) {
      const intensity = { fastPct: round1(fastPct + a), slowPct: round1(slowPct + b) };
      const effort: Effort = { zone: nearestZone(centrePct(intensity)), intensity };
      const band = resolveIntensity(thresholdSec, effort.intensity), moved = kindShift(bandCentre(effort, thresholdSec), thresholdSec, adjust);
      if (effortPace(effort, thresholdSec, adjust) === centre && (!spreadSec || (Math.abs(band.min + moved - fast) <= 1 && Math.abs(band.max + moved - slow) <= 1))) return effort;
    }
  }
  return null;
}
const ASIDE = [0, 0.1, -0.1, 0.2, -0.2, 0.3, -0.3];

/**
 * A pace RANGE: the step's pace stays the centre and the watch gets `±spreadSec` around it
 * (`4:00–4:10` is `4:05 ±5`). 0 = the typed band an exact pace is stored with.
 */
export function setPaceSpread(steps: BookStep[], index: number, spreadSec: number, thresholdSec: number | null, adjust?: PaceAdjust | null): BookStep[] {
  const step = steps[index];
  if (!step || (step.kind !== 'run' && step.kind !== 'reps') || !step.effort || !thresholdSec) return steps;
  const next = cloneSteps(steps);
  const s = next[index] as Extract<BookStep, { kind: 'run' | 'reps' }>;
  const centre = effortPace(step.effort, thresholdSec, adjust);
  const effort = rangeEffort(centre, Math.max(0, spreadSec), thresholdSec, adjust);
  if (!effort) return steps;
  s.effort = effort;
  return next;
}

/** The step's pace range as ±seconds around its centre (0 for an exact pace or a named zone). */
export function paceSpread(step: BookStep | undefined, thresholdSec: number | null): number {
  if (!step || (step.kind !== 'run' && step.kind !== 'reps') || !step.effort || !thresholdSec || isPureZone(step.effort)) return 0;
  const fast = paceFromPct(thresholdSec, step.effort.intensity.fastPct);
  const slow = paceFromPct(thresholdSec, step.effort.intensity.slowPct);
  const half = (slow - fast) / 2;
  // The typed band itself (±1.5% of speed at this pace) reads as an exact pace.
  const c = centrePct(step.effort.intensity);
  const typed = (paceFromPct(thresholdSec, c - TYPED_HALF_WIDTH_PCT) - paceFromPct(thresholdSec, c + TYPED_HALF_WIDTH_PCT)) / 2;
  return half <= typed + 0.75 ? 0 : Math.round(half);
}

/** A new step right AFTER `index` (−1 = at the top). */
export function insertStep(steps: BookStep[], index: number, kind: 'run' | 'reps' | 'rest'): BookStep[] {
  const fresh = addStep([], kind)[0];
  const next = cloneSteps(steps);
  next.splice(Math.max(0, Math.min(next.length, index + 1)), 0, fresh);
  return next;
}

/** One place up (`-1`) or down (`1`). */
export function moveStep(steps: BookStep[], index: number, dir: -1 | 1): BookStep[] {
  const to = index + dir;
  if (index < 0 || index >= steps.length || to < 0 || to >= steps.length) return steps;
  const next = cloneSteps(steps);
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

/** The same block again, right after it (a second set of reps). */
export function duplicateStep(steps: BookStep[], index: number): BookStep[] {
  if (!steps[index]) return steps;
  const next = cloneSteps(steps);
  next.splice(index + 1, 0, cloneSteps([steps[index]])[0]);
  return next;
}

// ── At a glance: what a book entry is, at THIS trainee's paces ──────────────────────────

export interface GlancePart { distanceM: number; durationSec: number }
export interface SessionGlance {
  total: GlancePart & { estimated: boolean };
  warmup: GlancePart | null;
  /** The main set: reps (count × work at a pace), or the main run (its size at a pace). */
  main: { count: number | null; work: Length | null; paceSec: number | null; size: GlancePart } | null;
  /** The recoveries of the main set (or the standalone rests), each length and how. */
  recovery: { length: Length; mode: RestMode | null; count: number } | null;
  cooldown: GlancePart | null;
}

/**
 * The summary line of the book's entry screen (Ofer, 2026-10-20): totals, warm-up, the main
 * set ("5 × 1 ק״מ ב־4:07"), recoveries and cool-down — every number through the same sizing
 * (`bookTotals`) and pricing (`effortPace`, with the coach's pace update and manual zones) the
 * send uses, so the glance and the watch agree. Pure: never touches the library row.
 */
export function sessionGlance(steps: BookStep[], thresholdSec: number | null, adjust?: PaceAdjust | null): SessionGlance {
  const size = (list: BookStep[]): GlancePart => {
    const t = bookTotals(list, thresholdSec);
    return { distanceM: t.distanceM, durationSec: t.durationSec };
  };
  const role = (r: 'warmup' | 'cooldown') => {
    const list = steps.filter(s => s.kind === 'run' && s.role === r);
    return list.length ? size(list) : null;
  };
  const reps = steps.find((s): s is Extract<BookStep, { kind: 'reps' }> => s.kind === 'reps');
  const mainRun = steps.find((s): s is Extract<BookStep, { kind: 'run' }> => s.kind === 'run' && s.role === 'main');
  const priced = (effort: Effort | null) => (effort && thresholdSec ? effortPace(effort, thresholdSec, adjust) : null);
  let main: SessionGlance['main'] = null;
  let recovery: SessionGlance['recovery'] = null;
  if (reps) {
    main = { count: reps.count, work: reps.work, paceSec: priced(reps.effort), size: size([{ ...reps, rest: null }]) };
    if (reps.rest) recovery = { length: reps.rest.length, mode: reps.rest.mode, count: Math.max(reps.count - 1, 0) };
  } else if (mainRun) {
    main = { count: null, work: mainRun.length, paceSec: priced(mainRun.effort), size: size([mainRun]) };
  }
  const rests = steps.filter((s): s is Extract<BookStep, { kind: 'rest' }> => s.kind === 'rest');
  if (!recovery && rests.length) recovery = { length: rests[0].length, mode: rests[0].mode, count: rests.length };
  const t = bookTotals(steps, thresholdSec);
  return {
    total: { distanceM: t.distanceM, durationSec: t.durationSec, estimated: t.estimated },
    warmup: role('warmup'),
    main,
    recovery,
    cooldown: role('cooldown'),
  };
}
