import type { ParsedWeeklyPlan } from '@/lib/ai/types';
import { COACH_ID } from '@/lib/constants';
import { errorCode, noteSwallowed } from '@/lib/errors/swallowed';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { packsOf } from '@/lib/plans/week-guard';
import { TimeoutError, withTimeout } from '@/lib/with-timeout';
import type { createServerClient } from '@/lib/supabase/server';
import { sameWeek, unifyPacks } from './from-packs';
import { isLatePublish, stableJson, type VersionRow } from './server';
import { REPLACED_UNSENT, isKept } from './week-version';

/**
 * The club's week is timed in the plan builder, and somebody saves another one on the website as a draft. The website's draft
 * cancels nothing, so at the hour the timed week takes its place, and nobody is there to ask. Two things here:
 *  - `timedBeside`: whoever saves is asked at the save (api/plans);
 *  - `keepReplaced`: what the clock replaces is kept, for a save that was not asked. It never holds the timed week back. The same for a
 *    week published by hand over a draft that is on the website only.
 */
type Db = ReturnType<typeof createServerClient>;

const sameAs = (stored: unknown, body: ParsedWeeklyPlan | null | undefined): boolean => {
  const one = unifyPacks(stored);
  return !!one && one !== 'differ' && sameWeek(one.workouts, body?.workouts ?? []);
};

/**
 * The 409 body for a draft of the club's week, or null: nothing is timed, it is this very week, or the page was answered yes for this
 * hour (`yes` = the `timedKey` of that answer). Timed again since is another question. Not read = saved as before; the clock keeps it.
 */
export async function timedBeside(db: Db, week: string, parsed: unknown, yes: string) {
  try {
    const { data, error } = await db.from('weekly_plan_versions').select('id, state, publish_at, body').eq('week_start', week).is('athlete_id', null).eq('state', 'scheduled').limit(1);
    if (error) throw error;
    const v = (data as Array<Pick<VersionRow, 'id' | 'state' | 'publish_at' | 'body'>> | null)?.[0];
    if (!v?.publish_at || isLatePublish(v) || sameAs(parsed, v.body)) return null;
    const timedKey = `${v.id}.${Date.parse(v.publish_at)}`;
    return timedKey === yes ? null : { error: 'Another plan for this week is timed to go out', code: 'week_timed' as const, publishAt: new Date(v.publish_at).toISOString(), timedKey };
  } catch (e) {
    noteSwallowed('plan-builder.timedBeside', e);
    return null;
  }
}

/**
 * Before a publish (the clock's or a person's) writes `v` over the club's row: a draft that is there, and is no version of the week, is kept as it is stored, with
 * every pack. Its number is below the first version's, so it is never the week's latest. Never throws, and never holds the publish for more than
 * KEEP_MS in all: the timed week goes out at its hour.
 */
export async function keepReplaced(db: Db, v: Pick<VersionRow, 'id' | 'week_start'>): Promise<void> {
  try { await withTimeout(keep(db, v), KEEP_MS, 'keeping a replaced week'); }
  catch (e) { console.error('[plan-builder] a replaced week was not kept', v.id, e instanceof TimeoutError ? 'timeout' : errorCode(e)); }
}
const KEEP_MS = 5_000;
async function keep(db: Db, v: Pick<VersionRow, 'id' | 'week_start'>): Promise<void> {
  const plan = await db.from('weekly_plans').select('id, status, parsed_workouts').eq('coach_id', COACH_ID).eq('week_start_date', v.week_start).is('athlete_id', null).order('created_at', { ascending: false }).limit(1);
  if (plan.error) throw plan.error;
  const row = (plan.data as Array<{ id: string; status: string | null; parsed_workouts: unknown }> | null)?.[0];
  if (!row || (PLAN_STATUSES as readonly string[]).includes(row.status ?? '') || !packsOf(row.parsed_workouts).some((p) => p.length)) return;
  const read = await db.from('weekly_plan_versions').select('version, body, source').eq('week_start', v.week_start).is('athlete_id', null);
  if (read.error) throw read.error;
  const all = (read.data ?? []) as unknown as Array<Pick<VersionRow, 'version' | 'body' | 'source'>>;
  // A second run after one that was cut finds its own.
  if (all.some((x) => (isKept(x) ? stableJson(x.body) === stableJson(row.parsed_workouts) : sameAs(row.parsed_workouts, x.body)))) return;
  const { error } = await db.from('weekly_plan_versions').insert({
    week_start: v.week_start, version: Math.min(0, ...all.map((x) => x.version)) - 1, body: row.parsed_workouts as never, state: 'superseded',
    plan_id: null, published_at: null, source: { kind: REPLACED_UNSENT, planId: row.id, by: v.id, at: new Date().toISOString() },
  });
  if (error) throw error;
}

/**
 * Before a save that names no version writes `body` over a club draft somebody else saved last: that draft is kept the same way, so a day
 * the saver never saw can be found. The same week is not kept, and a week that is kept already is kept once. Throws when it could not be
 * kept: then the save does not go.
 */
export async function keepOverwritten(db: Db, draft: VersionRow, body: ParsedWeeklyPlan, by: string): Promise<void> {
  if (!packsOf(draft.body).some((p) => p.length) || stableJson(draft.body) === stableJson(body)) return;
  for (let tries = 2; ; tries--) {
    const { data, error } = await db.from('weekly_plan_versions').select('version, body, source').eq('week_start', draft.week_start).is('athlete_id', null);
    if (error) throw error;
    const all = (data ?? []) as unknown as Array<Pick<VersionRow, 'version' | 'body' | 'source'>>;
    if (all.some((x) => isKept(x) && stableJson(x.body) === stableJson(draft.body))) return;
    const added = await db.from('weekly_plan_versions').insert({
      week_start: draft.week_start, version: Math.min(0, ...all.map((x) => x.version)) - 1, body: draft.body as never, state: 'superseded',
      plan_id: null, published_at: null, created_by: draft.source?.lastBy ?? draft.created_by ?? null,
      source: { kind: REPLACED_UNSENT, by: draft.id, savedOver: by, at: new Date().toISOString() },
    });
    if (!added.error) return;
    // Another one was kept at this moment, under the same number.
    if (added.error.code !== '23505' || tries <= 1) throw added.error;
  }
}
