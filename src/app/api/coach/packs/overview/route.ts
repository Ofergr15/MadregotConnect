import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { seesPacksAsNumbers } from '@/lib/auth/roles';
import { requireStaff, requireStaffCaller } from '@/lib/auth/self-or-staff';
import { apiError, internalErrorBody } from '@/lib/api-error';
import { COACH_ID } from '@/lib/constants';
import { getDisplayWeekStart } from '@/lib/plans/workout-parsing';
import { israelToday, planWeekStartOf } from '@/lib/utils';
import { packMembers } from '@/lib/packs/server';
import { countByPack, countedMembers } from '@/lib/packs/counted';
import { isCalendarDate } from '@/lib/calendar-date';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { WORKOUT_LIBRARY_TABLE } from '@/lib/workouts/library';
import { buildOverview, clubWorkoutCopies, coachPacksOn, listOfPack, packIndex, workoutForDate } from '@/lib/coach/packs-overview';
import { buildPacksNumbers } from '@/lib/coach/packs-numbers';
import { loadPackWeekAggregate } from '@/lib/club/pack-week';
import { POST as pushWorkouts } from '@/app/api/garmin/push-workouts/route';
import { markPackSend } from '@/lib/garmin/pack-send';
import { packSendKey } from '@/lib/watch/pack-row';
import { errorCode } from '@/lib/errors/swallowed';
import { messageApproval } from '@/lib/plan-builder/message-approval';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// GET  /api/coach/packs/overview            → PacksOverview (lib/coach/packs-overview.ts);
//      and `messageApproval` ('needed' | 'unread', switch `send_approval_gate`, as GET /api/week-setup): the message of a workout sent to more
//      than one runner goes out only after an approval; 'unread' = promise none. Not there = off;
//      an academy manager gets PacksNumbers instead (lib/coach/packs-numbers.ts)
// POST /api/coach/packs/overview { libraryItemId, packId, date, athleteIds? } → the push-workouts answer
//
// Roi 12.12 item 10, contract docs/native-contracts/coach-packs-overview.md. Staff only
// (requireStaff). Flag `coach_packs_overview` (club scope, default off): off answers 404.
// The push goes through POST /api/garmin/push-workouts itself (same auth header), so the
// delivery rules — Apple/Garmin routing, day cleanup, notify — are that route's, not a copy.

const notFound = () => NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
/** The workout has a pace for each pack, and this one can't be told to be 1, 2 or 3. */
const PACK_UNKNOWN = 'לא נשלח לאף אחד: באימון הזה יש קצבים שונים לכל דבוקה, ולא ברור אילו מהם שייכים לדבוקה הזו. כדאי לבדוק את השם של הדבוקה ולשלוח שוב.';
const bad = (error: string) => NextResponse.json({ error, code: 'bad_request' }, { status: 400 });

