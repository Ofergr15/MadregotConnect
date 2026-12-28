/**
 * What nobody wrote in a level's plan, as questions with no answer chosen, and the plan with the answers in it (drawing 156). Pure.
 *
 * `base` is the plan as it was read and never changes with an answer: an answer can be taken back. A rest nobody wrote is not in the plan
 * until it is answered, so it can not reach a watch by being overlooked.
 */
import type { ParsedWorkout, RestNotWritten, WorkoutStep } from '@/lib/ai/types';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { contentVersion } from '@/lib/plan-builder/week-version';
import { UNREAD_KM } from './text';

export type Answer = { seconds: number } | { metres: number } | { none: true } | { open: true };
export interface Question {
  id: string;
  kind: 'rest' | 'distance';
  dayOfWeek: number;
  partIndex: number;
  stepPath: number[];
  written: 'no' | 'unknown';
  said: string | null;
  read?: { seconds: number } | { metres: number };
  reps?: number;
  /** There is no step for it: a set in which no rest was read. `stepPath` is the set. */
  inSet?: true;
}

const isRest = (s: WorkoutStep) => s.type === 'rest' || s.type === 'recovery';
const isEnd = (s: WorkoutStep) => s.type === 'warmup' || s.type === 'cooldown';
const NO_REST = /(?:בלי|ללא|אין)\s+(?:מנוחה|מנוחות|הפסקה|הפסקות)|(?:no|without)\s+rest/i;
const idOf = (kind: Question['kind'], w: ParsedWorkout, path: number[], inSet = false) => `${kind}.${w.dayOfWeek}.${w.partIndex ?? 1}.${path.join('-')}${inSet ? 's' : ''}`;

/** A set of one run again and again: where a rest between them is asked. "1 fast / 1 easy" is no such set. */
const plainSet = (s: WorkoutStep) => (s.repeatCount ?? 0) > 1 && s.repeatSteps?.length === 1 && !isRest(s.repeatSteps[0]) && !s.repeatSteps[0].repeatSteps?.length;

export interface Told { rests?: RestNotWritten[]; /** The day's text: "no rest" in it answers the question. */ text?: string; /** The number that was not legible. */ said?: string | null }

/** The questions of one workout. */
export function questionsOf(w: ParsedWorkout, told: Told = {}): Question[] {
  const out: Question[] = [];
  const at = { dayOfWeek: w.dayOfWeek, partIndex: w.partIndex ?? 1 };
  const same = (a: number[], b: number[]) => a.length === b.length && a.every((n, i) => n === b[i]);
  const walk = (steps: WorkoutStep[], path: number[], reps?: number): void => steps.forEach((s, i) => {
    const here = [...path, i];
    if (s.repeatSteps?.length) {
      if (plainSet(s) && !NO_REST.test(told.text ?? '')) out.push({ id: idOf('rest', w, here, true), kind: 'rest', ...at, stepPath: here, written: 'no', said: null, reps: s.repeatCount, inSet: true });
      walk(s.repeatSteps, here, s.repeatCount);
      return;
    }
    if (isRest(s)) {
      const r = told.rests?.find((x) => same(x.stepPath, here));
      if (!r) return;
      const read = r.written === 'unknown' && s.durationValue && s.durationType !== 'open' ? (s.durationType === 'time' ? { seconds: s.durationValue } : { metres: s.durationValue }) : null;
      out.push({ id: idOf('rest', w, here), kind: 'rest', ...at, stepPath: here, written: r.written, said: null, ...(read ? { read } : {}), ...(reps ? { reps } : {}) });
      return;
    }
    if (s.durationType === 'open' && !isEnd(s)) out.push({ id: idOf('distance', w, here), kind: 'distance', ...at, stepPath: here, written: 'no', said: told.said ?? null, ...(reps ? { reps } : {}) });
  });
  walk(w.steps ?? [], []);
  return out;
}

/** The step that stands for the number nobody could read becomes one with no length. null = it is not there: the day was read some other way. */
export function withoutUnreadKm(w: ParsedWorkout): ParsedWorkout | null {
  let found = 0;
  const clean = (t: string | undefined) => t?.replace(new RegExp(String.raw`(?<!\d)${UNREAD_KM}(?:[.,]0)?\s*(?:ק["״']?מ|km)?`, 'gi'), '').replace(/\s+/g, ' ').trim() || undefined;
  const walk = (steps: WorkoutStep[]): WorkoutStep[] => steps.map((s) => {
    if (s.repeatSteps?.length) return { ...s, repeatSteps: walk(s.repeatSteps) };
    if (s.durationType !== 'distance' || s.durationValue !== UNREAD_KM * 1000) return s;
    found += 1;
    const { durationValue: _v, durationMaxValue: _m, ...rest } = s;
    void _v; void _m;
    return { ...rest, durationType: 'open' as const, notes: clean(s.notes) };
  });
  const steps = walk(w.steps ?? []);
  if (found !== 1) return null;
  const { distanceMinKm: _a, distanceMaxKm: _b, distanceToleranceM: _c, activityNameTokens: _d, autoFixes: _e, ...kept } = w;
  void _a; void _b; void _c; void _d; void _e;
  return { ...kept, name: clean(w.name) ?? 'אימון', description: clean(w.description), steps };
}

