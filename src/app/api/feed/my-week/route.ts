import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { israelToday } from '@/lib/utils';
import { MY_WEEK_FEATURE, callerPack, nextEvents, packWeek, weekDays } from '@/lib/feed/my-week';

export const dynamic = 'force-dynamic';

/**
 * GET /api/feed/my-week — T124 (Roi 12.12 item 5), "השבוע שלי" at the top of the feed. The
 * caller's own pack's plan week (Sunday), the coach's note per workout, next 2 events. Any
 * verified member; the pack comes from the caller's row only. Flag `feed_my_week` (default
 * off → 404). Contract: docs/native-contracts/feed-my-week.md.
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
    const [pack, events] = await Promise.all([
      callerPack(db, caller.athleteId),
      nextEvents(db, today, caller.isStaff || caller.isSuperUser),
    ]);
    const { weekStart, workouts } = pack ? await packWeek(db, today, pack.groupIndex) : { weekStart: null, workouts: [] };
    const days = weekStart ? weekDays(weekStart, workouts, today) : [];
    return NextResponse.json({
      today,
      weekStart,
      pack: pack ? { id: pack.id, name: pack.name, groupIndex: pack.groupIndex } : null,
      hasPlan: days.length > 0,
      todayWorkout: days.find((d) => d.isToday) ?? null,
      days,
      events,
    });
  } catch (err: any) {
    console.error('GET /api/feed/my-week error:', err);
    return NextResponse.json({ code: 'server-error', error: err?.message || 'failed' }, { status: 500 });
  }
}
