import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { resolveGroup } from '@/lib/utils';
import { buildLineup, type LineupRow } from '@/lib/attendance/lineup';
import { isCalendarDate } from '@/lib/calendar-date';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { errorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';

/**
 * GET /api/attendance/lineup?weekStart=YYYY-MM-DD&day=0..6
 *
 * Who is coming to one practice, per pack — the feed's next-session card. Any
 * signed-in member: it names only who said YES, with the name and photo the feed
 * already shows them for every run, and the caller's own answer. The full roster
 * (who said no, who didn't answer) stays staff-only in /api/attendance?roster.
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const weekStart = searchParams.get('weekStart') || '';
    // Number(null) is 0 — a missing `day` used to pass as Sunday.
    const dayRaw = searchParams.get('day');
    const day = dayRaw == null || dayRaw === '' ? NaN : Number(dayRaw);
    if (!isCalendarDate(weekStart) || !Number.isInteger(day) || day < 0 || day > 6) {
      return NextResponse.json({ error: 'weekStart and day required' }, { status: 400 });
    }
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;

    const db = createServerClient();
    // The caller's pack comes off the verified session (caller.groupId); only its name is read,
    // on the same client and alongside the lineup read — not a second athlete lookup.
    const [vis, lineup, home] = await Promise.all([
      // Test accounts (migration 201 — the App Review account) are in nobody's lineup but their own.
      callerVisibility(db, caller),
      db
        .from('workout_attendance')
        .select('athlete_id, attending, group_label, athletes(name, avatar_url, groups!group_id(name))')
        .eq('week_start_date', weekStart)
        .eq('day_of_week', day)
        .order('updated_at', { ascending: true }),
      caller.groupId
        ? db.from('groups').select('name').eq('id', caller.groupId).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    const hidden = vis.hidden;
    const { data, error } = lineup;
    if (error) throw error;

    const me = caller.athleteId || null;
    // Only the caller's own "no" leaves the server; everyone else's is dropped here.
    const rows: LineupRow[] = (data || [])
      .filter((r: any) => (r.attending || r.athlete_id === me) && !hidden.has(r.athlete_id))
      .map((r: any) => ({
        athlete_id: r.athlete_id,
        attending: !!r.attending,
        group_label: r.group_label,
        name: r.athletes?.name ?? null,
        avatar_url: r.athletes?.avatar_url ?? null,
        home: r.athletes?.groups?.name ? resolveGroup(r.athletes.groups.name).index : -1,
      }));
    // The caller's own pack, so the card can put their lane first before they answer.
    const gname = (home.data as { name?: string | null } | null)?.name;
    const homeIndex = gname ? resolveGroup(gname).index : -1;
    return NextResponse.json({ ...buildLineup(rows, me), homeIndex });
  } catch (err: unknown) {
    // The real error goes to the log; the body is fixed (a PostgrestError's text can name rows).
    console.error('[attendance/lineup]', err);
    return NextResponse.json(errorBody(500, 'Could not load the lineup', 'internal'), { status: 500 });
  }
}
