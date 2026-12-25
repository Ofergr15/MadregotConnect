import type { SupabaseClient } from '@supabase/supabase-js';
import { COACH_ID } from '@/lib/constants';
import { PlanNotRead } from './given-plan';
import { weekByHand } from './personal-week';
import { publishedOf, type ClubWeekRow } from './published-week';
import { isManualPlan } from './scope-server';

/** The club's rows of these weeks, newest first, whatever their status. Throws when not read. */
export async function clubRowsOf(db: SupabaseClient, weeks: string[]): Promise<ClubWeekRow[]> {
  const { data, error } = await db.from('weekly_plans').select('id, week_start_date, athlete_id, status, parsed_workouts')
    .eq('coach_id', COACH_ID).in('week_start_date', weeks).is('athlete_id', null).order('created_at', { ascending: false });
  if (error) throw error;
  return (data || []) as ClubWeekRow[];
}

/**
 * Weeks written by hand, as their runners may have them NOW: their own days, and the club's only while the club's week is
 * published, as it is published. The row keeps the club's days of the moment it was written, which can be a draft's, or
 * of a week taken back since. `state`: `read`; `not read` = whether the club's week is published was not, so only the days
 * that are surely the runner's; `unclear` = all was read, and no day in it is surely theirs.
 */
export async function weeksByHand(db: SupabaseClient, rows: Array<{ id: string; week_start_date?: string; parsed_workouts?: unknown }>): Promise<Map<string, { parsed: unknown; state: 'read' | 'not read' | 'unclear' }>> {
  const weekOf = (r: { week_start_date?: string }) => String(r.week_start_date ?? '').slice(0, 10);
  const failed = (e: unknown) => { console.error('[by-hand] the club\'s week was not read:', (e as { message?: string } | null)?.message); return null; };
  const weeks = [...new Set(rows.map(weekOf))].filter(Boolean);
  const club = weeks.length ? await clubRowsOf(db, weeks).catch(failed) : null;
  const states = new Map(await Promise.all(weeks.map(async (week) => {
    const of = club?.filter((r) => weekOf(r) === week) ?? null;
    const published = of && await publishedOf(db, week, of).then((p) => ({ parsed: p?.parsed ?? null }), failed);
    return [week, of && published ? { rows: of.map((r) => r.parsed_workouts), published: published.parsed } : null] as const;
  })));
  return new Map(rows.map((r) => {
    const club = states.get(weekOf(r)) ?? null;
    const parsed = weekByHand(r.parsed_workouts, club);
    return [r.id, { parsed: parsed ?? { workouts: [], manual: true }, state: !club ? 'not read' : parsed ? 'read' : 'unclear' }];
  }));
}

/**
 * For a screen that picks the runner's rows itself and not by given-plan.ts (staff are shown drafts too): the rows it
 * picked, with the ones written by hand as they are now. `week`: theirs, when the rows do not say. `notRead`: rows that
 * are not known, which is neither "no plan" nor an empty week. No read when none was written by hand.
 */
export async function pickedByHand<T extends { week_start_date?: string; parsed_workouts?: unknown }>(db: SupabaseClient, rows: T[], week?: string): Promise<{ plans: T[]; notRead: T[] }> {
  const hand = rows.map((r, i) => ({ id: String(i), week_start_date: r.week_start_date ?? week, parsed_workouts: r.parsed_workouts })).filter(isManualPlan);
  if (!hand.length) return { plans: rows, notRead: [] };
  const now = await weeksByHand(db, hand);
  const of = (i: number) => now.get(String(i));
  return {
    plans: rows.flatMap((r, i) => { const n = of(i); return !n ? [r] : n.state === 'read' ? [{ ...r, parsed_workouts: n.parsed }] : []; }),
    notRead: rows.filter((_r, i) => { const n = of(i); return !!n && n.state !== 'read'; }),
  };
}

/** The same for the one row of one week. Throws PlanNotRead when it is not known. */
export async function pickedOneByHand<T extends { week_start_date?: string; parsed_workouts?: unknown }>(db: SupabaseClient, row: T | undefined, week: string): Promise<T | undefined> {
  const { plans, notRead } = await pickedByHand(db, row ? [row] : [], week);
  if (notRead.length) throw new PlanNotRead();
  return plans[0];
}
