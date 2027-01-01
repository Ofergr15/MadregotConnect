/**
 * GET /api/activities/similar?id=<activityId>&scope=same|type|all
 *
 * Sessions like this one, for the native run-detail screen's comparison chart: the
 * runner's own past runs in the last 120 days, oldest→newest (at most 8), with this run
 * appended last as `today: true`.
 *
 * - A quality run (the watch's workout has reps, lib/run-analysis/workout):
 *   `same` = rep length within 25% AND rep count ±1; `type` = rep length within 25%;
 *   `all` = any quality run. In `same` and `type` a run with no rest between its rounds is
 *   compared only with others like it.
 * - An easy / long run (no reps): `same` = distance ±15%; `type` = ±30%;
 *   `all` = any non-quality run of at least 60% of today's distance.
 *
 * SELF-OR-STAFF (`mayActFor`), a hard 403 otherwise — it is a pace history on a named
 * person, the same class as the plan verdict. Masking: `pace` hidden on this run's feed
 * item → `{ sessions: [], masked: true }`; `heart_rate` hidden → every HR field null.
 * A failed hidden-stats read fails closed (lib/activities/hidden-stats).
 */
import { isRunType } from '@/lib/activities/sport';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { readHiddenStats } from '@/lib/activities/hidden-stats';
import { normalizeStoredLaps } from '@/lib/garmin/laps';
import { packIndexOn } from '@/lib/groups/pack-moves';
import { readWorkout, type Workout, type WStep } from '@/lib/run-analysis/workout';
import { matchesScope, paceAtHrOf, type SimilarScope, type SimilarSession } from '@/lib/run-analysis/similar';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const SCOPES: SimilarScope[] = ['same', 'type', 'all'];
const WINDOW_DAYS = 120;
const MAX_SESSIONS = 8;

interface Row {
  id: string; athlete_id: string; start_time: string; activity_name: string | null; activity_type: string | null;
  distance: number | null; duration: number | null; moving_duration: number | null;
  average_pace: number | null; average_hr: number | null; laps: unknown; executed_workout: unknown;
}


/** `packRead`: false when the runner's pack was not read; the reps are then shown and not graded. */
function shape(row: Row, w: Workout | null, hideHr: boolean, packRead: boolean): SimilarSession {
  const dist = Number(row.distance) || 0;
  const moving = Number(row.moving_duration ?? row.duration) || 0;
  const quality = !!w && w.reps.length > 0;
  const graded = packRead && quality && w!.reps.some((r) => r.onTarget != null);
  return {
    id: row.id,
    date: String(row.start_time).slice(0, 10),
    title: quality ? w!.title : row.activity_name || '',
    distanceM: Math.round(dist),
    avgPace: quality ? w!.avgPace : dist > 0 && moving > 0 ? Math.round(moving / (dist / 1000)) : row.average_pace ?? null,
    avgHr: hideHr ? null : quality ? w!.avgHr : row.average_hr ?? null,
    repPaces: quality ? w!.reps.map((r) => r.pace).filter((p): p is number => p != null) : [],
    repsOnTarget: graded ? w!.hit : null,
    repsTotal: quality ? w!.reps.length : null,
    paceAtHr: null,
  };
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    const scope = (searchParams.get('scope') || 'same') as SimilarScope;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'id (uuid) required' }, { status: 400 });
    if (!SCOPES.includes(scope)) return NextResponse.json({ error: 'scope must be same|type|all' }, { status: 400 });
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;

    const supabase = createServerClient();
    const SELECT = 'id, athlete_id, start_time, activity_name, activity_type, distance, duration, moving_duration, average_pace, average_hr, laps, executed_workout';
    const { data: row, error } = await supabase.from('athlete_activities').select(SELECT).eq('id', id).maybeSingle();
    if (error) return NextResponse.json({ error: 'Failed to read activity' }, { status: 500 });
    if (!row) return NextResponse.json({ error: 'Activity not found' }, { status: 404 });
    const todayRow = row as unknown as Row;
    if (!mayActFor(caller, todayRow.athlete_id)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const hidden = await readHiddenStats(supabase, id);
    if (hidden.has('pace')) return NextResponse.json({ kind: null, scope, sessions: [], masked: true });
    const hideHr = hidden.has('heart_rate');

    // Each run by the pack of its own day.
    const packOf = await packIndexOn(supabase, todayRow.athlete_id);
    const read = (r: Row) => readWorkout(normalizeStoredLaps(r.laps as never) as never, r.executed_workout as { steps?: WStep[] } | null, packOf?.(String(r.start_time)) ?? 0);
    const facts = (r: Row, w: Workout | null) => ({
      quality: !!w && w.reps.length > 0,
      repLen: w?.set.meters ?? 0,
      repCount: w?.set.count ?? 0,
      continuous: w?.set.continuous ?? false,
      distanceM: Number(r.distance) || 0,
    });

    const todayW = read(todayRow);
    const todayFacts = facts(todayRow, todayW);
    const kind = todayFacts.quality ? 'quality' : 'easy';

    const startMs = Date.parse(String(todayRow.start_time).slice(0, 19) + 'Z');
    const { data: past, error: pastErr } = await supabase.from('athlete_activities').select(SELECT)
      .eq('athlete_id', todayRow.athlete_id).neq('id', id)
      .gte('start_time', new Date(startMs - WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10))
      .lt('start_time', String(todayRow.start_time))
      .order('start_time', { ascending: false }).limit(400);
    if (pastErr) return NextResponse.json({ error: 'Failed to read history' }, { status: 500 });

    // Newest first, so the cap keeps the most recent matches; then put in date order.
    const picked: SimilarSession[] = [];
    for (const r of (past || []) as unknown as Row[]) {
      if (picked.length >= MAX_SESSIONS) break;
      if (!isRunType(r.activity_type)) continue;
      const w = read(r);
      if (matchesScope(scope, todayFacts, facts(r, w))) picked.push(shape(r, w, hideHr, packOf != null));
    }
    picked.sort((a, b) => a.date.localeCompare(b.date));
    const sessions: SimilarSession[] = [...picked, { ...shape(todayRow, todayW, hideHr, packOf != null), today: true }];

    // Pace-at-HR only for an easy run, only for the ≤9 rows returned, in one read.
    if (kind === 'easy' && !hideHr) {
      const { data: streams } = await supabase.from('activity_streams').select('activity_id, series').in('activity_id', sessions.map((s) => s.id));
      const byId = new Map(((streams || []) as Array<{ activity_id: string; series: unknown }>).map((s) => [s.activity_id, s.series]));
      for (const s of sessions) s.paceAtHr = paceAtHrOf(byId.get(s.id) as never);
    }

    return NextResponse.json({ kind, scope, sessions, masked: false });
  } catch (error: any) {
    console.error('[activities/similar] failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}
