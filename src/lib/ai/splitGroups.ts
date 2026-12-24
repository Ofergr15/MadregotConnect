import { ParsedWeeklyPlan, ParsedWorkout, WorkoutStep, GroupedWeeklyPlans } from './types';

function formatPaceFromSeconds(seconds: number): string {
  const min = Math.floor(seconds / 60);
  const sec = seconds % 60;
  return sec === 0 ? `${min}:00` : `${min}:${sec.toString().padStart(2, '0')}`;
}

// A single group's pace token: "3:50", "4:15-4:25", or with an en/em dash and
// spaces as the coach writes them: "3:20 – 3:15". DASH matches -, –, or —.
const DASH = '[-–—]';
const PACE_TOKEN = `\\d+:\\d{2}(?:\\s*${DASH}\\s*\\d+:\\d{2})?`;
// ❶ (❷) ((❸)) — three pace tokens in plain / single / double brackets.
const bracketRe = () =>
  new RegExp(`(${PACE_TOKEN})\\s*\\((${PACE_TOKEN})\\)\\s*\\(\\((${PACE_TOKEN})\\)\\)`, 'g');

function rewriteNotesForGroup(notes: string | undefined, group: 1 | 2 | 3): string | undefined {
  if (!notes) return notes;

  // Replace bracket notation with the relevant group's pace
  // Pattern: "3:35(3:45)((3:55))" or "4:15-4:25 (4:25-4:35) ((4:35-4:45))"
  if (!bracketRe().test(notes)) return notes;

  return notes.replace(bracketRe(), (_match, g1, g2, g3) => {
    if (group === 1) return g1;
    if (group === 2) return g2;
    return g3;
  });
}

function parsePaceToSeconds(pace: string): { min: number; max: number } | null {
  const toSec = (m: string, s: string) => parseInt(m) * 60 + parseInt(s);
  const clock = (s: string) => parseInt(s) < 60; // "4:75" is a typing mistake, not 5:15
  const rangeMatch = pace.match(new RegExp(`(\\d+):(\\d+)\\s*${DASH}\\s*(\\d+):(\\d+)`));
  if (rangeMatch) {
    const a = toSec(rangeMatch[1], rangeMatch[2]);
    const b = toSec(rangeMatch[3], rangeMatch[4]);
    if (!clock(rangeMatch[2]) || !clock(rangeMatch[4])) return null;
    // Normalize fast-first: coach writes recovery ranges high-to-low ("4:10-4:00").
    return { min: Math.min(a, b), max: Math.max(a, b) };
  }
  const singleMatch = pace.match(/(\d+):(\d+)/);
  if (singleMatch) {
    if (!clock(singleMatch[2])) return null;
    const val = toSec(singleMatch[1], singleMatch[2]);
    return { min: val, max: val };
  }
  return null;
}

function extractPacesFromNotes(notes: string | undefined): { g1: { min: number; max: number } | null; g2: { min: number; max: number } | null; g3: { min: number; max: number } | null } {
  if (!notes) return { g1: null, g2: null, g3: null };

  const match = notes.match(new RegExp(bracketRe().source));
  if (!match) return { g1: null, g2: null, g3: null };

  return {
    g1: parsePaceToSeconds(match[1]),
    g2: parsePaceToSeconds(match[2]),
    g3: parsePaceToSeconds(match[3]),
  };
}

const BARE_PACE = new RegExp(`^\\s*${PACE_TOKEN}\\s*$`);

type Band = { min: number; max: number };
/**
 * "This pack has none here" on the one list, where an ABSENT value means "the same as pack 1".
 * Only `mergeStep` makes it: an empty pace from the plan reader or a stored week says nothing (see below).
 */
const NONE = { min: null, max: null } as unknown as Band;
const hasValue = (b: Band): boolean => b.min != null || b.max != null;

/** The plan reader's template has empty pack paces ({min:null,max:null}) in it: left so, they mean nothing was written. */
export function dropEmptyPacks(step: WorkoutStep): WorkoutStep {
  const out = { ...step };
  for (const k of ['group2Pace', 'group3Pace', 'group2HeartRate', 'group3HeartRate'] as const) {
    if (out[k] === null || (out[k] && !hasValue(out[k]))) delete out[k];
  }
  if (out.repeatSteps) out.repeatSteps = out.repeatSteps.map(dropEmptyPacks);
  return out;
}

