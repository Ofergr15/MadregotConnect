import { NextResponse } from 'next/server';
import { addDaysToDateStr } from '@/lib/utils';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { buildSession, type ActivityRow, type AthleteRow, type AttendanceRow, type GroupRow } from '@/lib/pack-stories/build';

import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { isCalendarDate } from '@/lib/calendar-date';
import { youthAthleteIds } from '@/lib/youth/world';
import { isMarked, readOnlyMeRuns } from '@/lib/feed/only-me';
import { maskPackRun, shareHiddenSet } from '@/lib/share/mask';
import { readRunsHidden } from '@/lib/share/mask-server';
import { loadPictureLine } from '@/lib/share/picture-route';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';


// GET /api/pack-stories?date=YYYY-MM-DD
//   -> { date, label, runs } — every run of that day with its pack, laps and GPS trace.
//
// Super user only, decided on the VERIFIED session. The screen is still being
// tried out; nobody else has a door to it, and this answers 403 to anyone who
// finds the URL anyway. It lists every runner's name and route for the day.
export async function GET(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isSuperUser) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const date = new URL(request.url).searchParams.get('date') || '';
  if (!isCalendarDate(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });

  try {
    const supabase = createServerClient();
    // Attendance weeks start on Sunday; the day is an offset into the week.
    const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
    const weekStart = addDaysToDateStr(date, -dow);
    // start_time is local wall-clock time stored as +00:00, so a naive day range is the local day.
    const [acts, att, aths, grps] = await Promise.all([
      supabase.from('athlete_activities')
        .select('id, athlete_id, start_time, distance, duration, average_pace, average_hr, laps, gps_points').or(RUNS_ONLY_OR)
        .gte('start_time', `${date}T00:00:00`)
        .lt('start_time', `${addDaysToDateStr(date, 1)}T00:00:00`),
      supabase.from('workout_attendance')
        .select('athlete_id, group_label')
        .eq('week_start_date', weekStart)
        .eq('day_of_week', dow)
        .eq('attending', true),
      supabase.from('athletes').select('id, name, group_id'),
      supabase.from('groups').select('id, name'),
    ]);
    const failed = [acts, att, aths, grps].find(r => r.error);
    if (failed?.error) throw failed.error;

    // U21 youth (migration 414): this screen is every runner's GPS route, so a youth run is not on it.
    const youth = await youthAthleteIds(supabase);
    if (youth.failed) throw new Error('youth read failed');
    const adults = ((acts.data || []) as ActivityRow[]).filter((a) => !youth.ids.has(String((a as { athlete_id?: unknown }).athlete_id)));
    // The run's own setting, for every caller: a run kept to its runner is not listed, and neither is its second copy.
    const marks = await readOnlyMeRuns(supabase, [...new Set(adults.map((r) => String(r.athlete_id)))]);
    if (!marks) throw new Error('run settings read failed');
    const runs = adults.filter((r) => !isMarked(marks.get(String(r.athlete_id)), r.id, r.start_time));
    const line = await loadPictureLine(supabase, runs.filter((r) => r.gps_points?.length).map((r) => ({ id: r.id, athleteId: r.athlete_id, points: r.gps_points })));
    const session = buildSession(
      date,
      runs,
      (att.data || []) as AttendanceRow[],
      (aths.data || []) as AthleteRow[],
      (grps.data || []) as GroupRow[],
      line ? (r) => line(r.id, r.gps_points) : undefined,
    );
    const hidden = await readRunsHidden(supabase, session.runs.map((r) => r.id));
    return NextResponse.json({ ...session, ...(line ? { routeCut: true } : {}), runs: session.runs.map((r) => maskPackRun(r, hidden.get(r.id) ?? shareHiddenSet([]))) });
  } catch (err) {
    console.error('[pack-stories] GET failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to load the session' }, { status: 500 });
  }
}
