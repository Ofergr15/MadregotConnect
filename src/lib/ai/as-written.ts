import type { NotWritten, ParsedWeeklyPlan, ParsedWorkout, WorkoutStep } from './types';
import { WORKOUT_PARSER_SYSTEM_PROMPT } from './prompt';
import { restsNotWritten, withoutTold, type RestSource } from './unwritten-rests';
import { ASK_DAY } from '@/lib/plans/bad-day';
import { classifyWorkout, isQualityWorkout } from '@/lib/plans/session-summary';
import { workoutSections } from '@/lib/plans/workout-shape';

/**
 * `entry_same_result` (off): a plan reads the same from a photo, a PDF or a text. Asked for by a reading for ONE trainee
 * (POST /api/parse-workout with `for_trainee`); the club's plan is read as it always was, with WORKOUT_PARSER_SYSTEM_PROMPT as it is.
 *
 *  1. a warm-up or a cool-down nobody wrote is not added. The answer says which are not there (`notWritten`);
 *  2. a workout is called by what is in it, never by its day;
 *  3. an easy run with a written length is a step of that length, not "until the button";
 *  4. the easy part at the end is what was written: a cool-down only where a word says so;
 *  5. a rest nobody wrote is said, and stays until the coach decides (`restsNotWritten`, ./unwritten-rests.ts).
 *
 * The model is told all of them, and what can be known without it is settled here, so an answer in the old style comes out the same.
 */

/** The rules of the prompt that say otherwise, each with what stands in its place. Every one of them is found once (a test). */
export const AS_WRITTEN_RULES: ReadonlyArray<readonly [was: string, now: string]> = [
  [
    '8. **If no warmup/cooldown is explicitly mentioned** for an interval session, add a 2km warmup and 1.5km cooldown.',
    '8. **Add nothing**: if no warmup or cooldown is written for a day, output none. NEVER invent a step, a distance or a rest the coach did not write, also not for an interval session. A set with no rest written has no rest step.\n'
      + '   Every step of type "rest" or "recovery" MUST carry "written": true if the document or text itself says this rest, false if it does not, "unsure" if you cannot tell. Answer honestly: false and "unsure" are fine, a guess of true is not.',
  ],
  [
    '9. **Workout naming**: Use descriptive Hebrew-friendly names: "אימון אינטרוולים", "ריצה ארוכה", "טמפו", "שחרור", or English equivalents.',
    '9. **Workout naming**: by what is in the workout (see "Workout names" below).',
  ],
  [
    '1. **Workout names**: Simple Hebrew day names only: "יום ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"',
    '1. **Workout names**: what is in the workout, in Hebrew, NEVER the name of a day: "6 × 800 מ׳", "ריצה קלה", "ריצה ארוכה", "טמפו", "פארטלק". If the coach gave the workout a name of its own, use it',
  ],
  [
    '2. **Easy/recovery runs**: ONE single step, durationType "open" (Lap Button Press). All info in notes:\n   - notes: "60-80 דקות 4:40-5:15 כל 10 דקות גומי או 5-6 גרם פחמימה"',
    '2. **Easy/recovery runs**: ONE single step, with the length the coach wrote:\n'
      + '   - "8 ק״מ קל" → type "active", durationType "distance", durationValue 8000, targetZone "easy"\n'
      + '   - "45 דקות קל" → durationType "time", durationValue 2700\n'
      + '   - a range ("60-80 דקות", "12-14 ק״מ") → the middle as durationValue, and the range itself stays in notes: "60-80 דקות 4:40-5:15 כל 10 דקות גומי או 5-6 גרם פחמימה"\n'
      + '   - durationType "open" (Lap Button Press) ONLY when no length is written at all',
  ],
  [
    '7. **Final step (not cooldown)**: Use type "active" (NOT "cooldown"). Notes: "2 km, 5:00-5:30"',
    '7. **Final easy step**: as it is written. With a word for it (שחרור, צינון, קולדאון, קל) → type "cooldown", and keep the word in notes. With only a length and a pace ("2 ק״מ 5:00-5:30") → type "active". Its length is the written one',
  ],
  [
    '16. **No warmup/cooldown for easy runs**: Easy runs are just 1 open step.',
    '16. **No warmup/cooldown for easy runs**: Easy runs are just 1 step.',
  ],
  [
    'Step 1. Run — Lap Button Press, 60-80 דקות 4:40-5:15 כל 10 דקות גומי או 5-6 גרם פחמימה',
    'Step 1. Run — 1:10:00, 60-80 דקות 4:40-5:15 כל 10 דקות גומי או 5-6 גרם פחמימה',
  ],
  // The example that taught a rest: "3x45שנ 3:50 (4:00) ((4:10))" has none in it.
  ['3x[interval 45s pace 225-235, rest], rest 120s', '3x[interval 45s pace 225-235] (no rest is written inside the 3x, so there is none), rest 120s'],
  ['          "notes": null,\n          "repeatCount": null,', '          "notes": null,\n          "written": null,\n          "repeatCount": null,'],
  ['"durationValue": 40, "targetType": "no_target", "notes": "הליכה"}', '"durationValue": 40, "targetType": "no_target", "notes": "הליכה", "written": true}'],
];