export function withoutEmptyPacks(plan: ParsedWeeklyPlan): ParsedWeeklyPlan {
  return { ...plan, workouts: plan.workouts.map((w) => (w.steps ? { ...w, steps: w.steps.map(dropEmptyPacks) } : w)) };
}

function splitStep(step: WorkoutStep, group: 1 | 2 | 3): WorkoutStep {
  const result = { ...step };

  // The pack's own value first, then the note's, each pack for itself. Neither = the coach
  // gave one pace for everybody. A value with no numbers in it (NONE) is a pack without one.
  const own = group === 1 ? undefined : group === 2 ? step.group2Pace : step.group3Pace;
  const noted = extractPacesFromNotes(step.notes);
  // Written for this pack but unreadable ("((4:75))") is no pace, never pack 1's.
  const pace = own ?? (group === 1 ? null : noted[group === 2 ? 'g2' : 'g3'] ?? (noted.g1 || noted.g2 || noted.g3 ? NONE : null));
  if (pace) {
    if (hasValue(pace)) {
      result.targetPaceMinPerKm = pace.min;
      result.targetPaceMaxPerKm = pace.max;
      // Pack 1 runs this step without a pace; this pack doesn't.
      if (own && step.targetType === 'no_target' && step.targetPaceMinPerKm == null && step.targetPaceMaxPerKm == null) result.targetType = 'pace';
    } else {
      delete result.targetPaceMinPerKm;
      delete result.targetPaceMaxPerKm;
      if (result.targetType === 'pace' && !result.targetZone) result.targetType = 'no_target';
    }
  }

  const hr = group === 1 ? undefined : group === 2 ? step.group2HeartRate : step.group3HeartRate;
  if (hr) {
    if (hasValue(hr)) {
      result.targetHrMinPct = hr.min;
      result.targetHrMaxPct = hr.max;
      result.targetType = 'heart_rate';
    } else {
      delete result.targetHrMinPct;
      delete result.targetHrMaxPct;
      if (result.targetType === 'heart_rate') result.targetType = result.targetPaceMinPerKm != null ? 'pace' : 'no_target';
    }
  }

  result.notes = rewriteNotesForGroup(result.notes, group);
  // The note is what the watch prints: a bare pace on it is another pack's.
  if (own && !hasValue(own) && result.notes && BARE_PACE.test(result.notes)
    && result.notes === rewriteNotesForGroup(step.notes, 1)) delete result.notes;

  // Remove group pace fields from output
  delete result.group2Pace;
  delete result.group3Pace;
  delete result.group2HeartRate;
  delete result.group3HeartRate;

  // Recursively handle repeat steps
  if (result.repeatSteps) {
    result.repeatSteps = result.repeatSteps.map(s => splitStep(s, group));
  }

  return result;
}

function splitWorkout(workout: ParsedWorkout, group: 1 | 2 | 3): ParsedWorkout {
  return {
    ...workout,
    // Groups differ ONLY where the coach wrote an explicit per-group pace —
    // group2Pace/group3Pace or bracket notation "X (Y) ((Z))", both resolved by
    // splitStep. When the coach gave a single pace, all groups run it as-is (no
    // inferred offset), so the pace always matches the notes.
    steps: workout.steps.map(step => splitStep(step, group)),
  };
}

/**
 * One lane's pace band out of a free-text note, in sec/km — the coach's own
 * notation, read wherever it turns up.
 *
 * It turns up in more than the plan text. The structured workouts on the athletes'
 * watches carry the coach's notes verbatim on each step ("4:25 (4:35) ((4:45))",
 * "5:00-5:30"), and Garmin stores no machine-readable pace target for them at all —
 * one workout in eight has a SPEED target, the rest have the note. So the note IS
 * the target for grading a watch-driven run, which means this reading of it cannot be
 * private to the plan splitter.
 *
 * A note with no bracket notation is one pace for everybody, so every lane gets it —
 * that is the same rule `splitStep` applies, and most club weeks are written that way.
 * Null when there is no pace in the text at all.
 */
