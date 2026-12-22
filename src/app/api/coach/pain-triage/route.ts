import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { loadPainTriage } from '@/lib/feedback/pain-triage-server';
import { TRIAGE_STATES, type TriageState } from '@/lib/feedback/pain-triage';
import { internalErrorBody } from '@/lib/api-error';
import { reportRouteError } from '@/lib/sentry/report-route-error';

export const dynamic = 'force-dynamic';

// GET /api/coach/pain-triage?state=new|runner_waiting|seen|answered|withdrawn|needsReply
//
// TP-VS-MADREGOT §2 rank 4 (F-11, "TP #7"): the web pain-triage list. Pain reports are
// NAMED HEALTH DATA (lib/feedback/pain.ts): the readers are exactly the existing staff
// list's (GET /api/pain-reports?staff=1) — requireStaffCaller (isStaff / super user, the
// same check that list makes), then runnersCallerSeesAsStaff → staffMaySeePain per runner.
// No role reads a report here that it could not read there. Each report carries the fields
// that list already returns plus its triage state (lib/feedback/pain-triage.ts), built from
// the thread's timestamps and sides and the check-in trends, which the same staff already
// read on GET /api/pain-reports/[id]. No message body is returned, and nothing is stamped
// (seen_at stays the detail route's).
//
// Behind `web_pain_triage` (off by default): 404 while it is off for the caller.
// Never cached: `private, no-store`.
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!(await isFeatureEnabled('web_pain_triage', caller.athleteId).catch(() => false))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  try {
    const state = new URL(request.url).searchParams.get('state') || '';
    if (state && state !== 'needsReply' && !TRIAGE_STATES.includes(state as TriageState)) {
      return NextResponse.json({ error: 'bad state' }, { status: 400 });
    }
    const db = createServerClient();
    const body = await loadPainTriage(db, caller);
    const items = !state ? body.items
      : state === 'needsReply' ? body.items.filter((i) => i.triage.needsReply)
        : body.items.filter((i) => i.triage.state === state);
    return NextResponse.json({ ...body, items }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[coach/pain-triage] failed:', error);
    reportRouteError('coach/pain-triage', error);
    return NextResponse.json(internalErrorBody('Failed to load'), { status: 500 });
  }
}
