import { NextResponse } from 'next/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isAcademyManager, visibleTraineeIds } from '@/lib/academy/pairing-server';
import { createServerClient } from '@/lib/supabase/server';
import { availableViews, resolveHubView } from '@/lib/academy/hub';
import { readHub } from '@/lib/academy/hub-server';
import { weekChoiceOf } from '@/lib/week-choice';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/hub?view=trainee|coach|manager — one payload per academy home.
 *
 * Trainee → themself only. Coach → staff, scoped to `visibleTraineeIds` (their pairs).
 * Manager → isAcademyManager, everyone. Asking wider than you hold returns the narrower
 * view you DO hold (narrow, don't 403). A non-academy member gets 403.
 * `week=plan`: `me.weeklyKm` counts Sunday to Saturday.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    let isTrainee = false;
    if (caller.athleteId) {
      const { data, error } = await createServerClient().from('athletes').select('is_academy').eq('id', caller.athleteId).maybeSingle<{ is_academy: boolean | null }>();
      if (error) throw error;
      isTrainee = !!data?.is_academy;
    }
    const hc = { isSuperUser: caller.isSuperUser, isStaff: caller.isStaff, isManager: isAcademyManager(caller), isTrainee };
    const view = resolveHubView(new URL(request.url).searchParams.get('view'), hc);
    if (!view) return NextResponse.json({ error: 'Academy access required' }, { status: 403 });

    // The coach view of a manager is their own pairs (visibleTraineeIds with scope=coach).
    let scope: Set<string> | null = null;
    if (view === 'coach') {
      const narrowed = new Request(`http://x/?scope=coach`);
      scope = await visibleTraineeIds(caller, narrowed, { orThrow: true });
    }
    const choice = weekChoiceOf(request);
    const payload = await readHub({ view, views: availableViews(hc), callerId: caller.athleteId, scope, startDay: choice.startDay });
    return NextResponse.json({ ...payload, ...choice.echo });
  } catch (error: any) {
    console.error('academy hub failed', errorCode(error));
    return NextResponse.json(internalErrorBody('academy hub failed'), { status: 500 });
  }
}