let built: string | null = null;
export function asWrittenPrompt(): string {
  built ??= AS_WRITTEN_RULES.reduce((text, [was, now]) => text.split(was).join(now), WORKOUT_PARSER_SYSTEM_PROMPT);
  return built;
}

// ── 3. the length of an easy run ───────────────────────────────────────────────────────

const NUM = String.raw`\d{1,3}(?:[.,]\d{1,2})?`;
/** A length at the head of a note, with nothing before it but the words of an easy run: "8 ק״מ קל", "ריצה קלה 60-80 דקות". Not the 2 of "אחרי 2 קמ ג׳ל". */
const LEAD = new RegExp(
  String.raw`^\s*((?:(?:ריצה|ריצת|קל|קלה|שחרור|חופשית|חימום|easy|run|jog)[\s:,]+)*)(${NUM})(?:\s*[-–—]\s*(${NUM}))?\s*`
  + String.raw`(?:(ק["״׳']{0,2}מ|קילומטר(?:ים)?|kms?|k)|(דק(?:ות|['׳])?|min(?:ute)?s?))(?![\u0590-\u05FFa-z])[\s,.·:]*`, 'i');

/** "8 ק״מ קל" on a step until the button → 8 km. Of a range the middle, as the typed plan's reader (day-session/workout.ts); minutes keep both ends. */
function withLength(step: WorkoutStep): WorkoutStep {
  if (step.durationType !== 'open' || step.durationValue || step.repeatSteps?.length || !step.notes) return step;
  if (step.type === 'rest' || step.type === 'recovery') return step;
  const m = LEAD.exec(step.notes);
  if (!m) return step;
  const [a, b] = [m[2], m[3] ?? m[2]].map((t) => Number(t.replace(',', '.')));
  const [low, high] = [Math.min(a, b), Math.max(a, b)];
  if (!(low > 0) || (m[4] && high > 100)) return step;
  if (m[4]) {
    const out: WorkoutStep = { ...step, durationType: 'distance', durationValue: Math.round((low + high) * 500) };
    return low === high ? withNotes(out, m[1] + step.notes.slice(m[0].length)) : out;
  }
  const out: WorkoutStep = { ...step, durationType: 'time', durationValue: Math.round(low * 60) };
  return low === high ? withNotes(out, m[1] + step.notes.slice(m[0].length)) : { ...out, durationMaxValue: Math.round(high * 60) };
}

/** The length is on the step now, so the note does not say it a second time on the watch. */
function withNotes(step: WorkoutStep, text: string): WorkoutStep {
  return { ...step, notes: text.replace(/\s+/g, ' ').replace(/^[\s,:]+|[\s,:]+$/g, '') || undefined };
}

// ── 4. the easy part at the end ────────────────────────────────────────────────────────

const HE = (words: string) => String.raw`(?<![\u0590-\u05FF])(?:${words})(?![\u0590-\u05FF])`;
const COOL_WORD = new RegExp(String.raw`${HE('שחרור|צינון|קולדאון|קול דאון')}|cool[\s-]?down`, 'i');
const EASY_WORD = new RegExp(String.raw`${HE('קל|קלה|קלות')}|\beasy\b`, 'i');
const WARM_WORD = new RegExp(String.raw`${HE('ה?חימום|ווארם ?אפ')}|warm[\s-]?up`, 'i');