const inRange = (n: unknown, low: number, high: number): n is number => typeof n === 'number' && Number.isInteger(n) && n >= low && n <= high;
/** One of the answers this question takes, and nothing more in it. */
export function isAnswer(q: Pick<Question, 'kind'>, a: unknown): a is Answer {
  if (!a || typeof a !== 'object' || Array.isArray(a) || Object.keys(a).length !== 1) return false;
  const x = a as Record<string, unknown>;
  if (q.kind === 'rest') return inRange(x.seconds, 5, 1800) || inRange(x.metres, 50, 5000) || x.none === true;
  return inRange(x.metres, 100, 100_000) || x.open === true;
}

const lengthOf = (a: Answer) => ('seconds' in a ? { durationType: 'time' as const, durationValue: a.seconds } : 'metres' in a ? { durationType: 'distance' as const, durationValue: a.metres } : null);

/** The plan with the answers in it. A rest with no answer is left out; a distance with none stays open. */
export function withAnswers(base: ParsedWorkout[], questions: Question[], answers: Record<string, Answer>): ParsedWorkout[] {
  if (!questions.length) return base;
  const workouts = base.map((w) => {
    const mine = questions.filter((q) => q.dayOfWeek === w.dayOfWeek && q.partIndex === (w.partIndex ?? 1));
    if (!mine.length) return w;
    const walk = (steps: WorkoutStep[], path: number[]): WorkoutStep[] => steps.flatMap((s, i): WorkoutStep[] => {
      const here = [...path, i].join('-');
      const q = mine.find((x) => x.stepPath.join('-') === here);
      const a = q && answers[q.id];
      if (s.repeatSteps?.length) {
        const inside = walk(s.repeatSteps, [...path, i]);
        const length = q?.inSet && a ? lengthOf(a) : null;
        return [{ ...s, repeatSteps: length ? [...inside, { order: inside.length + 1, type: 'rest', ...length, targetType: 'no_target' }] : inside }];
      }
      if (!q) return [s];
      const length = a ? lengthOf(a) : null;
      if (q.kind === 'rest') {
        if (!length) return [];
        const { notes: _n, durationMaxValue: _m, ...rest } = s;
        void _n; void _m;
        return [{ ...rest, ...length }];
      }
      return [length ? { ...s, ...length } : s];
    }).map((s, i) => ({ ...s, order: i + 1 }));
    return { ...w, steps: walk(w.steps ?? [], []) };
  });
  return normalizeWorkoutParts({ workouts }).workouts;
}

/** The week's km as written, and whether some of it has none: by time, or open. `km: null` while a distance is asked. */
export function kmOf(workouts: ParsedWorkout[], open: boolean): { km: number | null; kmPartial?: true } {
  if (!workouts.length) return { km: null };
  let metres = 0, partial = false;
  const add = (steps: WorkoutStep[], times: number): void => steps.forEach((s) => {
    if (s.repeatSteps?.length) return add(s.repeatSteps, times * (s.repeatCount || 1));
    if (isRest(s)) return;
    if (s.durationType === 'distance' && s.durationValue) metres += s.durationValue * times; else partial = true;
  });
  for (const w of workouts) add(w.steps ?? [], 1);
  return { km: open || !metres ? null : Math.round(metres / 100) / 10, ...(partial ? { kmPartial: true as const } : {}) };
}

/** The coach's own week over what was read: a day that is as it was shown keeps its reading and its questions; of any other only a set without a rest is asked. */
export function edited(was: { base: ParsedWorkout[]; questions: Question[]; answers: Record<string, Answer> }, workouts: ParsedWorkout[]): { base: ParsedWorkout[]; questions: Question[]; answers: Record<string, Answer>; /** The days that are as they were. */ kept: number[] } {
  const shown = withAnswers(was.base, was.questions, was.answers);
  const base: ParsedWorkout[] = [];
  const questions: Question[] = [];
  const answers: Record<string, Answer> = {};
  const kept: number[] = [];
  for (let day = 0; day < 7; day++) {
    const now = workouts.filter((w) => w.dayOfWeek === day);
    if (!now.length) continue;
    const before = shown.filter((w) => w.dayOfWeek === day);
    if (now.length === before.length && now.every((w, i) => contentVersion(w) === contentVersion(before[i]))) {
      kept.push(day);
      base.push(...was.base.filter((w) => w.dayOfWeek === day));
      for (const q of was.questions.filter((x) => x.dayOfWeek === day)) { questions.push(q); if (was.answers[q.id]) answers[q.id] = was.answers[q.id]; }
      continue;
    }
    const mine = normalizeWorkoutParts({ workouts: now }).workouts;
    base.push(...mine);
    questions.push(...mine.flatMap((w) => questionsOf(w)).filter((q) => q.inSet));
  }
  return { base: normalizeWorkoutParts({ workouts: base }).workouts, questions, answers, kept };
}

/** A level has one pace. The club packs' paces that a reading puts beside it are nobody's here, and a trainee who is also in pack 2 must not meet one. */
export const onePace = (steps: WorkoutStep[]): WorkoutStep[] => steps.map(({ group2Pace: _a, group3Pace: _b, group2HeartRate: _c, group3HeartRate: _d, ...s }) => {
  void _a; void _b; void _c; void _d;
  return s.repeatSteps ? { ...s, repeatSteps: onePace(s.repeatSteps) } : s;
});