export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  if (!(await coachPacksOn(db))) return notFound();
  try {
    const now = new Date();
    const weekStart = getDisplayWeekStart(now);
    const [groupsRes, planRes, athletesRes] = await Promise.all([
      db.from('groups').select('id, name').eq('coach_id', COACH_ID),
      db.from('weekly_plans').select('id, parsed_workouts')
        .eq('week_start_date', weekStart).is('athlete_id', null)
        .order('created_at', { ascending: false }).limit(1),
      db.from('athletes').select('group_id').eq('status', 'active'),
    ]);
    if (groupsRes.error) throw groupsRes.error;
    if (planRes.error) throw planRes.error;
    if (athletesRes.error) throw athletesRes.error;
    const counts = new Map<string, number>();
    for (const a of (athletesRes.data || []) as Array<{ group_id: string | null }>) {
      if (a.group_id) counts.set(a.group_id, (counts.get(a.group_id) ?? 0) + 1);
    }
    const plan = ((planRes.data || []) as Array<{ id: string; parsed_workouts: unknown }>)[0] ?? null;
    if (seesPacksAsNumbers(caller)) {
      const groups = (groupsRes.data || []) as Array<{ id: string; name: string | null }>;
      const weeks = await Promise.all(groups.map((g) => loadPackWeekAggregate(db, g.id, { week: weekStart, now, drafts: true })));
      return NextResponse.json(buildPacksNumbers({ weekStart, today: israelToday(now), plan, packs: groups.map((g, i) => ({ name: g.name, week: weeks[i] })) }));
    }
    const [counted, approval] = await Promise.all([countedMembers(db), messageApproval(false)]);
    return NextResponse.json({ ...buildOverview({
      weekStart,
      plan,
      groups: (groupsRes.data || []) as Array<{ id: string; name: string | null }>,
      memberCounts: counted ? countByPack(counted) : counts,
      sendCounts: counts,
    }), ...approval });
  } catch (err) {
    console.error('[coach/packs/overview] GET failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load the packs overview'), { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const denied = await requireStaff(request);
  if (denied) return denied;
  const db = createServerClient();
  if (!(await coachPacksOn(db))) return notFound();

  const body = await request.json().catch(() => null) as { libraryItemId?: unknown; packId?: unknown; date?: unknown; athleteIds?: unknown } | null;
  const libraryItemId = typeof body?.libraryItemId === 'string' ? body.libraryItemId : '';
  const packId = typeof body?.packId === 'string' ? body.packId : '';
  const date = typeof body?.date === 'string' ? body.date : '';
  if (!libraryItemId || !packId) return bad('libraryItemId and packId are required');
  if (!isCalendarDate(date)) return bad('date must be YYYY-MM-DD');
  if (date < israelToday()) return bad('date must be today or later');
  // Some of the pack only: whoever the first send failed for. A list that can't be read is never the whole pack.
  const only = body?.athleteIds;
  if (only !== undefined && !(Array.isArray(only) && only.length > 0 && only.every((x) => typeof x === 'string'))) return bad('athleteIds must be a list of ids');

  try {
    const { data: item, error } = await db.from(WORKOUT_LIBRARY_TABLE).select('id, workout, group_number').eq('id', libraryItemId).maybeSingle();
    if (error) {
      if (isMissingTable(error)) return NextResponse.json({ error: 'Workout library not available', code: 'unavailable' }, { status: 503 });
      throw error;
    }
    if (!item) return NextResponse.json({ error: 'Library workout not found', code: 'not_found' }, { status: 404 });
    const { data: pack, error: packError } = await db.from('groups').select('id, name').eq('id', packId).eq('coach_id', COACH_ID).maybeSingle();
    if (packError) throw packError;
    if (!pack) return NextResponse.json({ error: 'Pack not found', code: 'not_found' }, { status: 404 });
    const everyone = (await packMembers(db as never, packId)).map((m) => m.athleteId);
    const athleteIds = Array.isArray(only) ? everyone.filter((id) => only.includes(id)) : everyone;
    if (!athleteIds.length) return NextResponse.json({ results: [], pushed: 0, packId, date, acceptsAthleteIds: true });

    const row = item as { workout: Record<string, unknown> | null; group_number: number | null };
    let workout = workoutForDate(row.workout ?? {}, date);
    // Saved for one pack: it has that pack's paces alone, and goes as it is. Saved for the club: this pack's copy of it.
    const copies = (row.group_number ?? null) === null ? clubWorkoutCopies(workout) : null;
    if (copies) {
      const number = packIndex((pack as { name: string | null }).name);
      if (!number) return apiError(409, PACK_UNKNOWN, 'pack_unknown');
      workout = copies[listOfPack(number)];
    }
    const headers = new Headers({ 'content-type': 'application/json' });
    for (const h of ['authorization', 'cookie']) {
      const v = request.headers.get(h);
      if (v) headers.set(h, v);
    }
    const forwarded = markPackSend(new NextRequest(new URL('/api/garmin/push-workouts', request.url), {
      method: 'POST',
      headers,
      body: JSON.stringify({ workouts: [workout], athleteIds, weekStartDate: planWeekStartOf(date) }),
    }), packSendKey(libraryItemId, date), only ? everyone : undefined);
    const res = await pushWorkouts(forwarded);
    const answer = await res.json().catch(() => ({}));
    return NextResponse.json({ ...answer, packId, date, libraryItemId, acceptsAthleteIds: true }, { status: res.status });
  } catch (err) {
    console.error('[coach/packs/overview] POST failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to push the workout'), { status: 500 });
  }
}
