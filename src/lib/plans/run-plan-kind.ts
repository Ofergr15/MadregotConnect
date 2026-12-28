import type { ParsedWorkout } from '@/lib/ai/types';
import { keptCopies, type TwinCandidate } from '@/lib/academy/twins';
import type { createServerClient } from '@/lib/supabase/server';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { workoutPlanForGroup } from './match-athlete-activities';
import { classifyWorkout, type ClassifyOptions } from './session-summary';
import { ASSUMED_PACE, planEstimateOptions } from './step-estimate';

/**
 * What the PLAN says a recorded run was: quality, long or easy. The run lists showed a kind
 * worked out from the run alone (its title and its km), so a 21 km quality morning and an
 * 18.5 km easy run were both "long".
 *
 * The workout is found the way the quality-pace and pace-at-HR routes find it (the stored match,
 * at the group it was matched in) and named by `classifyWorkout` with the week's own easy pace,
 * as the plan screen names it: one workout is not tempo there and easy here.
 */
export type RunPlanKind = 'quality' | 'long' | 'easy';

// Whole words: \b knows no Hebrew letter, and "latest" holds no test. A Hebrew word may carry
// its prefix ("המרוץ", "למבחן").
const HE_PREFIX = '(?:^|[^א-ת])[ובהלמשכ]{0,2}';
const RACE_OR_TEST = new RegExp(`${HE_PREFIX}(?:מרוץ|מירוץ|תחרות|מבחן|טסט)(?![א-ת])|(?:^|[^a-z])(?:race|test)(?![a-z])`, 'i');
const EASY_WORD = /(?:^|[^א-ת])קלה?(?![א-ת])/;

// Anything beside the easy running, in the coaches' own wording: a second part ("+", "ואז", "ו-4 ק״מ"),
// a set, a harder effort. Wide on purpose: a word too many only leaves the run long, as it was.
const MORE_THAN_EASY = new RegExp([
  '\\+', '[,;]\\s*\\d', '(?:^|[^א-ת])ו[-־]?\\s?\\d', '\\d\\s*[x×]', '[x×]\\s*\\d', 'ואז', 'ומשם', 'אחרי', 'אחרון', 'אחרונ', 'סיום', 'לסיים', 'כולל', 'פעמים',
  'קצב', 'מרתון', 'חצי', '(?:^|[^א-ת])[בה]?סף(?![א-ת])', 'טמפו', 'חזק', 'מהיר', 'בינוני', 'מתגבר', 'הגבר', 'פרוגרסיב', 'אינטרוול', 'חזרות',
  'גבע', 'עלייה', 'עליה', 'עליות', 'האצ', 'תאוצ', 'סטרייד', 'ארוך', 'קשה', 'מתון', 'אח["״]כ', 'אחר כך', 'ספרינט',
  '(?:^|[^a-z])(?:h?mp|hm)(?![a-z])', 'pace', 'fast', 'tempo', 'threshold', 'stride', 'hard',
].join('|'), 'i');
/** "בקצב קל", "קצב חופשי": still the easy run. */
const EASY_EFFORT = /ב?קצב\s+(?:קלה?|נוח|חופשי|רגוע|שחרור)(?![א-ת])/g;
const WRITTEN_PACE = /(?:ב?קצב\s*:?\s*(?:של\s*)?)?(\d{1,2})[:.]([0-5]\d)/g;
/** Under 2:30 it is a time ("1:30 שעות"), not a pace. */
const FASTEST_PACE = 150;

/** The words say an easy run and nothing else. A pace in them is the easy run's own only from the week's easy pace and slower. */
function onlyEasy(words: string, opts: ClassifyOptions): boolean {
  if (!EASY_WORD.test(words)) return false;
  const easyFrom = Math.max(opts.easyBand?.min ?? ASSUMED_PACE.running.min, 280);
  for (const [, min, sec] of words.matchAll(WRITTEN_PACE)) {
    const pace = Number(min) * 60 + Number(sec);
    if (pace >= FASTEST_PACE && pace < easyFrom) return false;
  }
  return !MORE_THAN_EASY.test(words.replace(EASY_EFFORT, ' ').replace(WRITTEN_PACE, ' '));
}

const LONG_WORD = /ארוכה|long run/i;
/** The same rule with the km taken out: what the steps alone say. */
const withoutKm = (workout: ParsedWorkout, opts: ClassifyOptions) => classifyWorkout({ ...workout, distanceMinKm: 1, distanceMaxKm: 1 }, opts);

/**
 * Long only for its km, though it opens with a warm-up of two parts or more ("2 ק״מ 5:00" and then "3 ק״מ 4:40", which the plan's
 * reader keeps as two warm-up steps) and its steps alone are a quality session. One warm-up and 20 km at a pace is the long run it was.
 */