const runs = (s: WorkoutStep) => s.type !== 'rest' && s.type !== 'recovery';

function endAsWritten(steps: WorkoutStep[]): WorkoutStep[] {
  const last = steps.length - 1;
  const end = steps[last];
  if (last < 1 || end.type !== 'active' || end.repeatSteps?.length) return steps;
  // After work only: the second half of an easy run is no cool-down.
  if (!steps.slice(0, last).some((s) => s.repeatSteps?.length || s.type === 'interval')) return steps;
  const said = COOL_WORD.test(end.notes ?? '') || (EASY_WORD.test(end.notes ?? '') && end.targetType !== 'heart_rate');
  return said ? [...steps.slice(0, last), { ...end, type: 'cooldown' }] : steps;
}

// ── 1. what nobody wrote ───────────────────────────────────────────────────────────────

/** The two lengths the old rule named. Taken off only from a reading of a TEXT that has neither the word nor the length. */
const ADDED = {
  warmup: { metres: 2000, word: WARM_WORD, length: /(?<![\d.,:])2(?:[.,]0)?\s*(?:ק|k)|2000|קילומטריים|שני\s+ק|שתי/i },
  cooldown: { metres: 1500, word: COOL_WORD, length: /1[.,]5|1500|וחצי/ },
} as const;

function withoutAdded(steps: WorkoutStep[], text: string | undefined): WorkoutStep[] {
  if (!text) return steps;
  const added = (s: WorkoutStep | undefined, kind: keyof typeof ADDED) => !!s && s.type === kind && s.durationType === 'distance'
    && s.durationValue === ADDED[kind].metres && !ADDED[kind].word.test(text) && !ADDED[kind].length.test(text);
  let out = steps;
  if (out.length > 1 && added(out[0], 'warmup')) out = out.slice(1);
  if (out.length > 1 && added(out[out.length - 1], 'cooldown')) out = out.slice(0, -1);
  return out === steps ? steps : out.map((s, i) => ({ ...s, order: i + 1 }));
}

/** The parts of one session that are saved one by one: the warm-up of "main" is the part before it. */
const PIECES = new Set<ParsedWorkout['partKind']>(['warmup', 'test', 'main', 'cooldown']);

function notThere(w: ParsedWorkout): NotWritten['parts'] {
  if (PIECES.has(w.partKind) || !w.steps?.length || !isQualityWorkout(w)) return [];
  const kinds = workoutSections(w.steps).map((s) => s.kind);
  const ran = w.steps.filter(runs);
  const easy = (s: WorkoutStep | undefined) => !!s && !s.repeatSteps?.length && s.type === 'active' && (s.targetZone === 'easy' || EASY_WORD.test(s.notes ?? ''));
  return [
    ...(kinds.includes('warmup') || easy(ran[0]) ? [] : ['warmup' as const]),
    ...(kinds.includes('cooldown') || easy(ran[ran.length - 1]) ? [] : ['cooldown' as const]),
  ];
}

// ── 2. the name ────────────────────────────────────────────────────────────────────────

const DAYS = String.raw`(?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת|[א-ו]['׳’]|sunday|monday|tuesday|wednesday|thursday|friday|saturday)`;
const DATE = String.raw`(?:\s*\(?\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?\)?)?`;
/** "יום שלישי", "שלישי 5.1 - …", "ריצת שבת", "שלישי בוקר". Not "שני ק״מ": a day's name is followed by an end, a sign, or which workout it is. */
const DAY_HEAD = new RegExp(String.raw`^\s*(?:(?:אימון|ריצת|ריצה)\s+(?:של\s+)?)?(?:יום\s+)?${DAYS}${DATE}\s*(?:$|[-–—:·,|]\s*|(?=\(?(?:בוקר|ערב|אופצי|morning|evening|optional)))`, 'i');
const DAY_TAIL = new RegExp(String.raw`\s*[-–—:·,|(]\s*(?:יום\s+)?${DAYS}${DATE}\)?\s*$`, 'i');
/** Which of the day's workouts it is: said beside the name, and no name by itself. */
const WHICH = /^(?:בוקר|ערב|אופציה|אופציונלי|morning|evening|optional)(?:\s*[-–—,]\s*(?:בוקר|ערב|אופציה|אופציונלי|morning|evening|optional))*$/i;
const NO_NAME = /^(?:אימון|אימון אינטרוולים|אינטרוולים|ריצה|workout|run|interval session|intervals?)?$/i;

