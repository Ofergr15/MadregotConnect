/**
 * GET /api/run-chat/laps?activityId=…
 *
 * Laps for one activity, for the interactive laps table on the run card.
 * Kept out of the Stream attachment so messages stay small and old cards
 * pick up laps that were enriched later.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireSession, authError } from '@/lib/auth-session';
import { createServerClient } from '@/lib/supabase/server';
import { canAccessChat } from '@/lib/run-chat/access';
import type { StravaLap } from '@/lib/strava/client';
import { enrichActivityRowFromStrava } from '@/lib/strava/enrich';
import { mayActFor } from '@/lib/auth/self-or-staff';
import { formatPace, paceSeconds } from '@/lib/run-chat/run-analysis';
import { readHiddenStats } from '@/lib/activities/hidden-stats';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);

  const activityId = request.nextUrl.searchParams.get('activityId');
  if (!activityId) return NextResponse.json({ error: 'activityId required' }, { status: 400 });

  try {
    const supabase = createServerClient();
    const select = 'id, athlete_id, laps, strava_activity_id, activity_name, start_time, distance, duration, average_pace, average_hr';
    const [{ data: initial }, { data: chat }] = await Promise.all([
      supabase.from('athlete_activities').select(select).eq('id', activityId).maybeSingle(),
      supabase
        .from('run_chats')
        .select('athlete_id, coach_id')
        .eq('activity_id', activityId)
        .maybeSingle(),
    ]);
    let activity = initial;
    if (!activity) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    if (!canAccessChat(auth.user, chat || { athlete_id: activity.athlete_id, coach_id: null })) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // `laps === null` means the sync never enriched this run (it only reaches
    // the newest ones). Enrich now so historical cards get the same table;
    // enrichment stores `[]` when Strava has nothing, so this runs once. Never
    // while an admin views the app as somebody (lib/auth/view-as.ts): enriching
    // writes the row, the GPX and possibly a refreshed Strava token.
    if (activity.laps == null && activity.strava_activity_id && !auth.user.viewingAsBy) {
      try {
        const enriched = await enrichActivityRowFromStrava(supabase, activity);
        if (enriched) {
          const { data: fresh } = await supabase
            .from('athlete_activities')
            .select(select)
            .eq('id', activityId)
            .maybeSingle();
          activity = fresh ?? activity;
        }
      } catch (error) {
        console.warn('GET /api/run-chat/laps: on-demand enrichment failed', activityId, errorCode(error));
      }
    }

    const laps = (Array.isArray(activity.laps) ? activity.laps : []) as StravaLap[];

    // The runner's share-sheet hidden stats (CLAUDE.md "hidden fields"): withheld from
    // anyone who is not the runner and not staff. readHiddenStats fails closed. Lap
    // times count as pace here — distance is shipped, so time per lap IS the pace.
    const hidden = mayActFor(auth.user, activity.athlete_id)
      ? new Set<string>()
      : await readHiddenStats(supabase, activityId);
    const paceHidden = hidden.has('pace');
    const hrHidden = hidden.has('heart_rate');

    return NextResponse.json({
      paceHidden,
      hrHidden,
      // The run's own two figures, for a card that was written without them (lib/run-chat/card-stats).
      run: {
        pace: paceHidden ? null : formatPace(activity.average_pace || paceSeconds(activity.distance ?? 0, activity.duration ?? 0)),
        average_hr: hrHidden ? null : activity.average_hr ?? null,
      },
      laps: laps.map((lap, index) => ({
        lap_index: lap.lap_index ?? index + 1,
        name: lap.name,
        distance: lap.distance,
        moving_time: paceHidden ? null : lap.moving_time,
        elapsed_time: paceHidden ? null : lap.elapsed_time,
        average_speed: paceHidden ? null : lap.average_speed,
        ...(hrHidden
          ? { average_heartrate: null }
          : lap.average_heartrate ? { average_heartrate: lap.average_heartrate } : {}),
      })),
    });
  } catch (error: unknown) {
    console.error('GET /api/run-chat/laps error:', errorCode(error));
    return NextResponse.json({ error: 'Could not load laps' }, { status: 500 });
  }
}
