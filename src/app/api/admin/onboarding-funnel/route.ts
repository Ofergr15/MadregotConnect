import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { loadOnboardingJourney } from '@/lib/onboarding/journey-load';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { lifecycleOn, withLifecycleExtras } from '@/lib/lifecycle/server';

export const dynamic = 'force-dynamic';

// GET /api/admin/onboarding-funnel — every member who joined through the real
// process (not the 2026-09-06 club backfill), as a timeline + the funnel
// (lib/onboarding/funnel.ts). Super user / approvers only: names and journeys.
// The read itself lives in lib/onboarding/journey-load.ts (shared with /api/admin/joiners/in-progress).
//
// member_lifecycle (flag, default off, per caller): ADDITIVE fields only, so an older client reads the same
// answer — top level `slaHours: { warn, late }`, and on each journey.club.people[] row `sla` ('ok'|'warn'|'late'|null,
// only while the request waits for a decision), `channel`, `decidedBy: { name, at } | null` and
// `lifecycle: { availability, leftAt, reason } | null` (lib/lifecycle/server.ts; why somebody LEFT is null for an
// approver who is not an admin, and the whole field for one who is not staff) and `olderThan60Days`. Off = the answer as before.
export async function GET(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isSuperUser && !auth.user.canApprove) return NextResponse.json({ error: 'Not authorized.' }, { status: 403 });
  const db = createServerClient();
  const [answer, on] = await Promise.all([loadOnboardingJourney(db), lifecycleOn(db, auth.user.athleteId)]);
  return NextResponse.json(on ? await withLifecycleExtras(db, answer, { leaveReasons: isAdminCaller(auth.user), staff: auth.user.isStaff || auth.user.isSuperUser }) : answer);
}
