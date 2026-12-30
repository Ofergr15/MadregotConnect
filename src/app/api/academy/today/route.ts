import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { viewingOwnOf } from '@/lib/auth/view-as';
import { mayCoach } from '@/lib/academy/pairing-server';
import { loadTraineeToday, readTraineeRow } from '@/lib/academy/today-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/today?athleteId=…
 *
 * The academy trainee's home (mockup trainee-experience-v2, phones 1, 1ב, 1ג): today's
 * session (or tomorrow's from 20:00 Israel, dashboard/page.tsx's rule), the rest day with
 * tomorrow under it, the coach's pace update, the test invitation when it is the next
 * thing that matters, how they arrive at the day (form, as of yesterday), last night's
 * sleep and resting HR against their own range, and the race.
 *
 * WHOSE PLAN: the trainee's OWN weekly_plans row for the week, else the club's group plan
 * in their group's variant — never another trainee's (lib/plans/scope.ts `pickPlan`).
 *
 * ONE ROUND of reads, side by side (the trainee's own row even beside the auth gate): the
 * cost of this screen on production is the number of round trips (~225 ms each until the
 * Frankfurt move), not the size of any answer. The
 * coach header, unread count, pace update and goal are the /api/academy/me helpers.
 *
 * WHO: the trainee, their coaches, the manager (`mayCoach`). SIDE EFFECT: pricing runs
 * that have no stored load yet (migration 142), bounded, skipped under view-as.
 *
 * The reads and the decisions live in lib/academy/today-server.ts (`loadTraineeToday`),
 * shared with the admin data-coverage check.
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const athleteId = searchParams.get('athleteId') || '';
    if (!athleteId) return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });

    // The trainee's row is asked alongside the gate, not after it (R16: one round trip fewer on
    // the launch path). It is only read once the gate passed; a denied caller gets nothing of
    // it. Only for a request that carries a credential, as resolveVerifiedCaller's maintenance
    // read: an anonymous one still costs no query.
    const supabase = createServerClient();
    const me = request.headers.get('authorization') ? readTraineeRow(supabase, athleteId) : undefined;
    me?.catch(() => { /* awaited in loadTraineeToday, or dropped with the denial */ });

    const { denied, caller } = await requireCallerForAthlete(request, athleteId);
    if (denied) return denied;
    if (!(await mayCoach(caller, athleteId))) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    const { payload } = await loadTraineeToday(supabase, athleteId, { write: !caller.viewingAsBy, me, deliveryState: new URL(request.url).searchParams.get('delivery') === '1' });
    // "View as" the trainee: no sleep and no resting HR, and nothing said about why.
    if ('body' in payload && viewingOwnOf(caller, athleteId)) payload.body = { sleep: null, rhr: null, missing: { sleep: null, rhr: null } };
    return NextResponse.json(payload);
  } catch (error: unknown) {
    console.error('Academy today error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load today' }, { status: 500 });
  }
}