/** A set with no one name of its own. */
const REPS = 'אימון חזרות';
const SHAPES: Partial<Record<string, string>> = { easy: 'ריצה קלה', long_run: 'ריצה ארוכה', tempo: 'טמפו', intervals: REPS };

export type NameOf = (content: string, steps: WorkoutStep[]) => string;

function named(w: ParsedWorkout, nameOf: NameOf): string {
  const asks = (w.name ?? '').includes(ASK_DAY);
  const own = (w.name ?? '').split(ASK_DAY).join('').replace(/^[\s·]+|[\s·]+$/g, '');
  const left = own.replace(DAY_HEAD, '').replace(DAY_TAIL, '').replace(/^\(([^()]*)\)$/, '$1').trim();
  const which = WHICH.test(left) ? left : '';
  let name = left;
  if (which || NO_NAME.test(left)) {
    name = fromContent(w, nameOf) || left || 'אימון';
    if (which) name = `${name} - ${which}`;
  }
  return asks ? `${name} · ${ASK_DAY}` : name;
}

function fromContent(w: ParsedWorkout, nameOf: NameOf): string {
  if (!w.steps?.length) return '';
  const words = [w.description, ...w.steps.flatMap((s) => [s.notes, ...(s.repeatSteps ?? []).map((r) => r.notes)])].filter(Boolean).join('\n');
  const name = nameOf(words, w.steps);
  if (name === 'אינטרוולים') return REPS;
  if (name !== 'אימון') return name;
  // No word says it: its shape does.
  return SHAPES[classifyWorkout({ ...w, name: '', description: undefined })] ?? name;
}

// ── all of it ──────────────────────────────────────────────────────────────────────────

/** Before the plan is normalized: its km, keys and hints are then of these steps. `textOf`: what was typed for the workout's day. */
export function asWritten(workouts: ParsedWorkout[], nameOf: NameOf, textOf: (w: ParsedWorkout) => string | undefined = () => undefined): ParsedWorkout[] {
  return workouts.map((w) => {
    const steps = endAsWritten(withoutAdded((w.steps ?? []).map(withLength), textOf(w)));
    return { ...w, steps, name: named({ ...w, steps }, nameOf) };
  });
}

/** How far a runner goes who warms up and cools down all the same. The club's usual lengths, which the reading used to add. */
const USUAL = { warmup: 2000, cooldown: 1500 } as const;

/**
 * After it is normalized: what is not there, for the coach to add with one tap. A run of such a day is longer than its plan by a
 * warm-up and a cool-down, and the matcher (lib/plans/activity-matcher.ts) leaves out a run that is 1.2 km off, or three times the
 * tolerance: so that limit is wider by what is missing, unless the coach wrote the day's km. And each rest nobody wrote.
 */
export function sayNotWritten(plan: ParsedWeeklyPlan, from: (w: ParsedWorkout) => RestSource): ParsedWeeklyPlan {
  const notWritten: NotWritten[] = [];
  const rests = plan.workouts.flatMap((w) => restsNotWritten(w, from(w)));
  const workouts = plan.workouts.map((told) => {
    const w = { ...told, steps: withoutTold(told.steps) };
    const parts = notThere(w);
    if (!parts.length) return w;
    notWritten.push({ dayOfWeek: w.dayOfWeek, partIndex: w.partIndex ?? 1, parts });
    if (w.distanceMinKm || !w.expectedDistanceM) return w;
    const more = parts.reduce((sum, p) => sum + USUAL[p], 0);
    return { ...w, distanceToleranceM: Math.round(Math.max(w.distanceToleranceM ?? 0, 400) + more / 3) };
  });
  return { ...plan, workouts, notWritten, restsNotWritten: rests };
}
