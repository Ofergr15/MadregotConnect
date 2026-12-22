import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { resolveGroup } from '@/lib/utils';
import { parseHiddenStats } from '@/lib/activities/hidden-stats';
import { workoutPlanForGroup } from '@/lib/plans/match-athlete-activities';
import { classifyWorkout } from '@/lib/plans/session-summary';
import type { ParsedWorkout } from '@/lib/ai/types';
import { youthAthleteIds } from '@/lib/youth/world';
import type { PackMember, PackRun, packWindow } from './pack-standing';

type Db = ReturnType<typeof createServerClient>;

export interface PackContext { packIndex: number | null; members: PackMember[]; runs: PackRun[] }

const CHUNK = 200;
const chunks = <T,>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));

/**
 * The athlete's OWN pack (`athletes.group_id`) — the only pack these routes ever read, which is
 * the same-pack rule: a member reaches this only for themself (requireCallerForAthlete), so the
 * pack is always the viewer's. Null when the athlete has no pack. Members: active, approved,
 * not test accounts, not under-21 members (their closed world, lib/youth/world); the athlete themself
 * always. Null too for an under-21 athlete, and when who is under 21 cannot be read. Runs from `window.previousFrom`.
 */
export async function loadPackContext(db: Db, athleteId: string, window: ReturnType<typeof packWindow>): Promise<PackContext | null> {
  const { data: me, error } = await db.from('athletes').select('id, group_id').eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle();
  if (error) throw error;
  const groupId = (me as { group_id?: string | null } | null)?.group_id;
  if (!groupId) return null;
  const youth = await youthAthleteIds(db as never);
  if (youth.failed || youth.ids.has(athleteId)) return null;
  const [{ data: group }, { data: rows, error: mErr }] = await Promise.all([
    db.from('groups').select('id, name').eq('id', groupId).maybeSingle(),
    db.from('athletes').select('id, name, status, approved, is_test_account, default_hidden_fields, leaderboard_opt_out')
      .eq('group_id', groupId).eq('coach_id', COACH_ID),
  ]);
  if (mErr) throw mErr;
  const g = resolveGroup((group as { name?: string | null } | null)?.name ?? '');
  const members: PackMember[] = ((rows || []) as Array<Record<string, unknown>>)
    .filter((r) => r.id === athleteId || (r.status === 'active' && r.approved !== false && r.is_test_account !== true && !youth.ids.has(String(r.id))))
    .map((r) => ({
      id: String(r.id),
      name: (r.name as string | null) ?? null,
      defaultHiddenFields: r.default_hidden_fields,
      leaderboardOptOut: r.leaderboard_opt_out === true,
    }));
  const ids = members.map((m) => m.id);
  const runs: PackRun[] = [];
  for (const part of chunks(ids)) {
    const got = await fetchAllRows<{ id: string; athlete_id: string; start_time: string; activity_type: string | null; distance: number | null; duration: number | null }>((from, to) =>
      db.from('athlete_activities')
        .select('id, athlete_id, start_time, activity_type, distance, duration')
        .in('athlete_id', part)
        .gte('start_time', `${window.previousFrom}T00:00:00`)
        .order('id')
        .range(from, to),
    );
    for (const r of got) {
      runs.push({ id: r.id, athleteId: r.athlete_id, startTime: r.start_time, activityType: r.activity_type, distance: Number(r.distance) || 0, duration: Number(r.duration) || 0 });
    }
  }
  return { packIndex: g.index >= 0 ? g.index + 1 : null, members, runs };
}

/**
 * For the strip: marks each run whose pace the runner hid on the share sheet (`paceHidden`; a
 * failed read FAILS CLOSED — every run but the viewer's own is treated as hidden) and each run
 * matched to a plan workout that is not an easy run (`notEasy`). Only runs from `from` on.
 */
export async function markEasyRuns(db: Db, runs: PackRun[], viewerId: string, from: string): Promise<PackRun[]> {
  const recent = runs.filter((r) => r.startTime.slice(0, 10) >= from);
  const ids = recent.map((r) => r.id);
  const hidden = new Set<string>();
  let failClosed = false;
  const notEasy = new Set<string>();
  for (const part of chunks(ids)) {
    const { data, error } = await db.from('feed_items').select('activity_id, payload').in('activity_id', part);
    if (error) { failClosed = true; break; }
    for (const row of (data || []) as Array<{ activity_id: string; payload: { hiddenFields?: unknown } | null }>) {
      if (parseHiddenStats(row.payload?.hiddenFields).has('pace')) hidden.add(row.activity_id);
    }
  }
  for (const part of chunks(ids)) {
    const { data: matches } = await db.from('activity_plan_matches').select('activity_id, weekly_plan_id, workout_key, group_number').in('activity_id', part);
    const planIds = [...new Set(((matches || []) as Array<{ weekly_plan_id: string }>).map((m) => m.weekly_plan_id))];
    const { data: plans } = planIds.length
      ? await db.from('weekly_plans').select('id, parsed_workouts').in('id', planIds)
      : { data: [] as Array<{ id: string; parsed_workouts: unknown }> };
    const byId = new Map(((plans || []) as Array<{ id: string; parsed_workouts: unknown }>).map((p) => [p.id, p.parsed_workouts]));
    for (const m of (matches || []) as Array<{ activity_id: string; weekly_plan_id: string; workout_key: string; group_number: number | null }>) {
      const w = workoutPlanForGroup(byId.get(m.weekly_plan_id), m.group_number || 2)?.workouts.find((x: ParsedWorkout) => x.workoutKey === m.workout_key);
      if (w && classifyWorkout(w) !== 'easy') notEasy.add(m.activity_id);
    }
  }
  return recent.map((r) => ({
    ...r,
    paceHidden: r.athleteId !== viewerId && (failClosed || hidden.has(r.id)),
    notEasy: notEasy.has(r.id),
  }));
}
