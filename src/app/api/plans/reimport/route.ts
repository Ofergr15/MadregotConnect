import { NextResponse } from 'next/server';
import { keptKeys, recordLegacyPlanWrite } from '@/lib/plan-builder/server';
import { saveWorkoutsToLibrary } from '@/lib/workouts/library';
import { createServerClient } from '@/lib/supabase/server';
import { revalidateWeeklyPlans } from '@/lib/plans/cache';
import { asksForDay } from '@/lib/plans/bad-day';
import { parseWorkoutPlan } from '@/lib/ai/parser';
import { COACH_ID } from '@/lib/constants';
import * as fs from 'fs';
import * as path from 'path';
import { authError, requireSession } from '@/lib/auth-session';
import { carryMark } from '@/lib/plans/carry-mark';
import { keysMayMove } from '@/lib/plans/keep-keys';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';

const PROGRAM_WEEKS = [
  { file: 'week-28-06-04-07-2026.pdf', weekStart: '2026-06-28' },
  { file: 'week-21-27-06-2026.pdf', weekStart: '2026-06-21' },
  { file: 'week-14-20-06-2026.pdf', weekStart: '2026-06-14' },
  { file: 'week-07-13-06-2026.pdf', weekStart: '2026-06-07' },
  { file: 'week-31-05-06-06-2026.pdf', weekStart: '2026-05-31' },
];

// Super user only: re-parses bundled program PDFs through Claude (real API spend) and
// overwrites weekly_plans. It has no caller in the app — kept gated rather than
// removed, but it is a deletion candidate.
export async function POST(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isSuperUser) {
    return NextResponse.json({ error: 'Super user access required', code: 'super_user_required' }, { status: 403 });
  }

  const { weekStart } = await request.json().catch(() => ({ weekStart: null }));
  const supabase = createServerClient();
  /** `timedCancelled`: as in PUT /api/plans. */
  const results: Array<{ week: string; status: string; error?: string; timedCancelled?: true }> = [];

  const weeks = weekStart
    ? PROGRAM_WEEKS.filter(w => w.weekStart === weekStart)
    : PROGRAM_WEEKS;

  for (const week of weeks) {
    try {
      const pdfPath = path.join(process.cwd(), 'public', 'plans', 'training-program', week.file);
      if (!fs.existsSync(pdfPath)) {
        results.push({ week: week.weekStart, status: 'file not found' });
        continue;
      }

      const pdfBuffer = fs.readFileSync(pdfPath);
      const base64 = pdfBuffer.toString('base64');

      const parsed = await parseWorkoutPlan({
        imageBase64: base64,
        imageMediaType: 'application/pdf',
      });
      // This goes straight to the runners, with no coach to ask.
      if (asksForDay(parsed.workouts)) {
        results.push({ week: week.weekStart, status: 'error', error: 'The day of a workout was not read' });
        continue;
      }

      // Update the GROUP row for this week in place (as writeLegacyPlan does). Never
      // delete-and-reinsert: activity_plan_matches references weekly_plans ON DELETE CASCADE
      // (migration 054), so a delete wiped the week's matches, and a failed insert left no
      // plan at all. Academy trainees' own rows (athlete_id set) are not this program's.
      const { data: existing, error: readErr } = await supabase
        .from('weekly_plans')
        .select('id, parsed_workouts')
        .eq('coach_id', COACH_ID)
        .eq('week_start_date', week.weekStart)
        .is('athlete_id', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (readErr) throw readErr;

      // A workout that is saved keeps its key, as in every other save (keep-keys.ts): the program is read with no numbers.
      const stored = (existing as { parsed_workouts?: unknown } | null)?.parsed_workouts;
      const kept = existing && keysMayMove([stored], parsed)
        ? await keptKeys(supabase, week.weekStart, null, parsed, undefined, { id: String((existing as { id: unknown }).id), parsed: stored }) : parsed;
      const row = {
        coach_id: COACH_ID,
        week_start_date: week.weekStart,
        original_input: `Re-imported from: ${week.file}`,
        parsed_workouts: carryMark(stored, normalizeParsedWorkouts(kept)) as any,
        status: 'pushed',
      };
      const { data: inserted, error } = existing
        ? await supabase.from('weekly_plans').update(row).eq('id', (existing as any).id).is('athlete_id', null).select('id, parsed_workouts').single()
        : await supabase.from('weekly_plans').insert(row).select('id, parsed_workouts').single();

      if (error) throw error;
      // Option C (2026-11-22): recorded as the group week's plan-builder version too.
      const timedCancelled = await recordLegacyPlanWrite(supabase, { weekStart: week.weekStart, athleteId: null, parsed: (inserted as any)?.parsed_workouts, status: 'pushed', planId: String((inserted as any)?.id), by: auth.user.athleteId ?? null, kind: 'reimport' });
      // T122 (flag workout_library): the week's workouts into the library. Best effort.
      await saveWorkoutsToLibrary(supabase, {
        planId: (inserted as { id?: string } | null)?.id, parsed: (inserted as { parsed_workouts?: unknown } | null)?.parsed_workouts,
        by: auth.user.athleteId ?? null, personal: false,
      });
      results.push({ week: week.weekStart, status: 'reimported', ...(timedCancelled ? { timedCancelled } : {}) });
    } catch (e: any) {
      results.push({ week: week.weekStart, status: 'error', error: 'Internal error' });
    }
  }

  revalidateWeeklyPlans();
  return NextResponse.json({ results });
}
