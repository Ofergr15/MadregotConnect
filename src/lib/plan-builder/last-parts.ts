import type { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr } from '@/lib/utils';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { workoutsOf } from '@/lib/plans/week-guard';
import { fetchAllRows } from '@/lib/supabase/paginate';
import type { VersionRow, Who } from './server';

type Db = ReturnType<typeof createServerClient>;
type Keyed = { workout_key: string | null };
/** The app gives up on the whole week after 15 seconds: this may not hold it back. */
const WAIT_MS = 3000;

/**
 * `lastParts` of a week: per date, the highest part number a workout of that day ever had, by every version that went out,
 * by what was sent to a watch and by what was run. A new workout of the day takes a number after it: with the number of one
 * that was run and taken out it has that one's key, and never reaches the watch (lib/watch/ran). A club week = over everybody,
 * a trainee's = theirs alone. Numbers only, no names and no ids. Null = nothing went out, or it could not be read: the week is
 * answered without it. The same when it is not read within `waitMs`.
 */
export async function lastPartsOf(db: Db, week: string, versions: VersionRow[], who: Who, rowId: string | null, waitMs = WAIT_MS): Promise<Record<string, number> | null> {
  const top = await usedPartsOf(db, versions, who, rowId, waitMs);
  return top?.size ? Object.fromEntries([...top].sort(([a], [b]) => a - b).map(([day, part]) => [addDaysToDateStr(week, day), part])) : null;
}

/** The same by day of the week (0 = Sunday). Empty = nothing was ever used; null = not read, or not in time. */
export async function usedPartsOf(db: Db, versions: VersionRow[], who: Who, rowId: string | null, waitMs = WAIT_MS): Promise<Map<number, number> | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => { timer = setTimeout(() => { console.warn('[plan-builder] last parts not read in time'); done(null); }, waitMs); });
  try { return await Promise.race([readUsedParts(db, versions, who, rowId), late]); } finally { clearTimeout(timer); }
}

/** Never throws. */
async function readUsedParts(db: Db, versions: VersionRow[], who: Who, rowId: string | null): Promise<Map<number, number> | null> {
  try {
    const top = new Map<number, number>();
    const note = (day: number, part: number) => { if (day >= 0 && day <= 6 && part > (top.get(day) ?? 0)) top.set(day, part); };
    const noteKey = (key: string | null | undefined) => { const at = /^day-(\d)-part-(\d+)/.exec(key ?? ''); if (at) note(Number(at[1]), Number(at[2])); };

    for (const v of versions) {
      if (v.state !== 'published' && !v.published_at) continue;
      const body = normalizeParsedWorkouts(v.body) as unknown as Record<string, unknown> | null;
      // One list, or a list per pack. A row with no steps (rest) is not sent: its number was not used.
      for (const w of [body, body?.group1, body?.group2, body?.group3, ...Object.values(body?.packWeeks ?? {})].flatMap(workoutsOf)) if (w.steps?.length) { note(w.dayOfWeek, w.partIndex ?? 1); noteKey(w.workoutKey); }
    }

    const plans = [...new Set([rowId, ...versions.map((v) => v.plan_id)].filter((x): x is string => !!x))];
    if (plans.length) {
      const read = (table: 'workout_deliveries' | 'activity_plan_matches', plan: string) => fetchAllRows<Keyed>((from, to) => {
        const q = db.from(table).select('workout_key', from ? undefined : { count: 'exact' }).in(plan, plans);
        return (who ? q.eq('athlete_id', who) : q).order('id').range(from, to);
      });
      const [sent, ran] = await Promise.all([read('workout_deliveries', 'plan_id'), read('activity_plan_matches', 'weekly_plan_id')]);
      for (const r of [...sent, ...ran]) noteKey(r.workout_key);
    }
    return top;
  } catch (e) {
    console.warn('[plan-builder] last parts not read', e instanceof Error ? e.message : e);
    return null;
  }
}

/** Of these numbers ("day-4-part-1"), the ones whose workout was run: a run is matched to it, or its delivery says that it was done. Throws when not read. */
export async function ranNumbers(db: Db, plans: string[], who: Who, numbers: string[]): Promise<Set<string>> {
  const ran = new Set<string>();
  if (!plans.length) return ran;
  await Promise.all(numbers.map(async (n) => {
    const matched = db.from('activity_plan_matches').select('workout_key').in('weekly_plan_id', plans).like('workout_key', `${n}-%`);
    const done = db.from('workout_deliveries').select('workout_key').in('plan_id', plans).like('workout_key', `${n}-%`).not('device_confirmed_at', 'is', null);
    const read = await Promise.all([(who ? matched.eq('athlete_id', who) : matched).limit(1), (who ? done.eq('athlete_id', who) : done).limit(1)]);
    for (const r of read) { if (r.error) throw r.error; if (r.data?.length) ran.add(n); }
  }));
  return ran;
}