export function isLongForItsKmOnly(workout: ParsedWorkout, opts: ClassifyOptions = {}): boolean {
  const steps = workout.steps ?? []; // an old stored workout may have no list; asked before the switch is
  const main = steps.findIndex((s) => s.type !== 'warmup' && s.type !== 'rest' && s.type !== 'recovery');
  const parts = steps.slice(0, Math.max(main, 0)).filter((s) => s.type === 'warmup').length;
  const words = [workout.name, workout.workoutName, workout.description].filter(Boolean).join(' ');
  return parts >= 2 && !LONG_WORD.test(words) && classifyWorkout(workout, opts) === 'long_run' && withoutKm(workout, opts) === 'tempo';
}

/** The club-wide switch `run_kind_warmup_parts`. Not read = off. */
async function warmupPartsOn(db: ReturnType<typeof createServerClient>): Promise<boolean> {
  const { rows, failed } = await readClubEnablementRows(['run_kind_warmup_parts'], db);
  return !failed && resolveClubScope('run_kind_warmup_parts', rows ?? []);
}

/**
 * One workout's word, or null when the plan does not really say. `classifyWorkout` decides; two
 * of its answers are not taken as they are, because here they would replace what the runner sees:
 *  - long only for its km, though the coach wrote "קלה" / "קל" and nothing beside it: easy. Asked
 *    by the same rule with the km taken out, so steps with work in them keep it long too.
 *  - easy is also its answer when it recognised nothing. A race or a test is not an easy run.
 */
export function planKindOf(workout: ParsedWorkout, opts: ClassifyOptions = {}): RunPlanKind | null {
  const words = [workout.name, workout.workoutName, workout.description].filter(Boolean).join(' ');
  let type = classifyWorkout(workout, opts);
  if (type === 'long_run' && onlyEasy(words, opts) && !LONG_WORD.test(words) && withoutKm(workout, opts) === 'easy') type = 'easy';
  switch (type) {
    case 'intervals': case 'tempo': case 'fartlek': case 'progressive': return 'quality';
    case 'long_run': return 'long';
    default: return RACE_OR_TEST.test(words) ? null : 'easy';
  }
}

/**
 * Run id → its kind by the plan, only for runs with a stored match whose workout is still in
 * the plan. A run recorded twice (watch and Strava) has its match on one recording: the other
 * one in `runs` gets the same word. null = the read failed (say nothing, never "no plan"). The
 * runs must already be ones the caller may see.
 */
export async function runPlanKinds(
  supabase: ReturnType<typeof createServerClient>,
  runs: TwinCandidate[],
): Promise<Map<string, RunPlanKind> | null> {
  const out = new Map<string, RunPlanKind>();
  if (!runs.length) return out;
  const { data: matches, error } = await supabase
    .from('activity_plan_matches')
    .select('activity_id, weekly_plan_id, workout_key, group_number')
    .in('activity_id', runs.map((r) => r.id));
  if (error) return null;
  const planIds = [...new Set((matches || []).map((m) => m.weekly_plan_id))];
  if (!planIds.length) return out;
  const { data: plans, error: planError } = await supabase
    .from('weekly_plans').select('id, parsed_workouts').in('id', planIds);
  if (planError) return null;

  const planById = new Map((plans || []).map((p) => [p.id, p.parsed_workouts]));
  // Many runs share a week and a group: each is normalized once.
  const weeks = new Map<string, { workouts: ParsedWorkout[]; opts: ClassifyOptions }>();
  let warmupParts: Promise<boolean> | null = null; // asked only when a workout here depends on it
  for (const m of matches || []) {
    const group = m.group_number || 2;
    const at = `${m.weekly_plan_id}:${group}`;
    try {
      let week = weeks.get(at);
      if (!week) {
        const workouts = workoutPlanForGroup(planById.get(m.weekly_plan_id), group)?.workouts ?? [];
        week = { workouts, opts: { easyBand: planEstimateOptions(workouts).easyBand } };
        weeks.set(at, week);
      }
      const workout = week.workouts.find((w) => w.workoutKey === m.workout_key);
      let kind = workout ? planKindOf(workout, week.opts) : null;
      if (workout && kind === 'long' && isLongForItsKmOnly(workout, week.opts) && await (warmupParts ??= warmupPartsOn(supabase))) kind = 'quality';
      if (kind) out.set(m.activity_id, kind);
    } catch {
      // A plan that cannot be read says nothing about its run; the others still answer.
    }
  }

  // The match may sit on either recording. One with a match of its own keeps its own answer.
  const matched = new Set((matches || []).map((m) => m.activity_id));
  const copies = [...keptCopies(runs)];
  const share = (from: string, to: string) => {
    const kind = out.get(from);
    if (kind && !matched.has(to) && !out.has(to)) out.set(to, kind);
  };
  for (const [copy, kept] of copies) share(copy, kept);
  for (const [copy, kept] of copies) share(kept, copy);
  return out;
}
