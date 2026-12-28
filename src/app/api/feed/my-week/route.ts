import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { israelToday } from '@/lib/utils';
import { getDisplayWeekStart } from '@/lib/plans/workout-parsing';
import { PackLaneUnknownError } from '@/lib/groups/pack-lane';
import { MY_WEEK_FEATURE, callerPack, nextEvents, packWeek, weekDays } from '@/lib/feed/my-week';
import { errorCode } from '@/lib/errors/swallowed';
import { ownWeekOnlyFrom } from '@/lib/watch/easy-hold';

export const dynamic = 'force-dynamic';

/**
 * GET /api/feed/my-week — T124 (Roi 12.12 item 5), "השבוע שלי" at the top of the feed. The
 * caller's own pack's plan week (Sunday; next week's from Saturday 20:00), the coach's note per workout, next 2 events. Any
 * verified member; the pack comes from the caller's row only. Flag `feed_my_week` (default
 * off → 404). 404 `pack_unclear` = nobody can say which week is the pack's: the app hides the card, where an empty
 * week would read as "the coach has not published yet". Contract: docs/native-contracts/feed-my-week.md.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    const db = createServerClient();
    if (!caller.athleteId || !(await isFeatureEnabled(MY_WEEK_FEATURE, caller.athleteId, db))) {
      return NextResponse.json({ error: 'not found', code: 'feature_off' }, { status: 404 });
    }
    const today = israelToday();
    const [pack, events, ownFrom] = await Promise.all([
      callerPack(db, caller.athleteId),
      nextEvents(db, today, caller.isStaff || caller.isSuperUser),
      ownWeekOnlyFrom(db, caller.athleteId),
    ]);
    // On an easy week the pack's week is not theirs, and an empty one would read as "not published yet": the app hides the card.
    if (ownFrom !== null && getDisplayWeekStart(new Date()) >= ownFrom) return NextResponse.json({ error: 'not found', code: 'own_week' }, { status: 404 });
    // The week השבוע shows: rolls to next week at Saturday 20:00 Israel (Q-208/Q-220).
    const { weekStart, workouts } = pack ? await packWeek(db, today, pack.id, getDisplayWeekStart(new Date())) : { weekStart: null, workouts: [] };
    const days = weekStart ? weekDays(weekStart, workouts, today) : [];
    return NextResponse.json({
      today,
      weekStart,
      pack: pack ? { id: pack.id, name: pack.name, groupIndex: pack.groupIndex } : null,
      hasPlan: days.length > 0,
      todayWorkout: days.find((d) => d.isToday) ?? null,
      days,
      events: events ?? [],
      // The week is still the week: two event lines that were not read do not hide it.
      ...(events ? {} : { eventsNotRead: true }),
    });
  } catch (err: any) {
    if (err instanceof PackLaneUnknownError) return NextResponse.json({ error: 'not found', code: 'pack_unclear' }, { status: 404 });
    console.error('GET /api/feed/my-week error:', errorCode(err));
    return NextResponse.json({ error: err?.message || 'failed', code: 'internal' }, { status: 500 });
  }
}
