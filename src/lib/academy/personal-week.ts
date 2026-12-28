import type { createServerClient } from '@/lib/supabase/server';
import { errorCode } from '@/lib/errors/swallowed';
import { splitGivenPlans, type GivenPlanRow } from '@/lib/plans/given-plan';
import { withWeekDraft } from './week-draft';

/** What stands in a trainee's own week: out, written and not out, or both (an edit of a week that is out). [] = nothing. */
export type PersonalWeek = Array<'published' | 'draft'>;

/**
 * Before one week is given to several trainees: who has a week of their own there already. A race written by hand is not their coach's
 * week, as in `hasPersonalPlan`; a week that was taken back is a draft. Who is not in `of` was not read, and `unread` says that somebody
 * was not: never "nothing".
 */
export async function personalWeeks(db: ReturnType<typeof createServerClient>, ids: string[], weekStart: string): Promise<{ of: Map<string, PersonalWeek>; unread: boolean }> {
  if (!ids.length) return { of: new Map(), unread: false };
  try {
    const [plans, drafts] = await Promise.all([
      db.from('weekly_plans').select('id, athlete_id, status, week_start_date, manual:parsed_workouts->manual').in('athlete_id', ids).eq('week_start_date', weekStart),
      withWeekDraft(db, ids, weekStart),
    ]);
    if (plans.error) throw plans.error;
    if (!drafts) return { of: new Map(), unread: true };
    const rows = ((plans.data || []) as Array<GivenPlanRow & { manual?: unknown }>).filter((r) => r.manual !== true);
    const { given, dropped, unread } = await splitGivenPlans(db, rows);
    const who = (list: GivenPlanRow[]) => new Set(list.map((r) => r.athlete_id as string));
    const [out, waiting, unknown] = [who(given), who(dropped), who(unread)];
    const of = new Map<string, PersonalWeek>();
    for (const id of ids) {
      if (unknown.has(id)) continue;
      of.set(id, [...(out.has(id) ? ['published' as const] : []), ...(drafts.has(id) || waiting.has(id) ? ['draft' as const] : [])]);
    }
    return { of, unread: unknown.size > 0 };
  } catch (err) {
    console.error('academy: who has a week of their own was not read (nobody is said to have none):', errorCode(err));
    return { of: new Map(), unread: true };
  }
}
