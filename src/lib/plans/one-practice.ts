import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

/**
 * A PRACTICE CUT IN PARTS IS ONE WORKOUT (Ofer, 2.1.2027).
 *
 * "חימום קצר / מרתון טבריה – 10 ק״מ / שחרור עצמאי" stood in one cell under one day, and the reader was told to save a warm-up, a race and what
 * comes after as three. The watch got three workouts, and a run recorded in one go was matched to the warm-up, which held the whole day's km.
 * The reader no longer does it (lib/ai/prompt.ts). This joins what was read before, and a reading that still comes cut.
 *
 * Joined: a day that begins with a warm-up or ends with a cool-down and has nothing that stands on its own beside it. Never joined: morning
 * and evening, a `single`, something optional, two mains. The key of the joined workout is another one, so a day that already went
 * out is left as it is (`out`): deliveries and matched runs point at its parts.
 */
const ON_ITS_OWN = new Set<ParsedWorkout['partKind']>(['morning', 'evening', 'single']);
const COOLDOWN = /שחרור|קולדאון|צינון|cool\s?-?down/i;
const WARMUP = /חימום|ווארם|warm\s?-?up/i;
const saidIn = (w: ParsedWorkout, re: RegExp) => re.test(`${w.name || ''} ${(w.steps ?? []).map((s) => s.notes || '').join(' ')}`);

const isCut = (day: ParsedWorkout[]): boolean => {
  if (day.length < 2 || day.some((w) => !w.partKind || ON_ITS_OWN.has(w.partKind) || w.optional || w.originalKey || !w.steps?.length)) return false;
  const first = day[0], last = day[day.length - 1];
  return first.partKind === 'warmup' || last.partKind === 'cooldown';
};

const metres = (steps: WorkoutStep[] = []): number => steps.reduce((n, s) => n
  + (s.repeatSteps?.length ? (s.repeatCount || 1) * metres(s.repeatSteps) : s.durationType === 'distance' ? s.durationValue || 0 : 0), 0);

/** The km of the day: the coach's range for the whole day is left on one of the parts, or each part has its own. */
function kmOf(day: ParsedWorkout[]): Pick<ParsedWorkout, 'distanceMinKm' | 'distanceMaxKm'> {
  const told = day.filter((w) => w.distanceMaxKm);
  if (!told.length) return {};
  const rest = day.filter((w) => !told.includes(w)).reduce((n, w) => n + metres(w.steps), 0) / 1000;
  const max = told.reduce((n, w) => n + w.distanceMaxKm!, 0), min = told.reduce((n, w) => n + (w.distanceMinKm ?? w.distanceMaxKm!), 0);
  // One range, longer than all the others together, is the day's.
  const more = told.length === 1 && max > rest ? 0 : rest;
  return { distanceMinKm: min + more, distanceMaxKm: max + more };
}

function join(day: ParsedWorkout[]): ParsedWorkout {
  const middle = day.filter((w) => w.partKind === 'test' || w.partKind === 'main').filter((w) => !saidIn(w, COOLDOWN) || w.partKind === 'test');
  const named = middle.find((w) => w.partKind === 'test') ?? middle[0] ?? day[0];
  const { workoutKey: _k, partIndex: _i, partCount: _c, partKind: _p, dayPlace: _d, expectedDistanceM: _m, expectedDurationSec: _s, distanceToleranceM: _t,
    clipboardImageUrl: _u, clipboardText: _x, distanceMinKm: _a, distanceMaxKm: _b, autoFixes: _f, ...kept } = named;
  const steps = day.flatMap((w, i) => w.steps.map((s) => {
    // "שחרור" read as a plain run because it came as the rest of the day.
    const type = s.repeatSteps?.length || s.targetPaceMinPerKm ? s.type
      : i === day.length - 1 && saidIn(w, COOLDOWN) ? 'cooldown' as const
        : i === 0 && saidIn(w, WARMUP) ? 'warmup' as const : s.type;
    return type === s.type ? s : { ...s, type };
  })).map((s, i) => ({ ...s, order: i + 1 }));
  const words = [...new Set(day.map((w) => w.description?.trim()).filter(Boolean))].join('\n');
  // A repair names its step by its place, which is further on now.
  const before = (i: number) => day.slice(0, i).reduce((n, w) => n + w.steps.length, 0);
  const fixes = day.flatMap((w, i) => (w.autoFixes ?? []).map((f) => ({ ...f, stepPath: f.stepPath.map((at, depth) => (depth ? at : at + before(i))) })));
  return {
    ...kept, ...kmOf(day), ...(words ? { description: words } : {}), ...(day.some((w) => w.important) ? { important: true } : {}),
    ...(fixes.length || day.every((w) => w.autoFixes) ? { autoFixes: fixes } : {}), partIndex: 1, partCount: 1, partKind: 'single', workoutKey: `day-${named.dayOfWeek}-part-1-single`, steps,
  };
}

/** `out`: the week the runners have. Nothing to join = the very same list. */
export function onePractice<T extends ParsedWorkout>(workouts: T[], out?: readonly ParsedWorkout[] | null): T[] {
  const whole = new Map<number, ParsedWorkout>();
  for (const d of new Set(workouts.map((w) => w?.dayOfWeek))) {
    if (out && out.filter((w) => w.dayOfWeek === d).length > 1) continue;
    const day = workouts.filter((w) => w?.dayOfWeek === d).sort((a, b) => (a.partIndex ?? 0) - (b.partIndex ?? 0));
    if (isCut(day)) whole.set(d, join(day));
  }
  if (!whole.size) return workouts;
  const done = new Set<number>();
  return workouts.flatMap((w) => {
    const one = whole.get(w.dayOfWeek);
    if (!one) return [w];
    if (done.has(w.dayOfWeek)) return [];
    done.add(w.dayOfWeek);
    return [one as T];
  });
}

/** The same for a week with a body. */
export function onePracticeWeek<B>(body: B, out?: { workouts?: readonly ParsedWorkout[] } | null): B {
  const list = (body as { workouts?: unknown } | null)?.workouts;
  if (!Array.isArray(list)) return body;
  const now = onePractice(list as ParsedWorkout[], out?.workouts);
  return now === list ? body : { ...body, workouts: now };
}

/** The website's stored draft, which holds a list for each pack. */
export function onePracticeRow<B>(stored: B): B {
  if (!stored || typeof stored !== 'object') return stored;
  const packs = Object.entries(stored).map(([k, v]) => [k, /^group\d$/.test(k) ? onePracticeWeek(v) : v] as const);
  return onePracticeWeek(packs.every(([k, v]) => v === (stored as Record<string, unknown>)[k]) ? stored : Object.fromEntries(packs) as B);
}
