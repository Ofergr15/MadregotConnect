import { ParsedWeeklyPlan, ParsedWorkout, WorkoutStep, GroupedWeeklyPlans } from './types';
import { PackStepsDiffer, carryFixes, carrySteps, sameContent, sameEdit, sameShape } from '@/lib/plans/carry-steps';
import type { StepOrigin } from '@/lib/plans/step-tree';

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
    steps: (workout.steps ?? []).map(step => splitStep(step, group)),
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

const FOURTH_RE = new RegExp(`(?<!\\()\\({3}\\s*(${PACE_TOKEN})\\s*\\){3}(?!\\))`);

/** The fourth pack's own pace, the triple bracket of a note: "3:40 (3:50) ((4:00)) (((4:10)))". Every pack's copy of the note keeps it. Null: none is written. */
export function fourthPaceFromNotes(notes: string | null | undefined): { min: number; max: number } | null {
  const own = notes?.match(FOURTH_RE)?.[1];
  return own ? parsePaceToSeconds(own) : null;
}

export function splitIntoGroups(stored: ParsedWeeklyPlan): GroupedWeeklyPlans {
  const plan = withoutEmptyPacks(stored);
  // A pack with a week of its own has that one, whatever is in the club's.
  const of = (n: 1 | 2 | 3) => {
    const own = stored.packWeeks?.[n];
    return { workouts: (own ? withoutEmptyPacks({ workouts: own.workouts }) : plan).workouts.map(w => splitWorkout(w, n)) };
  };
  return { group1: of(1), group2: of(2), group3: of(3) };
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
    // A rest day can be stored without a list of steps; the editor needs one.
    steps: (w1.steps ?? []).map((step, i) => mergeStep(step, w2.steps?.[i] ?? step, w3.steps?.[i] ?? step)),
  };
}

/** `packTwins`: this pack has sessions on that day, and which of them is the same one is not certain. */
export const UNSURE = -2;

/**
 * For each of pack 1's sessions, the place of the same session in another pack's list; -1 = this pack
 * doesn't have it, UNSURE = can't be told. Never by place in the week: one missing session would move all
 * that follow. By day, then by a name only one session of the day has; what is left, by its place in the
 * day, and only when both packs have the same number of sessions that day.
 */
export function packTwins(first: ParsedWorkout[], pack: ParsedWorkout[]): number[] {
  const out = first.map(() => -1);
  for (const day of new Set(first.map((w) => w.dayOfWeek))) {
    const on = (list: ParsedWorkout[]) => list.flatMap((w, i) => (w.dayOfWeek === day ? [i] : []));
    const [a, b] = [on(first), on(pack)];
    for (const i of a) {
      const [mine, theirs] = [a.filter((x) => first[x].name === first[i].name), b.filter((x) => pack[x].name === first[i].name)];
      if (mine.length === 1 && theirs.length === 1) out[i] = theirs[0];
    }
    const free = b.filter((j) => !out.includes(j));
    if (free.length) a.forEach((i, n) => { if (out[i] < 0) out[i] = a.length === b.length && free.includes(b[n]) ? b[n] : UNSURE; });
  }
  return out;
}

/** Pack `group`'s own copy of pack 1's session `index`, by the session and not by its place; -1 = none, or not certain. */
export function packSession(grouped: GroupedWeeklyPlans, group: 1 | 2 | 3, index: number): number {
  const j = packTwins(grouped.group1.workouts, grouped[`group${group}`].workouts)[index] ?? -1;
  return j === UNSURE ? -1 : j;
}

export function mergeGroupsToUnified(grouped: GroupedWeeklyPlans): ParsedWeeklyPlan {
  const [one, two, three] = [grouped.group1.workouts, grouped.group2.workouts, grouped.group3.workouts];
  const [in2, in3] = [packTwins(one, two), packTwins(one, three)];
  return { workouts: one.map((w, i) => mergeWorkout(w, two[in2[i]] ?? w, three[in3[i]] ?? w)) };
}

/**
 * A stored week as the planner page works on it: the three packs' lists, and the one list it shows.
 * What else is stored on the week or on a pack's list stays on `grouped`, which is what is saved.
 */
