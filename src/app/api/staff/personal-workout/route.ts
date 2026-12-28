import { NextResponse } from 'next/server';
import { z } from 'zod';
import { surelyNotU21 } from '@/lib/academy/surely-adult';
import { apiError, internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { hasRole } from '@/lib/auth/roles';
import { errorCode } from '@/lib/errors/swallowed';
import { isFeatureEnabled } from '@/lib/features/server';
import { PersonalWeekBusy, PersonalWeekUnclear, savePersonalWorkout } from '@/lib/plans/personal-week';
import { pushOwnWeek } from '@/lib/watch/own-week';
import { saveWorkoutsToLibrary } from '@/lib/workouts/library';
import type { ParsedWorkout } from '@/lib/ai/types';
import { notPackSend } from '@/lib/watch/pack-row';

// Staff write one runner's race workout and it goes straight to that runner's Garmin.
// The screen at /dashboard/personal-workout; the logic in lib/plans/personal-week.ts.
//
// Gate, in order: a signed-in session → a club coach / admin / super user (an academy
// coach is not enough: this writes a plan row and a Garmin push for any member) → the
// `personal_race_workout` flag, resolved for the CALLER. Off → 404, as if it didn't exist → a runner who is surely 21
// or more (surelyNotU21): no birth date → 403, which does not say why; not read → 503. Nothing is written or sent.
// The answer is only as strong as Garmin's read-back: `onGarmin` is true only when this send went through and a
// workout_deliveries row for that date says 'success' (the same rule /api/my-watch uses).

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const Step = z.object({
  durationType: z.enum(['distance', 'open']),
  /** Meters, for a distance step. */
  durationValue: z.number().int().positive().max(100_000).optional(),
  notes: z.string().max(200).optional(),
}).refine((s) => s.durationType === 'open' || !!s.durationValue, { message: 'distance step needs durationValue' });

const Body = z.object({
  athleteId: z.string().uuid(),
  date: z.string().refine(isCalendarDate, { message: 'date must be a calendar YYYY-MM-DD' }),
  workout: z.object({
    name: z.string().trim().min(1).max(60),
    workoutKey: z.string().max(80).optional(),
    steps: z.array(Step).min(1).max(30),
  }),
});

export async function POST(request: Request) {
  try {
    const auth = await requireSession(request);
    if (!auth.ok) return authError(auth);
    const u = auth.user;
    if (!u.isSuperUser && !hasRole(u, 'admin') && !hasRole(u, 'coach')) {
      return apiError(403, 'Staff access required');
    }
    if (!(await isFeatureEnabled('personal_race_workout', u.athleteId))) {
      return apiError(404, 'Not found');
    }

    const parsed = Body.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return apiError(400, 'Invalid body', undefined, { issues: parsed.error.issues });
    const { athleteId, date, workout } = parsed.data;

    const db = createServerClient();
    const { data: athlete } = await db.from('athletes').select('id').eq('id', athleteId).maybeSingle();
    if (!athlete) return apiError(404, 'Athlete not found');
    const adult = await surelyNotU21(db, [athleteId]).catch((err) => { console.error('[staff/personal-workout] not read:', errorCode(err)); return null; });
    if (!adult) return apiError(503, 'לא נשמר ולא נשלח. אפשר לנסות שוב.');
    if (!adult.has(athleteId)) return apiError(403, 'אי אפשר לשלוח מכאן אימון לרץ הזה.');

    const full: ParsedWorkout = {
      dayOfWeek: 0, // set from `date` by savePersonalWorkout
      name: workout.name,
      workoutKey: workout.workoutKey || `personal-${date}`,
      steps: workout.steps.map((s, i) => ({
        order: i + 1,
        type: 'active',
        durationType: s.durationType,
        ...(s.durationType === 'distance' ? { durationValue: s.durationValue } : {}),
        targetType: 'no_target',
        ...(s.notes ? { notes: s.notes } : {}),
      })) as ParsedWorkout['steps'],
    };

    const { planId, weekStartDate } = await savePersonalWorkout(db, athleteId, date, full);
    // Only the workout written here, not the club's week it was put into.
    await saveWorkoutsToLibrary(db, { planId, parsed: { workouts: [full] }, by: u.athleteId, personal: true });
    // This very workout, also for a trainee whose academy week would otherwise come first.
    const push = await pushOwnWeek(athleteId, weekStartDate, { planId, date });

    const { data: delivered } = await db
      .from('workout_deliveries')
      .select('workout_date, workout_key')
      .eq('athlete_id', athleteId)
      .eq('workout_date', date)
      .eq('status', 'success')
      .limit(50);
    // Of THIS send: the day may hold the record of an earlier version, which is what is on the watch when a correction did not go.
    const onGarmin = push.status === 'ok' && (delivered || []).some(notPackSend);

    return NextResponse.json({ planId, weekStartDate, push: push.status, error: 'error' in push ? push.error : undefined, onGarmin });
  } catch (e) {
    if (e instanceof PersonalWeekUnclear || e instanceof PersonalWeekBusy) return apiError(409, e.message);
    console.error('[staff/personal-workout]', errorCode(e));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
