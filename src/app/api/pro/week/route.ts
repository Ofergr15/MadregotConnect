import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { internalErrorBody } from '@/lib/api-error';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { isCalendarDate } from '@/lib/calendar-date';
import { STRENGTH_TYPE } from '@/lib/activities/kinds';
import { activityLocalDateStr, addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { PRO_WEEK_FEATURE, PRO_WEEKS_TABLE, buildProWeek, type ProWeekRow } from '@/lib/pro/week';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/pro/week[?weekStart=YYYY-MM-DD] — the native "מקצועי" tab's coach sections for one plan
 * week (Sunday; default = this week in Israel): focus, strength (with the caller's own `done`) and
 * nutrition. Any verified member; flag `native_pro_tab` (per athlete, default off → 404
 * { code: "feature_off" }). Before migration 410, or with no row for the week: 200 with the week
 * only. Contract: docs/native-contracts/pro-week.md.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    if (!(await isFeatureEnabled(PRO_WEEK_FEATURE, caller.athleteId, db))) {
      return NextResponse.json({ error: 'not found', code: 'feature_off' }, { status: 404 });
    }
    const asked = new URL(request.url).searchParams.get('weekStart');
    if (asked && (!isCalendarDate(asked) || planWeekStartOf(asked) !== asked)) {
      return NextResponse.json({ error: 'weekStart must be a Sunday YYYY-MM-DD', code: 'bad_request' }, { status: 400 });
    }
    const weekStart = asked || planWeekStartOf(israelToday());

    const { data, error } = await db.from(PRO_WEEKS_TABLE)
      .select('week_start_date, focus, strength, nutrition, author_id')
      .eq('week_start_date', weekStart).maybeSingle();
    if (error && !isMissingTable(error)) throw new Error(`pro_weeks read failed: ${error.message}`);
    const row = (error ? null : data) as ProWeekRow | null;

    let authorName: string | null = null;
    let mine: Array<{ date: string; durationSec: number; activityId: string }> = [];
    if (row) {
      const [author, acts] = await Promise.all([
        row.author_id
          ? db.from('athletes').select('name').eq('id', row.author_id).maybeSingle()
          : Promise.resolve({ data: null }),
        caller.athleteId
          ? db.from('athlete_activities').select('id, start_time, duration')
            .eq('athlete_id', caller.athleteId).eq('activity_type', STRENGTH_TYPE)
            // one day past Saturday: a Saturday session done on Sunday still counts
            .gte('start_time', `${weekStart}T00:00:00`).lt('start_time', `${addDaysToDateStr(weekStart, 8)}T00:00:00`)
          : Promise.resolve({ data: [], error: null }),
      ]);
      // Not read is not "not done": the tab would tell a runner who did their strength that they did not.
      if (acts.error) throw new Error(`strength runs read failed: ${acts.error.message}`);
      // First name only — the tab says "דן", never a full name.
      authorName = ((author.data as { name?: string | null } | null)?.name || '').trim().split(/\s+/)[0] || null;
      mine = ((acts.data || []) as Array<{ id: string; start_time: string; duration: number | null }>)
        .map((a) => ({ date: activityLocalDateStr(a.start_time), durationSec: a.duration ?? 0, activityId: a.id }));
    }
    return NextResponse.json(buildProWeek(weekStart, row, authorName, mine));
  } catch (err: unknown) {
    console.error('GET /api/pro/week error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load the week'), { status: 500 });
  }
}
