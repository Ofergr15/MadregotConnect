import { NextResponse } from 'next/server';
import { recordLegacyPlanWrite } from '@/lib/plan-builder/server';
import { saveWorkoutsToLibrary } from '@/lib/workouts/library';
import { createServerClient } from '@/lib/supabase/server';
import { revalidateWeeklyPlans } from '@/lib/plans/cache';
import { asksForDay } from '@/lib/plans/bad-day';
import { parseWorkoutPlan } from '@/lib/ai/parser';
import { COACH_ID } from '@/lib/constants';
import { requireSession, authError } from '@/lib/auth-session';
import * as fs from 'fs';
import * as path from 'path';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { presetNewWeek } from '@/lib/plans/preset-marks-server';

const PROGRAM_WEEKS = [
  { dateRange: '28.06 – 04.07', file: 'week-28-06-04-07-2026.pdf', weekStart: '2026-06-28' },
  { dateRange: '21.06 – 27.06', file: 'week-21-27-06-2026.pdf', weekStart: '2026-06-21' },
  { dateRange: '14.06 – 20.06', file: 'week-14-20-06-2026.pdf', weekStart: '2026-06-14' },
  { dateRange: '07.06 – 13.06', file: 'week-07-13-06-2026.pdf', weekStart: '2026-06-07' },
  { dateRange: '31.05 – 06.06', file: 'week-31-05-06-06-2026.pdf', weekStart: '2026-05-31' },
];

// Super user only, as plans/reimport.
export async function POST(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isSuperUser) {
    return NextResponse.json({ error: 'Super user access required', code: 'super_user_required' }, { status: 403 });
  }

  const supabase = createServerClient();
  /** `timedCancelled`: as in PUT /api/plans. */
  const results: Array<{ week: string; status: string; error?: string; timedCancelled?: true }> = [];

  for (const week of PROGRAM_WEEKS) {
    try {
      const { data: existing, error: existingError } = await supabase
        .from('weekly_plans')
        .select('id')
        .eq('coach_id', COACH_ID)
        .eq('week_start_date', week.weekStart)
        .maybeSingle();
      if (existingError) throw existingError;

      if (existing) {
        results.push({ week: week.dateRange, status: 'skipped (already exists)' });
        continue;
      }

      const pdfPath = path.join(process.cwd(), 'public', 'plans', 'training-program', week.file);
      if (!fs.existsSync(pdfPath)) {
        results.push({ week: week.dateRange, status: 'skipped (file not found)' });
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
        results.push({ week: week.dateRange, status: 'error', error: 'The day of a workout was not read' });
        continue;
      }

      const { data: inserted, error } = await supabase
        .from('weekly_plans')
        .insert({
          coach_id: COACH_ID,
          week_start_date: week.weekStart,
          original_input: `Imported from program: ${week.file}`,
          parsed_workouts: await presetNewWeek(supabase, normalizeParsedWorkouts(parsed)) as any,
          status: 'pushed',
        }).select('id, parsed_workouts').single();

      if (error) throw error;
      // Option C (2026-11-22): recorded as the group week's plan-builder version too.
      const timedCancelled = await recordLegacyPlanWrite(supabase, { weekStart: week.weekStart, athleteId: null, parsed: (inserted as any)?.parsed_workouts, status: 'pushed', planId: String((inserted as any)?.id), by: auth.user.athleteId ?? null, kind: 'import-program' });
      // T122 (flag workout_library): the week's workouts into the library. Best effort.
      await saveWorkoutsToLibrary(supabase, {
        planId: (inserted as { id?: string } | null)?.id, parsed: (inserted as { parsed_workouts?: unknown } | null)?.parsed_workouts,
        by: auth.user.athleteId ?? null, personal: false,
      });
      results.push({ week: week.dateRange, status: 'imported', ...(timedCancelled ? { timedCancelled } : {}) });
    } catch (e: any) {
      results.push({ week: week.dateRange, status: 'error', error: 'Internal error' });
    }
  }

  revalidateWeeklyPlans();
  return NextResponse.json({ results });
}
