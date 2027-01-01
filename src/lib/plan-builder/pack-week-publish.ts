import type { ParsedWeeklyPlan, ParsedWorkout } from '@/lib/ai/types';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { israelToday } from '@/lib/utils';
import { daysFrom } from '@/lib/academy/coach-tools-server';
import { freeCopiedParts } from './copied-parts';
import type { GroupNo } from './diff';
import { bodyRev, draftVersionOf } from './draft-version';
import { sameWeek } from './from-packs';
import { usedPartsOf } from './last-parts';
import { lockView } from './lock';
import { ownPacks, weekOfPack } from './pack-weeks';
import { defaultOpts, publishVersion, readLock, versionsFor, type VersionRow } from './server';
import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;

/**
 * One pack's own week, published (./pack-weeks). The club's week is published again as it is, with this layer changed: a new version,
 * so what the watches and the runners know of it goes by the same rules as every other change, and only this pack is sent to and told.
 *
 * The club's week has to be out first: with no week for the other packs they would be shown an empty one.
 */
export type PackStop = 'no_club_week' | 'publishing' | 'being_edited' | 'no_days_left' | 'no_change';
export type PackPublished = Awaited<ReturnType<typeof publishVersion>>;

/** The club's week that is out, whatever draft of it stands. */
export async function clubOut(db: Db, week: string): Promise<{ out: VersionRow | null; versions: VersionRow[] }> {
  const versions = await versionsFor(db, week);
  return { out: versions.find((v) => v.state === 'published') ?? null, versions };
}

/** `workouts` null = back to the club's week. */
export async function publishPackWeek(db: Db, week: string, pack: GroupNo, workouts: ParsedWorkout[] | null, me: string, opts: { send: boolean; notify: boolean; message?: string | null }, until?: number): Promise<{ stop: PackStop } | { done: PackPublished }> {
  const [{ out, versions }, lock] = await Promise.all([clubOut(db, week), readLock(db, week)]);
  if (!out) return { stop: 'no_club_week' };
  if (!out.published_at) return { stop: 'publishing' };
  if (lockView(lock, me).state === 'other') return { stop: 'being_edited' };

  const open = new Set(daysFrom(week, israelToday()));
  if (!open.size) return { stop: 'no_days_left' };
  const { packWeeks, ...club } = normalizeParsedWorkouts(out.body);
  const now = weekOfPack(out.body, pack), clubs = weekOfPack(club, pack);
  // The days that passed stay what the pack had: a run that was done is not judged by a workout nobody gave.
  const passed = now.filter((w) => !open.has(w.dayOfWeek));
  let ahead = splitIntoGroups({ workouts: workouts ?? clubs })[`group${pack}`].workouts.filter((w) => open.has(w.dayOfWeek));
  if (workouts && open.size < 7) {
    // Today's may have been run already: another workout does not take its number (./copied-parts).
    const today = Math.min(...open), used = await usedPartsOf(db, versions, null, out.plan_id), top = used?.get(today);
    if (top) ahead = freeCopiedParts({ workouts: ahead }, [{ workouts: now }], new Map([[today, top]]), {}).workouts;
  }
  const next = normalizeParsedWorkouts({ workouts: [...passed, ...ahead].sort((a, b) => a.dayOfWeek - b.dayOfWeek) }).workouts;
  if (sameWeek(next, now) && (workouts || !ownPacks(out.body).includes(pack))) return { stop: 'no_change' };

  const others = Object.fromEntries(Object.entries(packWeeks ?? {}).filter(([n]) => Number(n) !== pack));
  const body: ParsedWeeklyPlan = { ...club, packWeeks: sameWeek(next, clubs) ? others : { ...others, [pack]: { workouts: next } } };
  const added = await db.from('weekly_plan_versions').insert({
    week_start: week, version: versions[0].version + 1, body: body as never, state: 'draft', created_by: me, plan_id: out.plan_id,
    source: { rev: bodyRev(body), lastBy: me, packAlone: pack } as never,
  }).select('*').single();
  if (added.error) throw added.error;
  const row = added.data as unknown as VersionRow;
  try {
    return { done: await publishVersion(db, row, { ...defaultOpts({ notify: opts.notify, push: opts.send, overwriteWatch: opts.send, scope: 'affected', message: opts.message }), packAlone: true }, me, draftVersionOf(row), until) };
  } catch (e) {
    // It did not go out, and it is nobody's draft of the club's week.
    const { error } = await db.from('weekly_plan_versions').delete().eq('id', row.id).eq('state', 'draft');
    if (error) console.error('[plan-builder] a pack\'s week that did not go out stays as a draft', row.id, error.code ?? '');
    throw e;
  }
}
