import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { viewingOwnOf } from '@/lib/auth/view-as';
import { visibleTraineeIds } from '@/lib/academy/pairing-server';
import { allAcademyTraineeIds } from '@/lib/academy/book-server';
import { buildCoachTools } from '@/lib/academy/coach-tools-build';
import { inputsWithoutBody, inputsWithoutPain } from '@/lib/academy/readiness-board';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/academy/coach-tools[?scope=coach] — the three new rows of "מחכה לך" (mockup
 * academy-coach-tools.html, phone 1): pace suggestions, missed weeks, and next week empty
 * for N trainees; plus this week's colour squares per trainee.
 *
 * STAFF ONLY, scoped like the members list: the manager sees the academy, a coach sees
 * their own trainees (and `?scope=coach` narrows a manager to theirs).
 *
 * Read-only. Nothing here changes a trainee: every row is a suggestion the coach opens.
 * A pace-up suggestion for a trainee the readiness gate holds (very tired, a high resting
 * HR 3 mornings running, pain this week, a weak feel) comes back in `paused`, not `pace`;
 * pricing the loads that gate reads is skipped under view-as.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }
    const supabase = createServerClient();
    const visible = await visibleTraineeIds(caller, request, { orThrow: true });
    const ids = visible === null ? await allAcademyTraineeIds(supabase) : [...visible];
    const { context, ...body } = await buildCoachTools(supabase, ids, {
      write: !caller.viewingAsBy,
      // "View as": the viewed person's own row, as in /api/academy/readiness.
      readinessFor: (id, read) => (viewingOwnOf(caller, id) ? { ...read, inputs: inputsWithoutBody(inputsWithoutPain(read.inputs)) } : read),
    });
    void context;
    return NextResponse.json(body);
  } catch (error) {
    console.error('coach-tools error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load the coach tools' }, { status: 500 });
  }
}