export function lanePaceFromNotes(
  notes: string | null | undefined,
  lane: 1 | 2 | 3,
): { min: number; max: number } | null {
  if (!notes) return null;
  const byLane = extractPacesFromNotes(notes);
  const picked = lane === 1 ? byLane.g1 : lane === 2 ? byLane.g2 : byLane.g3;
  if (picked) return picked;
  // The packs are written one by one, and this one's is unreadable ("((4:75))"): not another pack's.
  if (byLane.g1 || byLane.g2 || byLane.g3) return null;
  return parsePaceToSeconds(notes);
}

export function splitIntoGroups(stored: ParsedWeeklyPlan): GroupedWeeklyPlans {
  const plan = withoutEmptyPacks(stored);
  return {
    group1: { workouts: plan.workouts.map(w => splitWorkout(w, 1)) },
    group2: { workouts: plan.workouts.map(w => splitWorkout(w, 2)) },
    group3: { workouts: plan.workouts.map(w => splitWorkout(w, 3)) },
  };
}

// ── mergeGroupsToUnified — the inverse of splitIntoGroups ──────────────────────
// Editing three separately-tabbed group plans made it easy to lose track of
// which groups actually differ; the unified editor instead shows ONE plan
// where a step's own pace is Group ❶ and group2Pace/group3Pace only exist
// when a group's resolved pace actually differs. Assumes all three groups
// share the same day/step/repeat structure — true for anything ever produced
// by splitIntoGroups, since it maps the same steps array three times.

function paceMatches(a?: number, b?: number): boolean {
  return (a ?? null) === (b ?? null);
}

// Re-composes bracket notation into notes ONLY when the base (group1) notes
// is itself a bare pace token (e.g. "3:50", "4:15-4:20") — the shape the AI
// parser actually produces for pace-differentiated steps. Notes carrying
// other text (e.g. "הליכה") are left untouched; the structured group2Pace/
// group3Pace fields alone stay the source of truth for those.
// A pack with no note of its own gets its own pace there, not pack 1's (one with no pace either
// has it taken off again by splitStep).
function mergeNotesForStep(s1: WorkoutStep, s2: WorkoutStep, s3: WorkoutStep, differs: boolean): string | undefined {
  const g1Notes = s1.notes;
  if (!differs) return g1Notes;
  if (g1Notes && BARE_PACE.test(g1Notes)) {
    return `${g1Notes} (${s2.notes ?? paceText(s2) ?? g1Notes}) ((${s3.notes ?? paceText(s3) ?? g1Notes}))`;
  }
  return g1Notes;
}

/** One pack's band off its own step; either end alone is that one value. */
function bandOf(min: number | null | undefined, max: number | null | undefined): Band {
  const [a, b] = [min ?? max, max ?? min];
  return a == null || b == null ? NONE : { min: a, max: b };
}

/** The pack's pace: its numbers, or a bare pace that is only in its own note. */
function paceOf(s: WorkoutStep): Band {
  const b = bandOf(s.targetPaceMinPerKm, s.targetPaceMaxPerKm);
  return hasValue(b) || !s.notes || !BARE_PACE.test(s.notes) ? b : parsePaceToSeconds(s.notes) ?? b;
}

function paceText(s: WorkoutStep): string | null {
  const b = paceOf(s);
  if (!hasValue(b)) return null;
  return b.min === b.max ? formatPaceFromSeconds(b.min) : `${formatPaceFromSeconds(b.min)}-${formatPaceFromSeconds(b.max)}`;
}

/**
 * What the one list says for a pack: its band, NONE, or nothing at all (= as pack 1). A step that says
 * "pace" or "heart rate" and has no numbers is not a pack without one: weeks stored before the reader's
 * empty values were dropped look like that.
 */
function packBand(s: WorkoutStep, kind: 'pace' | 'heart_rate'): Band | undefined {
  const [pace, hr] = [paceOf(s), bandOf(s.targetHrMinPct, s.targetHrMaxPct)];
  const b = kind === 'pace' ? pace : hr;
  if (hasValue(b)) return b;
  // Its own pace is written and can't be read ("4:75"): not pack 1's either.
  if (kind === 'pace' && s.notes && BARE_PACE.test(s.notes)) return b;
  const blank = s.targetType !== 'no_target' && !hasValue(pace) && !hasValue(hr);
  return blank || s.targetType === kind ? undefined : b;
}

