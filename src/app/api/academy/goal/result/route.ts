import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { mayCoach } from '@/lib/academy/pairing-server';
import { GOALS_TABLE, loadGoal } from '@/lib/academy/goal-server';
import { loadGoalCharacterization } from '@/lib/academy/me-reads';
import { isCalendarDate } from '@/lib/calendar-date';
import { goalTimeText } from '@/lib/academy/goal';
import { notifyGoalResult } from '@/lib/academy/loop-notify';
import { changeMessagesOn } from '@/lib/notifications/change-messages';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const NOT_SET_UP = { error: 'Results are not set up yet (migration 148)', columnsMissing: true } as const;
const RACE_CHANGED = { error: 'The race changed since it was read', code: 'race_changed' } as const;
const RACE_NOT_READ = { error: 'The race could not be read, nothing was saved', code: 'race_not_read' } as const;
/** What says which race a stored goal is for. */
const RACE_COLS = ['target_race', 'target_race_date', 'event_id'] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/academy/goal/result — the race has been run (mockup G5, "איך היה?"):
 * `{ athleteId, resultSec, activityId? }`. The official time, and the watch run it came from
 * when the trainee confirmed that one. Same gate as the goal itself. Migration 148: before it
 * the columns are not there, and the route says so (503) instead of pretending to save.
 *
 * `raceDate` (YYYY-MM-DD, optional): the day of the race that was asked about, as GET /api/academy/me gave it. When the goal
 * is by now for another day → 409 { error, code: 'race_changed' }, nothing stored.
 * When that day could not be read → 500 { error, code: 'race_not_read' }, nothing stored.
 * Without it the result goes on whatever race is stored, as before.
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const body = await request.json().catch(() => ({}));
    const athleteId = typeof body.athleteId === 'string' && body.athleteId ? body.athleteId : caller.athleteId || '';
    if (!athleteId) return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });
    if (!(await mayCoach(caller, athleteId))) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const resultSec = Math.round(Number(body.resultSec));
    if (!Number.isFinite(resultSec) || resultSec < 600 || resultSec > 172_800) {
      return NextResponse.json({ error: 'Invalid result', fields: ['resultSec'] }, { status: 400 });
    }
    const activityId = typeof body.activityId === 'string' && UUID_RE.test(body.activityId) ? body.activityId : null;

    const raceDate = body.raceDate ?? null;
    if (raceDate !== null && !isCalendarDate(raceDate)) return NextResponse.json({ error: 'Invalid race date', fields: ['raceDate'] }, { status: 400 });

    const supabase = createServerClient();
    let read: Record<string, string | null> | null = null;
    if (raceDate !== null) {
      const row = await supabase.from(GOALS_TABLE).select(RACE_COLS.join(', ')).eq('athlete_id', athleteId).maybeSingle();
      if (row.error && isMissingColumn(row.error)) return NextResponse.json(NOT_SET_UP, { status: 503 });
      if (row.error) throw row.error;
      if (!row.data) return NextResponse.json({ error: 'No goal to record a result for' }, { status: 404 });
      read = row.data as unknown as Record<string, string | null>;
      // The day as the screens show it: a club race's comes from the calendar, not from the goal's own copy.
      const own = await loadGoal(supabase, athleteId);
      // A row with no goal in it: the home asks about the race of the characterization call.
      const now = own.source === 'goals' ? own.goal : await loadGoalCharacterization(supabase, athleteId);
      if (now?.targetRaceDate !== raceDate) {
        // Another day than the one asked about, and it is only the goal's own copy or no answer at all: not known to be a change.
        const unread = own.dayUnread || (!now && own.source === 'characterization');
        return unread ? NextResponse.json(RACE_NOT_READ, { status: 500 }) : NextResponse.json(RACE_CHANGED, { status: 409 });
      }
    }
    // R23-01: the trainee's own time reaches their coaches. The time stored before, so the same one again is not news.
    const tell = caller.athleteId === athleteId && await changeMessagesOn(athleteId, supabase);
    const before = tell
      ? (await supabase.from(GOALS_TABLE).select('target_race, result_sec').eq('athlete_id', athleteId).maybeSingle()).data
      : null;
    let update = supabase
      .from(GOALS_TABLE)
      .update({ result_sec: resultSec, result_activity_id: activityId, result_at: new Date().toISOString(), updated_by: caller.athleteId })
      .eq('athlete_id', athleteId);
    // Only on the race that was just checked: a goal saved in between matches no row.
    if (read) for (const c of RACE_COLS) update = read[c] == null ? update.is(c, null) : update.eq(c, read[c]);
    const { data, error } = await update.select('athlete_id').maybeSingle();
    if (error && isMissingColumn(error)) return NextResponse.json(NOT_SET_UP, { status: 503 });
    if (error) throw error;
    if (!data && read) return NextResponse.json(RACE_CHANGED, { status: 409 });
    if (!data) return NextResponse.json({ error: 'No goal to record a result for' }, { status: 404 });
    if (before && before.result_sec !== resultSec) {
      await notifyGoalResult(supabase, { athleteId, race: before.target_race ?? null, time: goalTimeText(resultSec) });
    }
    return NextResponse.json({ athleteId, resultSec, activityId });
  } catch (err) {
    console.error('POST /api/academy/goal/result error:', errorCode(err));
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
}
