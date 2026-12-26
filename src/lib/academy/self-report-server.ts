import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;
interface Row { athlete_id: string; workout_date: string; activity_id: string | null; [column: string]: unknown }
interface Kept { id: string; activity_id: string | null }
interface Saved { error: { code?: string; message?: string } | null; otherRun: boolean }

const TAKEN = '23505';

/**
 * Save a trainee's report: the row that is this report's is updated, else one is added. It asks the table for no unique
 * rule by name, so it works while a day may hold one report (188) and after a day may hold one for each run.
 *
 * `keeps`, what the day keeps:
 * - 'day': one report, and a new one corrects it, as always.
 * - 'first': its workouts are told apart, and a report is only ever written over one about the same run (two without a
 *   run are the same one), or about a run that is no longer there: a recording replaced by its twin. Another run's is
 *   refused (`otherRun`) and the first stays.
 * - 'run': another run's is added, also beside a removed run's. While the table still keeps one a day, as 'first'.
 */
export async function saveReport(db: Db, row: Row, keeps: 'day' | 'first' | 'run'): Promise<Saved> {
  const table = () => db.from('academy_trainee_reports');
  const failed = (error: Saved['error']): Saved => ({ error, otherRun: false });
  let refused = false;
  // Again when somebody else's write landed between the read and ours.
  for (let i = 0; i < 3; i++) {
    const { data, error } = await table().select('id, activity_id').eq('athlete_id', row.athlete_id).eq('workout_date', row.workout_date);
    if (error) return failed(error);
    const day = (data ?? []) as Kept[];
    let its = day.find((r) => (r.activity_id ?? null) === row.activity_id) ?? null;
    if (!its && keeps === 'day') {
      // Two were kept while the workouts were told apart: neither is the one to write over.
      if (day.length > 1) return { error: null, otherRun: true };
      its = day[0] ?? null;
    }
    // Not taken, or the table was asked for a second one and said no. Only then may it stand in for a removed run's.
    const oneOnly = keeps === 'first' || refused;
    if (!its && oneOnly && row.activity_id) {
      const gone = await withoutRun(db, row.athlete_id, day);
      if (gone.error) return failed(gone.error);
      its = gone.report;
    }
    // The day still has only another run's.
    if (!its && oneOnly && day.length) return { error: null, otherRun: true };

    if (!its) {
      const added = await table().insert(row);
      if (!added.error) return failed(null);
      if (added.error.code !== TAKEN) return failed(added.error);
      refused = true;
      continue;
    }
    // Only over the report that was read.
    const mine = table().update(row).eq('id', its.id);
    const { data: written, error: writeError } = await (its.activity_id ? mine.eq('activity_id', its.activity_id) : mine.is('activity_id', null)).select('id');
    if (writeError && writeError.code !== TAKEN) return failed(writeError);
    if (!writeError && written?.length) return failed(null);
  }
  return failed({ message: 'the report changed meanwhile' });
}

/** A report of this day whose run is no longer among the runner's runs. */
async function withoutRun(db: Db, athleteId: string, day: Kept[]): Promise<{ report: Kept | null; error: Saved['error'] }> {
  const ids = day.flatMap((r) => r.activity_id ?? []);
  if (!ids.length) return { report: null, error: null };
  const { data, error } = await db.from('athlete_activities').select('id').eq('athlete_id', athleteId).in('id', ids);
  if (error) return { report: null, error };
  const there = new Set(((data ?? []) as Array<{ id: string }>).map((r) => String(r.id)));
  return { report: day.find((r) => r.activity_id && !there.has(r.activity_id)) ?? null, error: null };
}