function mergeStep(s1: WorkoutStep, s2: WorkoutStep, s3: WorkoutStep): WorkoutStep {
  const result: WorkoutStep = { ...s1 };

  const paceDiffers =
    !paceMatches(s1.targetPaceMinPerKm, s2.targetPaceMinPerKm) || !paceMatches(s1.targetPaceMaxPerKm, s2.targetPaceMaxPerKm) ||
    !paceMatches(s1.targetPaceMinPerKm, s3.targetPaceMinPerKm) || !paceMatches(s1.targetPaceMaxPerKm, s3.targetPaceMaxPerKm);

  if (paceDiffers) {
    result.group2Pace = packBand(s2, 'pace');
    result.group3Pace = packBand(s3, 'pace');
  } else {
    delete result.group2Pace;
    delete result.group3Pace;
  }

  const hrDiffers =
    !paceMatches(s1.targetHrMinPct, s2.targetHrMinPct) || !paceMatches(s1.targetHrMaxPct, s2.targetHrMaxPct) ||
    !paceMatches(s1.targetHrMinPct, s3.targetHrMinPct) || !paceMatches(s1.targetHrMaxPct, s3.targetHrMaxPct);
  if (hrDiffers) {
    result.group2HeartRate = packBand(s2, 'heart_rate');
    result.group3HeartRate = packBand(s3, 'heart_rate');
  } else {
    delete result.group2HeartRate;
    delete result.group3HeartRate;
  }

  result.notes = mergeNotesForStep(s1, s2, s3, paceDiffers);

  if (s1.repeatSteps && s2.repeatSteps && s3.repeatSteps) {
    result.repeatSteps = s1.repeatSteps.map((sub, i) => mergeStep(sub, s2.repeatSteps![i] ?? sub, s3.repeatSteps![i] ?? sub));
  }

  return result;
}

function mergeWorkout(w1: ParsedWorkout, w2: ParsedWorkout, w3: ParsedWorkout): ParsedWorkout {
  return {
    ...w1,
    steps: w1.steps.map((step, i) => mergeStep(step, w2.steps[i] ?? step, w3.steps[i] ?? step)),
  };
}

export function mergeGroupsToUnified(grouped: GroupedWeeklyPlans): ParsedWeeklyPlan {
  return {
    workouts: grouped.group1.workouts.map((w, i) =>
      mergeWorkout(w, grouped.group2.workouts[i] ?? w, grouped.group3.workouts[i] ?? w)),
  };
}

// ── applyUnifiedEditsToGroups ────────────────────────────────────────────────
// Writes unified-editor edits back into three EXISTING group plans, matching
// workouts by array position (stable — mergeGroupsToUnified builds the
// unified list in group1's order and edits never reorder it). Deliberately
// NOT a plain splitIntoGroups(unified): a published plan's group2/group3
// workout objects carry their own clipboardImageUrl/clipboardText (real,
// already-distinct per-group artifacts from Clipboard Studio) that a fresh
// split would silently collapse to group1's copy, since the unified
// representation only ever carries ONE workout-level object per day. Only
// `steps` (and coach-editable name/description) get overwritten; every other
// per-group field is preserved untouched. New workouts added via the unified
// editor (no existing per-group counterpart yet) get a fresh 3-way split
// instead, since there's nothing to preserve.
export function applyUnifiedEditsToGroups(existing: GroupedWeeklyPlans, unified: ParsedWeeklyPlan): GroupedWeeklyPlans {
  const applyGroup = (group: 1 | 2 | 3): ParsedWeeklyPlan => {
    const existingWorkouts = existing[`group${group}` as keyof GroupedWeeklyPlans].workouts;
    return {
      workouts: unified.workouts.map((uw, i) => {
        const base = existingWorkouts[i];
        const splitSteps = splitWorkout(uw, group).steps;
        if (!base) {
          // Newly added workout — no prior per-group object to preserve.
          return { ...uw, steps: splitSteps };
        }
        return { ...base, name: uw.name, description: uw.description, workoutName: uw.workoutName, steps: splitSteps };
      }),
    };
  };
  return { group1: applyGroup(1), group2: applyGroup(2), group3: applyGroup(3) };
}
