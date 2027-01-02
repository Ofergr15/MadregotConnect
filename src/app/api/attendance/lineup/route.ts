import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { addDaysToDateStr, israelToday, resolveGroup } from '@/lib/utils';
import { buildLineup, comingWithoutPack, isClosedAccount, namesAllOpen, type LineupRow } from '@/lib/attendance/lineup';
import { isCalendarDate } from '@/lib/calendar-date';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { errorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/attendance/lineup?weekStart=YYYY-MM-DD&day=0..6
 *
 * Who is coming to one practice, per pack — the feed's next-session card. Any
 * signed-in member: it names only who said YES, with the name and photo the feed
 * already shows them for every run, and the caller's own answer. The full roster
 * (who said no, who didn't answer) stays staff-only in /api/attendance?roster.
 *
 * `&names=all`: everybody who is coming, not the first five of each pack (the owner's decision,
 * 24.12, item 137: the "who is coming" sheet names them all), and `withoutPack`: those who are in no
 * pack, whom the short answer only counts in `total`. The same people, the same counts and
 * the same fields as without it: who is hidden from this caller stays hidden (test accounts, runners
 * waiting for approval, U21 runners from a non-staff member), and an account waiting for approval
 * reaches neither form (lib/auth/approval-gate). For a regular member only for practices from today to
 * the end of next week; any other date gets the short answer. Staff read the whole roster of any date
 * already. A removed member whose "yes" is still stored is neither named nor counted here.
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
    const staff = caller.isSuperUser || caller.isStaff;
    const everyone = searchParams.get('names') === 'all'
      && (staff || namesAllOpen(addDaysToDateStr(weekStart, day), israelToday()));

    const db = createServerClient();
    // The caller's pack comes off the verified session (caller.groupId); only its name is read,
    // on the same client and alongside the lineup read — not a second athlete lookup.
    const [vis, lineup, home] = await Promise.all([
      // Test accounts (migration 201 — the App Review account) are in nobody's lineup but their own.
      callerVisibility(db, caller),
      db
        .from('workout_attendance')
        .select('athlete_id, attending, group_label, athletes(name, avatar_url, status, groups!group_id(name))')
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
      .filter((r: any) => (r.attending || r.athlete_id === me) && !hidden.has(r.athlete_id)
        && (!everyone || !isClosedAccount(r.athletes?.status)))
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
    if (!everyone) return NextResponse.json({ ...buildLineup(rows, me, undefined, homeIndex), homeIndex });
    return NextResponse.json({ ...buildLineup(rows, me, Infinity, homeIndex), withoutPack: comingWithoutPack(rows, me), homeIndex });
  } catch (err: unknown) {
    // The real error goes to the log; the body is fixed (a PostgrestError's text can name rows).
    console.error('[attendance/lineup]', errorCode(err));
    return NextResponse.json(errorBody(500, 'Could not load the lineup', 'internal'), { status: 500 });
  }
}