export function openStoredWeek(stored: ParsedWeeklyPlan | GroupedWeeklyPlans): { grouped: GroupedWeeklyPlans; one: ParsedWeeklyPlan } {
  if (!('group1' in stored && 'group2' in stored && 'group3' in stored)) {
    const one = withoutEmptyPacks(stored as ParsedWeeklyPlan);
    const { workouts: _list, ...rest } = one;
    const packs = splitIntoGroups(one);
    // Shown as the packs are saved: a pack whose pace is only in the note ("3:50 (4:00) ((4:10))") opens with it.
    return { grouped: { ...rest, ...packs }, one: { ...one, workouts: mergeGroupsToUnified(packs).workouts } };
  }
  // Plans saved before the repeat-block offset fix have three identical packs: split again from pack 1,
  // which holds the coach's own paces, so nothing is lost. Packs that differ are left as saved.
  const g1 = JSON.stringify(stored.group1.workouts);
  const identical = JSON.stringify(stored.group2.workouts) === g1 && JSON.stringify(stored.group3.workouts) === g1;
  if (!identical) return { grouped: stored, one: mergeGroupsToUnified(stored) };
  const split = splitIntoGroups(stored.group1);
  const grouped = {
    ...stored,
    group1: { ...stored.group1, ...split.group1 }, group2: { ...stored.group2, ...split.group2 }, group3: { ...stored.group3, ...split.group3 },
  };
  return { grouped, one: mergeGroupsToUnified(grouped) };
}

// ── applyUnifiedEditsToGroups ────────────────────────────────────────────────
// Writes the unified editor's edit back into three EXISTING group plans. The one
// list can't say everything the three do: a pack may run another distance, other
// reps or another zone, have its own words in a note, its own board image. So only
// what the coach changed is written: `before` is the list as the editor had it, and
// a session that is the same in both stays, in every pack, exactly as it is stored.
// (It used to be split again from the one list, for the whole week, on every save.)
// A workout added in the unified editor has no pack of its own yet: a fresh 3-way split.

/** Each pack's own; never taken from the one list. */
const OWN_FIELDS = new Set(['steps', 'clipboardImageUrl', 'clipboardText']);

/**
 * Old weeks have pack steps that say "pace" or "heart rate" and hold no number. The page shows pack 1's
 * there (packBand), so a save writes what is shown. Returns the same list when there is nothing to fill.
 */
function fillBlanks(stored: WorkoutStep[], shown: WorkoutStep[]): WorkoutStep[] {
  const out = stored.map((s, i) => {
    const w = shown[i];
    if (s.repeatSteps?.length) {
      const inner = fillBlanks(s.repeatSteps, w.repeatSteps!);
      return inner === s.repeatSteps ? s : { ...s, repeatSteps: inner };
    }
    const numbers = (x: WorkoutStep) => [x.targetPaceMinPerKm, x.targetPaceMaxPerKm, x.targetHrMinPct, x.targetHrMaxPct].some((v) => v != null);
    if (s.targetType === 'no_target' || s.targetZone || numbers(s) || !numbers(w)) return s;
    return {
      ...s, targetType: w.targetType, targetPaceMinPerKm: w.targetPaceMinPerKm, targetPaceMaxPerKm: w.targetPaceMaxPerKm,
      targetHrMinPct: w.targetHrMinPct, targetHrMaxPct: w.targetHrMaxPct,
    };
  });
  return out.every((s, i) => s === stored[i]) ? stored : out;
}

/** The session the coach edited: its place in the edited list, and where each of its steps came from. */
export interface EditedSession { index: number; origins?: StepOrigin[] }

function editWorkout(stored: ParsedWorkout, before: ParsedWorkout, after: ParsedWorkout, group: 1 | 2 | 3, origins?: StepOrigin[]): ParsedWorkout {
  const out = { ...stored } as unknown as Record<string, unknown>;
  const [b, a] = [before, after] as unknown as Record<string, unknown>[];
  for (const k of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (OWN_FIELDS.has(k) || sameContent(b[k], a[k])) continue;
    // The import's fixes point at steps by place, so they move with them; a pack without any gets none.
    if (k === 'autoFixes') {
      if (stored.autoFixes) out[k] = origins ? carryFixes(stored.autoFixes, origins) : a[k];
      continue;
    }
    if (out[k] != null && !sameContent(out[k], b[k]) && !sameContent(out[k], a[k])) throw new PackStepsDiffer(); // its own name or words
    if (a[k] == null) delete out[k]; else out[k] = a[k];
  }
  const [was, now] = [splitWorkout(before, group).steps, splitWorkout(after, group).steps];
  const own = stored.steps ?? [];
  const fits = sameShape(own, was);
  const steps = fits ? fillBlanks(own, was) : own;
  if (!sameEdit(before.steps ?? [], after.steps ?? [], origins)) {
    if (!fits) throw new PackStepsDiffer();
    out.steps = carrySteps(steps, was, now, origins, true, { was: before.steps ?? [], now: after.steps ?? [] });
  } else if (steps !== own) out.steps = steps;
  return out as unknown as ParsedWorkout;
}

