import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { loadOnboardingJourney } from '@/lib/onboarding/journey-load';
import { lifecycleOn } from '@/lib/lifecycle/events';
import { withDecisions } from '@/lib/lifecycle/extras';
import { internalErrorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';

// GET /api/admin/onboarding-funnel — every member who joined through the real
// process (not the 2026-09-06 club backfill), as a timeline + the funnel
// (lib/onboarding/funnel.ts). Super user / approvers only: names and journeys.
// The read itself lives in lib/onboarding/journey-load.ts (shared with /api/admin/joiners/in-progress).
export async function GET(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isSuperUser && !auth.user.canApprove) return NextResponse.json({ error: 'Not authorized.' }, { status: 403 });
  try {
    const db = createServerClient();
    const [board, more] = await Promise.all([loadOnboardingJourney(db, new Date(), auth.user.canApprove === true), lifecycleOn(db, auth.user.athleteId)]);
    return NextResponse.json(more ? await withDecisions(db, board) : board);
  } catch (error) {
    console.error('[onboarding-funnel] GET failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to load the joiners'), { status: 500 });
  }
}
