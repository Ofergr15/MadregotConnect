import type { SupabaseClient } from '@supabase/supabase-js';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import type { GroupedWeeklyPlans, ParsedWeeklyPlan } from '@/lib/ai/types';
import { sameWeek } from '@/lib/plan-builder/from-packs';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';

type SentVersion = { body: ParsedWeeklyPlan; source: { kind?: string } | null };

/** The version of the club week that is published now. Null when there is none; a failed read throws. */
async function sentVersion(db: SupabaseClient, weekStart: string): Promise<SentVersion | null> {
  const { data, error } = await db.from('weekly_plan_versions').select('body, source')
    .eq('week_start', weekStart).is('athlete_id', null).eq('state', 'published')
    .order('version', { ascending: false }).limit(1).maybeSingle();
  if (error) { if (isSchemaMissing(error)) return null; throw error; }
  const version = data as { body: ParsedWeeklyPlan | null; source: SentVersion['source'] } | null;
  return version && Array.isArray(version.body?.workouts) ? { body: version.body!, source: version.source } : null;
}

/**
 * What was sent, for a reader of the days and the names: always there when the week was sent. A copy that holds only
 * pack 1's paces (see below) comes as pack 1's alone, so nobody can take them for packs 2 and 3.
 */
export async function sentWeekDays(db: SupabaseClient, weekStart: string): Promise<Partial<GroupedWeeklyPlans> | null> {
  const version = await sentVersion(db, weekStart);
  return version && (packsOf(version) ?? { group1: version.body });
}

/**
 * The club week as it was SENT, for a week whose `weekly_plans` row is now a draft.
 *
 * The plan builder keeps its drafts in `weekly_plan_versions` and leaves the row alone, but a save in the web planner
 * writes over the row itself (body and status). What was sent is then only in `weekly_plan_versions`, state
 * 'published': every sent write is recorded there, a later draft does not touch it, and taking the week back in the
 * builder marks it 'unpublished'.
 *
 * Null when there is none, or when it holds only pack 1's paces: a web-planner week whose packs one list cannot hold is
 * recorded like that (recordLegacyPlanWrite), and it must not be shown to packs 2 and 3 as theirs.
 */
export async function sentGroupWeek(db: SupabaseClient, weekStart: string): Promise<GroupedWeeklyPlans | null> {
  const version = await sentVersion(db, weekStart);
  return version && packsOf(version);
}

/** The sent copy pack by pack, or null when it holds only pack 1's paces. */
export function packsOf(version: SentVersion): GroupedWeeklyPlans | null {
  const packs = splitIntoGroups({ ...version.body, workouts: version.body.workouts.map((w) => ({ ...w, steps: w.steps ?? [] })) });
  const onePaceForAll = sameWeek(packs.group1.workouts, packs.group2.workouts) && sameWeek(packs.group1.workouts, packs.group3.workouts);
  return version.source?.kind && onePaceForAll ? null : packs;
}