/** One session as the editor hands it back: in its place, or after the last one when it is new. */
export function putWorkout(workouts: ParsedWorkout[], index: number, workout: ParsedWorkout): ParsedWorkout[] {
  return index < workouts.length ? workouts.map((w, i) => (i === index ? workout : w)) : [...workouts, workout];
}

/** For each session of the edited list, its place in the list before the edit; -1 = it is new. */
function beforeOf(before: ParsedWorkout[], after: ParsedWorkout[], edited?: number): number[] {
  const out = after.map((w) => before.indexOf(w)); // what nobody touched is the same object
  const free = (j: number) => j >= 0 && j < before.length && !out.includes(j);
  if (edited !== undefined && out[edited] < 0 && free(edited) && after.length === before.length) out[edited] = edited;
  after.forEach((w, i) => {
    if (out[i] >= 0) return;
    const alike = before.flatMap((x, j) => (free(j) && sameContent(x, w) ? [j] : []));
    out[i] = alike.includes(i) ? i : alike.length === 1 ? alike[0] : -1;
  });
  const left = before.filter((_, j) => free(j)).length;
  after.forEach((_, i) => {
    if (out[i] >= 0 || !left) return; // all the old ones are known: this one is new
    if (after.length === before.length && free(i)) out[i] = i;
    else throw new PackStepsDiffer(); // an old one that was changed, or a new one: can't be told
  });
  return out;
}

export function applyUnifiedEditsToGroups(
  existing: GroupedWeeklyPlans, unified: ParsedWeeklyPlan, before: ParsedWeeklyPlan = mergeGroupsToUnified(existing), edited?: EditedSession,
): GroupedWeeklyPlans {
  const from = beforeOf(before.workouts, unified.workouts, edited?.index);
  const applyGroup = (group: 1 | 2 | 3): ParsedWeeklyPlan => {
    const stored = existing[`group${group}` as keyof GroupedWeeklyPlans].workouts;
    const twins = packTwins(existing.group1.workouts, stored);
    const done = new Set<number>(); // the pack's sessions that the edited list speaks for
    const list: { j: number; w: ParsedWorkout }[] = [];
    before.workouts.forEach((_, b) => {
      if (from.includes(b)) return;
      if (twins[b] === UNSURE) throw new PackStepsDiffer();
      done.add(twins[b]); // removed by the coach
    });
    unified.workouts.forEach((now, i) => {
      const b = from[i];
      if (b < 0) { list.push({ j: -1, w: splitWorkout(now, group) }); return; }
      const [j, was, origins] = [twins[b] ?? -1, before.workouts[b], edited?.index === i ? edited.origins : undefined];
      if (j === UNSURE && !(sameContent({ ...was, steps: [] }, { ...now, steps: [] }) && sameEdit(was.steps ?? [], now.steps ?? [], origins))) throw new PackStepsDiffer();
      if (j < 0) return; // this pack doesn't have it, or nothing in it was changed
      done.add(j);
      list.push({ j, w: editWorkout(stored[j], was, now, group, origins) });
    });
    // What the one list doesn't show (only this pack has it) stays, after the session it came after.
    stored.forEach((w, j) => {
      if (done.has(j)) return;
      let k = j - 1;
      while (k >= 0 && !list.some((x) => x.j === k)) k--;
      list.splice(k < 0 ? 0 : list.findIndex((x) => x.j === k) + 1, 0, { j, w });
    });
    return { ...existing[`group${group}` as keyof GroupedWeeklyPlans], workouts: list.map((x) => x.w) };
  };
  const differ: number[] = [];
  const [group1, group2, group3] = ([1, 2, 3] as const).map((g) => {
    try { return applyGroup(g); } catch (err) {
      if (!(err instanceof PackStepsDiffer)) throw err;
      differ.push(g);
      return existing.group1; // never returned: every pack is tried so the coach hears about all of them
    }
  });
  if (differ.length) throw new PackStepsDiffer(differ);
  return { ...existing, group1, group2, group3 };
}
