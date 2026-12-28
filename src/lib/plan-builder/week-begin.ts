import type { createServerClient } from '@/lib/supabase/server';
import { stripAnnotations } from './provenance';
import { bodyRev, draftVersionOf } from './draft-version';
import { traineeRowOf, versionsFor, type VersionRow } from './server';
import { WeekBusy, holdWeeks } from '@/lib/plans/week-guard';
import type { ParsedWeeklyPlan } from '@/lib/ai/types';

type Db = ReturnType<typeof createServerClient>;

/** The trainee has a week of their own there, or the draft is not the one this screen saved. Nothing was written. */
export class WeekThere extends Error { constructor(public why: 'week_there' | 'draft_changed') { super(why); } }

/** Seven days, a few workouts each. */
const MOST = 21;
/** What a coach laid on the days: 1 to 21 workouts, each with a day, a name and steps. */
export function isBuiltWeek(body: unknown): body is ParsedWeeklyPlan {
  const list = (body as { workouts?: unknown } | null)?.workouts;
  return Array.isArray(list) && list.length > 0 && list.length <= MOST && list.every((w) =>
    !!w && Number.isInteger(w.dayOfWeek) && w.dayOfWeek >= 0 && w.dayOfWeek <= 6
    && typeof w.name === 'string' && !!w.name.trim() && Array.isArray(w.steps) && w.steps.length > 0);
}

/**
 * Saves a week built away from the trainee's own page ("בניית שבוע") as that trainee's draft, and never over anything.
 * No `draftVersion`: only where they have nothing of their own that week: no version of any kind (a week that was taken
 * back is one) and no plan row, except a race they wrote by hand. With it: only over that very save, while it waits for
 * no hour. The same week sent twice (the first answer was lost) answers the draft that is there.
 * Unlike saveDraft, which writes over any open draft: that is for a page that opened on it.
 */
export async function beginTraineeWeek(db: Db, week: string, who: string, built: ParsedWeeklyPlan, by: string, draftVersion: string | null): Promise<VersionRow> {
  const body = stripAnnotations(built as never) as unknown as ParsedWeeklyPlan;
  const rev = bodyRev(body);
  const held = await holdWeeks(db, [who], week, async () => {
    const [vs, row] = await Promise.all([versionsFor(db, week, who), traineeRowOf(db, week, who)]);
    const draft = vs.find((v) => v.state === 'draft') ?? null;
    if (draft && vs[0] === draft && bodyRev(draft.body) === rev) return draft;
    if (draftVersion) {
      if (!draft || draftVersionOf(draft) !== draftVersion) throw new WeekThere('draft_changed');
      const q = db.from('weekly_plan_versions').update({ body, source: { ...draft.source, rev } }).eq('id', draft.id).eq('state', 'draft');
      const was = draft.source?.rev;
      const { data, error } = await (was ? q.eq('source->>rev', was) : q.is('source->>rev', null)).select('*').maybeSingle();
      if (error) throw error;
      if (!data) throw new WeekThere('draft_changed');
      return data as VersionRow;
    }
    if (vs.length || row) throw new WeekThere('week_there');
    const { data, error } = await db.from('weekly_plan_versions')
      .insert({ week_start: week, version: 1, body, state: 'draft', source: { rev, seen: '' }, created_by: by, plan_id: null, athlete_id: who })
      .select('*').single();
    // Somebody's first save landed between the look and this one: (week, athlete, version) is unique.
    if (error?.code === '23505') throw new WeekThere('week_there');
    if (error) throw error;
    return data as VersionRow;
  });
  if (held.busy) throw new WeekBusy();
  return held.value;
}
