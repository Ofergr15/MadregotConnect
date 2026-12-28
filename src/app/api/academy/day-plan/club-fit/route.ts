import { NextResponse } from 'next/server';
import type { WorkoutStep } from '@/lib/ai/types';
import { fitClubWorkout } from '@/lib/academy/club-fit';
import { clubFitOn } from '@/lib/academy/club-fit-server';
import { loadPackReferences, loadThresholdSources, loadTrainees } from '@/lib/academy/book-server';
import type { Lane } from '@/lib/academy/group-lane';
import { loadPaceAdjusts } from '@/lib/academy/coach-tools-server';
import { requireTraineeAccess } from '@/lib/academy/pairing-server';
import { isCalendarDate } from '@/lib/calendar-date';
import { validateWorkoutSteps } from '@/lib/day-session/workout';
import { errorCode } from '@/lib/errors/swallowed';
import { createServerClient } from '@/lib/supabase/server';
import { planWeekStartOf } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const MOST_LETTERS = 2000;

/**
 * Item 144, switch `book_club_to_trainee` (off = 404): a club workout in one pack's paces, as it would be for one trainee. A trial:
 * nothing is saved or sent, and the book is not touched. Docs: docs/native-contracts/book-club-to-trainee.md.
 *
 *   POST { athleteId, date, workout: { name, notes?, steps, paceLane: 1|2|3 } }
 *     → 200 { fits: true, lane, thresholdSec, paceBasis, workout, preview } | 200 { fits: false, reason }
 *
 * Whoever may plan this trainee (requireTraineeAccess, as in day-plan). Something that was not read is a 500, never a pace without it.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    const bad = (error: string, code: string) => NextResponse.json({ error, code }, { status: 400 });
    const athleteId = typeof body?.athleteId === 'string' ? body.athleteId.trim() : '';
    const date = typeof body?.date === 'string' ? body.date : '';
    const asked = body?.workout;
    const name = typeof asked?.name === 'string' ? asked.name.trim() : '';
    if (!athleteId || !isCalendarDate(date) || !name) return bad('athleteId, date and workout.name are required', 'bad_request');
    const { denied, caller } = await requireTraineeAccess(request, athleteId);
    if (denied) return denied;
    const db = createServerClient();
    if (!(await clubFitOn(db, caller.athleteId))) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });

    if (![1, 2, 3].includes(asked.paceLane)) return bad('workout.paceLane must be 1, 2 or 3', 'bad-pace-lane');
    const lane = asked.paceLane as Lane;
    if (asked.notes != null && typeof asked.notes !== 'string') return bad('workout.notes must be text', 'bad_request');
    const notes: string | null = asked.notes?.trim() || null;
    if (name.length > MOST_LETTERS || (notes?.length ?? 0) > MOST_LETTERS) return bad('The name or the note is too long', 'bad_request');
    if (!Array.isArray(asked.steps) || !asked.steps.length) return bad('A workout needs at least one step', 'bad-steps');
    const wrong = validateWorkoutSteps(asked.steps);
    if (typeof wrong === 'string') return bad(wrong, 'bad-steps');

    // Not read is not "no test", "no pace update" or "packs that are not clear": each of these throws.
    const [trainees, thresholds, refs, adjusts] = await Promise.all([
      loadTrainees(db, [athleteId], { orThrow: true }),
      loadThresholdSources(db, [athleteId], { orThrow: true }),
      loadPackReferences(db),
      loadPaceAdjusts(db, [athleteId], planWeekStartOf(date), { orThrow: true }),
    ]);
    return NextResponse.json(fitClubWorkout({
      workout: { name, notes, steps: asked.steps as WorkoutStep[] },
      lane,
      referenceSec: refs?.[lane] ?? null,
      trainee: trainees.find((t) => t.id === athleteId) ?? null,
      threshold: thresholds[athleteId] ?? null,
      adjust: adjusts[athleteId] ?? {},
      dayOfWeek: new Date(`${date}T12:00:00Z`).getUTCDay(),
    }));
  } catch (error) {
    console.error('day-plan club-fit error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to fit the workout', code: 'unread' }, { status: 500 });
  }
}
